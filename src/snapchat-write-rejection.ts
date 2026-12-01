import type {CompiledRequest, JsonObject} from './types.js';

// Writes and campaigns (r25-catalog-live-fixes, finding 2, 2026-11-30; review fixes S1 and S2): Snapchat's proof that a refusal applied
// nothing, which the adapter declares as its `writes.rejectionIsNonApplied` (src/snapchat-adapter.ts) and src/write-rejection.ts asks
// where no family proves one, as Google's, TikTok's and Meta's are.
//
// The lead's live run of a catalog rename on a test ad account: Snapchat answered HTTP 200 with request_status ERROR and, for the
// record sent, sub_request_status ERROR with its reason ("Error code: CAT_VALIDATION_ERROR_CANNOT_SWITCH_CATALOG_SOURCE, message:
// Catalog source cannot be switched."). A read showed nothing changed, yet the review stayed uncertain. Snapchat's answer to a write
// is a list of sub-requests, one for each record sent, each with its own status.
//
// Field name (S1): Snapchat's "Dynamic Product Ads" reference (re-read 2026-12-01) and its "Errors" page document no error body, so the
// name is the one this code base reads everywhere else, `sub_request_error_reason` (src/snapchat-nested-updates.ts, the shared Snapchat
// fixtures). UNVERIFIED against a live body; a bare `reason` is not read because nothing documents it. A body that names the reason
// elsewhere stays uncertain, which fails safe.
//
// The proof is closed over the answer and over the reasons (S2): the list under the request's own key holds exactly one row for each
// record sent, every row is ERROR, and every reason is a validation-type refusal (a documented CAT_VALIDATION_ERROR code, or text that
// says invalid, cannot, required, missing, duplicate, not allowed, permission and the like) and names no internal, unknown, timeout,
// throttle or "try again" failure. Everything else stays uncertain, as before: any other HTTP status, a SUCCESS request, a short or long
// list, a row without a reason, a reason this does not recognise, and a lost response. A false `rejected` would let the same write be sent
// again, so a doubt is never a proof.

const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** Reasons that say the request itself was refused. */
const validation =
  /VALIDATION|INVALID|CANNOT|NOT[ _]ALLOWED|REQUIRED|MISSING|MUST|DUPLICATE|ALREADY|PERMISSION|UNAUTHORIZED|NOT[ _]FOUND/i;
/** Reasons that say Snapchat failed, or may have, whatever else they say. */
const transient = /INTERNAL|UNKNOWN|TIMEOUT|TIMED OUT|SERVER ERROR|UNAVAILABLE|TRY AGAIN|RATE[ _-]?LIMIT|THROTTL/i;

/** The list a request's answer holds its sub-requests in, and how many records the request sent. */
function sentRecords(plan: CompiledRequest): {key: string; count: number} | undefined {
  if (object(plan.body)) {
    const keys = Object.keys(plan.body).filter(k => Array.isArray((plan.body as JsonObject)[k]));
    return keys.length === 1
      ? {key: keys[0]!, count: ((plan.body as JsonObject)[keys[0]!] as unknown[]).length}
      : undefined;
  }
  // A deletion names its one object in the path: /v1/catalogs/{id}, /v1/product_sets/{id}.
  const collection = /^\/v1\/([a-z_]+)\/[^/]+$/.exec(plan.path)?.[1];
  return plan.method === 'DELETE' && collection ? {key: collection, count: 1} : undefined;
}

/** Whether a Snapchat write's refusal provably applied nothing. `body` is the answer Snapchat sent. */
export function snapchatRejectionIsNonApplied(plan: CompiledRequest, status: number, body: JsonObject): boolean {
  if (
    plan.gateway !== 'snapchat_native_action' ||
    plan.readOnly ||
    status !== 200 ||
    String(body.request_status).toUpperCase() !== 'ERROR'
  )
    return false;
  const sent = sentRecords(plan),
    rows = sent ? body[sent.key] : undefined;
  if (!sent || sent.count < 1 || !Array.isArray(rows) || rows.length !== sent.count) return false;
  // No other list of the answer may hold a record that was not refused.
  const others = Object.entries(body)
    .filter(([k, v]) => k !== sent.key && Array.isArray(v))
    .flatMap(([, v]) => v as unknown[]);
  return [...rows, ...others].every(r => {
    if (!object(r) || String(r.sub_request_status).toUpperCase() !== 'ERROR') return false;
    const reason = r.sub_request_error_reason;
    return typeof reason === 'string' && validation.test(reason) && !transient.test(reason);
  });
}
