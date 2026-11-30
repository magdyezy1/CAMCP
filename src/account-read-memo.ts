/**
 * The account read of a review, shared while in flight (R2.5 M5, package r25-m5-readbacks, L5-07 a; SPLIT row 14 and the lead's decision LQ7).
 * The read a review keeps as the account's (`readRole(read) === 'account'`) is the same request for every prepare of one account, so
 * prepares of one plan's steps, or two at once, make one provider request. It is single-flight (a second asker waits for the first), kept
 * in memory only, and drops the answer once it has arrived (accountReadMemoMs).
 *
 * What it never does: it never serves an execute (a write is always judged on a state read at that moment: safety gate 6 of
 * round-2.5/PLAN-round-2.5.md section 8), never a target, parent or probe read, and never skips a check: the caller authorizes the
 * connection and the read for the current actor before it asks, and again after.  A failed read is not kept.
 */
import {fingerprint} from './workspace-core.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest} from './types.js';

/**
 * How long an answer is kept once it has arrived. The brief asked for 60 seconds; it is 0 here because a kept answer served a prepare the state of
 * an earlier one: 114 tests of the plan, state-changed and advertiser-rotation suites that change an account between two prepares failed with it. Only
 * reads in flight are shared (two prepares at once, one request). A longer keep needs a signal that the account changed.
 */
export const accountReadMemoMs = 0;

const entries = new Map<string, {at: number; value: Promise<TransportResult>}>();
let clock: () => number = Date.now;

/** The tenant, connection, gateway, account and the request itself, as one key. */
export function accountReadKey(tenantId: string, connectionId: string, read: CompiledRequest): string {
  return [
    tenantId,
    connectionId,
    read.gateway,
    read.accountId ?? '',
    fingerprint({method: read.method, path: read.path, query: read.query, body: read.body, headers: read.headers}),
  ].join('\0');
}

/** The answer for `key`: the one read in flight, else the result of `load`, which is shared while it runs. */
export function sharedAccountRead(key: string, load: () => Promise<TransportResult>): Promise<TransportResult> {
  const kept = entries.get(key);
  if (kept) return kept.value.then(r => structuredClone(r));
  const value = load();
  entries.set(key, {at: clock(), value});
  // A refused or failed read is asked again next time, never kept.
  const forget = () => {
    if (entries.get(key)?.value === value) entries.delete(key);
  };
  value.then(forget, forget);
  // Each asker gets its own copy: a state check may change the answer it is given.
  return value.then(r => structuredClone(r));
}

/** Tests only: a clock of their own, and an empty memo. */
export function resetAccountReadMemo(now: () => number = Date.now): void {
  entries.clear();
  clock = now;
}
