import {MirrorError} from './errors.js';
import {attachedMissing, chooseCandidate, foundAutomatically, type AttachedCandidate} from './attached-candidates.js';
import {readOf} from './family-kit.js';
import {googleAdsCustomers} from './google-version.js';
import type {ResolveStage} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * What Google's own lists let AMCP find for a customer instead of asking for it (r25-auto-xrg; owner 2026-12-01: "everything should be automated and
 * seamless", and the lead's decision 5 of 2026-12-02): the Merchant Center ID of a Merchant Center feed asset set that the request leaves out. The rule is
 * the one of `src/attached-candidates.ts`: it is the one accepted Merchant Center link the customer lists (an invitation is another resource,
 * `product_link_invitation`, and is never attached); several are a choice of only those; none says what Google lacks; an ID the caller gave is never touched.
 *
 * A stored attachment only CHOOSES. Google's own `product_link` list, read again just now through the review's reader, must still name the link before
 * anything is filled (the review is frozen with it); the review's own reads prove nothing of a Merchant Center ID, which Google checks when it applies the write.
 *
 * It names no other client's data: the candidates are the rows whose parent is the request's customer, as this actor sees it.
 */
const gateway = 'google_ads_native_action',
  origin = 'https://googleads.googleapis.com',
  mutation = /^\/v\d+\/customers\/\d+\/assetSets:mutate$/;
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const lacks =
  'Google lists no accepted Merchant Center link for this account (its product links of type MERCHANT_CENTER; an invitation that has not been accepted is not one). Accept the Merchant Center link in Google Ads, then Sync the login in Connections; or send merchantCenterFeed.merchantId yourself.';
/** The attach's own query, so that what is read again just now is what was attached (src/google-ads-login.ts). */
export const merchantLinkQuery =
  "SELECT product_link.product_link_id, product_link.type, product_link.merchant_center.merchant_center_id FROM product_link WHERE product_link.type = 'MERCHANT_CENTER'";

/** The feed object of a create, under either spelling, and whether the caller wrote the request in snake_case. */
function feedOf(create: JsonObject): {feed: unknown; snake: boolean} {
  const snake = Object.hasOwn(create, 'merchant_center_feed');
  return {feed: snake ? create.merchant_center_feed : create.merchantCenterFeed, snake};
}
/** A MERCHANT_CENTER_FEED create that names no Merchant Center ID: no feed object at all, or one without `merchantId`. */
function leavesOut(op: unknown): op is {create: JsonObject} {
  if (!obj(op) || !obj(op.create) || op.create.type !== 'MERCHANT_CENTER_FEED') return false;
  const {feed} = feedOf(op.create);
  return feed === undefined || (obj(feed) && feed.merchantId === undefined && feed.merchant_id === undefined);
}
/** The operation with the ID in the spelling the caller used, as new objects (the caller's own are never changed). */
function withMerchant(op: {create: JsonObject}, id: string): JsonObject {
  const {feed, snake} = feedOf(op.create),
    inside = obj(feed) ? feed : {},
    snakeInside = snake || Object.hasOwn(inside, 'feed_label');
  return {
    ...op,
    create: {
      ...op.create,
      [snake ? 'merchant_center_feed' : 'merchantCenterFeed']: {
        ...inside,
        [snakeInside ? 'merchant_id' : 'merchantId']: id,
      },
    },
  };
}

/**
 * The Merchant Center ID a feed asset set leaves out. Completes `plan` in place with new objects and says what it found, or refuses; undefined for any
 * other request. Prepare only, before the request is checked (the hook of `AutomaticHooks.resolve`).
 */
export async function resolveGoogleAttached(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (
    plan.gateway !== gateway ||
    plan.method !== 'POST' ||
    (plan.origin && plan.origin !== origin) ||
    !mutation.test(plan.path) ||
    !plan.accountId
  )
    return undefined;
  const body = plan.body,
    ops = obj(body) && Array.isArray(body.operations) ? (body.operations as unknown[]) : undefined;
  if (!ops || !ops.some(leavesOut)) return undefined;
  const fillAll = (id: string) => ops.map(op => (leavesOut(op) ? withMerchant(op, id) : op));
  const got = chooseCandidate(
    stage.attached('merchant_center_links'),
    () => true,
    {
      code: 'GOOGLE_MERCHANT_CENTER_CHOICE_REQUIRED',
      label: 'Merchant Center link',
      plural: 'Merchant Center links',
      field: 'merchantCenterFeed.merchantId',
    },
    (c: AttachedCandidate) => ({id: c.id}),
    id => stage.callWith('payload.operations', fillAll(id)),
  );
  // Required by Google: nothing found is a refusal that says why (the asset set's own check would refuse it too, without saying what Google lacks).
  if (!('candidate' in got))
    throw new MirrorError('INVALID_CONFIGURATION_MUTATION', attachedMissing(got.state, 'Merchant Center link', lacks), {
      field: 'merchantCenterFeed.merchantId',
    });
  // Google's own list, read again just now through the review's reader, must still name the link (a stored row can be a day old).
  const customer = plan.accountId.replaceAll('-', ''),
    read = readOf(plan, {
      action: 'AMCP_MERCHANT_LINK_READ',
      method: 'POST',
      path: googleAdsCustomers + customer + '/googleAds:search',
      query: {},
      body: {query: merchantLinkQuery},
      after: {googleState: undefined, googleAssetSetState: undefined},
    }),
    answer = await stage.open(read)(read),
    d = answer.data,
    rows = answer.status === 200 && obj(d) && !d.nextPageToken && Array.isArray(d.results) ? d.results : undefined;
  if (!rows?.some(r => String(r?.productLink?.merchantCenter?.merchantCenterId) === got.candidate.id))
    throw new MirrorError(
      'INVALID_CONFIGURATION_MUTATION',
      'Google did not confirm Merchant Center link ' +
        got.candidate.id +
        ' for this account just now (its product links of type MERCHANT_CENTER), so AMCP does not use the one it had attached. Sync the login in Connections, then try again.',
      {field: 'merchantCenterFeed.merchantId'},
    );
  plan.body = {...(body as JsonObject), operations: fillAll(got.candidate.id)};
  return {merchant_center: {id: got.candidate.id}, message: foundAutomatically('Merchant Center link', got.candidate)};
}
