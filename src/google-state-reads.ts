/**
 * Google Ads' state reads of a reviewed mutation no family plans (ARC-01 phase B, wave 4c: its adapter's
 * `writes.snapshots`, moved verbatim from src/write-snapshots.ts, which asks it where it named Google Ads): the targets
 * of its updates and removals with the fields they change, the customer of a create, and each existing parent.
 */
import type {CompiledRequest, JsonObject} from './types.js';
import type {ReferencedMoney, StateReadBuilder} from './provider-adapter.js';
import {normalizeAccount} from './account-id.js';
import {googleAdsCustomers} from './google-version.js';
import {gaqlMessageLeaves, gaqlUnreadLeaves} from './google-gaql.js';
import {object, fail, snake} from './write-common.js';

/** The resources of the mutations above that have a name of their own (an ad group ad and a criterion have none: they are named by what they hold). */
const hasName = new Set(['asset', 'campaign', 'ad_group', 'campaign_budget', 'ad', 'asset_group']);

/**
 * The bidding schemes of a campaign (r25-google-rmf-fixes-2, 2026-12-10, field report RMF M.98): the messages of `campaign` that are also
 * members of `campaign.bidding_strategy_type`, in upper case, in the pinned v25 document (a test compares this list with it). A mask path that names one is read with `campaign.bidding_strategy_type`, which says which scheme the campaign has; a scheme that
 * is an empty message has no other field to say it. Each has a row of the evidence of which of its fields Google lists as selectable on campaign (src/google-gaql.ts; a test pins
 * that all sixteen are covered).
 */
export const campaignBiddingSchemes: ReadonlySet<string> = new Set([
  'commission',
  'fixed_cpm',
  'manual_cpa',
  'manual_cpc',
  'manual_cpm',
  'manual_cpv',
  'maximize_conversion_value',
  'maximize_conversions',
  'percent_cpc',
  'target_cpa',
  'target_cpc',
  'target_cpm',
  'target_cpv',
  'target_impression_share',
  'target_roas',
  'target_spend',
]);

/** The resource each mutate collection of the reads below writes. */
const stateResources: Readonly<Record<string, string>> = {
  assets: 'asset',
  campaigns: 'campaign',
  adGroups: 'ad_group',
  adGroupAds: 'ad_group_ad',
  campaignBudgets: 'campaign_budget',
  ads: 'ad',
  assetGroups: 'asset_group',
  campaignCriteria: 'campaign_criterion',
  adGroupCriteria: 'ad_group_criterion',
};
/** A path of an update mask is a dotted name: nothing else is read, or said of. */
const maskName = /^[A-Za-z][A-Za-z0-9_.]*$/;

/**
 * What the state read selects for one path of an update mask (r25-google-rmf-fixes-3, RMF M.98 again). A path that names a message is read through the fields the
 * repository holds Google's own selectable list for (the bidding schemes of a campaign, src/google-gaql.ts) and, for a bidding scheme, through
 * `campaign.bidding_strategy_type`, which says which scheme the campaign has (an empty scheme has no field to say it): Google refuses the message itself in SELECT
 * (RMF M.98, PROHIBITED_FIELD_IN_SELECT_CLAUSE), and a field it does not list as selectable on the resource (`campaign.maximize_conversions.cpc_bid_ceiling_micros`)
 * in the same way. A message nothing is listed for gives no field at all, and so does a field Google refuses on campaign: the review reads the base fields of the
 * target and says that the before value is not read (`googleStateReadNotices`). A value, a list of messages and a field inside a message are read as they are.
 */
function maskFields(resource: string, path: string): string[] {
  const full = resource + '.' + path,
    inside = gaqlMessageLeaves(full);
  if (inside)
    return resource === 'campaign' && campaignBiddingSchemes.has(path)
      ? [...inside, 'campaign.bidding_strategy_type']
      : inside;
  return gaqlUnreadLeaves(full).length ? [] : [full];
}

export function googleStateReads(plan: CompiledRequest, base: StateReadBuilder): CompiledRequest[] {
  const id = normalizeAccount(plan.gateway, plan.accountId!),
    body = object(plan.body);
  const kind = plan.path.match(/\/([^/]+):mutate$/)?.[1];
  if (!kind || !Object.hasOwn(stateResources, kind))
    fail('WRITE_CONTRACT_UNAVAILABLE', 'This Google mutation has no implemented state-read contract.');
  const resource = stateResources[kind!]!,
    snapshots: CompiledRequest[] = [],
    // The name of what the request edits is read with it (R2.5 r25-approval-fields, the owner's friction report B6): the review's summary line names the object.
    fields = new Set([resource + '.resource_name', ...(hasName.has(resource) ? [resource + '.name'] : [])]),
    names: string[] = [];
  for (const op of body.operations) {
    const record = object(op.update),
      name = op.remove ?? record.resource_name ?? record.resourceName;
    if (name !== undefined) {
      if (typeof name !== 'string' || !new RegExp('^customers/' + id + '/' + kind + '/[0-9~_-]+$').test(name))
        fail('ACCOUNT_SCOPE_MISMATCH', 'Google mutation resource does not match the selected customer/type.');
      names.push(name);
    }
    if (op.update) {
      const mask = op.update_mask ?? op.updateMask;
      if (typeof mask !== 'string' || !mask) fail('MISSING_UPDATE_MASK', 'Updates require an explicit field mask.');
      for (const f of mask.split(',')) {
        if (!maskName.test(f)) fail('INVALID_UPDATE_MASK', 'Invalid field mask.');
        // A mask path that names a message (`maximize_conversions`) is read through the fields of it that Google lists as selectable on the resource, never the
        // message (RMF M.98, 2026-12-10, PROHIBITED_FIELD_IN_SELECT_CLAUSE), and a field Google refuses on the resource is not selected (maskFields).
        for (const leaf of maskFields(resource, snake(f))) fields.add(leaf);
        // A campaign moved to another shared budget: the amount of the budget it leaves, beside the amount of the one it moves to (read below).
        if (resource === 'campaign' && snake(f) === 'campaign_budget')
          for (const budget of ['resource_name', 'amount_micros']) fields.add('campaign_budget.' + budget);
      }
    }
    if (op.remove) {
      const deletionFields: Record<string, string[]> = {
        asset: ['name', 'type'],
        campaign: ['name', 'status', 'campaign_budget', 'advertising_channel_type'],
        ad_group: ['name', 'status', 'campaign', 'cpc_bid_micros'],
        ad_group_ad: ['status', 'ad.id', 'ad.final_urls'],
        // The budget's status is what a removal's read-back compares (/status REMOVED: r25-fr-live-gaps g4, the lead's live check of 2026-11-28 read it as missing).
        // reference_count is Google's number of campaigns actively using the budget (v25 CampaignBudget.reference_count, .mirror/VENDOR/google-ads-v25.json): g2.
        campaign_budget: ['name', 'status', 'amount_micros', 'delivery_method', 'reference_count'],
        ad: ['name', 'final_urls'],
        asset_group: ['name', 'status', 'campaign'],
      };
      for (const f of deletionFields[resource] ?? []) fields.add(resource + '.' + f);
    }
  }
  const search = (query: string) => base(googleAdsCustomers + id + '/googleAds:search', {}, {query}, 'POST');
  if (names.length)
    snapshots.push(
      search(
        'SELECT ' +
          [...fields].join(', ') +
          ' FROM ' +
          resource +
          ' WHERE ' +
          resource +
          '.resource_name IN (' +
          names.map(n => "'" + n + "'").join(', ') +
          ')',
      ),
    );
  if (body.operations.some((op: JsonObject) => op.create))
    snapshots.push(search('SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1'));
  const parents: Record<string, {kind: string; fields: string}> = {
    campaign_budget: {
      kind: 'campaignBudgets',
      fields: 'campaign_budget.resource_name, campaign_budget.amount_micros',
    },
    campaign: {kind: 'campaigns', fields: 'campaign.resource_name, campaign.status, campaign.campaign_budget'},
    // The campaign's status too: a new ad may start ENABLED only under a paused ad group or campaign.
    ad_group: {
      kind: 'adGroups',
      fields: 'ad_group.resource_name, ad_group.status, ad_group.campaign, campaign.status',
    },
  };
  const seen = new Set<string>();
  for (const op of body.operations)
    for (const [field, parent] of Object.entries(parents)) {
      const record = object(op.create ?? op.update),
        name = record[field] ?? record[field.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())];
      if (name === undefined || seen.has(name)) continue;
      if (typeof name !== 'string' || !new RegExp('^customers/' + id + '/' + parent.kind + '/[0-9]+$').test(name))
        fail(
          'INVALID_PARENT_RESOURCE',
          'Parent resources must exist in the selected customer. Create temporary resources in a separate review.',
        );
      seen.add(name);
      snapshots.push(
        search('SELECT ' + parent.fields + ' FROM ' + field + ' WHERE ' + field + ".resource_name IN ('" + name + "')"),
      );
    }
  if (!snapshots.length) fail('WRITE_CONTRACT_UNAVAILABLE', 'Each operation must contain create, update or remove.');
  return snapshots;
}

/**
 * What the reads above leave out of a review, said in words (r25-google-rmf-fixes-3, RMF M.98 again; the provider's `writes.snapshotNotices`): a mask path that names
 * a message is read only through the fields Google lists as selectable on the resource, and a message nothing is listed for, or a field Google refuses on campaign,
 * is not read, so the before state shows no value for it. One notice for the whole request, naming each such field once (a message nothing is listed for by its path,
 * not by the many fields it holds), or undefined when the reads leave nothing out. It reads nothing, refuses nothing and asks for no flag. Total: any request that
 * is no update of a kind these reads serve has none.
 */
export function googleStateReadNotices(plan: CompiledRequest): JsonObject[] | undefined {
  const kind = plan.path.match(/\/([^/]+):mutate$/)?.[1],
    operations = object(plan.body).operations;
  if (!kind || !Object.hasOwn(stateResources, kind) || !Array.isArray(operations)) return undefined;
  const resource = stateResources[kind]!,
    left = new Set<string>();
  for (const op of operations) {
    const update = object(op),
      mask = update.update ? (update.update_mask ?? update.updateMask) : undefined;
    for (const f of typeof mask === 'string' ? mask.split(',') : []) {
      if (!maskName.test(f)) continue;
      const full = resource + '.' + snake(f),
        unread = gaqlUnreadLeaves(full);
      if (unread.length) for (const name of gaqlMessageLeaves(full)?.length === 0 ? [full] : unread) left.add(name);
    }
  }
  return left.size
    ? [
        {
          effect: 'before_value_not_read',
          reason:
            'The review reads no before value for ' +
            [...left].join(', ') +
            ': Google refuses a read that selects a field it does not list as selectable on that resource, and AMCP selects only fields it holds that evidence for (the bidding schemes of a campaign). The update is not held back.',
          next_action:
            'To see what the update replaces there, read the fields Google lists under it with a Google Ads search before approving.',
        },
      ]
    : undefined;
}

/**
 * A campaign moved to another shared budget (`campaign_budget` in the mask of a campaign update) changes the one amount it spends from: the
 * amount of the budget it moves to (read as the parent of the update, above) against the amount of the budget it leaves (read with the
 * campaign), both in the review's state (`writes.referencedMoney`, r25-mf-caps review F4). A budget whose amount the review did not read
 * is named in `unsupported`: the move cannot be judged.
 */
export function googleReferencedBudget(
  plan: CompiledRequest,
  state: unknown,
): {amounts: ReferencedMoney[]; old: ReferencedMoney[]; unsupported: string[]} | undefined {
  if (!/\/campaigns:mutate$/.test(plan.path)) return undefined;
  const operations: unknown[] = Array.isArray((plan.body as JsonObject)?.operations)
    ? ((plan.body as JsonObject).operations as unknown[])
    : [];
  const either = (o: JsonObject, camel: string) => o[camel] ?? o[camel.replace(/[A-Z]/g, c => '_' + c.toLowerCase())];
  const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
  const amountOf = new Map<string, string>(),
    budgetOf = new Map<string, string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 12 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(x => walk(x, depth + 1));
    const o = v as JsonObject,
      budget = either(o, 'campaignBudget'),
      campaign = o.campaign;
    if (isObject(budget) && typeof either(budget, 'resourceName') === 'string')
      amountOf.set(String(either(budget, 'resourceName')), String(either(budget, 'amountMicros')));
    if (
      isObject(campaign) &&
      typeof either(campaign, 'resourceName') === 'string' &&
      typeof either(campaign, 'campaignBudget') === 'string'
    )
      budgetOf.set(String(either(campaign, 'resourceName')), String(either(campaign, 'campaignBudget')));
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(state, 0);
  const out = {amounts: [] as ReferencedMoney[], old: [] as ReferencedMoney[], unsupported: [] as string[]};
  operations.forEach((op, i) => {
    if (!isObject(op) || !isObject(op.update)) return;
    const mask = String(op.updateMask ?? op.update_mask ?? '')
        .split(',')
        .map(f => snake(f.trim())),
      target = either(op.update, 'campaignBudget'),
      campaign = either(op.update, 'resourceName');
    if (!mask.includes('campaign_budget') || typeof target !== 'string' || typeof campaign !== 'string') return;
    const path = '/body/operations/' + i + '/update/campaign_budget',
      to = amountOf.get(target),
      leaving = budgetOf.get(campaign),
      from = leaving === undefined ? undefined : amountOf.get(leaving),
      money = (where: string, amount: string): ReferencedMoney => ({
        path: where,
        key: 'amount_micros',
        amount: Number(amount),
        decimal: amount,
        resource: campaign,
      });
    if (to === undefined || !/^\d+$/.test(to)) out.unsupported.push(path);
    else out.amounts.push(money(path, to));
    if (from !== undefined && /^\d+$/.test(from)) out.old.push(money('/state/' + campaign + '/campaign_budget', from));
  });
  return out;
}
