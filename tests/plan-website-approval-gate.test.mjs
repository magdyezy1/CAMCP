import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {backgroundRunTurn} from '../dist/src/campaign-background.js';
import {admin, approve, fixture, tenantId, writes} from './helpers/campaign-run-fixture.mjs';
import {installGate} from './helpers/website-gate.mjs';

/**
 * r25-m5-planapproval (lead review S3-1): the execute-time gate of a spend step of a plan that holds NO website approval, under `ask_mode: spending` with
 * `website_approval`: refused through execute_next and through the background worker, and nothing is sent. The stand-in runs the real approval check.
 */
function setup() {
  const spend = new Set(['s2']),
    f = fixture({
      needs: {s2: {spend_change_confirmed: true}},
      effects: new Map([
        ['s1', false],
        ['s2', true],
        ['s3', false],
      ]),
    });
  saveSpendPolicy(f.store, admin, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', approval_mode: 'website_approval'},
  });
  installGate(f, spend);
  return f;
}

test('execute_next of a spend step with no website approval is refused, and nothing is sent for it', async () => {
  const f = setup();
  try {
    const id = await f.plan(['s1', 's2', 's3']);
    await approve(f, id, {flag: true});
    for (const marker of ['s1', 's2']) {
      const prepared = await f.alice({action: 'prepare_next', id});
      const out = await f
        .alice({...prepared.next_call.arguments, ...prepared.next_call.add_after_user_approval})
        .catch(e => e);
      if (marker === 's1') assert.deepEqual(writes(f), ['s1']);
      else assert.match(JSON.stringify(out.code ?? out), /HUMAN_APPROVAL_REQUIRED/, JSON.stringify(out).slice(0, 400));
    }
    assert.deepEqual(writes(f), ['s1'], 'the spend step was not sent');
  } finally {
    f.store.close();
  }
});

test('the background worker stops at a spend step with no website approval, and nothing is sent for it', async () => {
  const f = setup();
  try {
    const id = await f.plan(['s1', 's2', 's3']);
    await approve(f, id, {flag: true});
    const queued = await f.alice({action: 'run_background', id});
    const job = f.store.leaseJob(60000);
    const call = async (_tool, input, actor) => {
      try {
        return {success: true, data: await f.runner.handle(input, actor)};
      } catch (e) {
        return {success: false, error: {code: e.code, message: e.message, details: e.details, retryable: e.retryable}};
      }
    };
    const out = await backgroundRunTurn(
      f.store,
      call,
      tenantId,
      {...job.input, __job_id: queued.background.job_id},
      () => {},
    );
    assert.notEqual(out.stopped, 'complete', JSON.stringify(out).slice(0, 400));
    assert.deepEqual(writes(f), ['s1']);
  } finally {
    f.store.close();
  }
});
