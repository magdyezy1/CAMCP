import type {CompiledRequest} from './types.js';
import type {NameHolder, NameLookup, StateReadBuilder} from './provider-adapter.js';
import {normalizeAccount} from './account-id.js';
import {object} from './write-common.js';

/**
 * TikTok's campaign names (r25-name-uniqueness, live finding 2026-12-04: a create was refused with code 40002, "Campaign name already
 * exists", after its review had passed).
 *
 * The documentation, read 2026-12-04 as JSON through the gateway's doc endpoint (content_slug in parentheses):
 * - "Create a Manual Campaign" (create-a-campaign) and "Create an Upgraded Smart+ Campaign" (create-an-upgraded-smart-campaign): `request_id` is
 *   "Request ID with which you can create campaigns with duplicate names", so without a different request_id a duplicate campaign name is
 *   refused. AMCP mints no request_id of its own on a classic create (tests/tiktok-request-id.test.mjs), so that create is refused (the live case);
 *   a create that carries one (every Smart+ create sends the caller's, a classic one may) is a warning (`tiktokKeyedCreateRefuses`).
 * - "Get campaigns" (get-campaigns): `campaign_name` filter is "Filter by campaign name. Fuzzy match is supported.", and deleted data are "by
 *   default not queried". So the read below lists the fuzzy matches of a name that are not deleted and compares the exact name here.
 * - Not applicable: ad group and ad creates (create-an-ad-group and create-ads carry no sentence on unique names; the Smart+ ad group page carries
 *   a request_id "with which you can create ad groups with duplicate names", required, which AMCP always sends), so neither is checked.
 * - A campaign rename (classic and Smart+ update; update-a-campaign says nothing on duplicate or unique names) is read the same way but is advisory:
 *   a warning, never a refusal (`tiktokRenameRefuses`).
 *
 * A name is compared exactly as sent: a match that differs only by whitespace is listed as a warning, never refused (TikTok documents no trimming). TikTok's own
 * comparison is not documented, so a name that differs only in case is left to TikTok. The standard campaign list returns Upgraded Smart+
 * campaigns too (the lead's read of 2026-11-21, kept in src/tiktok-write-reconciliation.ts), so one read covers both create routes. The fuzzy
 * list is followed page by page; a list cut at the service's batch cap, or one that does not say how many pages it has, is not whole.
 */
const creates = new Set(['/v1.3/campaign/create/', '/v1.3/smart_plus/campaign/create/']),
  renames = new Set(['/v1.3/campaign/update/', '/v1.3/smart_plus/campaign/update/']);
/**
 * THE one switch (lead, 2026-12-04): a campaign rename whose new name another campaign holds is a WARNING in the review, not a refusal, because
 * the create pages make names unique but "Update a campaign" (update-a-campaign, read 2026-12-04) says nothing on duplicate or unique names.
 * Set true to refuse it as a create is, once a live check on a campaign made for it shows TikTok refusing the duplicate.
 */
export const tiktokRenameRefuses = false;
/**
 * THE other switch (review S1-1, lead 2026-12-04): a create that carries a `request_id` is a WARNING, never a refusal. The pages' own line is that
 * request_id is the "Request ID with which you can create campaigns with duplicate names" (create-a-campaign, create-an-upgraded-smart-campaign,
 * read 2026-12-04), and AMCP sends one on every Smart+ create (src/tiktok-smart-plus-campaigns.ts). The live 40002 of 2026-12-04 was a classic create
 * with no key, which stays refused. Set true once a live check shows TikTok refusing a duplicate that carries a key.
 */
export const tiktokKeyedCreateRefuses = false;
export function tiktokNameLookup(plan: CompiledRequest, read: StateReadBuilder): NameLookup | undefined {
  const rename = renames.has(plan.path);
  if (!(creates.has(plan.path) && plan.method === 'POST') && !(rename && plan.method === 'POST')) return undefined;
  if (!plan.accountId) return undefined;
  const given = object(plan.body).campaign_name,
    self = rename ? String(object(plan.body).campaign_id ?? '') : undefined,
    keyed = !rename && typeof object(plan.body).request_id === 'string' && object(plan.body).request_id !== '',
    name = typeof given === 'string' ? given.trim() : '';
  if (!name || name.length > 512 || (rename && !/^\d+$/.test(self!))) return undefined;
  const list = read('/v1.3/campaign/get/', {
    advertiser_id: normalizeAccount(plan.gateway, plan.accountId),
    fields: ['campaign_id', 'campaign_name', 'operation_status'],
    filtering: {campaign_name: name},
    page_size: 100,
  });
  // The scope guard knows a TikTok read by the action it names (as the review's own state reads do).
  list.action = 'tiktok_campaign_get';
  const dataOf = (response: {data?: unknown} | undefined) => object(object(response?.data).data);
  return {
    ...((rename && !tiktokRenameRefuses) || (keyed && !tiktokKeyedCreateRefuses) ? {advisory: true} : {}),
    reads: [list],
    more(responses) {
      const last = dataOf(responses.at(-1)),
        counts = object(last.page_info);
      return Array.isArray(last.list) &&
        typeof counts.total_page === 'number' &&
        counts.page === responses.length &&
        responses.length < counts.total_page
        ? [{...list, query: {...list.query, page: responses.length + 1}}]
        : [];
    },
    held(responses) {
      const answers = responses.map(dataOf),
        holders: NameHolder[] = [];
      for (const row of answers.flatMap(a => (Array.isArray(a.list) ? a.list : []))) {
        const r = object(row);
        if (typeof r.campaign_name !== 'string' || r.campaign_name.trim() !== name) continue;
        // A deleted campaign is not queried by default; a row that says so anyway holds nothing.
        if (r.operation_status === 'DELETE' || String(r.campaign_id) === self) continue;
        holders.push({
          kind: 'campaign',
          name,
          id: String(r.campaign_id),
          status: typeof r.operation_status === 'string' ? r.operation_status : null,
          // TikTok documents no trimming: a match that differs from the name as sent by its whitespace only is shown as a warning (review S4-1).
          ...(r.campaign_name !== given ? {warn: true} : {}),
        });
      }
      const pages = object(answers.at(-1)?.page_info);
      return {
        holders,
        whole:
          answers.length > 0 &&
          answers.every((a, i) => Array.isArray(a.list) && object(a.page_info).page === i + 1) &&
          typeof pages.total_page === 'number' &&
          answers.length === Math.max(1, pages.total_page),
      };
    },
  };
}
