import {MirrorError} from './errors.js';
import {narrowingExempt, parentReading, validateGooglePausedParents} from './google-paused-parents.js';
import {refuseShoppingLanguage, validateGoogleTargetingState} from './google-targeting-writes.js';
import type {
  Classify,
  PolicyAmounts,
  ReadBuilder,
  ReviewedFamily,
  VerificationRead,
  WriteShape,
} from './reviewed-family.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import {snake} from './write-common.js';
import {googleBatch} from './google-batched-reads.js';
import {currencyText, minimumUnitMicros} from './budget-units.js';
import {googleRejectionIsNonApplied} from './google-write-rejection.js';
import {
  assertPmaxBuild,
  assertPmaxExistingAssets,
  assertPmaxExistingCampaigns,
  pmaxExistingAssets,
  pmaxImpact,
  type PmaxOp,
} from './google-pmax-build.js';
import {defineFamily, readOf} from './family-kit.js';
import {
  assertChainWithin,
  chainLimits,
  holdsTempName,
  parseTempName,
  standIn,
  type TempName,
} from './google-temp-names.js';
import {
  assertBuildTreeBids,
  assertBuildTrees,
  assertTreeCampaigns,
  buildTreeImpact,
  buildTreeReads,
  pmaxBuildNode,
  pmaxTreeKey,
  shoppingBuildNode,
  type BuildTreeOp,
} from './google-build-trees.js';
import {isValidateOnlyKey, validateOnlySentence, type TreeNode} from './google-tree.js';
import {googleStateReads} from './google-state-reads.js';
import {normalizeAccount} from './account-id.js';
import {googleAdsCustomers} from './google-version.js';
import {violationSet} from './violation-set.js';
import type {CreatedLookup, CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';
import {
  groupEditExpected,
  groupEditImpact,
  groupEditOperation,
  groupEditOps,
  groupEditOutcome,
  groupEditPrerequisites,
  groupEditQueries,
  groupEditServes,
  groupLinksObserved,
  groupLinksOf,
  groupLinksState,
  linksQuery,
  validateGroupLinks,
  type GroupEdit,
} from './google-asset-group-edit.js';

/**
 * All-or-nothing Google builds (the owner's item 5 and decision 1, 2026-09-29): one reviewed `googleAds:mutate` that
 * creates a budget, campaign, criteria, ad groups, keywords and ads together. The pinned v25 contract
 * (GoogleAdsService.Mutate): with partialFailure false, "all operations will be carried out in one transaction if and
 * only if they are all valid"; a resource created with a temporary name (a negative number where the server allocates
 * the ID) can be referenced by later operations of the same request, each temporary number unique.
 *
 * Nothing in a build is reviewed less than the same resources created one service at a time. Each operation is
 * checked as the one-operation request its own service would receive (write-shape.ts, targeting, paused parents),
 * with temporary names standing in as positive IDs for those checks only; the request Google receives is the one
 * reviewed. Existing parents are read at prepare and execute. A new campaign starts PAUSED; its children may start
 * ENABLED under it. Every created resource is read back and compared with what was sent, temporary names replaced by
 * the names Google returned. Only creates of eleven resource types are accepted: the six of a Search build, and text assets,
 * asset groups, asset-group asset links and signals of a Performance Max build (google-pmax-build.ts, CMP-07), and the nodes
 * of a product tree (google-build-trees.ts, R2.5 M3): a Performance Max retail tree (L2-09) and the listing group criteria of a
 * Standard Shopping ad group (G5), which share the criteria operation with keywords and are told apart by their `listing_group`. Updates and removals of
 * resources that exist are the edit half (`editOperations`, below), which the same request may hold beside its creates.
 */
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
interface OpType {
  /** The service collection (the one-service path is customers/{id}/{kind}:mutate). */
  kind: string;
  /** The GAQL resource and the result field of MutateOperationResponse. */
  resource: string;
  result: string;
  /** The one-service action this operation is checked as. */
  action: string;
  /** Whether a create may carry a temporary resource_name that later operations reference. */
  temp?: true;
  /**
   * Whether every operation of the type is a node of a Performance Max listing group tree (R2.5 M3, L2-09): its resource_name is
   * a composite temporary name, `-g~-n`, naming the asset group the build creates, and it is checked with the other nodes of its
   * tree, not as a one-service create. An ad group criterion is a node of a Standard Shopping tree only when it carries a
   * `listing_group` (G5, `-ag~-n`), so for that type it is each operation's `node` that says so.
   */
  tree?: true;
  /**
   * Whether the operation of the type only updates: the pinned v25 `AdOperation` (AdService.MutateAds) takes `update` and `update_mask` and has no `create` and no `remove`
   * (R2.5 r25-google-ad-edits-mixed): an ad is created inside the `ad_group_ad_operation` that holds it and is removed with it.
   */
  updateOnly?: true;
  /** Fields that reference a parent, and the parent's collection. */
  refs: Record<string, string>;
}
const types: Record<string, OpType> = {
  campaign_budget_operation: {
    kind: 'campaignBudgets',
    resource: 'campaign_budget',
    result: 'campaignBudgetResult',
    action: 'campaign_budget_mutate_campaign_budgets',
    temp: true,
    refs: {},
  },
  campaign_operation: {
    kind: 'campaigns',
    resource: 'campaign',
    result: 'campaignResult',
    action: 'campaign_mutate_campaigns',
    temp: true,
    refs: {campaign_budget: 'campaignBudgets'},
  },
  campaign_criterion_operation: {
    kind: 'campaignCriteria',
    resource: 'campaign_criterion',
    result: 'campaignCriterionResult',
    action: 'campaign_criterion_mutate_campaign_criteria',
    refs: {campaign: 'campaigns'},
  },
  ad_group_operation: {
    kind: 'adGroups',
    resource: 'ad_group',
    result: 'adGroupResult',
    action: 'ad_group_mutate_ad_groups',
    temp: true,
    refs: {campaign: 'campaigns'},
  },
  ad_group_criterion_operation: {
    kind: 'adGroupCriteria',
    resource: 'ad_group_criterion',
    result: 'adGroupCriterionResult',
    action: 'ad_group_criterion_mutate_ad_group_criteria',
    refs: {ad_group: 'adGroups'},
  },
  ad_group_ad_operation: {
    kind: 'adGroupAds',
    resource: 'ad_group_ad',
    result: 'adGroupAdResult',
    action: 'ad_group_ad_mutate_ad_group_ads',
    refs: {ad_group: 'adGroups'},
  },
  // An existing ad's own fields, for example its final URLs (AdService.MutateAds, r25-google-ad-edits-mixed): an update of an ad that exists, never a
  // create or a removal (updateOnly). The ad is the creative; the ad group ad that holds it is the association (status), edited with ad_group_ad_operation.
  ad_operation: {
    kind: 'ads',
    resource: 'ad',
    result: 'adResult',
    action: 'ad_mutate_ads',
    updateOnly: true,
    refs: {},
  },
  // Performance Max (CMP-07, google-pmax-build.ts): text assets, an asset group under the build's own PMax campaign,
  // the links to its minimum assets and its signals, all in the one request Google requires for them.
  asset_operation: {
    kind: 'assets',
    resource: 'asset',
    result: 'assetResult',
    action: 'asset_mutate_assets',
    temp: true,
    refs: {},
  },
  asset_group_operation: {
    kind: 'assetGroups',
    resource: 'asset_group',
    result: 'assetGroupResult',
    action: 'asset_group_mutate_asset_groups',
    temp: true,
    refs: {campaign: 'campaigns'},
  },
  asset_group_asset_operation: {
    kind: 'assetGroupAssets',
    resource: 'asset_group_asset',
    result: 'assetGroupAssetResult',
    action: 'asset_group_asset_mutate_asset_group_assets',
    refs: {asset_group: 'assetGroups', asset: 'assets'},
  },
  asset_group_signal_operation: {
    kind: 'assetGroupSignals',
    resource: 'asset_group_signal',
    result: 'assetGroupSignalResult',
    action: 'asset_group_signal_mutate_asset_group_signals',
    refs: {asset_group: 'assetGroups'},
  },
  // A Performance Max retail tree in the same build as its asset group (R2.5 M3, L2-09; src/google-build-trees.ts).
  [pmaxTreeKey]: {
    kind: 'assetGroupListingGroupFilters',
    resource: 'asset_group_listing_group_filter',
    result: 'assetGroupListingGroupFilterResult',
    action: 'asset_group_listing_group_filter_mutate_asset_group_listing_group_filters',
    tree: true,
    refs: {asset_group: 'assetGroups'},
  },
};
// A build is one chain linked by temporary names: AMCP bounds it at 1,000 operations (Q28, owner 2026-11-15: no raise of
// Google's 25 for independent operations), and a longer one is refused as TEMP_ID_CHAIN_TOO_LONG, never split.
const maxOperations = chainLimits.build;
const snakeKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(snakeKeys)
    : object(v)
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [snake(k), snakeKeys(x)]))
      : v;
function invalid(message: string, field: string, extra: JsonObject = {}): never {
  throw new MirrorError('INVALID_GOOGLE_BUILD', message, {field, ...extra});
}
export function googleAtomicKind(plan: CompiledRequest) {
  return (
    plan.gateway === 'google_ads_native_action' &&
    plan.method === 'POST' &&
    /^\/v\d+\/customers\/\d+\/googleAds:mutate$/.test(plan.path)
  );
}
interface Op {
  index: number;
  key: string;
  type: OpType;
  /** The create record, keys in snake_case. */
  create: JsonObject;
  /** Its temporary name, when later operations reference it. */
  temp?: string;
  /** The node of a listing group tree that a tree operation creates (R2.5 M3, L2-09). */
  node?: TreeNode;
}
/** The request's account and its body, in snake_case, once the envelope is known to hold mutate_operations and partial_failure alone. */
function envelope(plan: CompiledRequest): {account: string; body: JsonObject} {
  const account = /\/customers\/(\d+)\//.exec(plan.path)![1]!,
    body = snakeKeys(plan.body) as JsonObject;
  // r25-violations-waves-3a: every broken rule of the envelope at once, in the old order; the body object is the guard.
  const set = violationSet('INVALID_GOOGLE_BUILD', [], true);
  if (set.rule('payload', () => !object(body) && invalid('Send the build as {mutate_operations: [...]}.', 'payload'))) {
    const unknown = Object.keys(body).filter(k => !['mutate_operations', 'partial_failure'].includes(k));
    // validate_only has a sentence of its own, which names what validates a review (r25-fr-listings, the owner's friction report A3).
    const validating = unknown.find(isValidateOnlyKey);
    if (validating)
      set.rule(validating, () =>
        invalid(validateOnlySentence, validating, {
          allowed: ['mutate_operations', 'partial_failure'],
          instead: 'provider_check',
        }),
      );
    // The sentence above names the validate_only key, so the list below holds the other keys.
    const others = unknown.filter(k => !isValidateOnlyKey(k));
    const firstOther = others[0];
    if (firstOther !== undefined)
      set.rule(firstOther, () =>
        invalid(
          'A build takes mutate_operations and optionally partial_failure: false; ' +
            others.join(', ') +
            ' is not accepted.',
          firstOther,
          {allowed: ['mutate_operations', 'partial_failure']},
        ),
      );
    set.rule('partial_failure', () => {
      if (body.partial_failure !== undefined && body.partial_failure !== false)
        invalid('A build is all or nothing: partial_failure must be false or omitted.', 'partial_failure');
    });
  }
  set.done();
  return {account, body};
}
/**
 * The refusal of an operation that is no create where a build creates (r25-fr-listings, the owner's friction report A3: four mixed removals and
 * creations were refused here, while the one-service action accepted them). The route is the one-service action of the operation's own type, which
 * the build already names for checking each of its creates (`type.action`). Updates and removals of the six types of an edit build never get here
 * (R2.5 M5, L2-10: editOperations takes them); what does is an edit of any other type, and an operation that is no create, update or remove.
 */
function notACreate(index: number, key: string, type: OpType, inner: unknown): never {
  const where = 'mutate_operations[' + index + ']',
    refuse = (message: string, field: string, extra: JsonObject = {}): never =>
      invalid(message, field, {operation: index, ...extra});
  const kind = object(inner) ? (['remove', 'update'] as const).find(k => inner[k] !== undefined) : undefined,
    route = 'google_ads_v23_' + type.action;
  const message =
    where +
    '.' +
    key +
    ' must be {create: {...}}: a build creates resources, and updates and removals are reviewed on their own.';
  if (kind)
    refuse(
      message +
        ' Send this ' +
        kind +
        ' with ' +
        route +
        ' (amcp_write prepare)' +
        // Said of a listing group only: a remove or an update of an ad group criterion does not say whether it is one (a keyword is not), and the
        // asset group filter is (the Opus review, S4).
        (type.tree
          ? '; its review of a product tree takes the removals and the creations of one tree in one request.'
          : '.'),
      where + '.' + key,
      {kind, route},
    );
  return refuse(message, where + '.' + key);
}
/**
 * The creates of a request, checked for everything that does not depend on another service's rules. Its updates and removals are the edit half
 * (`editOperations`), which a request may hold beside the creates (r25-google-ad-edits-mixed): they are passed over here, and every create keeps its
 * index in `mutate_operations`.
 */
function operations(plan: CompiledRequest): Op[] {
  const {account, body} = envelope(plan);
  const list = body.mutate_operations;
  assertChainWithin(list, maxOperations, plan.action, 'mutate_operations');
  if (!Array.isArray(list) || !list.length || list.length > maxOperations)
    invalid(
      'A build has 1–' + maxOperations + ' operations; this one has ' + (Array.isArray(list) ? list.length : 0) + '.',
      'mutate_operations',
    );
  const created = new Map<string, OpType>(),
    numbers = new Set<string>(),
    // The simple form only: a reference to a resource the build creates (R2.5 M3: the grammar is google-temp-names.ts).
    simpleTemp = (name: unknown): TempName | undefined => {
      const t = parseTempName(name);
      return t && !t.parent ? t : undefined;
    };
  return list.flatMap((raw: unknown, index: number): Op[] => {
    if (editPart(raw)) return [];
    const where = 'mutate_operations[' + index + ']';
    // Every refusal of an operation names it (L2-07): its index in the build, and the field it is about.
    function refuse(message: string, field: string, extra: JsonObject = {}): never {
      return invalid(message, field, {operation: index, ...extra});
    }
    if (!object(raw) || Object.keys(raw).length !== 1 || !types[Object.keys(raw)[0]!])
      refuse(where + ' must be exactly one of ' + Object.keys(types).join(', ') + '.', where, {
        allowed: Object.keys(types),
      });
    const key = Object.keys(raw)[0]!,
      type = types[key]!,
      inner = raw[key];
    if (type.updateOnly)
      refuse(
        where +
          '.' +
          key +
          ' updates an ad that exists with {update: {resource_name, ...fields}, update_mask: "<the fields>"} and nothing else: AdService has no create and no removal. Create an ad inside an ad_group_ad_operation create (its ad field holds it), and remove it with the ad group ad.',
        where + '.' + key,
        {route: 'ad_group_ad_operation'},
      );
    if (!object(inner) || Object.keys(inner).join() !== 'create' || !object(inner.create))
      notACreate(index, key, type, inner);
    const create = inner.create as JsonObject,
      name = create.resource_name;
    let temp: string | undefined, node: TreeNode | undefined;
    // A node of a product tree is a Performance Max filter, or an ad group criterion that carries a listing group (R2.5 M3, G5).
    if (type.tree) node = pmaxBuildNode(account, index, create);
    else if (type.kind === 'adGroupCriteria' && create.listing_group !== undefined)
      node = shoppingBuildNode(account, index, create);
    if (node) {
      // A node of a tree: named `-g~-n` or `-ag~-n` after the asset group or ad group the build creates (checked with its parse), or unnamed.
      if (name !== undefined) {
        const own = parseTempName(name)!;
        if (numbers.has(own.number))
          refuse(
            'Each temporary name needs its own negative number; -' + own.number + ' is used twice.',
            where + '.' + key + '.create.resource_name',
          );
        numbers.add(own.number);
        temp = name as string;
      }
    } else if (name !== undefined) {
      const own = simpleTemp(name),
        m = own && own.customer === account && own.collection === type.kind ? own : undefined;
      if (!type.temp || !m)
        refuse(
          where +
            '.' +
            key +
            '.create.resource_name must be a temporary name, customers/' +
            account +
            '/' +
            type.kind +
            '/-N' +
            (type.temp
              ? ''
              : ', and only budgets, campaigns, ad groups, assets and asset groups take one; the nodes of a product tree take the composite form, named after their new asset group (-g~-n) or ad group (-ag~-n)') +
            '.',
          where + '.' + key + '.create.resource_name',
        );
      if (numbers.has(m.number))
        refuse(
          'Each temporary name needs its own negative number; -' + m.number + ' is used twice.',
          where + '.' + key + '.create.resource_name',
        );
      numbers.add(m.number);
      temp = name as string;
    }
    for (const [field, parentKind] of Object.entries(type.refs)) {
      const ref = create[field];
      if (ref === undefined) continue;
      if (typeof ref === 'string' && simpleTemp(ref)) {
        if (created.get(ref)?.kind !== parentKind)
          refuse(
            where +
              '.' +
              key +
              '.create.' +
              field +
              ' names ' +
              ref +
              ', which no earlier operation of this build creates as one of its ' +
              parentKind +
              '. A temporary name must be created before it is used.',
            where + '.' + key + '.create.' + field,
          );
      } else if (
        typeof ref !== 'string' ||
        !new RegExp('^customers/' + account + '/' + parentKind + '/[1-9][0-9]*$').test(ref)
      )
        refuse(
          where +
            '.' +
            key +
            '.create.' +
            field +
            ' must name one of this customer’s ' +
            parentKind +
            ', or a temporary one created earlier in the build.',
          where + '.' + key + '.create.' + field,
        );
    }
    // Any other resource name stays in this customer and is not temporary.
    // A tree node also names its parent node, with a temporary name (the tree check reads it): a Performance Max filter in its
    // parent_listing_group_filter, a Shopping criterion inside its listing group.
    const shoppingNode = !!node && !type.tree && object(create.listing_group),
      exempt = [
        ...Object.keys(type.refs),
        ...(type.tree ? ['parent_listing_group_filter'] : []),
        ...(shoppingNode ? ['listing_group.parent_ad_group_criterion'] : []),
      ],
      rest = {
        ...create,
        resource_name: undefined,
        ...Object.fromEntries(exempt.filter(f => !f.includes('.')).map(f => [f, undefined])),
        ...(shoppingNode
          ? {listing_group: {...(create.listing_group as JsonObject), parent_ad_group_criterion: undefined}}
          : {}),
      },
      text = JSON.stringify(rest);
    if (holdsTempName(rest))
      refuse(
        where + ': temporary names are accepted only in ' + (exempt.join(', ') || 'resource_name') + '.',
        where + '.' + key,
      );
    if ([...text.matchAll(/"customers\/([^"/]+)\//g)].some(m => m[1] !== account))
      refuse(where + ' names a resource of another customer.', where + '.' + key);
    if (temp) created.set(temp, type);
    return [{index, key, type, create, temp, ...(node ? {node} : {})}];
  });
}
/**
 * The atomic edit half of a build (R2.5 M5, L2-10; owner's M5 release 2026-11-29): `googleAds:mutate` operations that update and remove resources of one
 * account that exist. Each operation is `{update, update_mask}` or `{remove}` of one of six types, whose one-service reviews take edits (campaign budgets,
 * campaigns, ad groups, ad group ads, asset groups, and, update only, ads: AdService has no removal); each is checked as that review would check it
 * (`singleEdit` through the write-shape stage, and its state read), so nothing is reviewed less than the same change sent one service at a time, and the
 * build is only one request, with the state of each type read once. A request holds an edit when it holds an update or a removal.
 *
 * It may hold creates beside them (r25-google-ad-edits-mixed, the owner's friction of 2026-12-08). The M5 split had refused the mix (drafter's call 4 of the
 * M5 split, 2026-11-29: creates are one build and edits another, which a plan sequences) because Google's acceptance of both in one `googleAds:mutate` was
 * UNVERIFIED. The pinned v25 document says it of GoogleAdsService.Mutate: "Mutate operations create, update, or remove resources" in "atomic transactions
 * with multiple types of resources" (.mirror/VENDOR/google-ads-v25.json), and the default validate-only check at prepare puts the whole request to Google
 * before anything is sent. The review of a mixed request is the union of the two reviews: every hook asks both halves (`operations` for the creates,
 * `editOperations` for the edits, each operation by its index in `mutate_operations`). No combination is refused as such: the pinned document states no rule
 * for a mix beyond the temporary names (created before they are used, each number once), so what Google refuses of one it refuses to the validate-only check, in
 * its own words. Its latency note asks that a request group its operations by resource type, which the guide says and nothing here enforces. The mutate shape
 * is Google's `MutateOperation` with `campaign_operation: {update, update_mask}` and `{remove}` (the pinned v25 discovery document, as the one-service
 * reviews send them).
 */
/**
 * The edit of an existing Performance Max asset group a request is (R2.5 M5, owner friction F5; src/google-asset-group-edit.ts), or undefined. Asked first by every hook: its
 * removals and its links to an existing group are no create and no edit of the six types.
 */
function groupEdit(plan: CompiledRequest): GroupEdit | undefined {
  const {account, body} = envelope(plan);
  if (!Array.isArray(body.mutate_operations)) return undefined;
  const edit = groupEditOps(account, body.mutate_operations);
  if (edit && edit.ops.length > maxOperations)
    invalid(
      'A build has 1–' + maxOperations + ' operations; this one has ' + edit.ops.length + '.',
      'mutate_operations',
    );
  return edit;
}
const editKinds = ['campaigns', 'campaignBudgets', 'adGroups', 'adGroupAds', 'assetGroups', 'ads'];
/**
 * The fields of an ad that no update sets, as the pinned v25 `Ad` message marks them: "Immutable." (name, text_ad, image_ad, expanded_dynamic_search_ad,
 * legacy_app_install_ad; resource_name is the target) and "Output only." (id, type, added_by_google_ads, system_managed_resource_source; `readOnly` in the
 * document), and the ad types AdService.MutateAds documents as not updatable: "Updating ads is not supported for TextAd, ExpandedDynamicSearchAd, GmailAd and
 * ImageAd" (the method's own text). ImageAd keeps `synthetic_content_info`: the `Ad` message allows that field for IMAGE_AD ads (its own description), which
 * the method's sentence does not mention.
 */
const adFixed = [
    'name',
    'text_ad',
    'image_ad',
    'expanded_dynamic_search_ad',
    'legacy_app_install_ad',
    'id',
    'type',
    'added_by_google_ads',
    'system_managed_resource_source',
  ],
  adFixedLeaves = (leaves: string[]) => leaves.filter(f => adFixed.some(i => f === i || f.startsWith(i + '.'))),
  adTypesNotUpdatable = ['TEXT_AD', 'EXPANDED_DYNAMIC_SEARCH_AD', 'GMAIL_AD', 'IMAGE_AD'],
  adSyntheticOnly = (mask: string[]) => mask.every(f => /^synthetic_content_info(\.|$)/.test(f));
/** The operation of a request that updates or removes (its key, type and record), or undefined for a create or an operation that is none of them. */
function editPart(raw: unknown): {key: string; type: OpType; inner: JsonObject} | undefined {
  const key = object(raw) && Object.keys(raw).length === 1 ? Object.keys(raw)[0]! : undefined,
    type = key !== undefined ? types[key] : undefined,
    inner = key !== undefined && object(raw) ? raw[key] : undefined;
  return key !== undefined && type && object(inner) && (inner.update !== undefined || inner.remove !== undefined)
    ? {key, type, inner}
    : undefined;
}
interface EditOp {
  index: number;
  key: string;
  type: OpType;
  mode: 'update' | 'remove';
  /** The resource it edits, which exists. */
  name: string;
  /** What an update sets, in snake_case, without its resource_name (empty for a removal). */
  record: JsonObject;
  /** The mask of an update, in snake_case: exactly the leaves of `record`. */
  mask: string[];
}
/** Every leaf of a record by its path: nested messages by path, a list or a scalar as one leaf (as the one-service read-back selects them). */
const leafValues = (value: JsonObject, prefix = ''): [string, unknown][] =>
  Object.entries(value).flatMap(([k, v]) =>
    object(v) ? leafValues(v, prefix + k + '.') : [[prefix + k, v] as [string, unknown]],
  );
const editNames = (type: OpType, account: string) =>
  new RegExp(
    '^customers/' +
      account +
      '/' +
      type.kind +
      '/[1-9][0-9]*' +
      (type.kind === 'adGroupAds' ? '~[1-9][0-9]*' : '') +
      '$',
  );
/**
 * The edit operations of a request, or undefined when it holds none (a build of creates only). Refuses what is no valid edit, naming the operation. The creates
 * a request holds beside them are the other half (`operations`), and each edit keeps its index in `mutate_operations`.
 */
function editOperations(plan: CompiledRequest): EditOp[] | undefined {
  const {account, body} = envelope(plan);
  if (!Array.isArray(body.mutate_operations)) return undefined;
  const list: unknown[] = body.mutate_operations,
    parts = list.map(editPart);
  if (!parts.some(p => p)) return undefined;
  parts.forEach((p, i) => {
    if (p && !editKinds.includes(p.type.kind)) notACreate(i, p.key, p.type, p.inner);
  });
  assertChainWithin(list, maxOperations, plan.action, 'mutate_operations');
  if (list.length > maxOperations)
    invalid('A build has 1–' + maxOperations + ' operations; this one has ' + list.length + '.', 'mutate_operations');
  const seen = new Set<string>();
  return parts.flatMap((part, index): EditOp[] => {
    if (!part) return [];
    const {key, type, inner} = part,
      at = 'mutate_operations[' + index + '].' + key,
      refuse = (message: string, field: string, extra: JsonObject = {}): never =>
        invalid(message, field, {operation: index, ...extra});
    // An ad has no removal (the pinned v25 AdOperation takes update and update_mask only, so the Discovery check refuses a `remove` before this): it goes with the ad group ad that holds it.
    const mode = inner.remove !== undefined ? 'remove' : 'update',
      shape = Object.keys(inner).sort().join();
    if (
      mode === 'remove'
        ? shape !== 'remove' || typeof inner.remove !== 'string'
        : shape !== 'update,update_mask' || !object(inner.update)
    )
      refuse(
        at +
          (mode === 'remove'
            ? ' removes with {remove: "<resource name>"} and nothing else.'
            : ' updates with {update: {resource_name, ...fields}, update_mask: "<the fields, comma-separated>"} and nothing else: the mask is required.'),
        at,
      );
    const update = (object(inner.update) ? inner.update : {}) as JsonObject,
      name = mode === 'remove' ? inner.remove : update.resource_name;
    if (typeof name !== 'string' || !editNames(type, account).test(name)) {
      const foreign =
        typeof name === 'string' && /^customers\/\d+\//.test(name) && !name.startsWith('customers/' + account + '/');
      refuse(
        foreign
          ? at + ' names a resource of another customer.'
          : at +
              (/^[aeiou]/.test(type.resource) ? ' must name an ' : ' must name a ') +
              type.resource +
              ' that exists in this customer (customers/' +
              account +
              '/' +
              type.kind +
              '/' +
              (type.kind === 'adGroupAds' ? '<ad group id>~<ad id>' : '<id>') +
              '); an edit takes no temporary name.',
        at + (mode === 'update' ? '.update.resource_name' : '.remove'),
      );
    }
    if (seen.has(name))
      refuse(
        at +
          ' edits ' +
          name +
          ', which another operation of this build edits too; each resource is edited once per build.',
        at,
      );
    seen.add(name);
    const {resource_name: _name, ...record} = update;
    if (mode === 'update') {
      if (holdsTempName(record)) refuse(at + ': an edit takes no temporary name.', at + '.update');
      if ([...JSON.stringify(record).matchAll(/"customers\/([^"/]+)\//g)].some(m => m[1] !== account))
        refuse(at + ' names a resource of another customer.', at + '.update');
    }
    const leaves = leafValues(record)
        .map(([path]) => path)
        .sort(),
      mask =
        mode === 'update' && typeof inner.update_mask === 'string'
          ? inner.update_mask.split(',').map(f => snake(f.trim()))
          : [];
    if (mode === 'update') {
      if (!leaves.length) refuse(at + '.update sets no field.', at + '.update');
      if (JSON.stringify([...mask].sort()) !== JSON.stringify(leaves))
        refuse(
          at +
            '.update_mask must equal the fields the update sets, nothing more and nothing less (' +
            leaves.join(', ') +
            '); it is ' +
            (mask.join(', ') || 'empty') +
            '.',
          at + '.update_mask',
          {update_mask: mask, fields: leaves},
        );
      // The fields the pinned v25 `Ad` message marks Immutable or Output only: Google refuses a mask that names one, so it is refused here, before any read.
      const fixed = type.kind === 'ads' ? adFixedLeaves(leaves) : [];
      if (fixed.length)
        refuse(
          at +
            '.update_mask names ' +
            fixed.join(', ') +
            ', which Google documents as Immutable or Output only on an ad: it is set when the ad is created, or by Google. The other fields of an ad, such as final_urls, are updated with an update_mask that names them; an ad of a different kind is a new ad in its ad group.',
          at + '.update_mask',
          {fields: fixed, not_updatable_fields: adFixed},
        );
      // A campaign moved to another shared budget is judged against both budgets' amounts: its one-service review reads them (src/google-state-reads.ts).
      if (type.kind === 'campaigns' && leaves.includes('campaign_budget'))
        refuse(
          at +
            '.update moves the campaign to another budget; send that change with google_ads_v23_campaign_mutate_campaigns (amcp_write prepare), whose review reads both budgets.',
          at + '.update.campaign_budget',
          {route: 'google_ads_v23_campaign_mutate_campaigns'},
        );
    }
    return [{index, key, type, mode, name, record: record as JsonObject, mask} satisfies EditOp];
  });
}
/** The one-operation request its own service would receive for this edit (the write-shape stage and the prerequisites check it as that). */
function singleEdit(plan: CompiledRequest, op: EditOp): CompiledRequest {
  return {
    ...plan,
    action: plan.action.replace(/google_ads_mutate$/, op.type.action),
    path: plan.path.replace(/googleAds:mutate$/, op.type.kind + ':mutate'),
    body: {operations: [editOperationOf(op)]},
  };
}
const editOperationOf = (op: EditOp): JsonObject =>
  op.mode === 'remove'
    ? {remove: op.name}
    : {update: {resource_name: op.name, ...op.record}, update_mask: op.mask.join(',')};
/** The rows of the review's state, keys in snake_case. */
const stateRows = (state: unknown): JsonObject[] =>
  (Array.isArray(state) ? state : [])
    .flatMap(s => (object(s) && Array.isArray(s.results) ? s.results : []))
    .map(r => snakeKeys(r) as JsonObject);
/** Two readings of one resource, in one record: the fields of each, the later one's where both name a leaf. */
const mergeReadings = (a: JsonObject, b: JsonObject): JsonObject =>
  Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [
      k,
      object(a[k]) && object(b[k]) ? mergeReadings(a[k], b[k]) : (b[k] ?? a[k]),
    ]),
  );
/**
 * The row the review read for an edit's target, or undefined. A request that creates under its target as well reads it twice (once as the parent of the creates,
 * once as the target of the edit: r25-google-ad-edits-mixed), and the edit sees both readings as one record.
 */
const targetRow = (rows: JsonObject[], op: EditOp): JsonObject | undefined =>
  rows
    .map(r => r[op.type.resource])
    .filter((v): v is JsonObject => object(v) && v.resource_name === op.name)
    .reduce<JsonObject | undefined>((all, v) => (all ? mergeReadings(all, v) : v), undefined);
/** The customer (currency and time zone), which every build reads once, whatever it holds. */
const customerRead = (plan: CompiledRequest, classify: Classify): CompiledRequest =>
  search(classify, plan, 'SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1');
/** The state of every target, one read per resource type (the customer's read, which a build reads once, is `customerRead`). */
function editReads(plan: CompiledRequest, classify: Classify, ops: EditOp[]): CompiledRequest[] {
  const reads: CompiledRequest[] = [];
  for (const kind of editKinds) {
    const mine = ops.filter(o => o.type.kind === kind);
    if (!mine.length) continue;
    const resource = mine[0]!.type.resource,
      group = {
        ...plan,
        path: plan.path.replace(/googleAds:mutate$/, kind + ':mutate'),
        body: {operations: mine.map(editOperationOf)},
      };
    // The one-service reads of the same operations (src/google-state-reads.ts), which already name every target of the type in one query; the status
    // is added so that a target that was removed since is refused here, not at Google. An ad has no status (its GAQL resource has none: the ad group ad
    // holds it), so its read adds the ad's type instead, which says whether Google can update it (adTypesNotUpdatable).
    const extra = resource === 'ad' ? 'ad.type' : resource + '.status';
    for (const read of googleStateReads(group, (_path, _query, readBody) => {
      const query = String((readBody as JsonObject).query);
      return search(
        classify,
        plan,
        query.includes(' FROM ' + resource + ' WHERE ') && !query.includes(extra)
          ? query.replace(' FROM ', ', ' + extra + ' FROM ')
          : query,
      );
    }))
      reads.push(read);
  }
  return reads;
}
/** What the state says of each target: it exists and is not removed. */
function editPrerequisites(plan: CompiledRequest, state: unknown[], ops: EditOp[]) {
  const rows = stateRows(state);
  for (const op of ops) {
    const row = targetRow(rows, op),
      at = 'mutate_operations[' + op.index + '].' + op.key;
    if (!row || row.status === 'REMOVED')
      throw new MirrorError(
        'INVALID_GOOGLE_BUILD',
        'mutate_operations[' +
          op.index +
          ']: ' +
          op.name +
          (row ? ' is REMOVED, so it cannot be edited.' : ' was not found in this customer.'),
        {
          operation: op.index,
          field: at + (op.mode === 'update' ? '.update.resource_name' : '.remove'),
          ...(row ? {status: 'REMOVED'} : {}),
        },
      );
    // An ad of a type AdService documents as not updatable, by the type the review read (the Discovery text of ads:mutate; an unread type is left to Google's validate-only check).
    const adType = op.type.kind === 'ads' ? row.type : undefined;
    if (
      typeof adType === 'string' &&
      adTypesNotUpdatable.includes(adType) &&
      !(adType === 'IMAGE_AD' && adSyntheticOnly(op.mask))
    )
      throw new MirrorError(
        'INVALID_GOOGLE_BUILD',
        'mutate_operations[' +
          op.index +
          ']: ' +
          op.name +
          ' is a ' +
          adType +
          ' ad, and Google documents that AdService does not update that type ("Updating ads is not supported for TextAd, ExpandedDynamicSearchAd, GmailAd and ImageAd"). Create the ad you want in its ad group (ad_group_ad_operation) and remove or pause this one, in the same build.',
        {operation: op.index, field: at + '.update.resource_name', ad_type: adType, not_updatable: adTypesNotUpdatable},
      );
    const one = singleEdit(plan, op);
    try {
      validateGooglePausedParents(one, [...state]);
      validateGoogleTargetingState(one, [...state]);
    } catch (e) {
      if (e instanceof MirrorError)
        throw new MirrorError(e.code, 'mutate_operations[' + op.index + ']: ' + e.message, buildDetails(e.details, op));
      throw e;
    }
  }
}
/** `current` and `next` are micros as decimal strings: an amount that is not a whole number of micros, or not read, is never a decrease. */
const raises = (current: unknown, next: unknown): boolean =>
  !/^\d+$/.test(String(current ?? '')) ||
  !/^\d+$/.test(String(next ?? '')) ||
  BigInt(String(next)) > BigInt(String(current));
/**
 * Whether an edit build changes what spends, so that it asks for spend_change_confirmed (the owner, 2026-11-25: a decrease is always allowed). Asked
 * for an ENABLED status, a money field above the value the review read (a budget's amount, an ad group's bid), any field that is not a name, a status
 * or one of those two (fail closed: such a field may change what serves), and a removal of a budget that a campaign uses. A name, a PAUSED status and
 * an amount at most the one read ask nothing, and neither does any edit of an ad's own fields (below). With no state the answer is yes.
 */
function editNeedsSpend(ops: EditOp[], state: readonly unknown[]): boolean {
  const rows = stateRows(state);
  return ops.some(op => {
    const row = targetRow(rows, op);
    if (op.mode === 'remove')
      return op.type.kind === 'campaignBudgets' && ![0, '0'].includes(row?.reference_count as 0 | '0');
    // An ad's own fields (final URLs, tracking, creative) move no budget, no bid and no status: the pinned v25 `Ad` has no money field and no status (the
    // status is the ad group ad's, whose own edit still asks), so an ad edit asks no spend_change_confirmed (r25-google-ad-edits-mixed; the owner's rule).
    if (op.type.kind === 'ads') return false;
    return leafValues(op.record).some(([path, value]) =>
      path === 'name'
        ? false
        : path === 'status'
          ? value !== 'PAUSED'
          : path === 'amount_micros' || path === 'cpc_bid_micros'
            ? raises(row?.[path], value)
            : true,
    );
  });
}
/**
 * Whether a create build starts anything that serves at once (Q1, owner 2026-11-15; R2.5 M5 row 32): an operation that starts ENABLED, or a positive
 * ad group criterion that names no status, whose parents are not read PAUSED. A parent the build creates is judged by its own status (PAUSED covers every
 * child under it), an existing one by the row the review read; one that was not read serves. A build that creates its own PAUSED campaign asks none.
 */
function buildServesAtOnce(ops: Op[], state: readonly unknown[]): boolean {
  const rows = stateRows(state),
    // The review S1-1: a positive criterion of a campaign or of an ad group serves as soon as it exists, whatever its status says, unless its parent reads
    // PAUSED; only a negative one narrows delivery (googleTargetingWidens, the rule of the one-service route).
    startsLive = (op: Op) =>
      op.create.status === 'ENABLED' ||
      (['adGroupCriteria', 'campaignCriteria'].includes(op.type.kind) && op.create.negative !== true);
  const parentLive = (ref: unknown): boolean => {
    if (typeof ref !== 'string') return true;
    const own = ops.find(o => o.temp === ref);
    if (own) return serves(own);
    const adGroup = rows.find(r => object(r.ad_group) && r.ad_group.resource_name === ref),
      campaign = rows.find(r => object(r.campaign) && r.campaign.resource_name === ref);
    return (
      parentReading(
        adGroup
          ? [
              object(adGroup.ad_group) ? adGroup.ad_group.status : undefined,
              object(adGroup.campaign) ? adGroup.campaign.status : undefined,
            ]
          : [object(campaign?.campaign) ? campaign!.campaign.status : undefined],
      ) !== 'paused'
    );
  };
  const serves = (op: Op): boolean =>
    startsLive(op) &&
    ['campaign', 'ad_group', 'asset_group'].every(f => !(f in op.type.refs) || parentLive(op.create[f]));
  return ops.some(serves);
}
/** An edit was applied: the result at its index names the resource it edited. */
const editApplied = (op: EditOp, r: unknown): boolean =>
  object(r) && object(r[op.type.result]) && r[op.type.result].resourceName === op.name;
/** The edit build's impact: each operation, with the values the review read before and the ones it sets. */
function editImpact(ops: EditOp[], state: unknown[]): JsonObject {
  const rows = stateRows(state),
    shown = 100,
    count: Record<string, number> = {};
  for (const op of ops) count[op.mode + ' ' + op.type.resource] = (count[op.mode + ' ' + op.type.resource] ?? 0) + 1;
  return {
    build: {
      operations: ops.length,
      edits: count,
      all_or_nothing: true,
      changes: ops.slice(0, shown).map(op => {
        const row = targetRow(rows, op);
        return {
          operation: op.index,
          [op.type.resource]: op.name,
          action: op.mode,
          ...(op.mode === 'update'
            ? {
                fields: leafValues(op.record).map(([field, after]) => ({
                  field,
                  before: row ? (leafValues(row).find(([p]) => p === field)?.[1] ?? null) : null,
                  after,
                })),
              }
            : {}),
        };
      }),
      ...(ops.length > shown ? {changes_omitted: ops.length - shown} : {}),
      enabled: ops.filter(o => o.record.status === 'ENABLED').length,
      removes: ops.filter(o => o.mode === 'remove').length,
    },
    meaning:
      'One request: Google applies every update and removal or none. Each operation is checked as its own service would check it, against the state read of its target, and read back once applied.',
  };
}
/** The edit build's read-backs: each updated field of each target, or the REMOVED status of a removed one (batched per resource type by the verifier). */
function editVerification(plan: CompiledRequest, ops: EditOp[], classify: Classify): VerificationRead[] {
  return ops.map(op => {
    const resource = op.type.resource,
      fields =
        op.mode === 'remove'
          ? [resource + '.resource_name', resource + '.status']
          : [...new Set([resource + '.resource_name', ...leafValues(op.record).map(([f]) => resource + '.' + f)])],
      read = search(
        classify,
        plan,
        'SELECT ' +
          fields.join(', ') +
          ' FROM ' +
          resource +
          ' WHERE ' +
          resource +
          ".resource_name IN ('" +
          op.name +
          "')",
      );
    // A removal reads absence as removed, per ID (as the one-service review's read-back does, src/google-ads-adapter.ts).
    if (op.mode === 'remove')
      read.googleState = {resource, names: [op.name], allowMissing: true, removedAsAbsent: true};
    return {
      read,
      batch: googleBatch(read, op.name),
      expected: op.mode === 'remove' ? {status: 'REMOVED'} : op.record,
      id: op.name,
    };
  });
}
/** The budgets an edit build changes, in micros, for the owner's spending caps, each with the amount the review read for it. */
function editPolicyAmounts(ops: EditOp[], state: unknown): PolicyAmounts | undefined {
  const rows = stateRows(state),
    budgets = ops.filter(
      o => o.type.kind === 'campaignBudgets' && o.mode === 'update' && o.record.amount_micros !== undefined,
    );
  if (!budgets.length) return undefined;
  return {
    creating: false,
    amounts: budgets.map(op => ({
      path: '/mutate_operations/' + op.index + '/campaign_budget_operation/update/amount_micros',
      key: 'amount_micros:' + op.name,
      amount: Number(op.record.amount_micros),
      decimal: String(op.record.amount_micros),
    })),
    old: budgets.flatMap(op => {
      const held = targetRow(rows, op)?.amount_micros;
      return /^\d+$/.test(String(held ?? ''))
        ? [
            {
              path: '/state/' + op.name + '/amount_micros',
              key: 'amount_micros:' + op.name,
              amount: Number(held),
              decimal: String(held),
            },
          ]
        : [];
    }),
  };
}
/** Temporary names stand in as positive IDs for the one-service checks, which accept existing resources only (google-temp-names.ts). */
const withStandIns = (v: unknown): unknown =>
  typeof v === 'string' && parseTempName(v)
    ? standIn(v)
    : Array.isArray(v)
      ? v.map(withStandIns)
      : object(v)
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withStandIns(x)]))
        : v;
/**
 * A refusal's details as a build spells them (R2.5 M3 merge, the lead's decision on the trees review's answer 5, with targeting's S3-1): in a
 * build `operation` is the index in `mutate_operations`, and `field` is the path in the build's own payload, in snake_case, with the
 * operation's key: `mutate_operations[i].<operation_key>.create.<path>`. A one-operation check names its field in its own request
 * (`operations[0].create.<path>`), relative to the create (`status`) or not at all, so:
 * - a field that already starts with `mutate_operations` is left alone (pmax's own refusals and the trees' node refusals spell it);
 * - `operations[0]` becomes `mutate_operations[<i>].<key>`, the rest of the path kept;
 * - a bare relative field becomes `mutate_operations[<i>].<key>.create.<field>`;
 * - a refusal with no field gets `mutate_operations[<i>].<key>`.
 * The message keeps its prefix `mutate_operations[i]: ` (the callers add it).
 */
export function buildDetails(details: JsonObject, op: {index: number; key: string}): JsonObject {
  const at = 'mutate_operations[' + op.index + '].' + op.key,
    field = details.field;
  const spelled =
    typeof field !== 'string' || field === ''
      ? at
      : field.startsWith('mutate_operations')
        ? field
        : field.startsWith('operations[0]')
          ? at + field.slice('operations[0]'.length)
          : at + '.create.' + field;
  return {...details, field: spelled, operation: op.index};
}
/** The one-operation request this operation's own service would receive. */
function single(plan: CompiledRequest, op: Op): CompiledRequest {
  const {resource_name: _, ...create} = withStandIns(op.create) as JsonObject;
  return {
    ...plan,
    action: plan.action.replace(/google_ads_mutate$/, op.type.action),
    path: plan.path.replace(/googleAds:mutate$/, op.type.kind + ':mutate'),
    body: {operations: [{create}]},
  };
}
const pmaxOps = (ops: Op[]): PmaxOp[] =>
  ops.map(o => ({index: o.index, kind: o.type.kind, create: o.create, ...(o.temp ? {temp: o.temp} : {})}));
/** What the build's trees need of its operations (google-build-trees.ts). */
const treeOps = (ops: Op[]): BuildTreeOp[] =>
  ops.map(o => ({
    index: o.index,
    kind: o.type.kind,
    create: o.create,
    ...(o.temp ? {temp: o.temp} : {}),
    ...(o.node ? {node: o.node} : {}),
  }));
export function assertGoogleAtomicBuild(plan: CompiledRequest, _gateway: () => void, shape: WriteShape) {
  if (groupEdit(plan)) return;
  const edits = editOperations(plan) ?? [];
  // Each edit, as the one-operation request its own service would receive (R2.5 M5, L2-10): nothing is checked less than one service at a time.
  for (const op of edits)
    try {
      shape(singleEdit(plan, op));
    } catch (e) {
      if (e instanceof MirrorError)
        throw new MirrorError(e.code, 'mutate_operations[' + op.index + ']: ' + e.message, buildDetails(e.details, op));
      throw e;
    }
  const ops = operations(plan);
  if (!ops.length) return;
  // Performance Max minimums and structure, before any request (CMP-07).
  assertPmaxBuild(pmaxOps(ops));
  // Each tree of the build is complete, as the tree review requires of the tree it edits (R2.5 M3, L2-09). A tree operation is no
  // one-operation request: a single node would fail the tree rules, so the tree is checked whole, and its node is not checked alone.
  assertBuildTrees(treeOps(ops));
  // R2.5 M3 live finding F4 (package r25-m3-live): a unit that bids needs its bid under a Manual CPC campaign the build creates (no request).
  assertBuildTreeBids(treeOps(ops));
  for (const op of ops) {
    if (op.node) continue;
    try {
      shape(single(plan, op));
      // R2.5 M3 live finding F3 (package r25-m3-live): a language criterion on a SHOPPING campaign is refused by Google. The campaign this build
      // creates names its channel in its own create, so that case is refused here, with no request; a campaign that exists is read, and
      // refused with the same sentence in googleAtomicPrerequisites (the rule of the targeting family, src/google-targeting-writes.ts).
      if (op.type.kind === 'campaignCriteria' && object(op.create.language)) {
        const campaign = ops.find(
          o => o.type.kind === 'campaigns' && o.temp !== undefined && o.temp === op.create.campaign,
        );
        if (campaign?.create.advertising_channel_type === 'SHOPPING') refuseShoppingLanguage(0);
      }
    } catch (e) {
      // The same refusal, naming the operation it came from and the path of the field in the build (buildDetails).
      if (e instanceof MirrorError)
        throw new MirrorError(e.code, 'mutate_operations[' + op.index + ']: ' + e.message, buildDetails(e.details, op));
      throw e;
    }
  }
}
const search = (classify: Classify, plan: CompiledRequest, query: string): CompiledRequest =>
  classify(
    readOf(plan, {
      action: 'AMCP_STATE_READ',
      method: 'POST',
      path: plan.path.replace(/googleAds:mutate$/, 'googleAds:search'),
      query: {},
      body: {query},
    }),
  );
const parentFields: Record<string, string> = {
  campaignBudgets: 'campaign_budget.resource_name, campaign_budget.amount_micros',
  // R2.5 M3: the campaign's channel, brand-guideline mode and Merchant Center account (G1, G5, L2-09, G6), the ad group's type; r25-m3-live
  // (F4) adds its bidding strategy, which a Standard Shopping tree needs (assertBuildTreeBids). The merge
  // adds, once, on `campaigns` and on `adGroups`, the campaign's Demand Gen level (demand_gen_campaign_settings.upgraded_targeting), which
  // targeting's round 2 reads for an existing campaign: explicit true is the ad-group level, explicit false the campaign level, and a value
  // the row does not carry (or carries as anything else) decides nothing, so neither form is refused and the default validate-only decides.
  campaigns:
    'campaign.resource_name, campaign.status, campaign.campaign_budget, campaign.advertising_channel_type, campaign.brand_guidelines_enabled, campaign.shopping_setting.merchant_id, campaign.bidding_strategy_type, campaign.demand_gen_campaign_settings.upgraded_targeting',
  adGroups:
    'ad_group.resource_name, ad_group.status, ad_group.campaign, ad_group.type, campaign.status, campaign.advertising_channel_type, campaign.demand_gen_campaign_settings.upgraded_targeting',
};
const resourceOf: Record<string, string> = {
  campaignBudgets: 'campaign_budget',
  campaigns: 'campaign',
  adGroups: 'ad_group',
};
/** The customer (currency and time zone), and every existing parent the build names. */
export function googleAtomicSnapshots(
  plan: CompiledRequest,
  _stateRead: ReadBuilder,
  classify: Classify,
): CompiledRequest[] {
  const own = groupEdit(plan);
  if (own) {
    const reads = [customerRead(plan, classify)];
    for (const q of groupEditQueries(own)) {
      const read = search(classify, plan, q.query);
      if (q.links) Object.assign(read, {googleGroupEditLinks: {group: own.group}});
      reads.push(read);
    }
    return reads;
  }
  // The union of both halves' reads (r25-google-ad-edits-mixed): the customer once, then the existing parents and assets the creates name, then the state
  // of each edit's target, one read per resource type. A read the two halves both ask for is sent once.
  const edits = editOperations(plan) ?? [],
    reads = [customerRead(plan, classify)],
    seen = new Set<string>(),
    ops = operations(plan);
  for (const op of ops)
    for (const [field, kind] of Object.entries(op.type.refs)) {
      const ref = op.create[field];
      // Existing assets are read together below; an existing asset group is refused before any read.
      if (typeof ref !== 'string' || /\/-\d+$/.test(ref) || seen.has(ref) || !resourceOf[kind]) continue;
      seen.add(ref);
      const resource = resourceOf[kind]!;
      reads.push(
        search(
          classify,
          plan,
          'SELECT ' +
            parentFields[kind] +
            ' FROM ' +
            resource +
            ' WHERE ' +
            resource +
            ".resource_name IN ('" +
            ref +
            "')",
        ),
      );
    }
  // The existing images, logos and videos a Performance Max build links: each must exist with the type its link needs.
  const assets = ops.length ? [...pmaxExistingAssets(pmaxOps(ops)).keys()].sort() : [];
  if (assets.length)
    reads.push(
      search(
        classify,
        plan,
        'SELECT asset.resource_name, asset.type FROM asset WHERE asset.resource_name IN (' +
          assets.map(a => "'" + a + "'").join(', ') +
          ')',
      ),
    );
  if (!edits.length) return reads;
  const once = new Set<string>();
  return [...reads, ...editReads(plan, classify, edits)].filter(read => {
    const key = read.path + '\0' + JSON.stringify(read.body);
    return once.has(key) ? false : !!once.add(key);
  });
}
/**
 * The paused-parent and targeting rules of each operation's own service, on the state read for existing parents and
 * on the build's own records for temporary ones: a temporary campaign's status is the one this build sends.
 */
export function googleAtomicPrerequisites(plan: CompiledRequest, state: unknown[]) {
  const own = groupEdit(plan);
  if (own) return groupEditPrerequisites(own, state);
  // Both halves, one after the other, on the one state the union of their reads gave (r25-google-ad-edits-mixed).
  const edits = editOperations(plan) ?? [],
    ops = operations(plan);
  if (edits.length) editPrerequisites(plan, state, edits);
  if (ops.length) createPrerequisites(plan, state, ops);
}
function createPrerequisites(plan: CompiledRequest, state: unknown[], ops: Op[]) {
  const rows = state.flatMap(s => (object(s) && Array.isArray(s.results) ? s.results : [])).filter(object),
    // A campaign the build names: the one it creates (its own create) or an existing one (the row read for it).
    campaignOf = (name: unknown): {status?: unknown; channel?: unknown; upgraded?: unknown} => {
      const own = ops.find(o => o.temp === name);
      if (own) {
        // R2.5 M3 round 2, S2-1 (the lead's correction of 2026-11-19): a campaign AMCP creates itself says in its own create whether
        // upgraded targeting is on, and the field left out is Google's default, true. That is the only place the default applies: the
        // value of an existing campaign is what its row says, and a row without it is unknown (the merge adds the field to the rows
        // a build reads for its existing campaigns).
        const settings = own.create.demand_gen_campaign_settings,
          given = object(settings) ? settings.upgraded_targeting : undefined;
        return {
          status: own.create.status,
          channel: own.create.advertising_channel_type,
          upgraded: typeof given === 'boolean' ? given : true,
        };
      }
      const row = rows.find(r => object(r.campaign) && (r.campaign.resourceName ?? r.campaign.resource_name) === name),
        campaign = row ? (row.campaign as JsonObject) : undefined,
        settings = campaign?.demandGenCampaignSettings ?? campaign?.demand_gen_campaign_settings;
      return {
        status: campaign?.status,
        channel: campaign?.advertisingChannelType ?? campaign?.advertising_channel_type,
        upgraded: object(settings) ? (settings.upgradedTargeting ?? settings.upgraded_targeting) : undefined,
      };
    },
    statusOf = (name: unknown): unknown => campaignOf(name).status,
    // The Demand Gen settings a campaign row carries for the targeting rules (only a Demand Gen campaign's level is asked for).
    settingsOf = (c: {channel?: unknown; upgraded?: unknown}): JsonObject =>
      c.channel === 'DEMAND_GEN' && c.upgraded !== undefined
        ? {demandGenCampaignSettings: {upgradedTargeting: c.upgraded}}
        : {},
    built: JsonObject[] = [];
  for (const op of ops) {
    if (!op.temp) continue;
    // R2.5 M3, G6: a campaign row also carries its channel, which the targeting rules of its ad groups' criteria read (a
    // temporary ad group's own row takes the one of its campaign: the build's, or the existing campaign's read row).
    if (op.type.kind === 'campaigns')
      built.push({
        campaign: {
          resourceName: standIn(op.temp),
          status: op.create.status,
          advertisingChannelType: op.create.advertising_channel_type,
          ...settingsOf(campaignOf(op.temp)),
        },
      });
    if (op.type.kind === 'adGroups')
      built.push({
        adGroup: {resourceName: standIn(op.temp), status: op.create.status, campaign: withStandIns(op.create.campaign)},
        campaign: {
          status: statusOf(op.create.campaign),
          advertisingChannelType: campaignOf(op.create.campaign).channel,
          ...settingsOf(campaignOf(op.create.campaign)),
        },
      });
  }
  // Budget amounts in the customer's currency precision (WRT-07 Stage A): Google refuses an amount that is not a
  // multiple of the currency's smallest unit (NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT), so prepare refuses it first.
  const customer = rows.map(r => r.customer).find(object) as JsonObject | undefined,
    currency = customer?.currencyCode ?? customer?.currency_code,
    unit = minimumUnitMicros(currency);
  if (unit !== undefined)
    for (const op of ops) {
      if (op.type.kind !== 'campaignBudgets') continue;
      for (const field of ['amount_micros', 'total_amount_micros']) {
        const v = op.create[field];
        if ((typeof v !== 'string' && typeof v !== 'number') || !/^\d{1,19}$/.test(String(v))) continue;
        // One fixed sentence (translated on the website); the details show the amount as "500.5 JPY (500500000 micros)".
        if (BigInt(v) % unit !== 0n)
          throw new MirrorError(
            'BUDGET_PRECISION_INVALID',
            'A budget amount is not a multiple of the smallest unit of the account currency, which Google refuses (NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT). Round it to that unit: JPY and CLP budgets are whole amounts, USD budgets whole cents.',
            {
              operation: op.index,
              // The build field rule (the lead's review of the M3 merge, S4-2): the path in the build's own payload, with the operation's key.
              field: 'mutate_operations[' + op.index + '].' + op.key + '.create.' + field,
              requested: currencyText(BigInt(v), currency as string) + ' ' + currency + ' (' + v + ' micros)',
              currency,
              minimum_unit_micros: String(unit),
              minimum_unit: currencyText(unit, currency as string) + ' ' + currency,
            },
          );
      }
    }
  assertPmaxExistingAssets(pmaxOps(ops), rows);
  assertPmaxExistingCampaigns(pmaxOps(ops), rows);
  const states = [...state, {results: built}];
  for (const op of ops) {
    if (op.node) continue;
    const one = single(plan, op);
    try {
      validateGooglePausedParents(one, states);
      validateGoogleTargetingState(one, states);
    } catch (e) {
      // Targeting's own refusal (a bare field such as `status`) in the build's words: the operation and the path of the field (buildDetails).
      if (e instanceof MirrorError)
        throw new MirrorError(e.code, 'mutate_operations[' + op.index + ']: ' + e.message, buildDetails(e.details, op));
      throw e;
    }
  }
  // The campaign of each tree's asset group is a retail Performance Max campaign (R2.5 M3, L2-09).
  assertTreeCampaigns(treeOps(ops), rows);
  // The same, for a campaign that exists: its bidding strategy is in the row the review read (F4).
  assertBuildTreeBids(treeOps(ops), rows);
}
export function googleAtomicImpact(plan: CompiledRequest, state: unknown[] = []): JsonObject {
  const own = groupEdit(plan);
  if (own) return groupEditImpact(own, state);
  const edits = editOperations(plan) ?? [],
    ops = operations(plan);
  if (!ops.length) return editImpact(edits, state);
  const created = createImpact(ops);
  if (!edits.length) return created;
  // A request that creates and edits names both halves (r25-google-ad-edits-mixed): what it creates, and each update and removal with the values the review
  // read before and the ones it sets, in one build of every operation.
  const edited = editImpact(edits, state),
    createdBuild = created.build as JsonObject,
    editedBuild = edited.build as JsonObject;
  return {
    // `created` (by resource) and `edits` (by operation and resource) are the two halves' own counts; `operations` and `enabled` count both.
    build: {
      ...createdBuild,
      ...editedBuild,
      operations: ops.length + edits.length,
      enabled: Number(createdBuild.enabled) + Number(editedBuild.enabled),
    },
    meaning:
      'One request: Google creates every new resource and applies every update and removal, or none. Each is checked as its own service would check it (the creates against the state of the parents they name, the edits against the state read of their targets), and each is read back once applied.',
  };
}
function createImpact(ops: Op[]): JsonObject {
  const count: Record<string, number> = {};
  for (const op of ops) count[op.type.resource] = (count[op.type.resource] ?? 0) + 1;
  return {
    build: {
      operations: ops.length,
      created: count,
      all_or_nothing: true,
      budgets: ops
        .filter(o => o.type.kind === 'campaignBudgets')
        .map(o => ({name: o.create.name, amount_micros: o.create.amount_micros ?? null})),
      campaigns: ops
        .filter(o => o.type.kind === 'campaigns')
        .map(o => ({name: o.create.name, status: o.create.status})),
      enabled: ops.filter(o => o.create.status === 'ENABLED').length,
      ...(ops.some(o => o.type.kind === 'assetGroups') ? {asset_groups: pmaxImpact(pmaxOps(ops))} : {}),
      ...(ops.some(o => o.node) ? {trees: buildTreeImpact(treeOps(ops))} : {}),
    },
    // Q1's rule (owner 2026-11-15, R2.5 M3): a child may start ENABLED under the new PAUSED campaign, which stays the one activation, or
    // under an existing campaign, where it serves as soon as it is created if that campaign serves (it then needs the spend flag, and the
    // owner's allow_activation switch refuses it). Pinned by tests/m3-merge-joins.test.mjs (join 2).
    meaning:
      'One request: Google creates every resource or none. Each resource is checked as its own service would check it; children may start ENABLED under the new PAUSED campaign, which stays the one activation, or under an existing campaign, where an ENABLED child serves as soon as it is created if that campaign serves.',
  };
}
const responses = (result: JsonObject | TransportResult) => {
  const d = object(result.data) ? result.data : {};
  return Array.isArray(d.mutateOperationResponses) ? (d.mutateOperationResponses as unknown[]) : [];
};
/** A resource a build creates that Google keeps unique by name, and what it was created under. */
export interface BuildAnchor {
  /** The index of its operation. */
  op: number;
  /** The GAQL resource (campaign_budget, campaign, ad_group, asset_group) and its name in the request. */
  resource: string;
  name: string;
  /** Its temporary name, when later operations name it. */
  temp?: string;
  /** What it was created under: the field that names the parent, and what the request put there. */
  parent?: {field: string; ref: string};
}
/**
 * What the lookup of an uncertain build needs of its request (R2.5 M2, L2-13): the field each operation's result answers
 * in, and the resources the build creates that Google keeps unique by name. A campaign's name is unique among those not
 * removed, an ad group's and an asset group's within their campaign, and a budget's when it is shared (the default; an
 * unshared budget takes its name from its campaign, so its own proves nothing). A build is all or nothing, so finding the
 * set it named, each under the parent it gave it, is finding the build. Undefined for a request that is no valid build.
 */
export function googleBuildLookup(
  plan: CompiledRequest,
): {operations: {result: string; name?: string}[]; anchors: BuildAnchor[]; anchorTemps: string[]} | undefined {
  let ops: Op[], edits: EditOp[];
  try {
    edits = editOperations(plan) ?? [];
    ops = operations(plan);
  } catch {
    return undefined;
  }
  // A request of edits only has no resource to find by name (its own lookup, googleEditLookup, reads the fields it changed).
  if (!ops.length) return undefined;
  const parentOf: Record<string, string> = {
      campaigns: 'campaign_budget',
      adGroups: 'campaign',
      assetGroups: 'campaign',
    },
    anchored = new Set(['campaignBudgets', 'campaigns', 'adGroups', 'assetGroups']),
    anchors: BuildAnchor[] = [];
  for (const op of ops) {
    const name = op.create.name;
    if (!anchored.has(op.type.kind) || typeof name !== 'string' || !name) continue;
    if (op.type.kind === 'campaignBudgets' && op.create.explicitly_shared === false) continue;
    const field = parentOf[op.type.kind],
      ref = field ? op.create[field] : undefined;
    anchors.push({
      op: op.index,
      resource: op.type.resource,
      name,
      ...(op.temp ? {temp: op.temp} : {}),
      ...(field && typeof ref === 'string' ? {parent: {field, ref}} : {}),
    });
  }
  // One entry per operation of the request, at its index: a create answers with the resource found for it, an edit with the resource it edited (a build is all or
  // nothing, so finding what the creates made is finding the edits applied with them: r25-google-ad-edits-mixed).
  const slots: {result: string; name?: string}[] = [];
  for (const op of ops) slots[op.index] = {result: op.type.result};
  for (const op of edits) slots[op.index] = {result: op.type.result, name: op.name};
  return {
    operations: slots,
    anchors,
    anchorTemps: anchors.flatMap(a => (a.temp ? [a.temp] : [])),
  };
}
/** Every operation has its result, in order, naming a resource of its type in this customer. */
export function googleAtomicOutcome(plan: CompiledRequest, result: TransportResult): boolean {
  const own = groupEdit(plan);
  if (own) return groupEditOutcome(own, responses(result), plan.accountId!);
  // Each operation answers at its own index, creates and edits alike (r25-google-ad-edits-mixed).
  const edits = editOperations(plan) ?? [],
    ops = operations(plan),
    list = responses(result),
    account = plan.accountId;
  return (
    list.length === edits.length + ops.length &&
    edits.every(op => editApplied(op, list[op.index])) &&
    ops.every(op => {
      const r = list[op.index];
      const name = object(r) && object(r[op.type.result]) ? r[op.type.result].resourceName : undefined;
      return (
        typeof name === 'string' &&
        name.startsWith('customers/' + account + '/' + op.type.kind + '/') &&
        !/\/-\d+$/.test(name)
      );
    })
  );
}
// As the one-service read-back selects them (verification-reads.ts): nested fields by path, an empty message not at all.
const leaves = (value: JsonObject, prefix = ''): string[] =>
  Object.entries(value).flatMap(([k, v]) => (object(v) ? leaves(v, prefix + k + '.') : [prefix + k]));
/**
 * The asset automation settings a campaign of a build sent, as [type, status] pairs; undefined when there are none or a pair is not
 * well formed or a type is sent twice (the list is then compared whole, as every list is).
 */
function automationSent(value: unknown): [string, string][] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const pairs = value.map(e =>
    object(e) && typeof e.asset_automation_type === 'string' && typeof e.asset_automation_status === 'string'
      ? ([e.asset_automation_type, e.asset_automation_status] as [string, string])
      : undefined,
  );
  return pairs.every(p => p) && new Set(pairs.map(p => p![0])).size === pairs.length
    ? (pairs as [string, string][])
    : undefined;
}
/**
 * What a campaign's read-back shows of its asset automation settings beyond the entries the build sent (R2.5 field3 fix round, the lead's review
 * S2-1): Google lists the opt-in/out status of each automation type, so the check reports every type and status it lists, by enum-shaped
 * names only (the read is provider text kept in the receipt), without comparing the ones the build did not send.
 */
function automationObserved(actual: unknown): JsonObject | undefined {
  const list = object(actual) ? actual.asset_automation_settings : undefined;
  if (!Array.isArray(list)) return undefined;
  const byType = new Map<string, string[]>();
  for (const e of list)
    if (
      object(e) &&
      typeof e.asset_automation_type === 'string' &&
      typeof e.asset_automation_status === 'string' &&
      /^[A-Z][A-Z0-9_]{0,63}$/.test(e.asset_automation_type) &&
      /^[A-Z][A-Z0-9_]{0,31}$/.test(e.asset_automation_status)
    )
      byType.set(e.asset_automation_type, [...(byType.get(e.asset_automation_type) ?? []), e.asset_automation_status]);
  const shown = [...byType]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 100)
    .map(([type, statuses]) => [type, statuses.length === 1 ? statuses[0] : statuses.sort()]);
  return shown.length ? {provider_asset_automation: Object.fromEntries(shown)} : undefined;
}
/**
 * What the read-back of a new asset group says of how Google sees it, beyond what the build sent (R2.5 r25-fr-verify, the owner's friction B1: the Performance Max
 * "under review" label): the group's own status and ad strength, which the read selects (CMP-07) and a build never compared. ENABLED here is no promise of serving:
 * while Google reviews a group its status reads PENDING. Enum-shaped names only (the read is provider text kept in the receipt); reported, never compared.
 */
function assetGroupObserved(actual: unknown): JsonObject | undefined {
  const row = object(actual) ? actual : {},
    name = (value: unknown) => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : undefined),
    primary = name(row.primary_status),
    strength = name(row.ad_strength);
  return primary || strength
    ? {provider_status: {...(primary ? {primary_status: primary} : {}), ...(strength ? {ad_strength: strength} : {})}}
    : undefined;
}
/**
 * One read per created resource, of the fields sent, with temporary names replaced by the ones Google returned; a tree's nodes
 * are the exception: one read of each tree, by shape.
 */
export function googleAtomicVerification(
  plan: CompiledRequest,
  result: JsonObject,
  _before: unknown[],
  _verificationRead: ReadBuilder,
  classify: Classify,
): VerificationRead[] {
  const own = groupEdit(plan);
  if (own) {
    // One read of the group's links shows it as it now is, per field and by name (src/google-asset-group-edit.ts).
    const read = search(classify, plan, linksQuery(own.group));
    Object.assign(read, {googleGroupEditLinks: {group: own.group}});
    return [{read, expected: groupEditExpected(own, _before, responses(result)), id: own.group}];
  }
  // Both halves are read back (r25-google-ad-edits-mixed): each edit's updated fields, or its REMOVED status, and each created resource as Google named it
  // (a request's operations answer at their own indexes).
  const edits = editOperations(plan) ?? [],
    ops = operations(plan),
    list = responses(result),
    names = new Map<string, string>(),
    editedBack = edits.length ? editVerification(plan, edits, classify) : [];
  if (!ops.length) return editedBack;
  for (const op of ops) {
    const r = list[op.index];
    if (op.temp && object(r) && object(r[op.type.result])) names.set(op.temp, String(r[op.type.result].resourceName));
  }
  const real = (v: unknown): unknown =>
    typeof v === 'string' && names.has(v)
      ? names.get(v)
      : Array.isArray(v)
        ? v.map(real)
        : object(v)
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, real(x)]))
          : v;
  // R2.5 M3 live finding F1 (the lead's live evidence of 2026-11-20, a Standard Shopping build and the standard google_search recipe): Google
  // names a budget created with `explicitly_shared: false` after the campaign that uses it. A budget a build sent as "<name> budget" read
  // back as its campaign's name, "<name>", although Google had created exactly what was sent, so every build that creates such a budget
  // (every guided Google recipe does) ended in VERIFICATION_MISMATCH on /name, with every other resource verified. The name of that budget
  // is therefore neither read nor compared; every other field of it is. A shared budget (the default, or `explicitly_shared: true`) keeps
  // its own name, which stays compared, and so does the name of a non-shared budget that no campaign of the build uses, which nothing
  // renamed. (`googleBuildLookup` below leaves the name of a non-shared budget out of the uncertain-write lookup for the same reason.)
  const budgetsOfCampaigns = new Set(ops.filter(o => o.type.kind === 'campaigns').map(o => o.create.campaign_budget)),
    namedByItsCampaign = (op: Op): boolean =>
      op.type.kind === 'campaignBudgets' &&
      op.create.explicitly_shared === false &&
      op.temp !== undefined &&
      budgetsOfCampaigns.has(op.temp);
  const reads = ops.map(op => {
    const r = list[op.index],
      id = String(object(r) && object(r[op.type.result]) ? r[op.type.result].resourceName : ''),
      {resource_name: _, ...asSent} = real(op.create) as JsonObject,
      {name: _name, ...withoutName} = asSent,
      sent = namedByItsCampaign(op) ? withoutName : asSent,
      fields = [
        ...new Set([
          op.type.resource + '.resource_name',
          ...leaves(sent).map(f => op.type.resource + '.' + f),
          // A new asset group is read back with Google's own status and ad strength (CMP-07); only sent fields compare.
          ...(op.type.kind === 'assetGroups' ? ['asset_group.primary_status', 'asset_group.ad_strength'] : []),
        ]),
      ],
      // R2.5 field3 fix round, the lead's review S2-1: a campaign's asset automation settings are read by type. Google's field lists the opt-in/out
      // status of each AssetAutomationType (opting in to final URL expansion also enables text asset automation), so its read can list entries the
      // build never sent, and comparing the list whole answered VERIFICATION_MISMATCH for a campaign created exactly as sent. The field stays in the
      // read; every entry sent must be listed once with the status sent (the marker `amcp_asset_automation`, read from the row by googleObserved in
      // google-ads-adapter.ts), and what else Google lists is reported in the check, not compared.
      automation = op.type.kind === 'campaigns' ? automationSent(sent.asset_automation_settings) : undefined,
      {asset_automation_settings: _list, ...withoutList} = sent;
    const read = search(
      classify,
      plan,
      'SELECT ' +
        fields.join(', ') +
        ' FROM ' +
        op.type.resource +
        ' WHERE ' +
        op.type.resource +
        ".resource_name IN ('" +
        id +
        "')",
    );
    return {
      read,
      // The resources of one type are read back together, each judged on its own row (R2.5 M5, r25-m5-readbacks, L2-11).
      batch: googleBatch(read, id),
      expected: automation ? {...withoutList, amcp_asset_automation: Object.fromEntries(automation)} : sent,
      id,
      ...(automation
        ? {observe: automationObserved}
        : op.type.kind === 'assetGroups'
          ? {observe: assetGroupObserved}
          : {}),
    };
  });
  // A tree is read back whole, by shape, from the asset group Google created: its nodes have no read of their own (R2.5 M3, L2-09).
  return [
    ...reads.filter((_, i) => !ops[i]!.node),
    ...buildTreeReads(plan, treeOps(ops), name => real(name)).map(t => ({...t, read: classify(t.read)})),
    ...editedBack,
  ];
}
/** A build that starts anything ENABLED activates it, which an owner policy with allow_activation false forbids. */
export function googleAtomicActivates(plan: CompiledRequest, before?: unknown): boolean {
  // The review S1-2: a link added to a group that serves is an activation (the one-service route counts every link create); with no state, or a group that was
  // not read, it counts. A removal activates nothing.
  const own = groupEdit(plan);
  if (own) return own.ops.some(o => o.kind === 'add') && groupEditServes(own, Array.isArray(before) ? before : []);
  // Either half's activation is the request's (r25-google-ad-edits-mixed): an edit that enables, or a create that starts ENABLED or serves at once.
  if (editOperations(plan)?.some(op => op.record.status === 'ENABLED')) return true;
  const ops = operations(plan);
  if (!ops.length) return false;
  if (ops.some(op => op.create.status === 'ENABLED')) return true;
  // R2.5 M3, G8 (Q1, owner 2026-11-15): a positive criterion that names no status, added to an EXISTING ad group, starts ENABLED
  // (Google's default for a status left out is UNVERIFIED here, so it is read as ENABLED) now that a serving parent lets children
  // in. It counts unless the ad group or its campaign reads PAUSED in the state the review read. A criterion under an ad group
  // this build creates is covered by that ad group's own explicit status (which counts above, or is PAUSED), so it never newly counts.
  const rows = (Array.isArray(before) ? before : [])
    .flatMap(s => (object(s) && Array.isArray(s.results) ? s.results : []))
    .map(r => snakeKeys(r) as JsonObject);
  // The same for a positive criterion of an EXISTING campaign (the review S1-1): it counts unless that campaign reads PAUSED.
  return ops.some(op => {
    const criterion = op.type.kind === 'adGroupCriteria' || op.type.kind === 'campaignCriteria';
    if (!criterion || op.create.negative === true || (op.create.status !== undefined && op.create.status !== 'ENABLED'))
      return false;
    const campaignLevel = op.type.kind === 'campaignCriteria',
      parent = campaignLevel ? op.create.campaign : op.create.ad_group;
    if (typeof parent !== 'string' || /\/-\d+$/.test(parent)) return false;
    const row = rows.find(
      r =>
        object(campaignLevel ? r.campaign : r.ad_group) &&
        (campaignLevel ? r.campaign : r.ad_group)!.resource_name === parent,
    );
    return (
      parentReading(
        campaignLevel
          ? [object(row?.campaign) ? row.campaign.status : undefined]
          : [
              object(row?.ad_group) ? row.ad_group.status : undefined,
              object(row?.campaign) ? row.campaign.status : undefined,
            ],
      ) !== 'paused'
    );
  });
}
/**
 * Whether a build needs spend_change_confirmed (the owner's decision of 2026-11-19, Q14: nothing can spend under a paused parent; R2.5 M5, row 32 and
 * L2-10). With no state (a plan's approval, inspect) it asks, as it always did; with the review's state, a create build asks only when it starts a child
 * that serves at once under a parent that serves, and an edit build by `editNeedsSpend`. A request it cannot read asks.
 */
export function googleAtomicNeedsSpend(plan: CompiledRequest, state?: readonly unknown[]): boolean {
  if (state === undefined) return true;
  try {
    const own = groupEdit(plan);
    if (own) return groupEditServes(own, state);
    // Either half asks, and the request asks (r25-google-ad-edits-mixed): an edit that raises or enables, or a create that serves at once.
    const edits = editOperations(plan);
    if (edits && editNeedsSpend(edits, state)) return true;
    const ops = operations(plan);
    if (!ops.length) return false;
    // The owner's rollback switch (WRT-07 Stage D, r25-field-pausedspend), as the one-service route reads it: with it off, every criterion asks (S2-1).
    if (!narrowingExempt() && ops.some(op => op.type.kind === 'campaignCriteria' || op.type.kind === 'adGroupCriteria'))
      return true;
    return buildServesAtOnce(ops, state);
  } catch {
    return true;
  }
}
/** What an edit of an asset group declares of itself, for the reasons an approver reads (the review S3-9); undefined for every other build. */
export function googleAtomicOperation(plan: CompiledRequest, state?: unknown[]): DeclaredOperation | undefined {
  try {
    const own = groupEdit(plan);
    return own ? groupEditOperation(own, state ?? []) : undefined;
  } catch {
    return undefined;
  }
}
/** An edit build that removes anything is destructive: it needs the user's confirmation, and the owner's deletion switch decides (allow_deletion). */
export function googleAtomicDestructive(plan: CompiledRequest): boolean {
  try {
    const own = groupEdit(plan);
    if (own) return own.ops.some(op => op.kind === 'remove');
    return !!editOperations(plan)?.some(op => op.mode === 'remove');
  } catch {
    return false;
  }
}
/**
 * The lookup of an uncertain edit build (R2.5 M5, the lead review S2-3), on the build's own read-back: the fields it sent, read as the read-back reads them.
 * Every operation reads as sent (a removal as REMOVED): applied. Every operation reads as the review read it before: not applied. Anything else, and an edit
 * whose fields were already as sent, settles nothing, so reconcile never calls a half-applied or changed state either. A build is all or nothing, so the whole
 * set agreeing is the whole build. A request that creates as well (r25-google-ad-edits-mixed) is found by what it created when it names a resource Google keeps
 * unique (googleBuildLookup); when it names none (its creates are ads, keywords and criteria), its edits are the evidence, and its receipt answers at their indexes.
 */
export function googleEditLookup(
  plan: CompiledRequest,
  read: StateReadBuilder,
  context?: CreatedLookupContext,
): CreatedLookup | undefined {
  let edits: EditOp[] | undefined,
    creates = 0;
  try {
    edits = editOperations(plan);
    creates = edits ? operations(plan).length : 0;
    if (creates && googleBuildLookup(plan)?.anchors.length) return undefined;
  } catch {
    return undefined;
  }
  if (!edits) return undefined;
  const ops = edits,
    id = normalizeAccount(plan.gateway, plan.accountId!),
    kinds = editKinds.filter(k => ops.some(o => o.type.kind === k)),
    before = stateRows(context?.state ?? []);
  const query = (kind: string) => {
    const mine = ops.filter(o => o.type.kind === kind),
      resource = mine[0]!.type.resource,
      fields = new Set([
        resource + '.resource_name',
        // An ad has no status of its own (its GAQL resource has none).
        ...(resource === 'ad' ? [] : [resource + '.status']),
        ...mine.flatMap(o => (o.mode === 'update' ? leafValues(o.record).map(([f]) => resource + '.' + f) : [])),
      ]);
    return (
      'SELECT ' +
      [...fields].join(', ') +
      ' FROM ' +
      resource +
      ' WHERE ' +
      resource +
      '.resource_name IN (' +
      mine.map(o => "'" + o.name + "'").join(', ') +
      ')'
    );
  };
  const value = (row: JsonObject | undefined, path: string): unknown =>
      path.split('.').reduce<unknown>((v, k) => (object(v) ? v[k] : undefined), row),
    same = (a: unknown, b: unknown) =>
      (a !== undefined && JSON.stringify(a) === JSON.stringify(b)) ||
      (a !== undefined && b !== undefined && String(a) === String(b)),
    stateOf = (op: EditOp, row: JsonObject | undefined, held: JsonObject | undefined, mode: 'sent' | 'before') =>
      op.mode === 'remove'
        ? mode === 'sent'
          ? row?.status === 'REMOVED'
          : !!row && !!held && held.status !== 'REMOVED' && row.status === held.status
        : leafValues(op.record).every(([path, sent]) =>
            mode === 'sent' ? same(value(row, path), sent) : same(value(row, path), value(held, path)),
          );
  return {
    reads: kinds.map(kind => read(googleAdsCustomers + id + '/googleAds:search', {}, {query: query(kind)}, 'POST')),
    match(responses) {
      const rows = stateRows(
          responses.map(r => ({results: object(r.data) && Array.isArray(r.data.results) ? r.data.results : []})),
        ),
        whole = responses.every(r => r.status === 200 && object(r.data) && !r.data.nextPageToken),
        mine = ops.map(op => ({op, row: targetRow(rows, op), held: targetRow(before, op)})),
        applied = mine.every(m => stateOf(m.op, m.row, m.held, 'sent')),
        unapplied = mine.every(m => stateOf(m.op, m.row, m.held, 'before'));
      if (!whole || applied === unapplied) return {found: [], expected: ops.length, complete: false};
      return {
        found: applied ? ops.map((op, index) => ({index, id: op.name})) : [],
        expected: ops.length,
        complete: true,
      };
    },
    receipt: found =>
      creates
        ? // What the creates made is not known to a lookup of the edits: each edit answers at its own index, the creates with nothing.
          {
            mutateOperationResponses: Array.from({length: creates + ops.length}, (_, i) => {
              const op = ops.find(o => o.index === i);
              return op && found.length ? {[op.type.result]: {resourceName: op.name}} : {};
            }),
          }
        : {results: found.map(f => ({resourceName: f.id}))},
  };
}
/** The budgets a build creates or changes, in micros, for the owner's spending caps. */
export function googleAtomicPolicyAmounts(plan: CompiledRequest, before?: unknown): PolicyAmounts | undefined {
  if (groupEdit(plan)) return undefined;
  const edits = editOperations(plan),
    editSide = edits ? editPolicyAmounts(edits, before) : undefined,
    budgets = operations(plan).filter(
      op => op.type.kind === 'campaignBudgets' && op.create.amount_micros !== undefined,
    ),
    createSide: PolicyAmounts | undefined = budgets.length
      ? {
          creating: true,
          amounts: budgets.map(op => ({
            path: '/mutate_operations/' + op.index + '/campaign_budget_operation/create/amount_micros',
            key: 'amount_micros:' + (op.temp ?? String(op.index)),
            amount: Number(op.create.amount_micros),
            decimal: String(op.create.amount_micros),
          })),
        }
      : undefined;
  if (!createSide || !editSide) return createSide ?? editSide;
  // r25-google-ad-edits-mixed: a build that creates and edits has no one answer to "creating", so it states none: the policy reads each amount's
  // own path (`/create/` a new budget, `/update/` a change against the amount the review read for it).
  return {amounts: [...createSide.amounts, ...editSide.amounts], ...(editSide.old ? {old: editSide.old} : {})};
}
// The one-service create actions a Google build step may contain, and the operation each becomes in googleAds:mutate.
const buildOperations: Record<string, {key: string; kind: string}> = {
  campaign_budget_mutate_campaign_budgets: {key: 'campaign_budget_operation', kind: 'campaignBudgets'},
  campaign_mutate_campaigns: {key: 'campaign_operation', kind: 'campaigns'},
  campaign_criterion_mutate_campaign_criteria: {key: 'campaign_criterion_operation', kind: 'campaignCriteria'},
  ad_group_mutate_ad_groups: {key: 'ad_group_operation', kind: 'adGroups'},
  ad_group_criterion_mutate_ad_group_criteria: {key: 'ad_group_criterion_operation', kind: 'adGroupCriteria'},
  ad_group_ad_mutate_ad_group_ads: {key: 'ad_group_ad_operation', kind: 'adGroupAds'},
};
/**
 * A Google plan's create steps as one all-or-nothing step (google-atomic-builds.ts, the owner's decision 1). Each step
 * a later one references by {$ref: "<step>#/data/results/0/resourceName"} creates its one resource under a temporary
 * name, and the reference becomes that name; Google creates every resource or none. Steps keep their order, so each
 * temporary name is created before it is used. `shrinkAdvice` is what else the caller can do to make a build of more than
 * 1,000 resources smaller, in the caller's own words (a clone: the adapter's googleCloneShrinkAdvice); the Google Search
 * recipe, which has no such choice, passes none (the lead's review, 2026-11-20, S4-9).
 */
export function composeGoogleBuild(steps: JsonObject[], account: string, shrinkAdvice?: string): JsonObject {
  const temps = new Map<string, string>(),
    referenced = new Set<string>(),
    ops: JsonObject[] = [];
  const refOf = (v: unknown) =>
    object(v) && typeof v.$ref === 'string'
      ? /^([^#]+)#\/data\/results\/0\/resourceName$/.exec(v.$ref)?.[1]
      : undefined;
  const scan = (v: unknown): void => {
    const id = refOf(v);
    if (id) referenced.add(id);
    else if (Array.isArray(v)) v.forEach(scan);
    else if (object(v)) Object.values(v).forEach(scan);
  };
  steps.forEach(s => scan(s.arguments));
  const resolve = (v: unknown): unknown => {
    const id = refOf(v);
    if (id && !temps.has(id))
      throw new MirrorError(
        'CLONE_UNSUPPORTED',
        'A step refers to ' + id + ', which no earlier step of the build creates.',
        {
          field: 'atomic',
        },
      );
    if (id) return temps.get(id);
    if (Array.isArray(v)) return v.map(resolve);
    return object(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)])) : v;
  };
  steps.forEach(s => {
    const action = String(s.arguments?.action ?? '').replace(/^google_ads_v\d+_/, ''),
      op = buildOperations[action],
      list = s.arguments?.payload?.operations;
    if (!op || !Array.isArray(list) || list.some(o => !object(o) || Object.keys(o).join() !== 'create'))
      throw new MirrorError('CLONE_UNSUPPORTED', 'Step ' + s.id + ' is not a Google create this build can include.', {
        field: 'atomic',
      });
    if (referenced.has(s.id)) {
      if (list.length !== 1)
        throw new MirrorError(
          'CLONE_UNSUPPORTED',
          'Step ' + s.id + ' is referenced but creates more than one resource.',
          {
            field: 'atomic',
          },
        );
      temps.set(s.id, 'customers/' + account + '/' + op.kind + '/-' + (temps.size + 1));
    }
    for (const o of list)
      ops.push({
        [op.key]: {
          create: {
            ...(referenced.has(s.id) ? {resource_name: temps.get(s.id)} : {}),
            ...(resolve(o.create) as JsonObject),
          },
        },
      });
  });
  if (ops.length > 1000)
    throw new MirrorError(
      'CLONE_SOURCE_TOO_LARGE',
      'The copy has ' +
        ops.length +
        ' resources; one build creates at most 1,000. Leave some out with changes.drop, ' +
        (shrinkAdvice ? shrinkAdvice + ', ' : '') +
        'or clone with atomic: false.',
      {field: 'changes.drop'},
    );
  const first = steps[0]!;
  return {
    id: 'build',
    kind: 'write',
    gateway: 'google_ads_native_action',
    connection_id: first.connection_id,
    account_id: first.account_id,
    description: 'Every resource of ' + steps.map(s => s.id).join(', ') + ', created together or not at all.',
    arguments: {action: 'google_ads_v23_google_ads_mutate', payload: {mutate_operations: ops, partial_failure: false}},
    depends_on: [],
  };
}
/** Registers this family with the reviewed write lifecycle (src/reviewed-families.ts). */
export const googleAtomicFamily: ReviewedFamily = defineFamily({
  name: 'google_atomic_builds',
  files: [
    'src/google-atomic-builds.ts',
    [
      'tests/google-atomic-builds.test.ts',
      'tests/google-pmax-automation-readback.test.mjs',
      'tests/google-pmax-build.test.mjs',
    ],
  ],
  kind: googleAtomicKind,
  assert: assertGoogleAtomicBuild,
  snapshots: googleAtomicSnapshots,
  prerequisites: googleAtomicPrerequisites,
  impact: googleAtomicImpact,
  outcome: googleAtomicOutcome,
  // partialFailure false (assert refuses anything else): a refused build created nothing (CMP-04; the owner's decision 5).
  rejectionIsNonApplied: googleRejectionIsNonApplied,
  verification: googleAtomicVerification,
  spendConfirmation: {
    needed: googleAtomicNeedsSpend,
    // Q1, owner 2026-11-15 (R2.5 M3, G8): children of an existing campaign or ad group may start ENABLED too, once the review reads it as serving.
    message:
      'This build changes what spends or serves: it starts a child ENABLED under an existing campaign or ad group that serves, or, in the edits it holds, enables something, raises a budget or a bid, changes a field that decides delivery, or removes a budget a campaign uses. Confirm the spending effect with spend_change_confirmed=true.',
  },
  exemptFromSpendTextMatch: true,
  destructive: googleAtomicDestructive,
  operation: googleAtomicOperation,
  // The live links of the asset group an asset group edit changes are this family's own read (R2.5 M5, F5).
  isRead: read => !!groupLinksOf(read),
  validateState: (read, result) => validateGroupLinks(read, result),
  snapshotState: (read, data) => groupLinksState(read, data),
  observed: (read, data, gateway) => (groupLinksOf(read) ? groupLinksObserved(data) : gateway()),
  activates: googleAtomicActivates,
  policyAmounts: googleAtomicPolicyAmounts,
});

/**
 * What each operation of a build answers with, by the operation's key in snake_case (`campaign_operation`): the collection of the resource it
 * creates and the field of `MutateOperationResponse` that holds its resource name (`campaignResult`). Derived from the table the build is checked
 * with, never copied, so that a later step's reference into a build (`/data/mutateOperationResponses/<i>/<result>/resourceName`, the plan's preflight:
 * src/google-preflight.ts, R2.5 r25-field3-refs, AMCP-02) and the build itself cannot disagree on an operation type.
 */
export const googleBuildResults: Readonly<Record<string, Readonly<{kind: string; result: string}>>> = Object.freeze(
  Object.fromEntries(
    Object.entries(types).map(([key, type]) => [key, Object.freeze({kind: type.kind, result: type.result})]),
  ),
);
