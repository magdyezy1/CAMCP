import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Registry} from '../dist/src/catalog.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {MirrorError} from '../dist/src/errors.js';
import {familyOf} from '../dist/src/reviewed-families.js';
import {reviewedWriteFamily} from '../dist/src/reviewed-routes.js';
import {providerAdapters} from '../dist/src/provider-adapters.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {reviewSummary} from '../dist/src/review-summary.js';
import {spendConfirmationError} from '../dist/src/preflight.js';
import {changedFieldNames, deliveryEditFields, namesSpendField, numericStatusPaths} from '../dist/src/spend-effects.js';

// ARC-01 phase B, the review's summary and spending stages: what each shared stage decided for one provider by name is
// now that provider adapter's fact (src/provider-adapters.ts), and each stage asks the adapter of the request's
// gateway at the point where it named the provider. Every comparison below runs the stage against its branch as it was
// written, over every ledger route and the edges of the moved rule. Loading the catalog first evaluates the registry,
// as entry points do.
const registry = new Registry();
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const rows = actionContracts(registry).filter(r => r.method && r.path);
const pathOf = r =>
  r.path.startsWith('https://')
    ? new URL(r.path.replace(/\{[^}]+\}/g, '123')).pathname
    : r.path.split('?')[0].replace(/\{[^}]+\}/g, '123');
const plan = (gateway, method, path, action, extra = {}) => ({
  gateway,
  action,
  method,
  path,
  query: {},
  body: {},
  headers: {},
  readOnly: false,
  destructive: method === 'DELETE',
  requiresConfirmation: false,
  accountId: '123',
  evidence: '',
  warnings: [],
  ...extra,
});
/** Every ledger route under its own method and action, with each body of `bodies`. */
function ledgerPlans(bodies) {
  const out = [];
  for (const r of rows) {
    const action = r.operation ? r.operation + (r.action !== r.operation ? '/' + r.action : '') : r.action;
    for (const body of bodies) out.push(plan(r.gateway, r.method, pathOf(r), action, {body, origin: r.origin}));
  }
  return out;
}

/** review-summary.ts before the move: operationOf, transcribed as it was written (Google Ads' branch included). */
const googleKinds = {
  campaigns: 'campaign',
  adGroups: 'ad group',
  adGroupAds: 'ad group ad',
  campaignBudgets: 'campaign budget',
  ads: 'ad',
  assets: 'asset',
  assetGroups: 'asset group',
  campaignCriteria: 'campaign criterion',
  adGroupCriteria: 'ad group criterion',
  sharedSets: 'shared set',
  sharedCriteria: 'shared criterion',
  campaignSharedSets: 'campaign shared set',
};
const singular = {
  campaigns: 'campaign',
  adsquads: 'ad squad',
  ads: 'ad',
  creatives: 'creative',
  adsets: 'ad set',
  adcreatives: 'ad creative',
  segments: 'segment',
  line_items: 'line item',
  lineItems: 'line item',
  insertionOrders: 'insertion order',
  adGroups: 'ad group',
  adgroup: 'ad group',
  campaign: 'campaign',
  ad: 'ad',
};
function copiedOperationOf(plan) {
  const body = plan.body;
  if (plan.gateway === 'google_ads_native_action') {
    const kind = /\/([A-Za-z]+):mutate$/.exec(plan.path)?.[1] ?? '',
      operations = object(body) && Array.isArray(body.operations) ? body.operations : [];
    const ops = operations.map(op =>
      op?.create !== undefined ? 'create' : op?.remove !== undefined ? 'remove' : 'update',
    );
    const kinds = [...new Set(ops)];
    return {
      operation: kinds.length === 1 ? kinds[0] : 'change',
      entity: googleKinds[kind] ?? kind,
      count: ops.length || 1,
    };
  }
  const segments = plan.path.split('/').filter(Boolean),
    collection = [...segments].reverse().find(s => Object.hasOwn(singular, s.replace(/:.*/, ''))) ?? '',
    key = collection.replace(/:.*/, ''),
    rows = object(body) && Array.isArray(body[key]) ? body[key].length : Array.isArray(body) ? 1 : 1;
  const action = plan.action.toLowerCase();
  const operation =
    plan.method === 'DELETE' || /(?:^|_)delete(?:_|$)/.test(action) || plan.destructive
      ? 'delete'
      : /:publish$/.test(plan.path)
        ? 'publish'
        : /(?:^|_)(?:create|post)(?:_|$)/.test(action) && segments.at(-1) === key
          ? 'create'
          : 'update';
  return {operation, entity: singular[key] ?? (key || segments.at(-1) || 'resource'), count: rows};
}
/**
 * The sixth change (R2.5 r25-approval-fields, the owner's friction report of 2026-11-25, B6): a route that ends in the id of the object it edits
 * (Meta's /v26.0/456, LinkedIn's …/leadForms/123) read that id as its entity ("Update 1 456"), and a collection the table names in another case
 * (Apple's adgroups, Microsoft's Campaigns) read as it was spelled. It names what the object is: the word of its collection, or of its action.
 * Nothing else about an entity changes: it is the one the branch gave, unless that was the last word of the route.
 */
const singularByName = new Map(Object.entries(singular).map(([name, entity]) => [name.toLowerCase(), entity]));
function entityMatches(got, expected, p) {
  if (got === expected) return true;
  // The seventh change (r25-ask-mode-hints, the owner's live check of 2026-11-30): an entity that was a raw collection name with a separator
  // ('product_sets', 'negative-keywords') reads as one object of it ('product set'): the same words, no separator, and at most the plural's "s" or "es" gone.
  if (
    /[-_]/.test(expected) &&
    /^[a-z]+(?: [a-z]+)*$/.test(got) &&
    expected.replace(/[-_]+/g, ' ').startsWith(got) &&
    expected.length - got.length <= 2
  )
    return true;
  const segments = p.path
    .split('/')
    .filter(Boolean)
    .map(s => s.replace(/:.*/, ''));
  // A collection of the table that the route spells in another case names the entity: the table's.
  const named = [...segments].reverse().find(s => singularByName.has(s.toLowerCase()));
  if (named !== undefined && !segments.some(s => Object.hasOwn(singular, s)))
    return got === singularByName.get(named.toLowerCase());
  // The id the route ends with (with a custom method after it, 123:audit) is no entity: the word of what the object is.
  return (
    expected === p.path.split('/').filter(Boolean).at(-1) &&
    /\d/.test(expected.replace(/:.*/, '')) &&
    /^[a-z][a-z ]*$/.test(got)
  );
}
const run = f => {
  try {
    return {result: f()};
  } catch (error) {
    return {refused: error.code ?? String(error)};
  }
};

test('the review summary names every operation as before: every ledger route, body and Google Ads service', () => {
  const bodies = [
    {},
    {operations: [{create: {name: 'a'}}]},
    {operations: [{remove: 'customers/1/campaigns/2'}]},
    {operations: [{update: {status: 'PAUSED'}, updateMask: 'status'}]},
    {operations: [{create: {}}, {remove: 'x'}, {update: {}}]},
    {operations: []},
    {operations: 'none'},
    {operations: [null, 1, {create: undefined, remove: 'x'}]},
    // r12-gpreview: the previews a generation lists, in the spellings Google Ads takes (camelCase and snake_case).
    {
      operation: {
        shareablePreviews: [{assetGroup: 'customers/1/assetGroups/2'}, {adGroupAd: 'customers/1/adGroupAds/3~4'}],
      },
    },
    {operation: {shareable_previews: [{}, {}, {}]}},
    {operation: {shareablePreviews: 'none'}},
    {campaigns: [{name: 'a'}, {name: 'b'}], adsquads: [{}]},
    [{op: 'replace', path: '/status', value: 'PAUSED'}],
    null,
  ];
  const plans = ledgerPlans(bodies);
  // Each service the Google Ads branch named, one it did not, a service named like an object member, and requests
  // that are no :mutate at all, of Google Ads and of a gateway that has no such fact.
  for (const kind of [...Object.keys(googleKinds), 'customerAssets', 'constructor', 'toString'])
    for (const body of bodies) {
      plans.push(plan('google_ads_native_action', 'POST', '/v25/customers/1/' + kind + ':mutate', 'x', {body}));
      plans.push(plan('meta_native_action', 'POST', '/v25/customers/1/' + kind + ':mutate', 'x', {body}));
    }
  for (const body of bodies) {
    plans.push(plan('google_ads_native_action', 'POST', '/v25/customers/1/googleAds:search', 'x', {body}));
    plans.push(plan('google_ads_native_action', 'DELETE', '/v25/customers/1/campaigns/2', 'x_delete', {body}));
    plans.push(plan(undefined, 'POST', '/v25/customers/1/campaigns:mutate', 'x', {body}));
  }
  const summarized = new Set(),
    verbCreates = new Set(),
    accountCreates = new Set(),
    declaredCreates = new Set(),
    declaredLists = new Set(),
    previewGenerations = new Set();
  // The family that reviews a write, then its provider (for a write the review accepts), asked what the write does (R2.5 S2):
  // a create it declares, or nothing.
  const declaredCreate = p => {
    try {
      if (p.readOnly || p.specialTransport) return undefined;
      return (
        familyOf(p)?.operation?.(p) ??
        (reviewedWriteFamily(p) ? providerHooks(p.gateway)?.writes?.operation?.(p) : undefined)
      );
    } catch {
      return undefined;
    }
  };
  // A declaration of a write that is no create and names a count or an entity (r25-field3-livefix, item 3).
  const declaredList = p => {
    const d = declaredCreate(p);
    return d && d.operation !== 'create' && (d.entity !== undefined || d.count !== undefined) ? d : undefined;
  };
  for (const p of plans) {
    const expected = run(() => copiedOperationOf(p)),
      got = run(() => {
        const {operation, entity, count} = reviewSummary(p, []);
        return {operation, entity, count};
      }),
      label = JSON.stringify([p.gateway, p.method, p.path, p.action, p.body]);
    // R2.5 T3 (package r25-m0-review, owner 2026-11-15): the one change to this branch. A route whose last segment is the
    // verb create (TikTok's /v1.3/identity/create/, Criteo's …/create-brand-account, Tag Manager's …:create_version) read
    // as an update, because the collection test below never matches a verb, and named the verb as its entity. It reads
    // as the create it is, naming what it creates, with the count it had; any other route, body or service reads as before.
    const last = p.path.split('/').filter(Boolean).at(-1),
      endsInCreateVerb = p.method === 'POST' && /^create(?:-[^/]+)?$|:create_[^/:]+$/.test(last ?? ''),
      // The second change (T3b): a POST that creates in the collection directly under the account its provider declares
      // (LinkedIn's adCampaigns, X's promoted_tweets, Snapchat's media, DV360's adAssets:bulkCreate). It read as an
      // update, and took the account's status as its "from", because the collection was none of the 14 names the path
      // test knew. Its entity is the collection's name, as it was.
      account = providerHooks(p.gateway)?.writes?.accountPath?.exec(p.path)?.[0],
      createsUnderAccount =
        p.method === 'POST' &&
        account !== undefined &&
        p.path.slice(account.length).split('/').filter(Boolean).length === 1 &&
        /(?:^|_)(?:create|post)(?:_|$)/.test(p.action.toLowerCase());
    // The fourth change (r12-gpreview, found live 2026-11-16): a Google Ads generation of shareable previews is no :mutate and
    // lists no operations, so its branch read it as "change" of an entity named "" (the review said "Change 1  in account …").
    // It reads as what it does: it generates its previews, naming them, one for each the body lists (one when it lists none).
    // This route alone: every other route, body and service reads as before.
    const generatesPreviews = p.gateway === 'google_ads_native_action' && /:generateShareablePreviews$/.test(p.path);
    if (generatesPreviews) {
      const operation = object(p.body) ? p.body.operation : undefined,
        listed = object(operation) ? (operation.shareablePreviews ?? operation.shareable_previews) : undefined;
      assert.deepEqual(
        got,
        {
          result: {
            operation: 'generate',
            entity: 'shareable preview',
            count: Array.isArray(listed) && listed.length ? listed.length : 1,
          },
        },
        label,
      );
      previewGenerations.add(Array.isArray(listed) ? listed.length : 0);
    } else if (endsInCreateVerb && expected.result?.operation === 'update') {
      assert.equal(got.result?.operation, 'create', label);
      assert.equal(got.result.count, expected.result.count, label);
      // Its entity is what it did name, or, where it named the verb itself, a noun.
      if (expected.result.entity === last) assert.notEqual(got.result.entity, last, label);
      else assert.ok(entityMatches(got.result.entity, expected.result.entity, p), label);
      verbCreates.add(p.gateway + ' ' + p.path);
    } else if (declaredCreate(p)?.operation === 'create' && expected.result?.operation === 'update') {
      // The third change (R2.5 S2, owner 2026-11-15): a create the write's own family or provider declares (Microsoft
      // Advertising's Add, which shares its route with its Update and tells them apart by method; Meta's POST to an edge;
      // Rest.li's POST to a collection; a Tag Manager collection; a DV360 custom method). It read as an update of one entity,
      // whatever it listed; it reads as the create it is, with the count and the entity its declaration gives, and the entity
      // and count it had where the declaration names none. It comes before the second change, whose routes it also reads.
      const declared = declaredCreate(p);
      assert.equal(got.result?.operation, 'create', label);
      assert.equal(got.result.count, declared.count ?? expected.result.count, label);
      if (declared.entity !== undefined) assert.equal(got.result.entity, declared.entity, label);
      else assert.ok(entityMatches(got.result.entity, expected.result.entity, p), label);
      declaredCreates.add(p.gateway + ' ' + p.action);
    } else if (createsUnderAccount && expected.result?.operation === 'update') {
      assert.deepEqual(
        {...got, result: {...got.result, entity: undefined}},
        {result: {...expected.result, operation: 'create', entity: undefined}},
        label,
      );
      assert.ok(entityMatches(got.result.entity, expected.result.entity, p), label);
      accountCreates.add(p.gateway + ' ' + p.path);
    } else if (declaredList(p)) {
      // The fifth change (R2.5 field3, package r25-field3-livefix, item 3): a status change, an update or a deletion whose family or provider declares what
      // it acts on (TikTok's routes that list their IDs, and a negative keyword's update). A deletion took no declaration at all, and a route with no
      // collection in its path read its last word as its entity ("Update 1 update"): it keeps its operation, and reads the count and the entity its
      // declaration gives, and the ones it had where the declaration names none.
      const declared = declaredCreate(p);
      assert.equal(got.result?.operation, expected.result.operation, label);
      assert.equal(got.result.count, declared.count ?? expected.result.count, label);
      if (declared.entity !== undefined) assert.equal(got.result.entity, declared.entity, label);
      else assert.ok(entityMatches(got.result.entity, expected.result.entity, p), label);
      declaredLists.add(p.gateway + ' ' + p.action);
    } else if (got.result && expected.result) {
      // Every other route, body and service reads as before, its entity apart (the sixth change).
      assert.deepEqual({...got.result, entity: undefined}, {...expected.result, entity: undefined}, label);
      assert.ok(entityMatches(got.result.entity, expected.result.entity, p), label);
    } else assert.deepEqual(got, expected, label);
    if (p.gateway === 'google_ads_native_action' && expected.result) summarized.add(expected.result.operation);
  }
  // The first change was reached on the TikTok routes and on the two other forms of the verb, the second on LinkedIn,
  // X, Snapchat and DV360.
  assert.ok(verbCreates.size >= 55, String(verbCreates.size));
  assert.ok([...verbCreates].some(v => v.endsWith('/create-brand-account')));
  assert.ok([...verbCreates].some(v => v.endsWith(':create_version')));
  // The second change is reached on the routes no declaration claims (X's, here); a route its provider declares is read by
  // the third, so each of these providers is reached by one of them.
  for (const gateway of ['linkedin', 'x_ads', 'snapchat', 'dv360'])
    assert.ok(
      [...accountCreates, ...declaredCreates].some(v => v.startsWith(gateway + '_native_action ')),
      gateway + ' ' + accountCreates.size,
    );
  assert.ok(
    [...accountCreates].some(v => v.startsWith('x_ads_native_action ')),
    'the second change: ' + accountCreates.size,
  );
  // The third on the Adds of Microsoft Advertising, and on the providers whose own URLs say what a POST does.
  for (const action of ['AddCampaigns', 'AddAdGroups', 'AddAds', 'AddKeywords', 'AddCampaignCriterions'])
    assert.ok(declaredCreates.has('microsoft_ads_native_action ' + action), action + ' ' + [...declaredCreates].join());
  for (const gateway of ['meta', 'linkedin', 'snapchat', 'reddit', 'dv360', 'x_ads', 'criteo'])
    assert.ok(
      [...declaredCreates].some(v => v.startsWith(gateway + '_native_action ')),
      gateway + ' ' + declaredCreates.size,
    );
  assert.ok(plans.length > 20000, String(plans.length));
  // The fifth change (r25-field3-livefix, item 3) was reached on a negative keyword's update, whose entity read "update".
  assert.ok(
    [...declaredLists].some(v => v.endsWith('tiktok_search_ad_negative_keyword_update')),
    [...declaredLists].join(),
  );
  // The fourth change was reached with no previews listed, with two, with three in snake_case and with a list that is none.
  assert.deepEqual([...previewGenerations].sort(), [0, 2, 3]);
  // Google Ads' operations were reached in every form the branch gave.
  assert.deepEqual([...summarized].sort(), ['change', 'create', 'remove', 'update']);
});

/** preflight.ts before the move: spendConfirmationError, transcribed as it was written (Reddit's branch included). */
function copiedSpendConfirmationError(plan) {
  const exemptFromSpendTextMatch = () => {
    const exempt = familyOf(plan)?.exemptFromSpendTextMatch;
    return typeof exempt === 'function' ? exempt(plan) : !!exempt;
  };
  const numericStatus = numericStatusPaths(plan);
  if (numericStatus.length)
    return new MirrorError(
      'SPEND_CONFIRMATION_REQUIRED',
      'A status given as a number cannot be shown to leave the entity paused. Name the status, or review the change and provide spend_change_confirmed=true.',
      {fields: numericStatus},
    );
  const delivery = deliveryEditFields(plan);
  if (delivery?.fields.length)
    return new MirrorError(
      'SPEND_CONFIRMATION_REQUIRED',
      'This edit changes fields that decide what an existing ' +
        delivery.entity +
        ' serves, bids or spends: ' +
        delivery.fields.join(', ') +
        '. Review them against before_state and provide spend_change_confirmed=true.',
      {fields: delivery.fields},
    );
  const spend = familyOf(plan)?.spendConfirmation;
  if (spend?.needed(plan))
    return new MirrorError(
      'SPEND_CONFIRMATION_REQUIRED',
      typeof spend.message === 'function' ? spend.message(plan) : spend.message,
    );
  // r25-m8-reddit-catalog-writes (lead rule 5, 2026-12-08): the eleven catalog, feed, set and product writes spend nothing, so Reddit's blanket
  // spend flag does not apply to them (redditPauseOrRenameOnly). The one deliberate difference from the code before the move.
  const redditCatalogWrite =
    plan.method !== 'GET' &&
    /^\/api\/v3\/(?:businesses\/[^/]+\/product_catalogs|product_catalogs\/[^/]+(?:\/(?:product_feeds|product_sets|products\/batch_(?:upsert|delete)))?|product_feeds\/[^/]+|product_sets\/[^/]+)$/.test(
      plan.path,
    );
  if (plan.gateway === 'reddit_native_action' && !redditCatalogWrite)
    return new MirrorError(
      'SPEND_CONFIRMATION_REQUIRED',
      'Targeting, serving and shared-list changes require spend_change_confirmed=true.',
    );
  const statusPatch =
    Array.isArray(plan.body) &&
    plan.body.some(
      op =>
        op &&
        /\/(status|intendedStatus|intended_status|entity_status|operation_status)$/.test(String(op.path)) &&
        ['ACTIVE', 'ENABLE', 'ENABLED'].includes(op.value),
    );
  if (!exemptFromSpendTextMatch() && (statusPatch || namesSpendField(plan)))
    return new MirrorError('SPEND_CONFIRMATION_REQUIRED', 'Spend-affecting writes need spend_change_confirmed=true.');
  return undefined;
}
/** A spending refusal as data: its code, reason, details and status, or none. */
const refusal = error =>
  error === undefined ? null : [error.constructor.name, error.code, error.message, error.details, error.status];

test('every write needs the spending confirmation it needed before: every ledger route, body and Reddit write', () => {
  const bodies = [
    {},
    {name: 'Spring'},
    {status: 'PAUSED'},
    {status: 1},
    {daily_budget: 500},
    {configured_status: 'ACTIVE'},
    [{op: 'replace', path: '/status', value: 'ACTIVE'}],
    [{op: 'replace', path: '/name', value: 'x'}],
    {operations: [{update: {status: 'ENABLED'}, updateMask: 'status'}]},
  ];
  const plans = ledgerPlans(bodies);
  // Reddit's writes the catalog has and ones it has not, a gateway named like it, and a request of no gateway.
  for (const body of bodies) {
    plans.push(plan('reddit_native_action', 'POST', '/api/v3/ad_accounts/1/campaigns', 'reddit_write', {body}));
    plans.push(plan('reddit_native_action', 'PATCH', '/api/v3/ad_groups/2', 'reddit_ad_group_update', {body}));
    plans.push(plan('reddit_native_action', 'DELETE', '/api/v3/ads/3', 'reddit_ad_delete', {body}));
    plans.push(plan('reddit_ads_native_action', 'POST', '/api/v3/ad_accounts/1/campaigns', 'x', {body}));
    plans.push(plan(undefined, 'POST', '/api/v3/ad_accounts/1/campaigns', 'x', {body}));
  }
  const reasons = new Map();
  for (const p of plans) {
    const expected = run(() => refusal(copiedSpendConfirmationError(p)));
    assert.deepEqual(
      run(() => refusal(spendConfirmationError(p))),
      expected,
      JSON.stringify([p.gateway, p.method, p.path, p.action, p.body]),
    );
    const reason = expected.result?.[2];
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  // Reddit's own reason was reached, beside the structural, family and generic ones.
  assert.ok(reasons.get('Targeting, serving and shared-list changes require spend_change_confirmed=true.') > 0);
  assert.ok(reasons.get('Spend-affecting writes need spend_change_confirmed=true.') > 0);
});

/** spend-effects.ts before the move: namesSpendField and Meta's unshared budgets, transcribed as they were written. */
const spendWords = /budget|bid|spend/i,
  activeStatusKeys = new Set([
    'status',
    'intendedstatus',
    'intended_status',
    'entity_status',
    'entitystatus',
    'operation_status',
  ]),
  activeValues = new Set(['ACTIVE', 'ENABLE', 'ENABLED', 'ENTITY_STATUS_ACTIVE']);
function copiedWithoutUnsharedBudgets(plan) {
  if (
    plan.gateway !== 'meta_native_action' ||
    plan.method !== 'POST' ||
    !/^\/v[^/]+\/act_[^/]+\/campaigns$/.test(plan.path) ||
    !object(plan.body) ||
    plan.body.is_adset_budget_sharing_enabled !== false
  )
    return plan;
  const {is_adset_budget_sharing_enabled: _unshared, ...body} = plan.body;
  return {...plan, body};
}
function copiedNamesSpendField(plan) {
  if (changedFieldNames(copiedWithoutUnsharedBudgets(plan)).some(name => spendWords.test(name))) return true;
  const active = (v, depth) => {
    if (depth > 64) return false;
    if (Array.isArray(v)) return v.some(x => active(x, depth + 1));
    if (!object(v)) return false;
    return Object.entries(v).some(
      ([k, x]) =>
        (activeStatusKeys.has(k.toLowerCase()) && typeof x === 'string' && activeValues.has(x.toUpperCase())) ||
        active(x, depth + 1),
    );
  };
  return active({query: plan.query, body: plan.body}, 0);
}

test('the spending field-name match reads every write as before: every ledger route and each unshared budget', () => {
  // The field is the only name of a budget in most of these bodies, so a request read with it or without it differs.
  const field = 'is_adset_budget_sharing_enabled',
    bodies = [
      {},
      {name: 'Spring'},
      {name: 'Spring', [field]: false},
      {name: 'Spring', [field]: true},
      {name: 'Spring', [field]: 'false'},
      {name: 'Spring', [field]: 0},
      {name: 'Spring', [field]: null},
      {name: 'Spring', [field]: false, daily_budget: 100},
      {name: 'Spring', [field]: false, status: 'ACTIVE'},
      {campaign: {[field]: false}},
      [{[field]: false}],
      {[field]: false, special_ad_categories: []},
    ];
  const plans = ledgerPlans(bodies);
  for (const body of bodies)
    for (const [gateway, method, path] of [
      ['meta_native_action', 'POST', '/v26.0/act_1/campaigns'],
      ['meta_native_action', 'POST', '/v25.0/act_1/campaigns'],
      ['meta_native_action', 'POST', '/v26.0/act_1/adsets'],
      ['meta_native_action', 'POST', '/v26.0/act_1/campaigns/2'],
      ['meta_native_action', 'POST', '/v26.0/1/campaigns'],
      ['meta_native_action', 'PUT', '/v26.0/act_1/campaigns'],
      ['meta_native_action', 'POST', 'v26.0/act_1/campaigns'],
      ['tiktok_native_action', 'POST', '/v26.0/act_1/campaigns'],
      [undefined, 'POST', '/v26.0/act_1/campaigns'],
    ])
      plans.push(plan(gateway, method, path, 'meta_campaigns_create', {body}));
  const outcomes = new Set();
  for (const p of plans) {
    const expected = run(() => copiedNamesSpendField(p));
    assert.deepEqual(
      run(() => namesSpendField(p)),
      expected,
      JSON.stringify([p.gateway, p.method, p.path, p.action, p.body]),
    );
    if (p.gateway === 'meta_native_action' && p.path === '/v26.0/act_1/campaigns' && p.method === 'POST')
      outcomes.add(JSON.stringify([p.body?.[field], expected.result]));
  }
  // A new campaign's unshared budgets name no budget; every other value of the field still does.
  for (const seen of [
    [false, false],
    [true, true],
    ['false', true],
    [0, true],
    [null, true],
  ])
    assert.ok(outcomes.has(JSON.stringify(seen)), JSON.stringify(seen));
});

test('the review stage facts are frozen facts of their adapters, and the stages name no gateway', () => {
  assert.deepEqual(
    providerAdapters.filter(a => a.reviewOperations).map(a => a.gateway),
    ['google_ads_native_action'],
  );
  for (const a of providerAdapters) if (a.reviewOperations) assert.ok(Object.isFrozen(a.reviewOperations), a.id);
  assert.deepEqual(
    providerAdapters.filter(a => a.everyWriteConfirmsSpend).map(a => [a.gateway, a.everyWriteConfirmsSpend]),
    [['reddit_native_action', true]],
  );
  const neutral = providerAdapters.filter(a => a.spendNeutralCreation);
  assert.deepEqual(
    neutral.map(a => [a.gateway, a.spendNeutralCreation.field, a.spendNeutralCreation.value]),
    [['meta_native_action', 'is_adset_budget_sharing_enabled', false]],
  );
  for (const a of neutral) {
    assert.ok(Object.isFrozen(a.spendNeutralCreation) && Object.isFrozen(a.spendNeutralCreation.path), a.id);
    assert.ok(!a.spendNeutralCreation.path.global && !a.spendNeutralCreation.path.sticky, a.id);
  }
  // r25-m0-t1 (Q14, owner 2026-11-15): TikTok's creates, which its shape pins paused, are the provider fact that
  // skips the spending field-name match altogether (tests/tiktok-paused-create-spend.test.mjs proves its behaviour).
  // r25-field-pausedspend (owner 2026-11-19) added Google's campaign creates, which its shape pins PAUSED too
  // (tests/google-paused-spend-rule.test.mjs proves its behaviour); the list is in the order of the adapter registry.
  const pausedCreation = providerAdapters.filter(a => a.pausedCreation);
  assert.deepEqual(
    pausedCreation.map(a => a.gateway),
    ['google_ads_native_action', 'tiktok_native_action'],
  );
  for (const a of pausedCreation) assert.ok(Object.isFrozen(a), a.id);
  // The regression this guards: a provider branch back in a shared review stage (each module named one provider).
  for (const file of ['src/review-summary.ts', 'src/preflight.ts', 'src/spend-effects.ts'])
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /_native_action/, file);
});
