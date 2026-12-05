import type {ReviewedFamily} from './reviewed-family.js';
import {defineFamily, fail, stateReadOf} from './family-kit.js';
import type {CompiledRequest, JsonObject} from './types.js';
import type {TransportResult} from './transport.js';
import {violationSet} from './violation-set.js';

/**
 * Search Ads negative keywords of manual campaigns and ad groups, per TikTok API for Business v1.3 "Create negative
 * keywords", "Update a negative keyword", "Delete negative keywords", "Get negative keywords" and "Create Search Ads"
 * (checked 2026-09-26). An ad group needs Automatic Search Placement (search_result_enabled), and a campaign needs it on
 * at least one of its ad groups. Add and delete responses carry no keyword IDs, so the review reads the complete keyword
 * list of every edited campaign or ad group before and after. Adding exclusions only narrows delivery; removing,
 * replacing or renaming a keyword can widen it.
 *
 * R2.5 M4 (package r25-m4-search, Q6): a manual Search Ads campaign is the other kind that takes them. "Create Manual Search
 * Ads Campaigns" (https://business-api.tiktok.com/portal/docs/create-search-ads-campaigns/v1.3, read 2026-11-20) allows up to
 * 10,000 negative keywords for its ad group, and says its ad groups ignore search_result_enabled and hold it false ("not
 * compatible with the Automatic Search Placement"), so the Automatic Search Placement rule above refused every one of them.
 * The campaign's own row tells them apart: `is_search_campaign` (which cannot be updated once set), on a campaign whose row reads
 * campaign_automation_type MANUAL. A campaign that reads both is accepted, and so is an ad group whose campaign reads both; the
 * campaign of an ad group is read (one request for all of them) only for the ad groups whose row does not say Automatic Search
 * Placement. A Search campaign of Smart+ (campaign_automation_type SMART_PLUS or UPGRADED_SMART_PLUS) also reads is_search_campaign,
 * but the same page family says its negative keywords are account level ("Account-level negative keywords will be applied"), an
 * object type this family does not have and no page read here names; it stays refused, until that is read (stage 2 of the Search
 * package), and so does a Search campaign row that names no type or one no page lists. The bound of 10,000 per object
 * (`maxPerObject` below) was in this family already and applies to both kinds.
 *
 * R2.5 field3, package r25-field3-livefix, item 1 (the live check LV-31 of 2026-11-21): a delete that sent `keyword_ids` alone was answered
 * code 0 with `deleted_keyword_ids: []` for a PRECISE_WORD keyword, the keyword stayed, and the receipt said it had succeeded. "Delete negative
 * keywords" (https://business-api.tiktok.com/portal/docs/delete-negative-keywords/v1.3, read 2026-11-21) documents `keyword_info_to_delete`,
 * [{keyword_id, match_type}], "to ensure more accurate deletion of negative keyword and match type pairs", and `data.deleted_keyword_ids`, "the IDs
 * of successfully deleted negative keywords". So the review completes the request from its own read of the list: every ID it deletes is sent
 * with the match type that read shows (`completeKeywordInfo`, at prepare, before the request is fingerprinted); a caller may give the pairs
 * itself, and they must match that read. The outcome is the answer's: a delete whose `deleted_keyword_ids` does not hold every requested ID did
 * not delete them, however `code` reads, so it is a failed outcome that names the IDs still on the list, never `succeeded`.
 */
export const tiktokNegativeKeywordPaths = {
  add: '/v1.3/search_ad/negative_keyword/add/',
  update: '/v1.3/search_ad/negative_keyword/update/',
  delete: '/v1.3/search_ad/negative_keyword/delete/',
};
export const tiktokNegativeKeywordGetPath = '/v1.3/search_ad/negative_keyword/get/';
const matchTypes = ['PRECISE_WORD', 'PHRASE_WORD', 'BROAD_WORD'],
  objectTypes = ['CAMPAIGN', 'ADGROUP'];
const maxObjects = 10,
  maxKeywords = 1000,
  maxPerObject = 10000,
  pageSize = 50,
  maxPages = 200,
  numeric = /^[1-9]\d*$/,
  forbidden = /[!@%^()={};~`<>?\\|]/;
type Kind = 'add' | 'update' | 'delete';
type Edit = {
  kind: Kind;
  objectType: string;
  objects: string[];
  replace: boolean;
  add: {name: string; match: string}[];
  remove: string[];
  /** A delete's `keyword_info_to_delete`, when the request carries it: one pair for each of `remove`. */
  removePairs?: KeywordPair[];
  update?: {from: string; name: string; match: string};
};
/** One entry of a delete's `keyword_info_to_delete`: a keyword ID and the match type TikTok pairs it with. */
export type KeywordPair = {keyword_id: string; match_type: string};
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
function invalid(message: string, details: JsonObject = {}): never {
  return fail('INVALID_TIKTOK_NEGATIVE_KEYWORD', message, details);
}
const term = (name: unknown) => String(name).trim().toLowerCase();
const key = (name: unknown, match: unknown) => term(name) + ' [' + String(match ?? 'BROAD_WORD') + ']';
export function tiktokNegativeKeywordKind(p: CompiledRequest): Kind | undefined {
  if (p.gateway !== 'tiktok_native_action' || p.method !== 'POST') return;
  return Object.entries(tiktokNegativeKeywordPaths).find(([, path]) => path === p.path)?.[0] as Kind | undefined;
}
/**
 * One keyword: the shape is a guard (nothing below reads a value that is no record of name and match_type); then the name and the match
 * type answer at once, each entry naming its path (r25-violations-waves-3b, row 245).
 */
function keyword(
  value: unknown,
  at: string,
  requireMatch: boolean,
  set: ReturnType<typeof violationSet>,
): {name: string; match: string} | undefined {
  // The rules go into the caller's set, so each entry names its path and a lone refusal answers as the old throw did.
  if (
    !set.rule(at, () => {
      if (!obj(value) || Object.keys(value).some(k => k !== 'name' && k !== 'match_type'))
        invalid(at + ' takes name and match_type only.');
    })
  )
    return undefined;
  const name = (value as JsonObject).name,
    match = (value as JsonObject).match_type;
  const nameHeld = set.rule(at + '.name', () => {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name !== name.trim() ||
      [...name].length > 80 ||
      forbidden.test(name)
    )
      invalid(
        at +
          '.name must be 1–80 characters without surrounding spaces or the characters ! @ % ^ ( ) = { } ; ~ ` < > ? \\ |.',
      );
  });
  const matchHeld = set.rule(at + '.match_type', () => {
    if (match === undefined && requireMatch)
      invalid(at + '.match_type is required in an update; TikTok otherwise sets BROAD_WORD.');
    if (match !== undefined && !matchTypes.includes(match))
      invalid(at + '.match_type must be PRECISE_WORD, PHRASE_WORD or BROAD_WORD.');
  });
  return nameHeld && matchHeld ? {name: name as string, match: String(match ?? 'BROAD_WORD')} : undefined;
}
/**
 * A delete's `keyword_info_to_delete` as the caller gave it (r25-field3-livefix, item 1), or undefined when it gave none: a list of
 * {keyword_id, match_type} that names exactly the keywords of `keyword_ids`, each once, with a match type TikTok lists. Whether the match types
 * are the ones the list holds is the review's to check against its read (`checkKeywordPairs`). Shared with the account level, which owns the
 * same routes (src/tiktok-account-negative-keywords.ts).
 */
export function tiktokKeywordPairs(value: unknown, ids: readonly string[]): KeywordPair[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > maxKeywords)
    invalid(
      'keyword_info_to_delete must list 1 to ' + maxKeywords + ' keywords, each with its keyword_id and match_type.',
    );
  // r25-violations-waves-3b (row 245): each entry answers its own rules at once; the rule on the whole list reads every entry, so it waits for them.
  const set = violationSet('INVALID_TIKTOK_NEGATIVE_KEYWORD', [], true),
    pairs: KeywordPair[] = [];
  let held = true;
  value.forEach((entry: unknown, i: number) => {
    const at = 'keyword_info_to_delete[' + i + ']';
    const shaped = set.rule(at, () => {
      if (!obj(entry) || Object.keys(entry).some(k => k !== 'keyword_id' && k !== 'match_type'))
        invalid(at + ' takes keyword_id and match_type only.');
    });
    const e = shaped ? (entry as JsonObject) : {};
    // An entry that is no record has no ID and no match type to judge.
    const idHeld =
      shaped &&
      set.rule(at + '.keyword_id', () => {
        if (typeof e.keyword_id !== 'string' || !e.keyword_id) invalid(at + '.keyword_id must be a keyword ID.');
      });
    const typeHeld =
      shaped &&
      set.rule(at + '.match_type', () => {
        if (!matchTypes.includes(e.match_type))
          invalid(at + '.match_type must be PRECISE_WORD, PHRASE_WORD or BROAD_WORD.');
      });
    if (idHeld && typeHeld) pairs.push({keyword_id: e.keyword_id as string, match_type: e.match_type as string});
    else held = false;
  });
  if (held)
    set.rule('keyword_info_to_delete', () => {
      if (
        new Set(pairs.map(p => p.keyword_id)).size !== pairs.length ||
        pairs.length !== ids.length ||
        pairs.some(p => !ids.includes(p.keyword_id))
      )
        invalid('keyword_info_to_delete must name exactly the keywords of keyword_ids, each once.');
    });
  set.done();
  return pairs;
}
/** Refuses a caller's pair whose match type is not the one the list that was read holds for that keyword. */
export function checkKeywordPairs(
  pairs: readonly KeywordPair[] | undefined,
  before: JsonObject[],
  label: string,
): void {
  for (const pair of pairs ?? []) {
    const held = before.find(b => b.keyword_id === pair.keyword_id)?.match_type;
    if (held !== undefined && held !== pair.match_type)
      invalid(
        label +
          ' has keyword ' +
          pair.keyword_id +
          ' as ' +
          held +
          ', not ' +
          pair.match_type +
          ' as keyword_info_to_delete says.',
      );
  }
}
/**
 * The pairs a delete is sent with: each ID it removes, in the order of `keyword_ids`, with the match type the list that was read holds for it.
 * An ID the list does not hold is the review's refusal (STATE_NOT_FOUND) and has no pair here.
 */
export function readKeywordPairs(ids: readonly string[], before: JsonObject[]): KeywordPair[] {
  return ids.flatMap(id => {
    const held = before.find(b => b.keyword_id === id)?.match_type;
    return typeof held === 'string' ? [{keyword_id: id, match_type: held}] : [];
  });
}
export function tiktokNegativeKeywordEdit(p: CompiledRequest): Edit {
  const kind = tiktokNegativeKeywordKind(p)!,
    b = obj(p.body) ? p.body : {};
  const allowed = {
    add: ['object_ids', 'replace', 'keywords'],
    update: ['object_id', 'old_keyword_id', 'keyword'],
    delete: ['object_id', 'keyword_ids', 'keyword_info_to_delete'],
  }[kind];
  if (!obj(p.body) || Object.keys(b).some(k => !['advertiser_id', 'object_type', ...allowed].includes(k)))
    invalid('This request takes advertiser_id, object_type and ' + allowed.join(', ') + '.');
  if (String(b.advertiser_id) !== p.accountId)
    fail('ACCOUNT_SCOPE_MISMATCH', 'advertiser_id must be the selected advertiser.');
  // r25-violations-waves-3b (row 241): the account scope above stays first and alone; the rules below answer at once, each reading only what held.
  const set = violationSet('INVALID_TIKTOK_NEGATIVE_KEYWORD', [], true);
  set.rule('object_type', () => {
    if (!objectTypes.includes(b.object_type)) invalid('object_type must be CAMPAIGN or ADGROUP.');
  });
  if (kind === 'add') {
    set.rule('object_ids', () => {
      if (
        !Array.isArray(b.object_ids) ||
        !b.object_ids.length ||
        b.object_ids.length > maxObjects ||
        b.object_ids.some((id: unknown) => typeof id !== 'string' || !numeric.test(id)) ||
        new Set(b.object_ids).size !== b.object_ids.length
      )
        invalid(
          'object_ids must name 1 to ' +
            maxObjects +
            ' distinct campaign or ad group IDs as decimal strings; the review reads each complete keyword list.',
        );
    });
    set.rule('replace', () => {
      if (b.replace !== undefined && typeof b.replace !== 'boolean') invalid('replace must be a boolean.');
    });
    // The size is a guard: a list that is too long is not walked.
    const listed = set.rule('keywords', () => {
      if (!Array.isArray(b.keywords) || !b.keywords.length || b.keywords.length > maxKeywords)
        invalid('keywords must hold 1 to ' + maxKeywords + ' negative keywords.');
    });
    const add: {name: string; match: string}[] = [];
    let named = listed;
    if (listed)
      (b.keywords as unknown[]).forEach((k, i) => {
        const at = 'keywords[' + i + ']';
        const held = keyword(k, at, false, set);
        if (held) add.push(held);
        else named = false;
      });
    // The duplicate rule reads every name: it waits for all of them.
    if (named)
      set.rule('keywords', () => {
        if (new Set(add.map(k => term(k.name))).size !== add.length)
          invalid('A keyword name appears twice; TikTok keeps one match type per name.');
      });
    set.done();
    return {kind, objectType: b.object_type, objects: b.object_ids, replace: b.replace === true, add, remove: []};
  }
  set.rule('object_id', () => {
    if (typeof b.object_id !== 'string' || !numeric.test(b.object_id))
      invalid('object_id must be a campaign or ad group ID as a decimal string.');
  });
  if (kind === 'update') {
    set.rule('old_keyword_id', () => {
      if (typeof b.old_keyword_id !== 'string' || !b.old_keyword_id)
        invalid('old_keyword_id must name the keyword to update.');
    });
    const held = keyword(b.keyword, 'keyword', true, set);
    // A refused keyword left a violation in the set, so done() answers; the guard also narrows for the types.
    if (!held) return set.done() as never;
    set.done();
    return {
      kind,
      objectType: b.object_type,
      objects: [b.object_id],
      replace: false,
      add: [],
      remove: [],
      update: {from: b.old_keyword_id, ...held},
    };
  }
  const idsHeld = set.rule('keyword_ids', () => {
    if (
      !Array.isArray(b.keyword_ids) ||
      !b.keyword_ids.length ||
      b.keyword_ids.length > maxKeywords ||
      b.keyword_ids.some((id: unknown) => typeof id !== 'string' || !id) ||
      new Set(b.keyword_ids).size !== b.keyword_ids.length
    )
      invalid('keyword_ids must list 1 to ' + maxKeywords + ' distinct keyword IDs.');
  });
  // The pairs are checked against the IDs: they wait for the IDs.
  const pairs: (KeywordPair[] | undefined)[] = [];
  if (idsHeld)
    set.rule(
      'keyword_info_to_delete',
      () => void pairs.push(tiktokKeywordPairs(b.keyword_info_to_delete, b.keyword_ids)),
    );
  set.done();
  return {
    kind,
    objectType: b.object_type,
    objects: [b.object_id],
    replace: false,
    add: [],
    remove: b.keyword_ids,
    removePairs: pairs[0],
  };
}
export function assertTiktokNegativeKeywords(p: CompiledRequest): void {
  if (!tiktokNegativeKeywordKind(p)) return;
  if (Object.keys(p.query).length) invalid('Negative keyword reviews take no query parameters.');
  tiktokNegativeKeywordEdit(p);
}
function read(
  p: CompiledRequest,
  path: string,
  query: JsonObject,
  action: string,
  marker: NonNullable<CompiledRequest['tiktokNegativeKeywordState']>,
): CompiledRequest {
  return stateReadOf(p, action, path, {advertiser_id: p.accountId, ...query}, {tiktokNegativeKeywordState: marker});
}
/** The campaigns (with their ad groups) or ad groups, then each complete keyword list. */
export function tiktokNegativeKeywordReads(p: CompiledRequest): CompiledRequest[] {
  const e = tiktokNegativeKeywordEdit(p),
    ids = [...e.objects].sort();
  const holders =
    e.objectType === 'ADGROUP'
      ? [
          read(p, '/v1.3/adgroup/get/', {filtering: {adgroup_ids: ids}, page_size: 100}, 'tiktok_adgroup_get', {
            kind: 'adgroups',
            ids,
          }),
        ]
      : [
          read(p, '/v1.3/campaign/get/', {filtering: {campaign_ids: ids}, page_size: 100}, 'tiktok_campaign_get', {
            kind: 'campaigns',
            ids,
          }),
          read(p, '/v1.3/adgroup/get/', {filtering: {campaign_ids: ids}, page_size: 100}, 'tiktok_adgroup_get', {
            kind: 'campaign_adgroups',
            ids,
          }),
        ];
  return [
    ...holders,
    ...ids.map(id =>
      read(
        p,
        tiktokNegativeKeywordGetPath,
        {object_type: e.objectType, object_id: id, page: 1, page_size: pageSize},
        'tiktok_search_ad_negative_keyword_get',
        {kind: 'keywords', ids: [id], objectType: e.objectType},
      ),
    ),
  ];
}
export function isTiktokNegativeKeywordRead(p: CompiledRequest): boolean {
  return p.gateway === 'tiktok_native_action' && !!p.tiktokNegativeKeywordState;
}
function rows(d: JsonObject): JsonObject[] {
  return obj(d.data) && Array.isArray(d.data.list) ? d.data.list : [];
}
export function validateTiktokNegativeKeywordState(read: CompiledRequest, result: TransportResult): void {
  const m = read.tiktokNegativeKeywordState!,
    d = obj(result.data) ? result.data : {};
  if (result.status !== 200 || d.code !== 0 || !obj(d.data))
    fail('STATE_READ_FAILED', 'TikTok must confirm the negative keyword state read.');
  if (m.kind === 'keywords') {
    const list = d.data.keywords ?? [];
    if (!Array.isArray(list) || Number(d.data.page_info?.total_page ?? 1) > 1)
      fail('INCOMPLETE_STATE', 'The negative keyword list was read incompletely.');
    const seen = new Set<string>();
    for (const k of list) {
      if (
        !obj(k) ||
        typeof k.keyword_id !== 'string' ||
        !k.keyword_id ||
        typeof k.name !== 'string' ||
        !matchTypes.includes(k.match_type) ||
        seen.has(k.keyword_id)
      )
        fail('STATE_TARGET_MISMATCH', 'Negative keywords must have unique IDs, names and match types.');
      seen.add(k.keyword_id);
    }
    return;
  }
  const list = rows(d);
  if (!Array.isArray(d.data.list) || Number(d.data.page_info?.total_page ?? 1) > 1)
    fail(
      'INCOMPLETE_STATE',
      m.kind === 'campaign_adgroups'
        ? 'The campaigns have more than 100 ad groups; review fewer campaigns or name ad groups.'
        : 'The campaign or ad group list was read incompletely.',
    );
  const field = m.kind === 'campaigns' ? 'campaign_id' : m.kind === 'adgroups' ? 'adgroup_id' : 'campaign_id';
  if (
    list.some(
      r => !obj(r) || String(r.advertiser_id ?? read.accountId) !== read.accountId || !m.ids.includes(String(r[field])),
    )
  )
    fail('STATE_TARGET_MISMATCH', 'TikTok returned a campaign or ad group outside the review.');
  if (
    m.kind !== 'campaign_adgroups' &&
    (new Set(list.map(r => String(r[field]))).size !== m.ids.length || list.length !== m.ids.length)
  )
    fail(
      'STATE_NOT_FOUND',
      'Every ' +
        (m.kind === 'campaigns' ? 'campaign' : 'ad group') +
        ' of the review must exist in the selected advertiser.',
      {ids: m.ids},
    );
}
/** Complete bounded pagination of one keyword list; pages are requested by number, never by provider links. */
export async function readTiktokNegativeKeywords(
  p: CompiledRequest,
  request: (read: CompiledRequest) => Promise<TransportResult>,
): Promise<TransportResult> {
  if (p.tiktokNegativeKeywordState?.kind !== 'keywords') return request(p);
  const all: JsonObject[] = [];
  let last: TransportResult | undefined,
    total = 1;
  for (let page = 1; page <= total; page++) {
    const response = await request({...p, query: {...p.query, page}}),
      d = obj(response.data) ? response.data : {};
    if (
      response.status !== 200 ||
      d.code !== 0 ||
      !obj(d.data) ||
      (d.data.keywords !== undefined && !Array.isArray(d.data.keywords)) ||
      Number(d.data.page_info?.page ?? page) !== page
    )
      fail('STATE_READ_FAILED', 'TikTok must return the requested page of negative keywords.');
    const pages = Number(d.data.page_info?.total_page ?? 1);
    if (!Number.isInteger(pages) || pages < 0) fail('STATE_READ_FAILED', 'TikTok returned an invalid page count.');
    if (page === 1) total = Math.max(pages, 1);
    else if (pages !== total) fail('STATE_CHANGED', 'The keyword list changed while it was read.');
    // The first page names the page count; an oversized list is refused before reading the rest.
    if (total > maxPages)
      fail(
        'STATE_TOO_LARGE',
        'The keyword list has more than ' + maxPages * pageSize + ' entries; no mutation was submitted.',
      );
    all.push(...(d.data.keywords ?? []));
    last = response;
  }
  const keywords = all.sort((a, b) =>
    String(a.keyword_id) < String(b.keyword_id) ? -1 : String(a.keyword_id) > String(b.keyword_id) ? 1 : 0,
  );
  const result = {
    ...last!,
    data: {
      code: 0,
      message: 'OK',
      data: {keywords, page_info: {page: 1, page_size: pageSize, total_number: keywords.length, total_page: 1}},
    },
  };
  validateTiktokNegativeKeywordState(p, result);
  return result;
}
const keywordsOf = (v: unknown): JsonObject[] =>
  obj(v) && obj(v.data) && Array.isArray(v.data.keywords) ? v.data.keywords : [];
const listOf = (v: unknown): JsonObject[] => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []);
/**
 * A campaign row that is a manual Search Ads campaign: is_search_campaign, and a campaign_automation_type that reads MANUAL (R2.5 M4, Q6;
 * the lead's review S3-1). "Get campaigns" returns the type in each row with no condition (r25-m4-DOCS-EVIDENCE section 7: MANUAL,
 * SMART_PLUS or UPGRADED_SMART_PLUS), so a row without it was not read as manual, and a Search campaign whose negative keywords are
 * account level must not be reviewed as one whose are not. This is the other side of the rule of package r25-m4-classic, whose 2027 cut-off
 * (src/tiktok-manual-cutoff.ts, `manualRow`) counts a row with no type as manual: there that reading REFUSES a create, here it would
 * ACCEPT an edit, and each takes the restrictive side when TikTok does not say. Live check M4 LV-24 records whether a manual row carries
 * MANUAL; if it does not, this is relaxed with that evidence.
 */
const manualSearch = (c: JsonObject | undefined): boolean =>
  !!c && c.is_search_campaign === true && c.campaign_automation_type === 'MANUAL';
/** A campaign row that is a Search campaign of a legacy Smart+ or an Upgraded Smart+ campaign (the two values TikTok lists): its negative keywords are account level. */
const smartSearch = (c: JsonObject | undefined): boolean =>
  !!c &&
  c.is_search_campaign === true &&
  (c.campaign_automation_type === 'SMART_PLUS' || c.campaign_automation_type === 'UPGRADED_SMART_PLUS');
/**
 * What a refusal of the gate names (the lead's review S3-2): the object, an ad group's campaign (both numeric IDs) and the automation type
 * of the campaign row, the last only when TikTok returned a plain enum (capital letters and underscores). Nothing TikTok returned is
 * written into the sentence of the refusal, which stays a fixed sentence: it all travels here.
 */
function gateDetails(objectType: string, id: unknown, campaign?: JsonObject, campaignId?: unknown): JsonObject {
  const type = campaign?.campaign_automation_type;
  return {
    object_type: objectType,
    ...(numeric.test(String(id)) ? {object_id: String(id)} : {}),
    ...(campaignId !== undefined && numeric.test(String(campaignId)) ? {campaign_id: String(campaignId)} : {}),
    ...(typeof type === 'string' && /^[A-Z][A-Z_]{0,39}$/.test(type) ? {campaign_automation_type: type} : {}),
  };
}
/**
 * More reads once the ad groups are read (the review's `followUps`): the campaigns of the ad groups whose row does not say Automatic
 * Search Placement, in one read, only then (R2.5 M4, Q6). The ad groups of a Search Ads campaign hold search_result_enabled false, so
 * their campaign's `is_search_campaign` decides.
 */
export function tiktokNegativeKeywordFollowUps(
  plan: CompiledRequest,
  holder: CompiledRequest,
  data: unknown,
): CompiledRequest[] {
  if (holder.tiktokNegativeKeywordState?.kind !== 'adgroups') return [];
  const ids = [
    ...new Set(
      listOf(data)
        .filter(g => g.search_result_enabled !== true)
        .map(g => String(g.campaign_id))
        .filter(id => numeric.test(id)),
    ),
  ].sort();
  return ids.length
    ? [
        read(plan, '/v1.3/campaign/get/', {filtering: {campaign_ids: ids}, page_size: 100}, 'tiktok_campaign_get', {
          kind: 'campaigns',
          ids,
        }),
      ]
    : [];
}
/** Keyword set of one object after the edit, as comparable keys. */
function finalKeys(e: Edit, before: JsonObject[]): string[] {
  if (e.kind === 'add')
    return [
      ...(e.replace ? [] : before.map(k => key(k.name, k.match_type))),
      ...e.add.map(k => key(k.name, k.match)),
    ].sort();
  if (e.kind === 'delete')
    return before
      .filter(k => !e.remove.includes(k.keyword_id))
      .map(k => key(k.name, k.match_type))
      .sort();
  return [
    ...before.filter(k => k.keyword_id !== e.update!.from).map(k => key(k.name, k.match_type)),
    key(e.update!.name, e.update!.match),
  ].sort();
}
/**
 * `reads` are the reads the review made, in the order of `state`: the plan's own and the campaign read `followUps` added for the ad groups
 * that do not say Automatic Search Placement (R2.5 M4); without them, the plan's own.
 */
export function validateTiktokNegativeKeywordPrerequisites(
  plan: CompiledRequest,
  state: unknown[],
  made: CompiledRequest[] = [],
): void {
  if (!tiktokNegativeKeywordKind(plan)) return;
  const e = tiktokNegativeKeywordEdit(plan),
    planned = tiktokNegativeKeywordReads(plan),
    reads = made.length ? made : planned;
  if (state.length < planned.length) fail('STATE_READ_FAILED', 'Negative keyword state is incomplete.');
  const at = (kind: string) => reads.findIndex(r => r.tiktokNegativeKeywordState?.kind === kind);
  if (e.objectType === 'ADGROUP') {
    // The campaigns of the ad groups that do not say Automatic Search Placement, when the review read them (followUps).
    const campaigns = new Map(listOf(state[at('campaigns')]).map(c => [String(c.campaign_id), c] as const));
    for (const g of listOf(state[at('adgroups')])) {
      if (g.search_result_enabled === true) continue;
      const campaign = campaigns.get(String(g.campaign_id));
      if (manualSearch(campaign)) continue;
      const details = gateDetails('ADGROUP', g.adgroup_id, campaign, g.campaign_id);
      if (smartSearch(campaign))
        invalid(
          'This ad group belongs to a Smart+ Search campaign, whose negative keywords are account level; this review does not qualify them.',
          details,
        );
      invalid(
        'This ad group does not have Automatic Search Placement (search_result_enabled) enabled and is not in a manual Search Ads campaign (is_search_campaign and campaign_automation_type MANUAL); negative keywords apply to Search Ads only.',
        details,
      );
    }
  } else {
    const rows = listOf(state[at('campaigns')]),
      groups = listOf(state[at('campaign_adgroups')]);
    for (const id of e.objects) {
      const campaign = rows.find(c => String(c.campaign_id) === id);
      if (manualSearch(campaign) || groups.some(g => String(g.campaign_id) === id && g.search_result_enabled === true))
        continue;
      const details = gateDetails('CAMPAIGN', id, campaign);
      if (smartSearch(campaign))
        invalid(
          'This campaign is a Smart+ Search campaign, whose negative keywords are account level; this review does not qualify them.',
          details,
        );
      invalid(
        'This campaign is not a manual Search Ads campaign (is_search_campaign and campaign_automation_type MANUAL) and has no ad group with Automatic Search Placement (search_result_enabled) enabled; negative keywords apply to Search Ads only.',
        details,
      );
    }
  }
  reads.forEach((r, i) => {
    const m = r.tiktokNegativeKeywordState!;
    if (m.kind !== 'keywords') return;
    const id = m.ids[0]!,
      label = (e.objectType === 'ADGROUP' ? 'Ad group ' : 'Campaign ') + id,
      before = keywordsOf(state[i]);
    if (e.kind === 'add' && !e.replace) {
      const existing = new Set(before.map(k => term(k.name)));
      const dup = e.add.find(k => existing.has(term(k.name)));
      if (dup)
        fail(
          'CONFIGURATION_EXISTS',
          label + ' already has the negative keyword "' + dup.name + '". Update it to change its match type.',
          {object_id: id, name: dup.name},
        );
    }
    if (e.kind === 'delete') {
      for (const k of e.remove)
        if (!before.some(b => b.keyword_id === k))
          fail('STATE_NOT_FOUND', label + ' has no negative keyword ' + k + '.', {object_id: id, keyword_id: k});
      // The pairs a caller gave must be the list's own (r25-field3-livefix, item 1): a pair TikTok would not match deletes nothing.
      checkKeywordPairs(e.removePairs, before, label);
    }
    if (e.kind === 'update') {
      const old = before.find(b => b.keyword_id === e.update!.from);
      if (!old)
        fail('STATE_NOT_FOUND', label + ' has no negative keyword ' + e.update!.from + '.', {
          object_id: id,
          keyword_id: e.update!.from,
        });
      if (key(old!.name, old!.match_type) === key(e.update!.name, e.update!.match))
        invalid('The update changes neither the name nor the match type of keyword ' + e.update!.from + '.');
      if (before.some(b => b.keyword_id !== e.update!.from && term(b.name) === term(e.update!.name)))
        fail('CONFIGURATION_EXISTS', label + ' already has another negative keyword named "' + e.update!.name + '".', {
          object_id: id,
          name: e.update!.name,
        });
    }
    if (finalKeys(e, before).length > maxPerObject)
      invalid(label + ' would have more than ' + maxPerObject + ' negative keywords.');
  });
}
export function tiktokNegativeKeywordImpact(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  if (!tiktokNegativeKeywordKind(plan)) return;
  const e = tiktokNegativeKeywordEdit(plan),
    reads = tiktokNegativeKeywordReads(plan),
    widens = tiktokNegativeKeywordWidens(plan);
  const holder = state[0],
    objects = listOf(holder).map(r => ({
      id: String(r[e.objectType === 'ADGROUP' ? 'adgroup_id' : 'campaign_id']),
      name: r.adgroup_name ?? r.campaign_name ?? null,
      operation_status: r.operation_status ?? null,
    }));
  return {
    provider: 'tiktok',
    scope: 'search_negative_keywords',
    object_type: e.objectType,
    objects,
    may_affect_serving: widens,
    changes: {
      add: e.add.map(k => ({name: k.name, match_type: k.match})),
      remove: e.remove,
      replace_existing: e.replace,
      update: e.update ? {keyword_id: e.update.from, name: e.update.name, match_type: e.update.match} : null,
    },
    keywords_before: reads.flatMap((r, i) =>
      r.tiktokNegativeKeywordState?.kind === 'keywords'
        ? [{object_id: r.tiktokNegativeKeywordState.ids[0], count: keywordsOf(state[i]).length}]
        : [],
    ),
    effect: widens
      ? 'Removing, replacing or renaming negative keywords lets Search Ads show again for the removed search terms, at once for active ad groups.'
      : 'New negative keywords stop Search Ads from showing for matching search terms; this only narrows delivery.',
    verification:
      'Reads the complete negative keyword list of every campaign or ad group again and compares names and match types.',
    source: 'https://business-api.tiktok.com/portal/docs/create-negative-keywords/v1.3',
  };
}
/**
 * The IDs a delete's answer lists as deleted (`data.deleted_keyword_ids`, "the IDs of successfully deleted negative keywords"), as text; none
 * when the answer lists none or is no list.
 */
function deletedKeywordIds(response: TransportResult): string[] {
  const d = obj(response.data) && obj(response.data.data) ? response.data.data : {};
  return Array.isArray(d.deleted_keyword_ids) ? d.deleted_keyword_ids.map(String) : [];
}
/**
 * The keyword IDs a delete asks for, at any level: they are read from the body, which the account level shares (src/tiktok-account-negative-
 * keywords.ts inherits the outcome and the receipt, and its object type is no CAMPAIGN or ADGROUP).
 */
const requestedKeywordIds = (plan: CompiledRequest): string[] =>
  obj(plan.body) && Array.isArray(plan.body.keyword_ids) ? plan.body.keyword_ids.map(String) : [];
/** The IDs a delete asked for that its answer does not list as deleted: they are still on the list. */
export function notDeletedKeywordIds(plan: CompiledRequest, response: TransportResult): string[] {
  const deleted = new Set(deletedKeywordIds(response));
  return requestedKeywordIds(plan).filter(id => !deleted.has(id));
}
export function tiktokNegativeKeywordOutcome(plan: CompiledRequest, response: TransportResult): boolean {
  const d = obj(response.data) ? response.data : {};
  if (response.status !== 200 || d.code !== 0 || !obj(d.data)) return false;
  const kind = tiktokNegativeKeywordKind(plan);
  if (kind === 'update') return typeof d.data.new_keyword_id === 'string' && !!d.data.new_keyword_id;
  // A delete is confirmed by its answer's own list (r25-field3-livefix, item 1): code 0 with an empty list is what TikTok answered when it matched
  // no keyword (the live check LV-31), so only an answer that lists every requested ID is a success.
  return kind === 'delete' ? notDeletedKeywordIds(plan, response).length === 0 : true;
}
/**
 * What a delete that did not delete everything adds to its outcome (r25-field3-livefix, item 1): the IDs TikTok's answer lists as deleted and
 * the ones it does not, which are still on the list. TikTok's answer is definitive about both, so nothing here waits for a read-back.
 */
export function tiktokNegativeKeywordReceipt(plan: CompiledRequest, response: TransportResult): JsonObject {
  if (tiktokNegativeKeywordKind(plan) !== 'delete') return {};
  const d = obj(response.data) ? response.data : {};
  if (response.status !== 200 || d.code !== 0 || !obj(d.data)) return {};
  const missing = notDeletedKeywordIds(plan, response);
  if (!missing.length) return {};
  const asked = new Set(requestedKeywordIds(plan));
  return {
    deleted_keyword_ids: deletedKeywordIds(response).filter(id => asked.has(id)),
    not_deleted_keyword_ids: missing,
  };
}
/**
 * Completes a delete from the review's own read of the list, once, at prepare (r25-field3-livefix, item 1): each keyword it removes goes to
 * TikTok with the match type the list holds (`keyword_info_to_delete`, which TikTok documents "to ensure more accurate deletion of negative
 * keyword and match type pairs"). It runs before the review is fingerprinted, so the request the person approves is the one that is sent, and
 * the caller's own arguments stay as it sent them (the body is replaced, not changed). A caller's pairs were checked against the same read
 * (`checkKeywordPairs`), so they are rewritten as the list holds them, in the order of keyword_ids. At execute the request is the frozen one.
 */
export function completeKeywordInfo(plan: CompiledRequest, before: JsonObject[]): void {
  plan.body = {
    ...(plan.body as JsonObject),
    keyword_info_to_delete: readKeywordPairs(requestedKeywordIds(plan), before),
  };
}
function completeFromState(plan: CompiledRequest, state: unknown[], preparing: boolean): void {
  if (!preparing || tiktokNegativeKeywordKind(plan) !== 'delete') return;
  const at = tiktokNegativeKeywordReads(plan).findIndex(r => r.tiktokNegativeKeywordState?.kind === 'keywords');
  completeKeywordInfo(plan, keywordsOf(state[at]));
}
export function tiktokNegativeKeywordVerification(
  plan: CompiledRequest,
  before: unknown[],
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const e = tiktokNegativeKeywordEdit(plan);
  return tiktokNegativeKeywordReads(plan).flatMap((read, i) =>
    read.tiktokNegativeKeywordState?.kind === 'keywords'
      ? [
          {
            read,
            expected: {keywords: finalKeys(e, keywordsOf(before[i]))},
            id: e.objectType.toLowerCase() + ' ' + read.tiktokNegativeKeywordState.ids[0] + ' negative keywords',
          },
        ]
      : [],
  );
}
export function tiktokNegativeKeywordObserved(read: CompiledRequest, data: JsonObject): JsonObject {
  if (read.tiktokNegativeKeywordState?.kind !== 'keywords') return data;
  return {
    keywords: keywordsOf(data)
      .map(k => key(k.name, k.match_type))
      .sort(),
  };
}
/** Adding exclusions only narrows delivery; deleting, replacing and renaming can widen it. */
export function tiktokNegativeKeywordWidens(p: CompiledRequest): boolean {
  const kind = tiktokNegativeKeywordKind(p);
  if (!kind) return false;
  return kind !== 'add' || (obj(p.body) && p.body.replace === true);
}
export function tiktokNegativeKeywordRemoves(p: CompiledRequest): boolean {
  const kind = tiktokNegativeKeywordKind(p);
  return kind === 'delete' || (kind === 'add' && obj(p.body) && p.body.replace === true);
}

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokNegativeKeywordFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_negative_keywords',
  files: ['src/tiktok-negative-keywords.ts', ['tests/tiktok-negative-keywords.test.mjs']],
  kind: tiktokNegativeKeywordKind,
  assert: plan => assertTiktokNegativeKeywords(plan),
  snapshots: tiktokNegativeKeywordReads,
  isRead: isTiktokNegativeKeywordRead,
  reader: (read, next) => readTiktokNegativeKeywords(read, next),
  validateState: validateTiktokNegativeKeywordState,
  snapshotState: (read, data, gateway) => gateway(),
  // The campaigns of the ad groups that do not say Automatic Search Placement, once all of them are read (R2.5 M4, Q6).
  followUps: tiktokNegativeKeywordFollowUps,
  prerequisites: (plan, state, reads) => validateTiktokNegativeKeywordPrerequisites(plan, state, reads),
  // A delete is completed from the list the review read (r25-field3-livefix, item 1), at prepare only.
  stateChecks: completeFromState,
  impact: tiktokNegativeKeywordImpact,
  outcome: tiktokNegativeKeywordOutcome,
  receipt: tiktokNegativeKeywordReceipt,
  verification: (plan: CompiledRequest, result: JsonObject, before: unknown[]) =>
    tiktokNegativeKeywordVerification(plan, before),
  observed: (read: CompiledRequest, data: JsonObject) =>
    data.amcp_absent === true ? data : tiktokNegativeKeywordObserved(read, data),
  spendConfirmation: {
    needed: plan => !!tiktokNegativeKeywordWidens(plan),
    message:
      'Removing, replacing or renaming negative keywords lets Search Ads show for more search terms. Review the keyword lists and provide spend_change_confirmed=true.',
  },
  activates: plan => !!tiktokNegativeKeywordWidens(plan),
  destructive: plan => !!tiktokNegativeKeywordRemoves(plan),
});
