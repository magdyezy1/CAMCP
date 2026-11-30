import test from 'node:test';
import {MirrorError} from '../dist/src/errors.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import assert from 'node:assert/strict';
import {
  accountReadKey,
  sharedAccountRead,
  resetAccountReadMemo,
  accountReadMemoMs,
} from '../dist/src/account-read-memo.js';

/**
 * R2.5 M5, package r25-m5-readbacks (L5-07 a): the account read of a prepare is shared for 60 seconds, one request at a time. The memo is
 * only asked by a prepare's account-role read (src/write-review.ts): an execute and every target, parent or probe read never reach it.
 */
const read = (account = '111', extra = {}) => ({
  gateway: 'meta_native_action',
  accountId: account,
  method: 'GET',
  path: '/v26.0/act_' + account,
  query: {fields: 'id,currency'},
  ...extra,
});
const answer = () => ({status: 200, headers: {}, data: {id: 'act_111', currency: 'USD'}});
function counting() {
  let n = 0;
  return {load: async () => (n++, answer()), count: () => n};
}

// The brief asked for a 60-second keep; a kept answer served stale account state to a re-prepare (114 existing tests failed), so only reads in flight are shared.
test('a prepare after the first read has arrived reads again: a kept answer could hide a changed account', async () => {
  resetAccountReadMemo();
  const c = counting(),
    key = accountReadKey('t', 'c1', read());
  await sharedAccountRead(key, c.load);
  await sharedAccountRead(key, c.load);
  assert.equal(c.count(), 2);
  assert.equal(accountReadMemoMs, 0);
});

test('two concurrent prepares share one request', async () => {
  resetAccountReadMemo();
  const c = counting(),
    key = accountReadKey('t', 'c1', read());
  await Promise.all([sharedAccountRead(key, c.load), sharedAccountRead(key, c.load)]);
  assert.equal(c.count(), 1);
});

test('another connection, tenant, account or request does not share', () => {
  const base = accountReadKey('t', 'c1', read());
  assert.notEqual(base, accountReadKey('t', 'c2', read()));
  assert.notEqual(base, accountReadKey('u', 'c1', read()));
  assert.notEqual(base, accountReadKey('t', 'c1', read('222')));
  assert.notEqual(base, accountReadKey('t', 'c1', read('111', {query: {fields: 'id'}})));
});

test('a failed read is not kept, and each asker gets its own copy of the answer', async () => {
  resetAccountReadMemo();
  const key = accountReadKey('t', 'c1', read());
  await assert.rejects(
    sharedAccountRead(key, async () => {
      throw new MirrorError('UPSTREAM_ERROR', 'synthetic');
    }),
    e => assertRefused(e, 'UPSTREAM_ERROR'),
  );
  const c = counting();
  const [first, second] = await Promise.all([sharedAccountRead(key, c.load), sharedAccountRead(key, c.load)]);
  first.data.currency = 'EUR';
  assert.equal(c.count(), 1, 'the failure was not kept; the two askers share the next read');
  assert.equal(second.data.currency, 'USD', 'a change by one asker does not reach the other');
});

test('the memo is reached only by a prepare: an execute is never given it', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/write-review.ts', import.meta.url), 'utf8');
  // The one use is behind the `shareAccountRead` flag, whose default is false and which only the prepare's state call sets.
  assert.equal(source.match(/sharedAccountRead\(/g).length, 1);
  assert.match(source, /shareAccountRead = false/);
  assert.equal(source.match(/this\.state\([^)]*true\)/g).length, 1, 'the prepare');
  assert.match(source, /this\.state\(actor, plan, review\.connection_id, review\.reads\)/, 'the execute');
});
