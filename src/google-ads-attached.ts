import {MirrorError} from './errors.js';
import {attachedMissing, chooseCandidate, foundAutomatically, type AttachedCandidate} from './attached-candidates.js';
import {readOf} from './family-kit.js';
import {googleAdsCustomers} from './google-version.js';
import type {ResolveStage} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * What Google's own lists let AMCP find for a customer instead of asking for it (r25-auto-xrg; owner 2026-12-01: "everything should be automated and
 * seamless", and the lead's decision 5 of 2026-12-02): the Merchant Center ID that the request leaves out, in a Merchant Center feed asset set and, since
 * r25-auto-finish (item 8, where users really type one), in the `shoppingSetting` of a Shopping campaign. The rule is the one of `src/attached-candidates.ts`:
 * it is the one accepted Merchant Center link the customer lists (an invitation is another resource, `product_link_invitation`, and is never attached);
 * several are a choice of only those; none says what Google lacks; an ID the caller gave is never touched.
 *
 * A Shopping campaign create that has no `shoppingSetting`, or one without `merchantId`, is filled. A Performance Max create is filled only when the caller
 * sent a `shoppingSetting` object without one: a Performance Max that sent none is never given one, which would turn it into a retail campaign nobody asked
 * for. A campaign create inside an atomic `googleAds:mutate` is the same create under `campaignOperation`, and reaches this same hook.
 *
 * A stored attachment only CHOOSES. Google's own `product_link` list, read again just now through the review's reader, must still name the link before
 * anything is filled (the review is frozen with it); the review's own reads prove nothing of a Merchant Center ID, which Google checks when it applies the write.
 *
 * It names no other client's data: the candidates are the rows whose parent is the request's customer, as this actor sees it.
 */
const gateway = 'google_ads_native_action',
  origin = 'https://googleads.googleapis.com',
  mutation = /^\/v\d+\/customers\/\d+\/(assetSets|campaigns|googleAds):mutate$/;
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const lacksOf = (field: string) =>
  'Google lists no accepted Merchant Center link for this account (its product links of type MERCHANT_CENTER; an invitation that has not been accepted is not one). Accept the Merchant Center link in Google Ads, then Sync the login in Connections; or send ' +
  field +
  ' yourself.';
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

// ---- A Shopping campaign's Merchant Center ID (r25-auto-finish, item 8) ----------------------------------------------------------------------

/** The value of a field under either spelling of its key: the snake_case one when the caller wrote it, else the camelCase one. */
const spelled = (o: JsonObject, snake: string, camel: string): unknown =>
  Object.hasOwn(o, snake) ? o[snake] : o[camel];
/** The shopping setting of a campaign create, and whether the caller wrote the request in snake_case (its own key for the setting, or, with none, its channel key). */
function shoppingOf(create: JsonObject): {setting: unknown; snake: boolean} {
  const snake =
    Object.hasOwn(create, 'shopping_setting') ||
    (!Object.hasOwn(create, 'shoppingSetting') && Object.hasOwn(create, 'advertising_channel_type'));
  return {setting: snake ? create.shopping_setting : create.shoppingSetting, snake};
}
const noMerchant = (setting: unknown): boolean =>
  obj(setting) && setting.merchantId === undefined && setting.merchant_id === undefined;
/**
 * A campaign create that names no Merchant Center ID where it needs one. A Shopping campaign needs one in its shopping setting, which may be missing
 * altogether; a Performance Max campaign has no shopping setting unless the caller wrote one (a retail campaign is what it then is), so only one that was
 * written without an ID is completed. Any other channel has none.
 */
function campaignLeaves(create: unknown): create is JsonObject {
  if (!obj(create)) return false;
  const channel = spelled(create, 'advertising_channel_type', 'advertisingChannelType'),
    {setting} = shoppingOf(create);
  if (channel === 'SHOPPING') return setting === undefined || noMerchant(setting);
  return channel === 'PERFORMANCE_MAX' && noMerchant(setting);
}
/** The create with the ID in its shopping setting, in the spelling the caller used, as new objects (the caller's own are never changed). */
function withShopping(create: JsonObject, id: string): JsonObject {
  const {setting, snake} = shoppingOf(create),
    inside = obj(setting) ? setting : {},
    // Its other keys say how the caller spelled them: a snake_case name has an underscore, a camelCase one has none.
    snakeInside = snake || Object.keys(inside).some(k => k.includes('_'));
  return {
    ...create,
    [snake ? 'shopping_setting' : 'shoppingSetting']: {...inside, [snakeInside ? 'merchant_id' : 'merchantId']: id},
  };
}
/** The key an atomic operation holds its campaign operation under, in the spelling the caller used. */
const campaignHolder = (op: unknown): string | undefined =>
  obj(op) ? ['campaignOperation', 'campaign_operation'].find(k => obj(op[k])) : undefined;

/** What a route fills: where its operations are, which of them leave the ID out, how one is filled, and the field and code of its refusals. */
type Shape = {
  ops: (body: JsonObject) => {key: string; list: unknown[]} | undefined;
  leaves: (op: unknown) => boolean;
  fill: (op: JsonObject, id: string) => JsonObject;
  field: string;
  code: string;
};
const listOf = (body: JsonObject, keys: string[]) => {
  const key = keys.find(k => Array.isArray(body[k]));
  return key ? {key, list: body[key] as unknown[]} : undefined;
};
const shapes: Record<string, Shape> = {
  assetSets: {
    ops: body => listOf(body, ['operations']),
    leaves: leavesOut,
    fill: (op, id) => withMerchant(op as {create: JsonObject}, id),
    field: 'merchantCenterFeed.merchantId',
    code: 'INVALID_CONFIGURATION_MUTATION',
  },
  campaigns: {
    ops: body => listOf(body, ['operations']),
    leaves: op => obj(op) && campaignLeaves(op.create),
    fill: (op, id) => ({...op, create: withShopping(op.create as JsonObject, id)}),
    field: 'shoppingSetting.merchantId',
    code: 'INVALID_MUTATION',
  },
  // An atomic edit: the campaign operations among its mutate operations (src/google-atomic-builds.ts), the same create under `campaignOperation`.
  googleAds: {
    ops: body => listOf(body, ['mutateOperations', 'mutate_operations']),
    leaves: op => {
      const holder = campaignHolder(op);
      return holder !== undefined && campaignLeaves(((op as JsonObject)[holder] as JsonObject).create);
    },
    fill: (op, id) => {
      const holder = campaignHolder(op)!,
        inner = op[holder] as JsonObject;
      return {...op, [holder]: {...inner, create: withShopping(inner.create as JsonObject, id)}};
    },
    field: 'shoppingSetting.merchantId',
    code: 'INVALID_MUTATION',
  },
};

/**
 * The Merchant Center ID a feed asset set or a Shopping campaign leaves out. Completes `plan` in place with new objects and says what it found, or
 * refuses; undefined for any other request. Prepare only, before the request is checked (the hook of `AutomaticHooks.resolve`).
 */
export async function resolveGoogleAttached(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (plan.gateway !== gateway || plan.method !== 'POST' || (plan.origin && plan.origin !== origin) || !plan.accountId)
    return undefined;
  const route = mutation.exec(plan.path)?.[1],
    shape = route ? shapes[route] : undefined,
    body = plan.body,
    found = shape && obj(body) ? shape.ops(body) : undefined;
  if (!shape || !found || !found.list.some(shape.leaves)) return undefined;
  const fillAll = (id: string) => found.list.map(op => (shape.leaves(op) ? shape.fill(op as JsonObject, id) : op));
  const got = chooseCandidate(
    stage.attached('merchant_center_links'),
    () => true,
    {
      code: 'GOOGLE_MERCHANT_CENTER_CHOICE_REQUIRED',
      label: 'Merchant Center link',
      plural: 'Merchant Center links',
      field: shape.field,
    },
    (c: AttachedCandidate) => ({id: c.id}),
    id => stage.callWith('payload.' + found.key, fillAll(id)),
  );
  // Required by Google: nothing found is a refusal that says why (the write's own check would refuse it too, without saying what Google lacks).
  if (!('candidate' in got))
    throw new MirrorError(
      shape.code,
      attachedMissing(got.state, 'Merchant Center link', lacksOf(shape.field), got.reasons),
      {
        field: shape.field,
      },
    );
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
      shape.code,
      'Google did not confirm Merchant Center link ' +
        got.candidate.id +
        ' for this account just now (its product links of type MERCHANT_CENTER), so AMCP does not use the one it had attached. Sync the login in Connections, then try again.',
      {field: shape.field},
    );
  plan.body = {...(body as JsonObject), [found.key]: fillAll(got.candidate.id)};
  return {merchant_center: {id: got.candidate.id}, message: foundAutomatically('Merchant Center link', got.candidate)};
}
