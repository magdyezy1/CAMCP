import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {CredentialProvider} from '../dist/src/auth.js';
import {MirrorError} from '../dist/src/errors.js';
import {WriteVerifier} from '../dist/src/write-verification.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {fixture, name, rename} from './helpers/google-batched-fixture.mjs';

/**
 * R2.5 M5, package r25-m5-readbacks: the engine of the shared read-back (`VerificationBatch`, src/write-verification.ts). A real review of
 * 25 renames is executed through the service; its stored plan and outcome are then widened to 150 operations (no review is that large, but
 * the engine's bound is 100 names a request), and `WriteVerifier` reads them back against a counting provider.
 */
async function widened(total = 150) {
  const f = fixture(total);
  const receipt = await f.change(Array.from({length: 25}, (_, i) => rename(i)));
  assert.equal(receipt.status, 'verified');
  const id = receipt.review_id,
    review = f.store.document(f.actor.tenantId, 'write_review', id),
    operations = Array.from({length: total}, (_, i) => ({
      update: {resourceName: name(i), name: 'Renamed ' + i},
      updateMask: 'name',
    }));
  review.plan.body = {...review.plan.body, operations};
  f.store.putDocument(f.actor.tenantId, 'write_review', id, review);
  const claim = f.store
      .sql()
      .prepare('SELECT result FROM idempotency WHERE tenant_id=? AND key=?')
      .get(f.actor.tenantId, id),
    result = JSON.parse(claim.result);
  result.data = {...result.data, results: operations.map(op => ({resourceName: op.update.resourceName}))};
  f.store
    .sql()
    .prepare('UPDATE idempotency SET result=? WHERE tenant_id=? AND key=?')
    .run(JSON.stringify(result), f.actor.tenantId, id);
  for (let i = 25; i < total; i++) f.groups.get(name(i)).name = 'Renamed ' + i;
  f.store.sql().prepare("DELETE FROM documents WHERE kind='write_verification'").run();
  f.queries.length = 0;
  const verifier = () => new WriteVerifier(f.store, new Registry(), f.transport, new CredentialProvider(f.store));
  return {f, id, verify: sink => verifier().verify(f.actor, id, sink)};
}

test('150 names make two read-back requests, of 100 and 50 names, and every one of the 150 has its own verified check', async () => {
  const {f, verify} = await widened(150);
  try {
    const receipt = await verify();
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 500));
    assert.deepEqual(
      f.queries.map(q => q.names.length),
      [100, 50],
    );
    assert.equal(receipt.checks.length, 150);
    assert.equal(new Set(receipt.checks.map(c => c.resource_id)).size, 150);
    assert.ok(receipt.checks.every(c => c.status === 'verified'));
  } finally {
    f.store.close();
  }
});

test('a name the shared answer leaves out is inconclusive, never verified, and so is the receipt', async () => {
  const {f, verify} = await widened(120);
  try {
    f.left.add(name(110));
    const receipt = await verify();
    assert.equal(receipt.status, 'inconclusive');
    const open = receipt.checks.filter(c => c.status !== 'verified');
    assert.deepEqual(
      open.map(c => [c.resource_id, c.status]),
      [[name(110), 'inconclusive']],
    );
  } finally {
    f.store.close();
  }
});

test('the actor deactivated between two batches stops the loop: the second batch is never requested', async () => {
  const {f, verify} = await widened(150);
  try {
    f.store.bindActorCheck(f.actor, () => {
      if (f.queries.length >= 1) throw new MirrorError('MEMBERSHIP_REVOKED', 'Workspace access changed.', {}, 403);
    });
    await assert.rejects(verify(), e => assertRefused(e, 'MEMBERSHIP_REVOKED'));
    assert.equal(f.queries.length, 1, 'only the first batch was asked for');
  } finally {
    f.store.close();
  }
});

test('an inline read-back stopped between batches asks for nothing more and stores no receipt', async () => {
  const {f, id, verify} = await widened(150);
  try {
    const sink = {total: 0, checks: []};
    Object.defineProperty(sink, 'stopped', {get: () => f.queries.length >= 1});
    const stopped = await verify(sink).then(
      () => undefined,
      e => e,
    );
    assert.equal(stopped?.message, 'The inline read-back stopped.');
    assert.equal(f.queries.length, 1);
    assert.equal(
      f.store.sql().prepare("SELECT 1 FROM documents WHERE kind='write_verification' AND id=?").get(id),
      undefined,
    );
  } finally {
    f.store.close();
  }
});
