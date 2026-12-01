import assert from 'node:assert/strict';
import {Store} from '../../dist/src/store.js';
import {Registry} from '../../dist/src/catalog.js';
import {MirrorService} from '../../dist/src/service.js';
import {NativeTransport} from '../../dist/src/transport.js';
import {saveSpendPolicy} from '../../dist/src/spend-policy.js';
import {saveAccessSet} from '../../dist/src/access-sets.js';
import {bindTiktokCatalog} from '../../dist/src/tiktok-catalog-scope.js';

/**
 * A synthetic TikTok Business API for the catalog write families (r25-m4b-catalogs). Every ID is synthetic. `provider`
 * answers each request: `({method, path, query, body, state}) => data | Response | undefined`; a GET sees its query, a POST
 * its JSON body. The login holds the administrator's binding of the Business Center and the catalog unless told otherwise.
 */
export const TIKTOK = '39393939-3939-4393-9393-393939393939',
  gateway = 'tiktok_native_action',
  account = '123',
  bc = '9001',
  catalog = '5001';
const registry = new Registry(),
  key = Buffer.alloc(32, 97).toString('base64');
/**
 * TikTok's two reference lists a catalog create is checked against (r25-tiktok-catalog-regions; pages read 2026-12-01, shapes UNVERIFIED
 * live): `data.region_codes` of "Get available regions" (bc_id required) and `data.list[]` of `{location, currency: [..]}` of "Get locations
 * and currencies" (no parameter). A provider that answers neither route gets these answers, from `state.regions` and `state.locations` when
 * a test sets them; every code is synthetic, and CH lists two currencies so a test can ask for a choice.
 */
export const referenceRegions = ['AE', 'CH', 'DE', 'SA', 'US'],
  referenceLocations = [
    {location: 'AE', currency: ['AED']},
    {location: 'CH', currency: ['CHF', 'EUR']},
    {location: 'DE', currency: ['EUR']},
    {location: 'SA', currency: ['SAR']},
    {location: 'US', currency: ['USD']},
  ];
const referenceAnswer = (path, query, state) =>
  path === '/v1.3/catalog/location_currency/get/'
    ? {list: state.locations ?? referenceLocations}
    : path === '/v1.3/catalog/available_country/get/'
      ? query.bc_id
        ? {region_codes: state.regions ?? referenceRegions}
        : Response.json({code: 40002, message: 'bc_id: field is required', request_id: 'synthetic'})
      : undefined;
export const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
  return r;
};
export function catalogFixture({
  provider,
  state = {},
  bindBc = true,
  bindCatalog = true,
  policy = {},
  tenant = 'catalog-writes',
  // The login's advertisers; `limited` makes the operator a member limited to `account` by a client access set (r25 round 2).
  accounts = [account],
  limited = false,
}) {
  const owner = {tenantId: tenant, userId: 'operator', role: 'admin'},
    store = new Store(':memory:', key);
  const connection = {
    id: TIKTOK,
    tenantId: tenant,
    gateway,
    accounts,
    writeAccounts: accounts,
    enabled: true,
    label: 'Synthetic TikTok',
    scopes: [],
  };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  const set = limited
      ? saveAccessSet(store, owner, {
          name: 'Client',
          bindings: [{gateway, connection_id: TIKTOK, account_id: account}],
        })
      : undefined,
    actor = {tenantId: tenant, userId: 'operator', role: 'operator', ...(set ? {accessSetId: set.id} : {})};
  if (bindBc) bindTiktokCatalog(store, owner, connection, {account_id: account, bc_id: bc});
  if (bindCatalog) bindTiktokCatalog(store, owner, connection, {account_id: account, bc_id: bc, catalog_id: catalog});
  saveSpendPolicy(store, owner, {gateway, account_id: account, connection_id: TIKTOK, confirmed: true, policy});
  let n = 0,
    writes = 0;
  const requests = [],
    queries = [],
    sent = [];
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET',
      query = Object.fromEntries(u.searchParams.entries()),
      body = method === 'POST' ? JSON.parse(init.body) : undefined;
    requests.push(method + ' ' + path);
    queries.push({method, path, query});
    if (method === 'POST') {
      writes++;
      sent.push({path, body});
    }
    let answer = await provider({method, path, query, body, state, url: u});
    if (answer === undefined && method === 'GET') answer = referenceAnswer(path, query, state);
    if (answer instanceof Response) return answer;
    if (answer === undefined) throw new Error('Unexpected TikTok request ' + method + ' ' + path);
    return Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data: answer});
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const prepare = (action, payload) =>
    service.call(
      'amcp_write',
      {action: 'prepare', gateway, connection_id: TIKTOK, arguments: {action, account_id: account, payload}},
      actor,
    );
  const execute = (p, extra = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        ...extra,
      },
      actor,
    );
  const verify = p => service.call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}, actor);
  const inspect = (action, payload) =>
    service.call(
      'amcp_write',
      {action: 'inspect', gateway, connection_id: TIKTOK, arguments: {action, account_id: account, payload}},
      actor,
    );
  const read = (action, params) =>
    service.call('tiktok_native_action', {action, advertiser_id: account, connection_id: TIKTOK, params}, actor);
  // Any tool call as this operator, for the call a refusal names (`next_call`).
  const call = (tool, input) => service.call(tool, input, actor);
  return {
    store,
    connection,
    owner,
    state,
    requests,
    queries,
    sent,
    prepare,
    execute,
    verify,
    inspect,
    read,
    call,
    writes: () => writes,
    setPolicy: p =>
      saveSpendPolicy(store, owner, {gateway, account_id: account, connection_id: TIKTOK, confirmed: true, policy: p}),
    close: () => store.close(),
  };
}
/** The catalog row TikTok's "Get catalogs" returns. */
export const catalogRow = (id = catalog, type = 'ECOM', name = 'Store catalog') => ({
  catalog_id: id,
  catalog_name: name,
  catalog_type: type,
  catalog_conf: {country: 'US', currency: 'USD'},
  create_time: '2026-01-01 00:00:00',
});
/** The answer of "Get catalogs": one page. */
export const catalogList = rows => ({
  list: rows,
  page_info: {page: 1, page_size: 10, total_number: rows.length, total_page: 1},
});
