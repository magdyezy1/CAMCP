import {MirrorError} from './errors.js';
import {assertNoMethodOverride, object, responseData} from './write-common.js';
import type {ReviewedFamily} from './reviewed-family.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {defineFamily} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {projectSmartPlusReview, smartPlusReviewInfoPath} from './tiktok-smart-plus-review-status.js';

/**
 * Appealing the rejection of an Upgraded Smart+ ad (package r25-m4b-smartinsight, matrix R5), per API for Business v1.3 "Appeal rejection of
 * an Upgraded Smart+ Ad" (slug appeal-rejection-of-an-upgraded-smart-ad, read 2026-12-05 through the documentation gateway):
 * POST /v1.3/smart_plus/ad/appeal/ with `advertiser_id`, `smart_plus_ad_id` (both required), `appeal_reason` (text, no limit stated) and
 * `attachment_list` (a list of attachment links, "Max size: 100"; no kind or size is stated). The page says only that an appeal applies to
 * an ad rejected in review, and that after it "wait some time" and call /smart_plus/ad/review_info/ for the appeal status. The answer is
 * `code` 0 and an empty `data`, so the write is confirmed by `code` and read back from the review info (`appeal_status` leaves NOT_APPEALED).
 * It replaces the earlier evidence-withheld entry (src/withheld-writes.ts): the page is readable signed out.
 *
 * The review reads the ad's review info first (src/tiktok-smart-plus-review-status.ts). It refuses an ad TikTok reports as ALL_AVAILABLE
 * (nothing was rejected) and one whose appeal is already APPEALING (a second appeal would repeat the first); an ad TikTok reports as
 * PART_AVAILABLE or UNAVAILABLE, with any earlier appeal state, goes through, because the page names no further condition. An ad the
 * advertiser does not have is not in the answer, and is refused as a missing target. The appeal spends nothing and deletes nothing; it can
 * only lead TikTok to re-review the ad, which then serves by its own status. Attachment links can be signed, so the review shows their
 * number and hosts, never a link. UNVERIFIED: what an attachment link must point to (the owner's earlier idea of media from amcp_media
 * only is not on the page, so it is not enforced); whether APPEALING shows at once after the write.
 */
export const tiktokSmartPlusAppealPath = '/v1.3/smart_plus/ad/appeal/';
export const tiktokSmartPlusAppealSource =
  'https://business-api.tiktok.com/portal/docs/appeal-rejection-of-an-upgraded-smart-ad/v1.3';
const maxAttachments = 100,
  maxReason = 10000;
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
    if (typeof r !== 'string' || !r.trim() || r.length > maxReason || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(r))
      invalid('appeal_reason', 'appeal_reason is the text of the appeal, 1-' + maxReason + ' characters, without control characters.');
  });
  set.rule('attachment_list', () => {
    const a = body.attachment_list;
    if (a === undefined) return;
    if (
      !Array.isArray(a) ||
      !a.length ||
      a.length > maxAttachments ||
      !a.every(u => typeof u === 'string' && u.length <= 2048 && /^https:\/\/[^\s/]+/i.test(u))
    )
      invalid('attachment_list', 'attachment_list lists 1-' + maxAttachments + ' attachment links, each an https link.');
  });
  set.done();
}

type Marked = CompiledRequest & {tiktokSmartPlusAppeal?: {smart_plus_ad_id: string}};
const markerOf = (read: CompiledRequest) => (read as Marked).tiktokSmartPlusAppeal;
export const isTiktokSmartPlusAppealRead = (read: CompiledRequest): boolean =>
  read.gateway === 'tiktok_native_action' && read.path === smartPlusReviewInfoPath && markerOf(read) !== undefined;

const infoRead = (
  read: (path: string, query?: JsonObject) => CompiledRequest,
  account: string | undefined,
  id: string,
): Marked => {
  const r: Marked = read(smartPlusReviewInfoPath, {
    advertiser_id: account,
    smart_plus_ad_ids: [id],
    extra_info_setting: {include_reject_info: true},
  });
  r.action = 'tiktok_smart_plus_ad_review_info_get';
  r.tiktokSmartPlusAppeal = {smart_plus_ad_id: id};
  return r;
};
/** The ad's review info, marked as this family's read. */
export function tiktokSmartPlusAppealSnapshots(
  plan: CompiledRequest,
  stateRead: (path: string, query?: JsonObject) => CompiledRequest,
): CompiledRequest[] {
  return [infoRead(stateRead, plan.accountId, String(object(plan.body).smart_plus_ad_id))];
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
  if (r.status !== 200 || d.code !== 0 || !obj(d.data))
    unverified('TikTok did not confirm success with the review info of the Upgraded Smart+ ad.');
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
        ...(ad ? {ad, creatives: projected!.creatives.filter(c => c.smart_plus_ad_id === marker.smart_plus_ad_id)} : {}),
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
  isTiktokSmartPlusAppealRead(read) ? (obj(data.tiktok_smart_plus_appeal) ? data : {tiktok_smart_plus_appeal: {}}) : undefined;

const adIn = (state: unknown[]): JsonObject | undefined =>
  state.map(s => (obj(s) ? s.tiktok_smart_plus_appeal : undefined)).find(obj) as JsonObject | undefined;

/** At prepare and again at execute: the ad is the advertiser's, something is rejected, and no appeal is being processed. */
export function tiktokSmartPlusAppealPrerequisites(plan: CompiledRequest, state: unknown[]): void {
  const id = String(object(plan.body).smart_plus_ad_id),
    found = adIn(state);
  if (!found || found.found !== true || !obj(found.ad))
    throw new MirrorError(
      'STATE_TARGET_MISMATCH',
      'Smart+ ad ' + id + ' was not returned by TikTok’s review info for the selected advertiser.',
      {smart_plus_ad_id: id},
    );
  const {review_status, appeal_status} = found.ad;
  if (review_status === 'ALL_AVAILABLE')
    invalid('smart_plus_ad_id', 'Smart+ ad ' + id + ' passed review (ALL_AVAILABLE); there is no rejection to appeal.');
  if (appeal_status === 'APPEALING')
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
    links = Array.isArray(b.attachment_list) ? (b.attachment_list as string[]) : [];
  return {
    provider: 'tiktok',
    scope: 'smart_plus_ad_appeal',
    may_affect_serving: false,
    effect:
      'Asks TikTok to review the rejection of this Upgraded Smart+ ad again. Nothing is edited, spent or deleted; if the appeal succeeds the ad can deliver by its own status. TikTok answers without detail, so the result is read from the ad’s review info afterwards.',
    ad: {
      smart_plus_ad_id: b.smart_plus_ad_id,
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
  _before: unknown[],
  verificationRead: (path: string, query?: JsonObject) => CompiledRequest,
): {read: CompiledRequest; expected: JsonObject; id: string}[] {
  const id = String(object(plan.body).smart_plus_ad_id);
  return [{read: infoRead(verificationRead, plan.accountId, id), expected: {appealed: true}, id}];
}
const appealedStates = ['APPEALING', 'APPEAL_SUCCESSFUL', 'APPEAL_FAILED', 'APPEAL_DONE'];
export function tiktokSmartPlusAppealObserved(read: CompiledRequest, data: JsonObject, gatewayObserved: () => JsonObject) {
  if (!isTiktokSmartPlusAppealRead(read)) return gatewayObserved();
  const s = object(data.tiktok_smart_plus_appeal),
    status = object(s.ad).appeal_status;
  return {appealed: typeof status === 'string' ? appealedStates.includes(status) : null};
}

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
  // An appeal changes no budget, bid or status: the spend text match does not apply (the appeal_reason may say any word).
  exemptFromSpendTextMatch: true,
});
