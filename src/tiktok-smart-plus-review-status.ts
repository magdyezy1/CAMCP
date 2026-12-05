import type {JsonObject} from './types.js';

/**
 * The review status of Upgraded Smart+ ads and their creatives (package r25-m4b-smartinsight, matrix R4), per API for Business v1.3
 * "Get the Review Info of Upgraded Smart+ Ads" (slug get-the-review-info-of-upgraded-smart-ads) and "Get the Review Info of Upgraded
 * Smart+ Ad Creatives" (slug get-the-review-info-of-upgraded-smart-ad-creatives), both read 2026-12-05 through the documentation
 * gateway: GET /v1.3/smart_plus/ad/review_info/ takes `smart_plus_ad_ids` (at most 100) and `extra_info_setting.include_reject_info`, and
 * answers `data.smart_plus_ad_review_infos` (`review_status` ALL_AVAILABLE, PART_AVAILABLE or UNAVAILABLE; `appeal_status`
 * NOT_APPEALED, APPEALING, APPEAL_SUCCESSFUL, APPEAL_FAILED or APPEAL_DONE; `appeal_reject_reasons`; `reject_info`) and
 * `data.material_review_infos` for the creatives of those ads. This leaf holds the shared projection: the portfolio's review option and the
 * appeal family's read both use it. It keeps tokens and short plain texts, never a link or a violation frame (TikTok's frame URLs can be signed).
 */
export const smartPlusReviewInfoPath = '/v1.3/smart_plus/ad/review_info/';
export const smartPlusReviewInfoSource =
  'https://business-api.tiktok.com/portal/docs/get-the-review-info-of-upgraded-smart-ads/v1.3';
export const smartPlusReviewMaxIds = 100;
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const token = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : null);
/** A reason TikTok wrote: control characters become spaces, a link is replaced and a long text is cut (marked), never dropped. */
const reason = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const clean = v
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '(link removed)')
    .trim();
  return clean.length > 300 ? clean.slice(0, 300) + ' [cut]' : clean;
};
const tokens = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map(token)
        .filter((x): x is string => x !== null)
        .slice(0, 50)
    : [];

/** The rejection details of one ad or creative: reasons, the regions, placements and ages that failed, and the kind of content. */
function rejection(info: unknown): JsonObject {
  const list = (Array.isArray(info) ? info : obj(info) ? [info] : []).filter(obj),
    reasons: string[] = [],
    kinds = new Set<string>();
  for (const i of list) {
    for (const r of Array.isArray(i.reasons) ? i.reasons : []) {
      const t = reason(r);
      if (t && reasons.length < 10) reasons.push(t);
    }
    const kind = obj(i.content_info) ? token(i.content_info.content_type) : null;
    if (kind) kinds.add(kind);
  }
  return {
    reasons,
    suggestion: list.map(i => reason(i.suggestion)).find(t => t !== null) ?? null,
    forbidden_locations: [...new Set(list.flatMap(i => tokens(i.forbidden_locations)))].sort(),
    forbidden_placements: [...new Set(list.flatMap(i => tokens(i.forbidden_placements)))].sort(),
    forbidden_ages: [...new Set(list.flatMap(i => tokens(i.forbidden_ages)))].sort(),
    content_types: [...kinds].sort(),
  };
}

/**
 * What to do next, from the two states. An ad that serves everywhere needs nothing; an appeal that is being processed is waited for;
 * anything else rejected (wholly or in some regions) is edited or appealed. The names are AMCP's reviewed writes.
 */
export function smartPlusReviewNext(review: unknown, appeal: unknown, creativeRejected = false): JsonObject | null {
  if (review === 'ALL_AVAILABLE' && !creativeRejected) return null;
  if (appeal === 'APPEALING')
    return {action: 'wait', note: 'TikTok is processing an appeal; read this status again later.'};
  return {edit: 'tiktok_smart_plus_ad_update', appeal: 'tiktok_smart_plus_ad_appeal'};
}

const hasReasons = (x: unknown): boolean =>
  obj(x) && obj(x.rejection) && Array.isArray(x.rejection.reasons) && x.rejection.reasons.length > 0;
/** A projected ad or creative that TikTok does not report as deliverable everywhere, or that carries a rejection. */
const rejected = (x: unknown): boolean => obj(x) && (x.review_status !== 'ALL_AVAILABLE' || hasReasons(x));
/** True when the ad, or any of its creatives (projected as `projectSmartPlusReview` gives them), is rejected in whole or in part. */
export const smartPlusRejected = (ad: unknown, creatives: unknown[]): boolean =>
  rejected(ad) || creatives.some(rejected);

/**
 * The projection of one review-info answer (`data`), or undefined when it is not one: ads by ID, each with its state and, for a rejected
 * one, its rejection; and the creatives of those ads. Order is by ID, so a saved state compares stably.
 */
export function projectSmartPlusReview(data: unknown): {ads: JsonObject[]; creatives: JsonObject[]} | undefined {
  if (!obj(data) || !Array.isArray(data.smart_plus_ad_review_infos)) return undefined;
  const ads: JsonObject[] = [];
  for (const r of data.smart_plus_ad_review_infos) {
    if (!obj(r) || typeof r.smart_plus_ad_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(r.smart_plus_ad_id))
      return undefined;
    ads.push({
      smart_plus_ad_id: r.smart_plus_ad_id,
      review_status: token(r.review_status),
      appeal_status: token(r.appeal_status),
      appeal_reject_reasons: (Array.isArray(r.appeal_reject_reasons) ? r.appeal_reject_reasons : [])
        .map(reason)
        .filter((t): t is string => t !== null)
        .slice(0, 10),
      passed_locations: tokens(r.passed_locations).sort(),
      rejection: rejection(r.reject_info),
      next: smartPlusReviewNext(r.review_status, r.appeal_status),
    });
  }
  const creatives: JsonObject[] = [];
  for (const m of Array.isArray(data.material_review_infos) ? data.material_review_infos : []) {
    if (!obj(m)) return undefined;
    creatives.push({
      ad_material_id: token(m.ad_material_id),
      smart_plus_ad_id: token(m.smart_plus_ad_id),
      review_status: token(m.review_status),
      passed_locations: tokens(m.passed_locations).sort(),
      rejection: rejection(m.reject_info),
    });
  }
  // An ad that is available everywhere but holds a rejected creative still has something to edit or appeal.
  for (const ad of ads)
    if (ad.next === null && creatives.some(c => c.smart_plus_ad_id === ad.smart_plus_ad_id && rejected(c)))
      ad.next = smartPlusReviewNext(ad.review_status, ad.appeal_status, true);
  const byId = (a: JsonObject, b: JsonObject) => (String(a.smart_plus_ad_id) < String(b.smart_plus_ad_id) ? -1 : 1);
  return {
    ads: ads.sort(byId),
    creatives: creatives.sort((a, b) => String(a.ad_material_id).localeCompare(String(b.ad_material_id))),
  };
}
