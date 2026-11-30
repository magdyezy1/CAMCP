// R2.5 M5 (r25-m5-google, L2-10): a synthetic Google customer for the atomic edit build and the spend and read-back rules around it.
// It holds existing campaigns, budgets, ad groups, ads and asset groups by resource name (snake_case rows, as the other fixtures hold them),
// answers every state read and read-back of one resource type with the rows of the names asked for, and applies a `googleAds:mutate` of
// updates and removals all or nothing. `requests` counts every request it was sent, by kind. Every ID and name is synthetic.
import assert from 'node:assert/strict';
import {Store} from '../../dist/src/store.js';
import {Registry} from '../../dist/src/catalog.js';
import {MirrorService} from '../../dist/src/service.js';
import {NativeTransport} from '../../dist/src/transport.js';
import {saveSpendPolicy} from '../../dist/src/spend-policy.js';

export const google = 'google_ads_native_action',
  account = '123',
  actor = {tenantId: 'edit-build', userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'};
export const at = (collection, id) => 'customers/' + account + '/' + collection + '/' + id;
const camel = k => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const snakeKeys = v =>
  Array.isArray(v)
    ? v.map(snakeKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v).map(([k, x]) => [k.replace(/[A-Z]/g, c => '_' + c.toLowerCase()), snakeKeys(x)]),
        )
      : v;
const keys = {
  campaign_budget_operation: ['campaignBudgets', 'campaign_budget', 'campaignBudgetResult'],
  campaign_operation: ['campaigns', 'campaign', 'campaignResult'],
  ad_group_operation: ['adGroups', 'ad_group', 'adGroupResult'],
  ad_group_ad_operation: ['adGroupAds', 'ad_group_ad', 'adGroupAdResult'],
  asset_group_operation: ['assetGroups', 'asset_group', 'assetGroupResult'],
};
const setPath = (target, path, value) => {
  const parts = path.split('.');
  let node = target;
  for (const p of parts.slice(0, -1)) node = node[p] ??= {};
  node[parts.at(-1)] = value;
};
const leaves = (value, prefix = '') =>
  Object.entries(value).flatMap(([k, v]) =>
    v && typeof v === 'object' && !Array.isArray(v) ? leaves(v, prefix + k + '.') : [[prefix + k, v]],
  );

/**
 * `rows` maps a resource (`campaign`, `campaign_budget`, `ad_group`, `ad_group_ad`, `asset_group`) to {resourceName: row}. `reject` makes Google
 * refuse the mutate (nothing applied); `lose` answers the mutate with a lost connection after applying it. `tamper(resource, row)` changes what a read answers.
 */
export function editCustomer({
  rows = {},
  reject = false,
  lose = false,
  tamper,
  policy = {},
  ask_mode = 'spending',
} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'g',
      tenantId: actor.tenantId,
      gateway: google,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  // Tests that assert an approval gate set their own mode; this fixture says which one it is in, never the default.
  saveSpendPolicy(store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
  const table = Object.fromEntries(Object.entries(rows).map(([r, byName]) => [r, structuredClone(byName)])),
    requests = {search: [], mutate: [], validate: []};
  let next = 9000;
  const fetch = async (url, init) => {
    const body = snakeKeys(JSON.parse(String(init?.body))),
      path = new URL(String(url)).pathname;
    if (path.endsWith('googleAds:search')) {
      const q = String(body.query);
      requests.search.push(q);
      if (/ FROM customer /.test(q + ' '))
        return Response.json({results: [{customer: {id: account, currencyCode: 'USD', timeZone: 'UTC'}}]});
      const from = / FROM ([a-z_]+)/.exec(q)[1],
        names = [...q.matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]);
      return Response.json({
        results: names
          .filter(n => table[from]?.[n])
          .map(n => {
            const row = {...table[from][n], ...(tamper?.(from, table[from][n]) ?? {})};
            return {
              [camel(from)]: row,
              // An ad group is read with its campaign's status beside it.
              ...(from === 'ad_group' ? {campaign: {status: table.campaign?.[row.campaign]?.status}} : {}),
            };
          }),
      });
    }
    // The one-service review of campaign budgets: a create of a budget that no campaign uses (row 20 of the split).
    if (path.endsWith('/campaignBudgets:mutate')) {
      requests.mutate.push(body);
      return Response.json({
        results: body.operations.map(op => {
          const name = at('campaignBudgets', next++);
          table.campaign_budget ??= {};
          table.campaign_budget[name] = {resource_name: name, status: 'ENABLED', ...op.create};
          return {resourceName: name};
        }),
      });
    }
    assert.ok(path.endsWith('/googleAds:mutate'), path);
    if (body.validate_only === true) {
      requests.validate.push(body);
      return Response.json({});
    }
    requests.mutate.push(body);
    if (reject)
      return Response.json(
        {error: {code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.'}},
        {status: 400},
      );
    const responses = body.mutate_operations.map(op => {
      const key = Object.keys(op)[0],
        [, resource, result] = keys[key],
        inner = op[key],
        name = inner.remove ?? inner.update.resource_name;
      if (inner.remove) table[resource][name] = {...table[resource][name], status: 'REMOVED'};
      else {
        const {resource_name: _, ...record} = inner.update;
        for (const [path, value] of leaves(record)) setPath(table[resource][name], path, value);
      }
      return {[result]: {resourceName: name}};
    });
    if (lose) throw new TypeError('synthetic lost response');
    return Response.json({mutateOperationResponses: responses});
  };
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(fetch, undefined, undefined, undefined, 10000),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0, ...policy},
  );
  const call = (tool, input) => service.call(tool, input, actor);
  const prepare = (operations, extra = {}, input = {}) =>
    call('amcp_write', {
      action: 'prepare',
      gateway: google,
      ...input,
      arguments: {
        action: 'google_ads_v23_google_ads_mutate',
        account_id: account,
        payload: {mutate_operations: operations, ...extra},
      },
    });
  const execute = (review, extra = {}) =>
    call('amcp_write', {action: 'execute', review_id: review.data.review_id, confirmed: true, ...extra});
  const verify = review => call('amcp_campaign', {action: 'verify', review_id: review.data.review_id});
  const policySave = policy =>
    saveSpendPolicy(store, admin, {confirmed: true, gateway: google, account_id: account, policy});
  return {store, table, requests, call, prepare, execute, verify, policySave};
}

/** The five resource types, `n` of each kind that the test needs, as existing rows: PAUSED campaigns of a 10 USD budget, ad groups and ads under them. */
export function existing({campaigns = 12, adGroups = 12, ads = 12} = {}) {
  const out = {campaign: {}, campaign_budget: {}, ad_group: {}, ad_group_ad: {}, asset_group: {}};
  for (let i = 1; i <= campaigns; i++) {
    out.campaign_budget[at('campaignBudgets', 1000 + i)] = {
      resource_name: at('campaignBudgets', 1000 + i),
      name: 'Budget ' + i,
      status: 'ENABLED',
      amount_micros: '10000000',
      delivery_method: 'STANDARD',
      explicitly_shared: false,
      reference_count: '1',
    };
    out.campaign[at('campaigns', 2000 + i)] = {
      resource_name: at('campaigns', 2000 + i),
      name: 'Campaign ' + i,
      status: 'PAUSED',
      advertising_channel_type: 'SEARCH',
      campaign_budget: at('campaignBudgets', 1000 + i),
    };
  }
  for (let i = 1; i <= adGroups; i++) {
    out.ad_group[at('adGroups', 3000 + i)] = {
      resource_name: at('adGroups', 3000 + i),
      name: 'Ad group ' + i,
      status: 'PAUSED',
      type: 'SEARCH_STANDARD',
      campaign: at('campaigns', 2000 + (((i - 1) % campaigns) + 1)),
      cpc_bid_micros: '1000000',
    };
  }
  for (let i = 1; i <= ads; i++)
    out.ad_group_ad[at('adGroupAds', 3000 + i + '~' + (4000 + i))] = {
      resource_name: at('adGroupAds', 3000 + i + '~' + (4000 + i)),
      status: 'PAUSED',
      ad_group: at('adGroups', 3000 + (((i - 1) % adGroups) + 1)),
    };
  return out;
}
/** The update of one resource as a build takes it. */
export const update = (key, name, record) => ({
  [key]: {
    update: {resource_name: name, ...record},
    update_mask: leaves(record)
      .map(([p]) => p)
      .join(','),
  },
});
export const remove = (key, name) => ({[key]: {remove: name}});
export const campaignName = i => at('campaigns', 2000 + i),
  budgetName = i => at('campaignBudgets', 1000 + i),
  adGroupName = i => at('adGroups', 3000 + i),
  adName = i => at('adGroupAds', 3000 + i + '~' + (4000 + i));
