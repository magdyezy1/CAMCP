import {MirrorError} from './errors.js';
import {assertNoMethodOverride, object, responseData} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {projectSmartPlusReview, smartPlusRejected, smartPlusReviewInfoPath} from './tiktok-smart-plus-review-status.js';

/**
 * Appealing the rejection of an Upgraded Smart+ ad (package r25-m4b-smartinsight, matrix R5), per API for Business v1.3 "Appeal rejection of
 * an Upgraded Smart+ Ad" (slug appeal-rejection-of-an-upgraded-smart-ad, read 2026-12-05 through the documentation gateway):
 * POST /v1.3/smart_plus/ad/appeal/ with `advertiser_id`, `smart_plus_ad_id` (both required), `appeal_reason` (text, no limit stated) and
 * `attachment_list` (a list of attachment links, "Max size: 100"; no kind or size is stated). The page says only that an appeal applies to
 * an ad rejected in review, and that after it "wait some time" and call /smart_plus/ad/review_info/ for the appeal status. The answer is
 * `code` 0 and an empty `data`, so the write is confirmed by `code` and read back from the review info (`appeal_status` leaves NOT_APPEALED).
 * It replaces the earlier evidence-withheld entry (src/withheld-writes.ts): the page is readable signed out.
 *
 * The review first reads the ad with the advertiser-scoped /smart_plus/ad/get/ filtered by its ID: an ad that list does not return is
 * refused as not this account's (STATE_TARGET_MISMATCH) before anything of the ad's review is read into an answer. It then reads the ad's
 * review info (src/tiktok-smart-plus-review-status.ts). It refuses an ad and every creative TikTok reports as ALL_AVAILABLE with no
 * rejection (nothing was rejected; an ALL_AVAILABLE ad with a rejected creative is appealable, the page names no rule against it) and an
 * ad whose appeal is already APPEALING: that refusal is AMCP's duplicate protection (the 2026-11-19 principle), which the page's "wait for
 * some time" after an appeal supports, not a rule of the page. An ad TikTok reports as PART_AVAILABLE or UNAVAILABLE, with any earlier
 * appeal state, goes through. The appeal spends nothing and deletes nothing, but an approved appeal lets an ad that is ENABLE deliver, and
 * the impact says so. Attachment links can be signed, so the review shows their number and hosts, never a link. The only limits are the
 * page's (text, at most 100 links) and AMCP's guard against control characters in the reason. UNVERIFIED: what an attachment link must
 * point to, and how long the appeal state takes to show (the read-back stays pending, not a mismatch, until it does).
 */
export const tiktokSmartPlusAppealPath = '/v1.3/smart_plus/ad/appeal/';
export const tiktokSmartPlusAppealSource =
  'https://business-api.tiktok.com/portal/docs/appeal-rejection-of-an-upgraded-smart-ad/v1.3';
const maxAttachments = 100;
const adGetPath = '/v1.3/smart_plus/ad/get/';
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

export const tiktokSmartPlusAppealKind = (p: CompiledRequest) =>
  p.gateway === 'tiktok_native_action' && p.method === 'POST' && p.path === tiktokSmartPlusAppealPath;

function invalid(field: string, message: string): never {
  throw new MirrorError('INVALID_TIKTOK_SMART_PLUS_APPEAL', message, {field, source: tiktokSmartPlusAppealSource});
}
function unverified(message: string): never {
  throw new MirrorError('INCOMPLETE_STATE', message, {}, 502);
}

/** Validates the request before review; nothing here reads or contacts TikTok. */
export function assertTiktokSmartPlusAppeal(plan: CompiledRequest, body: JsonObject): void {
  const set = violationSet('INVALID_TIKTOK_SMART_PLUS_APPEAL');
  set.rule('body', () => {
    const extra = Object.keys(body).find(
      k => !['advertiser_id', 'smart_plus_ad_id', 'appeal_reason', 'attachment_list'].includes(k),
    );
    if (extra) invalid(extra, '"' + extra + '" is outside the Smart+ ad appeal contract.');
  });
  set.rule('advertiser_id', () => {
    if (body.advertiser_id !== undefined && String(body.advertiser_id) !== plan.accountId)
      invalid('advertiser_id', 'advertiser_id must equal the selected advertiser.');
  });
  set.rule('smart_plus_ad_id', () => {
    if (!numeric(body.smart_plus_ad_id))
      invalid('smart_plus_ad_id', 'smart_plus_ad_id must be the numeric ID of the rejected Upgraded Smart+ ad.');
  });
  set.rule('appeal_reason', () => {
    const r = body.appeal_reason;
    if (r === undefined) return;
    // AMCP's own guard, not the page's: control characters other than a line break are not text.
    if (typeof r !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(r))
      invalid('appeal_reason', 'appeal_reason is the text of the appeal, without control characters.');
  });
  set.rule('attachment_list', () => {
    const a = body.attachment_list;
    if (a === undefined) return;
    // The page: "List of attachment links", "Max size: 100". Nothing else is stated, so nothing else is refused.
    if (!Array.isArray(a) || a.length > maxAttachments || !a.every(u => typeof u === 'string'))
      invalid('attachment_list', 'attachment_list lists at most ' + maxAttachments + ' attachment links, as strings.');
  });
  set.done();
}

/** `prior_appeal_status`: an appeal state the ad already had when the review was made, which a read-back must see change before it shows the new appeal. */
type Marked = CompiledRequest & {tiktokSmartPlusAppeal?: {smart_plus_ad_id: string; prior_appeal_status?: string}};
const markerOf = (read: CompiledRequest) => (read as Marked).tiktokSmartPlusAppeal;
export const isTiktokSmartPlusAppealRead = (read: CompiledRequest): boolean =>
  read.gateway === 'tiktok_native_action' && read.path === smartPlusReviewInfoPath && markerOf(read) !== undefined;

const infoRead = (
  read: (path: string, query?: JsonObject) => CompiledRequest,
  account: string | undefined,
  id: string,
  prior?: string,
): Marked => {
  const r: Marked = read(smartPlusReviewInfoPath, {
    advertiser_id: account,
    smart_plus_ad_ids: [id],
    extra_info_setting: {include_reject_info: true},
  });
  r.action = 'tiktok_smart_plus_ad_review_info_get';
  r.tiktokSmartPlusAppeal = {smart_plus_ad_id: id, ...(prior ? {prior_appeal_status: prior} : {})};
  return r;
};
/** The ad's review info, marked as this family's read. */
export function tiktokSmartPlusAppealSnapshots(
  plan: CompiledRequest,
  stateRead: (path: string, query?: JsonObject) => CompiledRequest,
): CompiledRequest[] {
  const id = String(object(plan.body).smart_plus_ad_id),
    // The advertiser-scoped list proves the ad is this account's before its review info is used (the pattern of the creative status family).
    owned = stateRead(adGetPath, {advertiser_id: plan.accountId, filtering: {smart_plus_ad_ids: [id]}, page_size: 100});
  owned.action = 'tiktok_smart_plus_ad_get';
  return [owned, infoRead(stateRead, plan.accountId, id)];
}
/** Reads the review info and keeps its projection: the ad's state, found or not (never a link or a frame). */
export async function readTiktokSmartPlusAppeal(
  read: CompiledRequest,
  next: (read: CompiledRequest) => Promise<TransportResult>,
): Promise<TransportResult> {
  const marker = markerOf(read);
  if (!marker) return next(read);
  const r = await next({...read, tiktokSmartPlusAppeal: undefined} as CompiledRequest),
    d = obj(r.data) ? r.data : {};
  if (r.status !== 200) unverified('TikTok did not answer the review info of the Upgraded Smart+ ad.');
  // An error answer for the ID (a foreign or unknown ad) is not the review's to judge: the ownership read decides first, so it is kept as unreadable.
  if (d.code !== 0 || !obj(d.data))
    return {
      status: 200,
      headers: {},
      data: {tiktok_smart_plus_appeal: {smart_plus_ad_id: marker.smart_plus_ad_id, found: false, unreadable: true}},
    };
  const projected = projectSmartPlusReview(d.data);
  if (!projected) unverified('TikTok’s review info of Upgraded Smart+ ads has an unknown shape.');
  const ad = projected!.ads.find(a => a.smart_plus_ad_id === marker.smart_plus_ad_id);
  // An answer that names other ads than the one asked for is not this ad's.
  if (projected!.ads.some(a => a.smart_plus_ad_id !== marker.smart_plus_ad_id))
    unverified('TikTok’s review info named an ad that was not asked for.');
  return {
    status: 200,
    headers: {},
    data: {
      tiktok_smart_plus_appeal: {
        smart_plus_ad_id: marker.smart_plus_ad_id,
        found: !!ad,
        ...(ad
          ? {ad, creatives: projected!.creatives.filter(c => c.smart_plus_ad_id === marker.smart_plus_ad_id)}
          : {}),
      },
    },
  };
}
export function validateTiktokSmartPlusAppealState(read: CompiledRequest, r: TransportResult): void {
  const marker = markerOf(read),
    s = obj(r.data) ? r.data.tiktok_smart_plus_appeal : undefined;
  if (r.status !== 200 || !obj(s) || s.smart_plus_ad_id !== marker?.smart_plus_ad_id || typeof s.found !== 'boolean')
    unverified('Missing the review info of the Upgraded Smart+ ad.');
}
export const tiktokSmartPlusAppealState = (read: CompiledRequest, data: JsonObject): JsonObject | undefined =>
  isTiktokSmartPlusAppealRead(read)
    ? obj(data.tiktok_smart_plus_appeal)
      ? data
      : {tiktok_smart_plus_appeal: {}}
    : undefined;

const appealedStates = ['APPEALING', 'APPEAL_SUCCESSFUL', 'APPEAL_FAILED', 'APPEAL_DONE'];
const adIn = (state: unknown[]): JsonObject | undefined =>
  state.map(s => (obj(s) ? s.tiktok_smart_plus_appeal : undefined)).find(obj) as JsonObject | undefined;

/** The ad's row in the advertiser-scoped list read, and nothing else: a row of another advertiser is not it. */
const ownedRow = (plan: CompiledRequest, state: unknown[]): JsonObject | undefined =>
  state
    .flatMap(s => (obj(s) && obj(s.data) && Array.isArray(s.data.list) ? s.data.list : []))
    .find(
      (r: unknown) =>
        obj(r) &&
        String(r.smart_plus_ad_id) === String(object(plan.body).smart_plus_ad_id) &&
        (r.advertiser_id === undefined || String(r.advertiser_id) === plan.accountId),
    ) as JsonObject | undefined;
/** At prepare and again at execute: the ad is the advertiser's, something is rejected, and no appeal is being processed. */
export function tiktokSmartPlusAppealPrerequisites(plan: CompiledRequest, state: unknown[]): void {
  const id = String(object(plan.body).smart_plus_ad_id),
    found = adIn(state);
  // Ownership first, so that nothing of an ad that is not this account's is read into an answer.
  if (!ownedRow(plan, state))
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ ad ' + id + ' was not returned by TikTok’s ad list for the selected advertiser.',
      {smart_plus_ad_id: id},
    );
  if (found?.unreadable === true)
    unverified('TikTok did not return the review info of Smart+ ad ' + id + ', which the advertiser’s ad list holds.');
  if (!found || found.found !== true || !obj(found.ad))
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ ad ' + id + ' was not returned by TikTok’s review info for the selected advertiser.',
      {smart_plus_ad_id: id},
    );
  // The creatives are judged as well as the ad: an ad that is available everywhere can hold a rejected creative.
  if (!smartPlusRejected(found.ad, Array.isArray(found.creatives) ? found.creatives : []))
    invalid(
      'smart_plus_ad_id',
      'Smart+ ad ' + id + ' and its creatives passed review (ALL_AVAILABLE); there is no rejection to appeal.',
    );
  // AMCP's duplicate protection (the 2026-11-19 principle), not a rule of the page, which says to wait some time after an appeal.
  if (found.ad.appeal_status === 'APPEALING')
    invalid('smart_plus_ad_id', 'An appeal of Smart+ ad ' + id + ' is already being processed (APPEALING).');
}

const hostOf = (u: string): string => {
  try {
    return new URL(u).host;
  } catch {
    return 'unreadable';
  }
};
export function tiktokSmartPlusAppealImpact(plan: CompiledRequest, state: unknown[]): JsonObject {
  const b = object(plan.body),
    found = adIn(state),
    ad = obj(found?.ad) ? found.ad : {},
    row = ownedRow(plan, state),
    links = Array.isArray(b.attachment_list) ? (b.attachment_list as string[]) : [];
  return {
    provider: 'tiktok',
    scope: 'smart_plus_ad_appeal',
    // An approved appeal lets an ad that is ENABLE deliver and spend by its own budget; a paused ad stays paused.
    may_affect_serving: row?.operation_status === 'ENABLE',
    effect:
      'Asks TikTok to review the rejection of this Upgraded Smart+ ad again. Nothing is edited or deleted, and the appeal itself spends nothing; but if it is approved, an ad that is on (operation_status ENABLE) can deliver and spend by its own budget. TikTok answers without detail, and the appeal state can take time to show, so the result is read from the ad’s review info afterwards.',
    ad: {
      smart_plus_ad_id: b.smart_plus_ad_id,
      operation_status: typeof row?.operation_status === 'string' ? row.operation_status : null,
      review_status: ad.review_status ?? null,
      appeal_status: ad.appeal_status ?? null,
      rejection: ad.rejection ?? null,
    },
    appeal_reason: typeof b.appeal_reason === 'string' ? b.appeal_reason : null,
    attachments: {count: links.length, hosts: [...new Set(links.map(hostOf))].sort()},
    source: tiktokSmartPlusAppealSource,
  };
}
/** TikTok's answer is `code` 0 and an empty `data`. */
export const tiktokSmartPlusAppealOutcome = (_plan: CompiledRequest, result: TransportResult): boolean =>
  responseData(result).code === 0;
/** The read-back: the review info again; the appeal state must have left NOT_APPEALED. */
export function tiktokSmartPlusAppealVerification(
  plan: CompiledRequest,
  _result: JsonObject,
  before: unknown[],
  verificationRead: (path: string, query?: JsonObject) => CompiledRequest,
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const id = String(object(plan.body).smart_plus_ad_id),
    // An earlier appeal's state (an ad whose last appeal failed) must not prove the new one: the read-back waits for it to change (S2-C).
    earlier = object(object(adIn(before)).ad).appeal_status,
    prior = typeof earlier === 'string' && appealedStates.includes(earlier) ? earlier : undefined;
  return [{read: infoRead(verificationRead, plan.accountId, id, prior), expected: {appealed: true}, id}];
}
export function tiktokSmartPlusAppealObserved(
  read: CompiledRequest,
  data: JsonObject,
  gatewayObserved: () => JsonObject,
) {
  if (!isTiktokSmartPlusAppealRead(read)) return gatewayObserved();
  const s = object(data.tiktok_smart_plus_appeal),
    status = object(s.ad).appeal_status,
    prior = markerOf(read)?.prior_appeal_status,
    shown =
      typeof status === 'string' &&
      appealedStates.includes(status) &&
      (prior === undefined || status !== prior || status === 'APPEALING');
  // NOT_APPEALED right after the write, or the earlier appeal's own state, is TikTok not showing the new appeal yet ("wait for some time"):
  // unknown and pending (`amcp_pending`: reconcile never reads it as not applied), never a mismatch.
  return shown ? {appealed: true} : {appealed: null, amcp_pending: true};
}
/** The uncertain appeal is reconciled from the review info, which names the ad. */
const appealTargets = (plan: CompiledRequest): JsonObject => ({
  smart_plus_ad_id: String(object(plan.body).smart_plus_ad_id),
});

// A named function: the registry test refuses a family hook whose name a lifecycle module also uses.
const appealOperation = (): DeclaredOperation => ({operation: 'update', entity: 'ad appeal'});

/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const tiktokSmartPlusAppealFamily: ReviewedFamily = defineFamily({
  name: 'tiktok_smart_plus_appeals',
  files: ['src/tiktok-smart-plus-appeals.ts', ['tests/tiktok-smart-plus-appeal.test.mjs']],
  kind: tiktokSmartPlusAppealKind,
  assert: (plan, gateway) => {
    assertNoMethodOverride(plan);
    gateway();
    assertTiktokSmartPlusAppeal(plan, object(plan.body));
  },
  snapshots: tiktokSmartPlusAppealSnapshots,
  isRead: isTiktokSmartPlusAppealRead,
  reader: readTiktokSmartPlusAppeal,
  validateState: (read, result) => validateTiktokSmartPlusAppealState(read, result),
  snapshotState: (read, data) => tiktokSmartPlusAppealState(read, data),
  prerequisites: tiktokSmartPlusAppealPrerequisites,
  impact: (plan, state) => tiktokSmartPlusAppealImpact(plan, state),
  outcome: tiktokSmartPlusAppealOutcome,
  verification: tiktokSmartPlusAppealVerification,
  observed: tiktokSmartPlusAppealObserved,
  namedTargets: appealTargets,
  // The page: after an appeal "wait for some time" before reading the review info again.
  retryReadAfterMs: 60000,
  operation: appealOperation,
  // An appeal changes no budget, bid or status: the spend text match does not apply (the appeal_reason may say any word).
  exemptFromSpendTextMatch: true,
  // A second identical appeal is held back while the first is unresolved or was just sent: TikTok may still show NOT_APPEALED (S2-B).
  oneShot: true,
});
