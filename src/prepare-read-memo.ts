/**
 * The provider reads of ONE prepare, asked once (r25-prepare-memo). During a prepare the same compiled read can be sent twice: an automatic
 * resolver reads a parent record (to fill a value the caller left out) and the review's own state read then reads the same one. The first
 * successful answer is kept for the rest of that prepare call and each later asker gets its own copy.
 *
 * Scope: the call `withPrepareReadMemo` wraps, and no other. It is closed when the call ends, so work the call leaves behind (a queued
 * job that inherits the async context) never reads from it. It is never open at execute, reconcile, status or a read-back, which always
 * read fresh, and never shared between calls, actors, logins, tenants or accounts. Only a read-only request that came back with a 2xx
 * answer is kept: a failure or a throw is never kept (the next identical read goes to the provider), and what is kept is a private copy.
 */
import {AsyncLocalStorage} from 'node:async_hooks';
import {loginStamp} from './connection-authority.js';
import {sha256, stable} from './security.js';
import type {NativeTransport, TransportResult} from './transport.js';
import type {Actor, CompiledRequest, Connection, Credentials} from './types.js';

interface Memo {
  open: boolean;
  answers: Map<string, TransportResult>;
}
const scope = new AsyncLocalStorage<Memo>();

/** Runs one prepare with its own empty memo; the memo is dropped, and closed against anything still holding the context, when it ends. */
export async function withPrepareReadMemo<T>(run: () => Promise<T>): Promise<T> {
  const memo: Memo = {open: true, answers: new Map()};
  try {
    return await scope.run(memo, run);
  } finally {
    memo.open = false;
    memo.answers.clear();
  }
}

/** Everything that decides the answer: the request as sent, the actor, the login and the account. Two reads share an answer only if all are equal. */
function readKey(actor: Actor, request: CompiledRequest, connection: Connection, auth: Credentials): string {
  return sha256(
    stable({
      actor: [actor.tenantId, actor.userId, actor.role, actor.ownerUserId ?? null],
      connection: connection.id,
      login: loginStamp(auth),
      gateway: request.gateway,
      account: request.accountId ?? null,
      action: request.action,
      method: request.method,
      path: request.path,
      query: request.query,
      body: request.body,
      headers: request.headers,
      origin: request.origin ?? null,
      queryArrayEncoding: request.queryArrayEncoding ?? null,
      singleAttempt: request.singleAttempt === true,
    }),
  );
}

/**
 * `transport.request` for a prepare: a read-only request is answered from this prepare's memo when an identical one was already answered
 * (2xx); everything else, and every call outside a prepare, goes straight to the transport.
 */
export function prepareRequest(transport: Pick<NativeTransport, 'request'>, actor: Actor): NativeTransport['request'] {
  return async (plan, connection, credentials, upload, hooks = {}) => {
    const memo = scope.getStore();
    if (!memo?.open || plan.readOnly !== true || plan.fresh || upload || hooks.onDispatch)
      return transport.request(plan, connection, credentials, upload, hooks);
    const key = readKey(actor, plan, connection, credentials),
      kept = memo.answers.get(key);
    if (kept) return structuredClone(kept);
    const result = await transport.request(plan, connection, credentials, upload, hooks);
    if (memo.open && result.status >= 200 && result.status < 300) memo.answers.set(key, structuredClone(result));
    return result;
  };
}
