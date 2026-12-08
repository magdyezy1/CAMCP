// R2.5 M5 (r25-m5-google, L2-10): a synthetic Google customer for the atomic edit build and the spend and read-back rules around it.
// It holds existing campaigns, budgets, ad groups, ad group ads, ads and asset groups by resource name (snake_case rows, as the other fixtures hold
// them), answers every state read and read-back of one resource type with the rows of the names asked for (and a lookup of a resource by its name),
// and applies a `googleAds:mutate` of creates, updates and removals all or nothing, a temporary name becoming the name Google allocates
// (r25-google-ad-edits-mixed). The one-service `ads` and `adGroupAds` mutates validate and apply updates. `requests` counts every request it was
// sent, by kind. Every ID and name is synthetic.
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
const camelKeys = v =>
  Array.isArray(v)
    ? v.map(camelKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [camel(k), camelKeys(x)]))
      : v;
const keys = {
  campaign_budget_operation: ['campaignBudgets', 'campaign_budget', 'campaignBudgetResult'],
  campaign_operation: ['campaigns', 'campaign', 'campaignResult'],
  ad_group_operation: ['adGroups', 'ad_group', 'adGroupResult'],
  ad_group_ad_operation: ['adGroupAds', 'ad_group_ad', 'adGroupAdResult'],
  ad_group_criterion_operation: ['adGroupCriteria', 'ad_group_criterion', 'adGroupCriterionResult'],
  ad_operation: ['ads', 'ad', 'adResult'],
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
/** The fields of `resource` a GAQL query selects (`campaign.name` of `campaign`: `name`), and the row cut to them, as Google answers a SELECT. */
const selected = (query, resource) =>
  (/^SELECT (.+?) FROM /.exec(query)?.[1] ?? '')
    .split(',')
    .map(f => f.trim())
    .filter(f => f.startsWith(resource + '.'))
    .map(f => f.slice(resource.length + 1));
const only = (row, paths) => {
  const out = {};
  for (const p of paths) {
    const value = p.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), row);
    if (value !== undefined) setPath(out, p, value);
  }
  return out;
};

/**
 * `rows` maps a resource (`campaign`, `campaign_budget`, `ad_group`, `ad_group_ad`, `asset_group`) to {resourceName: row}. `reject` makes Google
 * refuse the mutate (nothing applied); `lose` answers the mutate with a lost connection after applying it. `tamper(resource, row)` changes what a read answers.
 * `project` answers each read with the fields its SELECT names and no others, as Google does: two reads of one resource then hold different fields.
 */
export function editCustomer({
  rows = {},
  reject = false,
  lose = false,
  short = false,
  tamper,
  project = false,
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
      // A lookup of resources by their own name (the name check of a create, and the lookup of an uncertain build): the live ones that bear it, as Google
      // writes them (camelCase), which is how the lookup of an uncertain build reads them.
      const byName = new RegExp(from + '\\.name IN \\(([^)]*)\\)').exec(q);
      if (byName) {
        const wanted = [...byName[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
        return Response.json({
          results: Object.values(table[from] ?? {})
            .filter(r => wanted.includes(r.name) && r.status !== 'REMOVED')
            .map(row => ({[camel(from)]: camelKeys(row)})),
        });
      }
      // The live links of an asset group (the status filter of the query: ENABLED or PAUSED).
      if (from === 'asset_group_asset')
        return Response.json({
          results: Object.values(table.asset_group_asset ?? {})
            .filter(r => names.includes(r.asset_group) && ['ENABLED', 'PAUSED'].includes(r.status))
            .map(r => ({assetGroupAsset: r})),
        });
      return Response.json({
        results: names
          .filter(n => table[from]?.[n])
          .map(n => {
            const row = {...table[from][n], ...(tamper?.(from, table[from][n]) ?? {})};
            return {
              [camel(from)]: project ? only(row, selected(q, from)) : row,
              // An ad group is read with its campaign's status beside it.
              ...(from === 'ad_group' ? {campaign: {status: table.campaign?.[row.campaign]?.status}} : {}),
              // An asset group is read with its campaign (channel, status, brand guideline mode).
              ...(from === 'asset_group' ? {campaign: table.campaign?.[row.campaign] ?? {}} : {}),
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
    // The one-service mutates of an ad and of an ad group ad: validated, and an update applied.
    const one = /\/(ads|adGroupAds):mutate$/.exec(path);
    if (one) {
      if (body.validate_only === true) {
        requests.validate.push(body);
        return Response.json({});
      }
      requests.mutate.push(body);
      const [, resource] = keys[one[1] === 'ads' ? 'ad_operation' : 'ad_group_ad_operation'];
      return Response.json({
        results: body.operations.map(op => {
          const {resource_name: name, ...record} = op.update;
          for (const [p, value] of leaves(record)) setPath(table[resource][name], p, value);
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
    // `lose: 'dropped'`: the request never reaches Google; `lose: true`: Google applies it and the answer is lost; `short`: Google answers one result short.
    if (lose === 'dropped') throw new TypeError('synthetic lost request');
    if (reject)
      return Response.json(
        {error: {code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.'}},
        {status: 400},
      );
    const temps = new Map();
    const responses = body.mutate_operations.map(op => {
      // An asset group edit: text assets, links to create and links to remove (F5).
      if (op.asset_operation) {
        const name = at('assets', next++);
        table.asset ??= {};
        table.asset[name] = {resource_name: name, type: 'TEXT', text_asset: op.asset_operation.create.text_asset};
        temps.set(op.asset_operation.create.resource_name, name);
        return {assetResult: {resourceName: name}};
      }
      if (op.asset_group_asset_operation) {
        const inner = op.asset_group_asset_operation;
        table.asset_group_asset ??= {};
        if (inner.remove) {
          delete table.asset_group_asset[inner.remove];
          return {assetGroupAssetResult: {resourceName: inner.remove}};
        }
        const asset = temps.get(inner.create.asset) ?? inner.create.asset,
          name = at(
            'assetGroupAssets',
            inner.create.asset_group.split('/').at(-1) + '~' + asset.split('/').at(-1) + '~' + inner.create.field_type,
          );
        table.asset_group_asset[name] = {
          resource_name: name,
          asset_group: inner.create.asset_group,
          asset,
          field_type: inner.create.field_type,
          status: 'ENABLED',
          source: 'ADVERTISER',
        };
        return {assetGroupAssetResult: {resourceName: name}};
      }
      const key = Object.keys(op)[0],
        [collection, resource, result] = keys[key],
        inner = op[key];
      // A create: Google allocates the name, and a temporary name a later operation uses becomes it (r25-google-ad-edits-mixed).
      if (inner.create) {
        const real = v =>
          typeof v === 'string' && temps.has(v)
            ? temps.get(v)
            : Array.isArray(v)
              ? v.map(real)
              : v && typeof v === 'object'
                ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, real(x)]))
                : v;
        const {resource_name: temp, ...sent} = inner.create,
          record = real(sent),
          id = next++,
          created =
            collection === 'adGroupAds'
              ? at(collection, record.ad_group.split('/').at(-1) + '~' + id)
              : at(collection, id);
        table[resource] ??= {};
        table[resource][created] = {resource_name: created, status: 'ENABLED', ...record};
        if (temp) temps.set(temp, created);
        return {[result]: {resourceName: created}};
      }
      const name = inner.remove ?? inner.update.resource_name;
      if (inner.remove) table[resource][name] = {...table[resource][name], status: 'REMOVED'};
      else {
        const {resource_name: _, ...record} = inner.update;
        for (const [path, value] of leaves(record)) setPath(table[resource][name], path, value);
      }
      return {[result]: {resourceName: name}};
    });
    if (lose) throw new TypeError('synthetic lost response');
    return Response.json({mutateOperationResponses: short ? responses.slice(1) : responses});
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
/**
 * The existing ads themselves (AdService's `ad` resource, which an ad group ad holds), one for each ad group ad of `existing()`: `customers/123/ads/4001` is
 * the ad of `customers/123/adGroupAds/3001~4001`. Responsive search ads, each with a final URL (r25-google-ad-edits-mixed).
 */
export function existingAds({ads = 12} = {}) {
  const out = {ad: {}};
  for (let i = 1; i <= ads; i++)
    out.ad[at('ads', 4000 + i)] = {
      resource_name: at('ads', 4000 + i),
      type: 'RESPONSIVE_SEARCH_AD',
      final_urls: ['https://example.test/old-' + i],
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
  adName = i => at('adGroupAds', 3000 + i + '~' + (4000 + i)),
  adResourceName = i => at('ads', 4000 + i);
/**
 * A Performance Max campaign (`status`) with one asset group (`groupStatus`) that links `headlines` headlines and the other minimums: 2 descriptions, a long
 * headline, a business name, a marketing image, a square image and a logo (asset 7001 to 7003 are the images, which exist). Names are synthetic.
 */
export function pmaxGroup({headlines = 3, status = 'PAUSED', groupStatus = 'ENABLED', pausedHeadlines = 0} = {}) {
  const group = at('assetGroups', 5000),
    links = {},
    assets = {};
  const link = (field, n, type = 'TEXT') => {
    const asset = at('assets', 6000 + n + field.length * 100),
      name = at('assetGroupAssets', '5000~' + (6000 + n + field.length * 100) + '~' + field);
    assets[asset] = {resource_name: asset, type, ...(type === 'TEXT' ? {text_asset: {text: field + ' ' + n}} : {})};
    links[name] = {
      resource_name: name,
      asset_group: group,
      asset,
      field_type: field,
      status: 'ENABLED',
      source: 'ADVERTISER',
    };
    return name;
  };
  const headlineLinks = Array.from({length: headlines}, (_, i) => link('HEADLINE', i + 1));
  for (const name of headlineLinks.slice(0, pausedHeadlines)) links[name].status = 'PAUSED';
  for (const [field, n, type] of [
    ['DESCRIPTION', 1, 'TEXT'],
    ['DESCRIPTION', 2, 'TEXT'],
    ['LONG_HEADLINE', 1, 'TEXT'],
    ['BUSINESS_NAME', 1, 'TEXT'],
    ['MARKETING_IMAGE', 1, 'IMAGE'],
    ['SQUARE_MARKETING_IMAGE', 1, 'IMAGE'],
    ['LOGO', 1, 'IMAGE'],
  ])
    link(field, n, type);
  // The assets a swap may link without creating them: an existing text asset and an image.
  assets[at('assets', 7001)] = {resource_name: at('assets', 7001), type: 'TEXT', text_asset: {text: 'Spare'}};
  return {
    group,
    headlineLinks,
    rows: {
      campaign: {
        [at('campaigns', 4000)]: {
          resource_name: at('campaigns', 4000),
          name: 'PMax',
          status,
          advertising_channel_type: 'PERFORMANCE_MAX',
          brand_guidelines_enabled: false,
        },
      },
      asset_group: {
        [group]: {resource_name: group, name: 'Group', status: groupStatus, campaign: at('campaigns', 4000)},
      },
      asset_group_asset: links,
      asset: assets,
    },
  };
}
export const newAsset = (n, text) => ({
  asset_operation: {create: {resource_name: at('assets', -n), text_asset: {text}}},
});
export const linkTo = (group, asset, field_type) => ({
  asset_group_asset_operation: {create: {asset_group: group, asset, field_type}},
});
export const unlink = name => ({asset_group_asset_operation: {remove: name}});
