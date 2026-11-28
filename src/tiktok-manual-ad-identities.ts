import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {tiktokSmartPlusAdgroupEditable} from './tiktok-smart-plus-adgroup-updates.js';

/**
 * Manual ads with a custom identity, per API for Business v1.3 "Create ads" and "Update ads" (checked 2026-09-26):
 * TikTok no longer accepts new non-Spark ads with a CUSTOMIZED_USER identity in ad groups that deliver on TikTok
 * (automatic placement, or selected placements that include TikTok); Pangle and Global App Bundle placements are not
 * affected, and existing ads stay editable. The ad group is already read before review and execution.
 *
 * The classic ad create is manual-only (r25-field-tiktok, #2): "Get ad groups"
 * (https://business-api.tiktok.com/portal/docs/get-ad-groups/v1.3, checked 2026-11-19) returns each ad group's
 * `campaign_automation_type` (MANUAL, SMART_PLUS or UPGRADED_SMART_PLUS), and an ad of an Upgraded Smart+ campaign is
 * created with /smart_plus/ad/create/ instead. The parent read of the create already holds the field, so the refusal
 * costs no request and spares the execute that TikTok would refuse with its own error (code 40002).
 *
 * So is the classic ad group create (r25-m4-classic, the twin of #2): "Get campaigns"
 * (https://business-api.tiktok.com/portal/docs/get-campaigns/v1.3, read 2026-11-20 in the lead's documentation session,
 * impl/r25-m4-DOCS-EVIDENCE.md section 7) returns `campaign_automation_type` in each row of its list, with no condition on when, and the
 * lead read UPGRADED_SMART_PLUS live on a Smart+ reference campaign. So the campaign row that an ad group create reads as its parent
 * names it, and an ad group of an Upgraded Smart+ campaign is created with /smart_plus/adgroup/create/ instead. A row without the
 * field keeps what it did.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * The campaign an ad group create reads as its parent: the row of the campaign list for the body's campaign_id that has no `adgroup_id`
 * (an ad group's row also names its campaign_id), as src/provider-adapters.ts finds it for the paused-parent rule.
 */
export function tiktokParentCampaign(plan: CompiledRequest, values: unknown[]): JsonObject | undefined {
  const body = plan.body;
  return obj(body)
    ? (values
        .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
        .find(
          (r: JsonObject) => obj(r) && String(r.campaign_id) === String(body.campaign_id) && r.adgroup_id === undefined,
        ) as JsonObject | undefined)
    : undefined;
}
/**
 * A classic ad group create in a campaign of Upgraded Smart+ is refused, with the Smart+ route named and the call that
 * goes on (the same campaign).
 */
function tiktokManualAdgroupRoute(plan: CompiledRequest, values: unknown[]): void {
  const campaign = tiktokParentCampaign(plan, values);
  if (campaign?.campaign_automation_type !== 'UPGRADED_SMART_PLUS') return;
  const id = String(campaign.campaign_id);
  throw new MirrorError(
    'TIKTOK_SMART_PLUS_ROUTE_REQUIRED',
    'Campaign {campaign_id} is an Upgraded Smart+ campaign (campaign_automation_type UPGRADED_SMART_PLUS), and the classic ad group create does not support Upgraded Smart+ campaigns. Create the ad group with tiktok_smart_plus_adgroup_create for the same campaign_id (details.next_call). Nothing was sent.',
    {
      campaign_id: id,
      campaign_automation_type: 'UPGRADED_SMART_PLUS',
      use_action: 'tiktok_smart_plus_adgroup_create',
      field: 'campaign_id',
      next_call: {
        tool: 'amcp_write',
        arguments: {
          action: 'inspect',
          gateway: plan.gateway,
          arguments: {
            action: 'tiktok_smart_plus_adgroup_create',
            account_id: plan.accountId,
            payload: {campaign_id: id},
          },
        },
        meaning:
          'The same campaign on the Upgraded Smart+ route. Add the rest of the ad group to payload; inspect lists every field it still needs.',
      },
    },
    400,
    false,
    {campaign_id: id},
  );
}
/**
 * The classic edit and status routes, with what the Upgraded Smart+ route of the same object is called (r25-fr-tiktok-route, owner friction
 * B4: two end-date edits of Upgraded Smart+ ad groups passed review on the classic route although the review's own before-state read
 * UPGRADED_SMART_PLUS). `fields` are the body fields the Smart+ edit takes under the same name, so they carry over one to one; the rest are
 * named as `unmapped_fields`. A Smart+ ad is named by its own `smart_plus_ad_id`, not the classic ad_id, so an ad gets the action but no payload.
 */
interface EditRoute {
  readonly kind: 'campaign' | 'adgroup' | 'ad';
  readonly use: string;
  readonly fields?: readonly string[];
  readonly list?: string;
  /** The body's id list of a status route whose Smart+ payload cannot carry the ids over (a Smart+ ad has its own ID). */
  readonly listed?: string;
}
const editRoutes: Readonly<Record<string, EditRoute>> = Object.freeze({
  '/v1.3/campaign/update/': {
    kind: 'campaign',
    use: 'tiktok_smart_plus_campaign_update',
    fields: ['campaign_name', 'budget', 'po_number'],
  },
  '/v1.3/campaign/status/update/': {
    kind: 'campaign',
    use: 'tiktok_smart_plus_campaign_status_update',
    list: 'campaign_ids',
  },
  '/v1.3/adgroup/update/': {
    kind: 'adgroup',
    use: 'tiktok_smart_plus_adgroup_update',
    fields: tiktokSmartPlusAdgroupEditable,
  },
  '/v1.3/adgroup/status/update/': {
    kind: 'adgroup',
    use: 'tiktok_smart_plus_adgroup_status_update',
    list: 'adgroup_ids',
  },
  '/v1.3/ad/update/': {kind: 'ad', use: 'tiktok_smart_plus_ad_update'},
  '/v1.3/ad/status/update/': {kind: 'ad', use: 'tiktok_smart_plus_ad_status_update', listed: 'ad_ids'},
});
const entityName = {campaign: 'campaign', adgroup: 'ad group', ad: 'ad'};
/**
 * A classic edit or status change of an object whose row (read for the review) says UPGRADED_SMART_PLUS is refused, before any request. A row
 * without the field, or MANUAL or SMART_PLUS, keeps what it did: the check never refuses on a guess (fail closed to today's behaviour).
 * Whether "Get ads" rows carry the field is not documented where this was read, so an ad is refused only when its row does.
 */
function tiktokManualEditRoute(plan: CompiledRequest, values: unknown[]): void {
  const route = editRoutes[plan.path];
  if (!route || !obj(plan.body)) return;
  const body = plan.body,
    idKey = route.kind + '_id',
    upgraded = values
      .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
      .filter(
        (r: unknown): r is JsonObject =>
          obj(r) && r[idKey] !== undefined && r.campaign_automation_type === 'UPGRADED_SMART_PLUS',
      );
  if (!upgraded.length) return;
  const ids = upgraded.map(r => String(r[idKey])),
    id = ids[0]!,
    unmapped = route.fields
      ? Object.keys(body).filter(k => k !== 'advertiser_id' && k !== idKey && !route.fields!.includes(k))
      : [];
  // A status list that mixes upgraded and classic ids is refused whole; the classic ones stay on the classic route (lead's review of bba4f3cf).
  const listKey = route.list ?? route.listed,
    classic = listKey && Array.isArray(body[listKey]) ? body[listKey].map(String).filter(i => !ids.includes(i)) : [];
  const payload: JsonObject = route.list
    ? {[route.list]: ids, ...(body.operation_status !== undefined ? {operation_status: body.operation_status} : {})}
    : route.fields
      ? {[idKey]: id, ...Object.fromEntries(route.fields.filter(k => body[k] !== undefined).map(k => [k, body[k]]))}
      : {};
  throw new MirrorError(
    'TIKTOK_SMART_PLUS_ROUTE_REQUIRED',
    'The ' +
      entityName[route.kind] +
      ' {' +
      idKey +
      '} is an Upgraded Smart+ object (campaign_automation_type UPGRADED_SMART_PLUS), and the classic edit route does not support it. Make this change with {use_action} (details.next_call). Nothing was sent.',
    {
      [idKey]: id,
      campaign_automation_type: 'UPGRADED_SMART_PLUS',
      use_action: route.use,
      field: route.list ?? idKey,
      ...(unmapped.length ? {unmapped_fields: unmapped} : {}),
      ...(classic.length ? {classic_ids: classic} : {}),
      next_call: {
        tool: 'amcp_write',
        arguments: {
          action: 'inspect',
          gateway: plan.gateway,
          arguments: {action: route.use, account_id: plan.accountId, payload},
        },
        meaning:
          'The same change on the Upgraded Smart+ route.' +
          (route.kind === 'ad'
            ? ' A Smart+ ad is named by its smart_plus_ad_id; inspect lists the fields it needs.'
            : '') +
          (unmapped.length
            ? ' The fields in unmapped_fields have no same-named field here; inspect lists what this action takes.'
            : '') +
          (classic.length ? ' The ids in classic_ids stay on the classic route, as a separate call.' : ''),
      },
    },
    400,
    false,
    {[idKey]: id, use_action: route.use},
  );
}
/**
 * A classic ad create in an ad group of an Upgraded Smart+ campaign is refused, with the Smart+ route named and the call
 * that goes on (the same ad group); so is a classic ad group create in such a campaign (above). A row without
 * `campaign_automation_type`, and one that is MANUAL or SMART_PLUS (the legacy Smart+ campaigns), keep what they did before
 * this check: TikTok's own answer is then definitive and is recorded as rejected (R2.5 M2), with nothing created.
 */
export function tiktokManualAdRoutePrerequisites(plan: CompiledRequest, values: unknown[]): void {
  if (plan.gateway !== 'tiktok_native_action' || plan.method !== 'POST' || !obj(plan.body)) return;
  if (plan.path === '/v1.3/adgroup/create/') return tiktokManualAdgroupRoute(plan, values);
  if (plan.path !== '/v1.3/ad/create/') return tiktokManualEditRoute(plan, values);
  const group = values
    .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
    .find((r: JsonObject) => String(r?.adgroup_id) === String((plan.body as JsonObject).adgroup_id)) as
    JsonObject | undefined;
  if (group?.campaign_automation_type !== 'UPGRADED_SMART_PLUS') return;
  const adgroup = String(group.adgroup_id);
  throw new MirrorError(
    'TIKTOK_SMART_PLUS_ROUTE_REQUIRED',
    'Ad group {adgroup_id} belongs to an Upgraded Smart+ campaign (campaign_automation_type UPGRADED_SMART_PLUS), and the classic ad create does not support Upgraded Smart+ ads. Create the ad with tiktok_smart_plus_ad_create for the same adgroup_id (details.next_call). Nothing was sent.',
    {
      adgroup_id: adgroup,
      campaign_automation_type: 'UPGRADED_SMART_PLUS',
      use_action: 'tiktok_smart_plus_ad_create',
      field: 'adgroup_id',
      next_call: {
        tool: 'amcp_write',
        arguments: {
          action: 'inspect',
          gateway: plan.gateway,
          arguments: {
            action: 'tiktok_smart_plus_ad_create',
            account_id: plan.accountId,
            payload: {adgroup_id: adgroup},
          },
        },
        meaning:
          'The same ad group on the Upgraded Smart+ route. Add the rest of the ad to payload; inspect lists every field it still needs.',
      },
    },
    400,
    false,
    {adgroup_id: adgroup},
  );
}
export function tiktokManualAdIdentityPrerequisites(plan: CompiledRequest, values: unknown[]): void {
  if (
    plan.gateway !== 'tiktok_native_action' ||
    plan.method !== 'POST' ||
    plan.path !== '/v1.3/ad/create/' ||
    !obj(plan.body) ||
    !Array.isArray(plan.body.creatives)
  )
    return;
  if (!plan.body.creatives.some((c: unknown) => obj(c) && c.identity_type === 'CUSTOMIZED_USER')) return;
  const group = values
    .flatMap(v => (obj(v) && obj(v.data) && Array.isArray(v.data.list) ? v.data.list : []))
    .find(
      (r: JsonObject) =>
        String(r?.adgroup_id) === String((plan.body as JsonObject).adgroup_id) && Object.hasOwn(r, 'placement_type'),
    ) as JsonObject | undefined;
  if (!group) return;
  const tiktok =
    group.placement_type === 'PLACEMENT_TYPE_AUTOMATIC' ||
    (Array.isArray(group.placements) && group.placements.includes('PLACEMENT_TIKTOK'));
  if (tiktok)
    throw new MirrorError(
      'TIKTOK_CUSTOM_IDENTITY_PLACEMENT',
      'Ad group ' +
        group.adgroup_id +
        ' delivers on TikTok (' +
        (group.placement_type === 'PLACEMENT_TYPE_AUTOMATIC'
          ? 'automatic placement'
          : 'TikTok is a selected placement') +
        '). TikTok no longer accepts new non-Spark ads with a CUSTOMIZED_USER identity there; use a Spark Ads identity (TT_USER or BC_AUTH_TT) or an ad group that delivers only on Pangle or Global App Bundle.',
      {adgroup_id: group.adgroup_id, field: 'creatives.identity_type'},
    );
}
