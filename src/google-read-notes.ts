import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The read note of Google Ads query reads (r25-restate-first, theme D). A Performance Max campaign has no ads in its ad groups: its assets live in
 * asset groups (`asset_group`, `asset_group_asset`; src/google-asset-group-edit.ts, src/google-asset-links.ts), so a GAQL read of `ad_group_ad` or
 * `ad_group` for such a campaign comes back empty or without what the caller wanted, and nothing in it says where to look. When the query reads one of
 * those resources and either names PERFORMANCE_MAX or returns a row of a Performance Max campaign, the answer carries one sentence of AMCP's and a
 * read of `asset_group` built from the same call. The note adds no request to this read; its call is an ordinary read that passes the same scope checks.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const fromAdGroup = /\bFROM\s+(ad_group_ad|ad_group)\b/i;
const named = /PERFORMANCE_MAX/i;
/** The rows of a search answer, whether a page (`{results}`) or a stream (a list of pages). */
const rowsOf = (data: unknown): JsonObject[] =>
  (Array.isArray(data) ? data : [data])
    .flatMap(page => (obj(page) && Array.isArray(page.results) ? page.results : []))
    .filter(obj);
const channelOf = (row: JsonObject): unknown =>
  obj(row.campaign) ? (row.campaign.advertisingChannelType ?? row.campaign.advertising_channel_type) : undefined;
const campaignIdOf = (row: JsonObject): string | undefined => {
  const id = obj(row.campaign) ? row.campaign.id : undefined;
  return (typeof id === 'string' || typeof id === 'number') && /^[1-9][0-9]{0,19}$/.test(String(id))
    ? String(id)
    : undefined;
};
/** Where the call keeps the query: the first of its argument bags that holds one, so the next call replaces it where the caller wrote it. */
const bagOf = (input: JsonObject): JsonObject | undefined =>
  ['params', 'payload', 'body', 'query']
    .map(k => input[k])
    .find((b): b is JsonObject => obj(b) && typeof b.query === 'string');

export function googleReadNote(
  plan: CompiledRequest,
  data: unknown,
  input: JsonObject,
  compile: (call: JsonObject) => CompiledRequest,
): JsonObject | undefined {
  const query = obj(plan.body) ? plan.body.query : undefined;
  if (
    plan.gateway !== 'google_ads_native_action' ||
    plan.method !== 'POST' ||
    !/googleAds:search(Stream)?$/.test(plan.path) ||
    typeof query !== 'string' ||
    !fromAdGroup.test(query)
  )
    return undefined;
  const pmax = rowsOf(data).filter(r => channelOf(r) === 'PERFORMANCE_MAX');
  if (!pmax.length && !named.test(query)) return undefined;
  const ids = [...new Set(pmax.map(campaignIdOf).filter((id): id is string => !!id))].slice(0, 20),
    next =
      'SELECT asset_group.resource_name, asset_group.id, asset_group.name, asset_group.status, campaign.id, campaign.name FROM asset_group WHERE ' +
      (ids.length
        ? 'campaign.id IN (' + ids.join(', ') + ')'
        : "campaign.advertising_channel_type = 'PERFORMANCE_MAX'") +
      ' LIMIT 100',
    bag = bagOf(input);
  let ok = false,
    call: JsonObject | undefined;
  if (bag) {
    const key = ['params', 'payload', 'body', 'query'].find(k => input[k] === bag)!;
    call = {...input, [key]: {...bag, query: next}};
    try {
      const compiled = compile(call);
      ok = compiled.method === 'POST' && obj(compiled.body) && compiled.body.query === next;
    } catch {}
  }
  return {
    read_note: {
      text: 'A Performance Max campaign has no ads in its ad groups: its assets are held by its asset groups. Read them with a query on asset_group.',
      next_call:
        ok && call
          ? {
              tool: plan.gateway,
              arguments: call,
              effects: {provider_requests: 1, saves: [], advertising_writes: 0},
              meaning:
                'Lists the asset groups of ' +
                (ids.length
                  ? 'the Performance Max campaigns this read returned.'
                  : 'the Performance Max campaigns of the account.'),
            }
          : null,
    },
  };
}
