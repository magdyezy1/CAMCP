import type {CompiledRequest, JsonObject} from './types.js';
import {definitiveRefusalStatuses} from './write-rejection-core.js';

// Writes and campaigns (r25-fr-meta-fix B, 2026-11-29): Meta's proof that a refusal applied nothing, which the adapter
// declares as its `writes.rejectionIsNonApplied` (src/meta-adapter.ts) and src/write-rejection.ts asks where no family
// proves one, as Google's (src/google-write-rejection.ts) and TikTok's (src/tiktok-write-rejection.ts) are.
//
// The lead's live check of release 676f427b sent creative creates that Meta refused with HTTP 400, an `error` body and
// `is_transient: false` (OAuthException 100/1487390, 200/1487194, GraphMethodException 100/33), and a read by name found
// nothing created, yet each stayed uncertain and showed attention_required until reconciled.
//
// The proof is closed: HTTP 4xx, a Graph `error` object, `is_transient` not true, and a code that Meta's Graph API error
// reference (https://developers.facebook.com/docs/marketing-api/error-reference/, read 2026-11-29) defines as a refusal of
// the request itself: 100 "Invalid parameter" and 200 "Permission error". Everything else stays uncertain, as before: 5xx
// and timeouts, code 1 (unknown error), 2 (temporary service failure), 4, 17 and the other limits, 190 (credentials), any
// `is_transient: true`, and a missing or unparsable body. The reference does not list the subcodes (1487390, 1487194), so
// none is pinned: the code decides.

/** The codes of Meta's error reference that refuse the request itself. This is the one place to change when it is read again. */
export const metaRefusalCodes: ReadonlySet<number> = new Set([100, 200]);

const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A write of many objects may apply part of its work before Meta answers 4xx, and Meta does not document otherwise (the lead's
 * review, 2026-11-29): a deep copy (/copies), a Graph batch (the API root, or a `batch` field) and the batch and async-batch
 * routes (a path naming `batch`) stay uncertain.
 */
const multiObject = (plan: CompiledRequest): boolean => {
  const body = object(plan.body) ? plan.body : {};
  return (
    /\/copies$|batch/i.test(plan.path) ||
    /^\/(?:v[0-9.]+)?\/?$/.test(plan.path) ||
    Object.hasOwn(body, 'batch') ||
    Object.hasOwn(plan.query ?? {}, 'batch')
  );
};

/** Whether a Meta write's refusal provably applied nothing. `body` is the Graph answer; `status` its HTTP status. */
export function metaRejectionIsNonApplied(plan: CompiledRequest, status: number, body: JsonObject): boolean {
  const error = body.error;
  return (
    plan.gateway === 'meta_native_action' &&
    !plan.readOnly &&
    !multiObject(plan) &&
    definitiveRefusalStatuses.includes(status) &&
    object(error) &&
    error.is_transient !== true &&
    typeof error.code === 'number' &&
    metaRefusalCodes.has(error.code)
  );
}
