/**
 * The account read of a review, shared for a minute (R2.5 M5, package r25-m5-readbacks, L5-07 a; SPLIT row 14 and the lead's decision LQ7).
 * The read a review keeps as the account's (`readRole(read) === 'account'`) is the same request for every prepare of one account, so
 * prepares of one plan's steps, or two at once, make one provider request. It is single-flight (a second asker waits for the first), kept
 * in memory only, and holds the provider's raw answer for 60 seconds.
 *
 * What it never does: it never serves an execute (a write is always judged on a state read at that moment: safety gate 6 of
 * round-2.5/PLAN-round-2.5.md section 8), never a target, parent or probe read, and never skips a check: the caller authorizes the
 * connection and the read for the current actor before it asks, and again after.  A failed read is not kept.
 */
import {fingerprint} from './workspace-core.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest} from './types.js';

/** How long an account read is shared (the brief, 2026-11-29). */
export const accountReadMemoMs = 60_000;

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

/** The answer for `key`: the one read in flight or kept for a minute, else the result of `load`, which is then kept. */
export function sharedAccountRead(key: string, load: () => Promise<TransportResult>): Promise<TransportResult> {
  const now = clock();
  for (const [k, e] of entries) if (now - e.at >= accountReadMemoMs) entries.delete(k);
  const kept = entries.get(key);
  if (kept) return kept.value.then(r => structuredClone(r));
  const value = load();
  entries.set(key, {at: now, value});
  // A refused or failed read is asked again next time, never kept.
  value.catch(() => {
    if (entries.get(key)?.value === value) entries.delete(key);
  });
  // Each asker gets its own copy: a state check may change the answer it is given.
  return value.then(r => structuredClone(r));
}

/** Tests only: a clock of their own, and an empty memo. */
export function resetAccountReadMemo(now: () => number = Date.now): void {
  entries.clear();
  clock = now;
}
