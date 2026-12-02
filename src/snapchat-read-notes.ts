import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The read note of Snapchat's ad squad and ad reads (r25-restate-first, theme D). Snapchat returns an ad squad's `placement_v2` only when the
 * read asks for it, `return_placement_v2=true` on "Get a Specific Ad Squad" (the Ad Squads page of Snapchat's Marketing API; src/snapchat-nested-updates.ts
 * names it as the reason no ad squad could be edited, r25-field-snap #3). Without it the legacy placement reads UNSUPPORTED, so a plain read of an
 * ad squad, or of the ads under one, leaves out the one field its edit most needs. The note is AMCP's own sentence and a call built from an ID the
 * read returned: it adds no request to this read, and the call is an ordinary read that passes the same scope checks. The parameter is documented
 * for the read of one ad squad, so the call names one (the first the read returned); the note says that others are read the same way.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const idOf = (v: unknown): string | undefined =>
  typeof v === 'string' && /^[0-9a-f-]{20,64}$/i.test(v) ? v : undefined;
const asked = (plan: CompiledRequest) => String(plan.query?.return_placement_v2).toLowerCase() === 'true';
/** The records of a Snapchat answer: `{<collection>: [{<singular>: {...}}]}`. */
const records = (data: unknown, collection: string, singular: string): JsonObject[] =>
  obj(data) && Array.isArray(data[collection])
    ? data[collection].flatMap((e: unknown) => (obj(e) && obj(e[singular]) ? [e[singular] as JsonObject] : []))
    : [];

export function snapchatReadNote(
  plan: CompiledRequest,
  data: unknown,
  input: JsonObject,
  compile: (call: JsonObject) => CompiledRequest,
): JsonObject | undefined {
  if (plan.gateway !== 'snapchat_native_action' || plan.method !== 'GET' || asked(plan)) return undefined;
  const squads = /^\/v1\/(adsquads\/[^/]+|adaccounts\/[^/]+\/adsquads|campaigns\/[^/]+\/adsquads)$/.test(plan.path),
    ads = /^\/v1\/(ads\/[^/]+|adaccounts\/[^/]+\/ads|adsquads\/[^/]+\/ads)$/.test(plan.path);
  if (!squads && !ads) return undefined;
  // Only for rows that lack the field: an ad squad whose row holds placement_v2 needs no note.
  const rows = squads ? records(data, 'adsquads', 'adsquad') : records(data, 'ads', 'ad');
  if (!rows.length || (squads && rows.every(r => r.placement_v2 !== undefined))) return undefined;
  const squad = squads
    ? idOf(rows.find(r => r.placement_v2 === undefined)?.id)
    : idOf(rows.map(r => r.ad_squad_id).find(idOf));
  if (!squad) return undefined;
  const call: JsonObject = {
    action: 'snapchat_adsquad_get',
    account_id: plan.accountId,
    ...(typeof input.connection_id === 'string' ? {connection_id: input.connection_id} : {}),
    ad_squad_id: squad,
    params: {return_placement_v2: true},
  };
  let ok = false;
  try {
    const next = compile(call);
    ok = next.method === 'GET' && String(next.query?.return_placement_v2).toLowerCase() === 'true';
  } catch {}
  return {
    read_note: {
      text: squads
        ? 'This read did not ask for placement_v2, so the ad squad rows leave it out and the legacy placement reads as unsupported: read an ad squad with return_placement_v2=true to see its placement.'
        : 'An ad’s placement is its ad squad’s, and a read that does not ask for placement_v2 leaves it out: read the ad squad with return_placement_v2=true to see it.',
      next_call: ok
        ? {
            tool: plan.gateway,
            arguments: call,
            effects: {provider_requests: 1, saves: [], advertising_writes: 0},
            meaning:
              'Reads the ad squad with its placement_v2 (the same call, with the ID of another ad squad, reads another).',
          }
        : null,
    },
  };
}
