import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The read note of TikTok's classic ad and ad group reads (r25-restate-first, theme D; owner 2026-12-02: the owner tried to attach a pixel to
 * Smart+ ads, and nothing in the classic read said that their real settings are read elsewhere). A row that says it belongs to an Upgraded Smart+
 * campaign (`campaign_automation_type` UPGRADED_SMART_PLUS, as src/tiktok-manual-ad-identities.ts reads it for the write route) is steered to the
 * Smart+ read of the same objects. The note is AMCP's own sentence and a call built from the IDs the read returned: it adds no request to this
 * read, and its call is an ordinary read that passes the same scope checks. A row without the field is no row of Smart+ (as for the write route,
 * the note never guesses), so a read of classic ads has no note.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** The most IDs a call names: TikTok's `filtering` lists hold at most 100. */
const maxIds = 100;
const idOf = (v: unknown): string | undefined =>
  (typeof v === 'string' || typeof v === 'number') && /^[1-9][0-9]{0,31}$/.test(String(v)) ? String(v) : undefined;
const distinct = (values: unknown[]): string[] => [...new Set(values.map(idOf).filter((v): v is string => !!v))];

const kinds: Readonly<Record<string, {rowId: string; use: string; subject: string}>> = Object.freeze({
  '/v1.3/adgroup/get/': {rowId: 'adgroup_id', use: 'tiktok_smart_plus_adgroup_get', subject: 'ad groups'},
  '/v1.3/ad/get/': {rowId: 'adgroup_id', use: 'tiktok_smart_plus_ad_get', subject: 'ads'},
});

/**
 * `{read_note: {text, next_call}}` for the rows of an Upgraded Smart+ campaign in a classic ad or ad group read, or undefined. The ads call lists the
 * Smart+ ads of the ad groups the rows name: the Smart+ ad's own ID (`smart_plus_ad_id`) is not the classic `ad_id`, and the mapping between them is
 * not known, so the ad group, which both reads return, is the key.
 */
export function tiktokReadNote(
  plan: CompiledRequest,
  data: unknown,
  input: JsonObject,
  compile: (call: JsonObject) => CompiledRequest,
): JsonObject | undefined {
  const kind = plan.gateway === 'tiktok_native_action' && plan.method === 'GET' ? kinds[plan.path] : undefined;
  if (!kind || !obj(data) || !obj(data.data) || !Array.isArray(data.data.list)) return undefined;
  const rows = data.data.list.filter((r: unknown) => obj(r) && r.campaign_automation_type === 'UPGRADED_SMART_PLUS'),
    ids = distinct(rows.map((r: JsonObject) => r[kind.rowId])).slice(0, maxIds);
  if (!ids.length) return undefined;
  const call: JsonObject = {
    action: kind.use,
    account_id: plan.accountId,
    ...(typeof input.connection_id === 'string' ? {connection_id: input.connection_id} : {}),
    filtering: {adgroup_ids: ids},
  };
  // Offered only when it compiles: a call that would be refused is no help (as the continuation of a read is, MCP-04).
  let ok = false;
  try {
    ok = compile(call).method === 'GET';
  } catch {}
  return {
    read_note: {
      text:
        'These ' +
        kind.subject +
        ' belong to an Upgraded Smart+ campaign, and the classic read is not where their Smart+ settings live: their configuration, tracking and Smart+ status are read with ' +
        kind.use +
        '.',
      next_call: ok
        ? {
            tool: plan.gateway,
            arguments: call,
            effects: {provider_requests: 1, saves: [], advertising_writes: 0},
            meaning:
              'Reads the Smart+ ' +
              kind.subject +
              ' of the ad group' +
              (ids.length === 1 ? '' : 's') +
              ' these rows name, with their Smart+ settings.',
          }
        : null,
    },
  };
}
