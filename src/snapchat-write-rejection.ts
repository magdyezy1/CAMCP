import type {CompiledRequest, JsonObject} from './types.js';

// Writes and campaigns (r25-catalog-live-fixes, finding 2, 2026-11-30): Snapchat's proof that a refusal applied nothing, which the
// adapter declares as its `writes.rejectionIsNonApplied` (src/snapchat-adapter.ts) and src/write-rejection.ts asks where no family
// proves one, as Google's, TikTok's and Meta's are.
//
// The lead's live run of a catalog rename on a test ad account: Snapchat answered HTTP 200 with request_status ERROR and, for the
// record sent, sub_request_status ERROR with a reason ("Catalog source cannot be switched."). A read showed nothing changed, yet the
// review stayed uncertain ("may have reached the provider"). Snapchat's answer to a write is a list of sub-requests, one for each
// record sent, each with its own status: when every one of them is ERROR and names its reason, no record was applied.
//
// The proof is closed. Everything else stays uncertain, as before: any other HTTP status (a 5xx, a throttle, a 4xx whose body this
// code does not read, which Snapchat's reference does not describe), a SUCCESS request, a sub-request ERROR with no reason, an
// answer in which one record was applied and another refused, an answer that lists no record, and a lost response.

const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whether a Snapchat write's refusal provably applied nothing. `body` is the answer Snapchat sent. */
export function snapchatRejectionIsNonApplied(plan: CompiledRequest, status: number, body: JsonObject): boolean {
  if (
    plan.gateway !== 'snapchat_native_action' ||
    plan.readOnly ||
    status !== 200 ||
    String(body.request_status).toUpperCase() !== 'ERROR'
  )
    return false;
  // The sub-requests, in whatever list the route answers with ({campaigns: [...]}, {catalogs: [...]}).
  const rows = Object.values(body)
    .filter((v): v is unknown[] => Array.isArray(v))
    .flat()
    .filter(object);
  return (
    rows.length > 0 &&
    rows.every(
      r =>
        String(r.sub_request_status).toUpperCase() === 'ERROR' &&
        typeof r.reason === 'string' &&
        r.reason.trim() !== '',
    )
  );
}
