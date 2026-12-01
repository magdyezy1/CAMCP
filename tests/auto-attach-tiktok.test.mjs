import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {AssetDiscovery} from '../dist/server/asset-discovery.js';
import {
  authorizeTiktokCatalog,
  bindTiktokCatalog,
  isTiktokCatalogBound,
  tiktokCatalogBindingHooks,
  tiktokCatalogOrigin,
  verifyTiktokAssignment,
} from '../dist/src/tiktok-catalog-scope.js';

/**
 * r25-auto-attach, package A, TikTok: a catalog is attached to the advertisers TikTok itself assigns it to, recorded as a
 * binding of origin provider_assignment, and admitted only while TikTok's assignment read still names the advertiser.
 * Every ID is synthetic. The answer shapes of the three Business Center reads are the ones the code reads (UNVERIFIED
 * against TikTok's pages, see src/tiktok-catalog-scope.ts): these fixtures pin the code's contract, not TikTok's.
 */
const key = Buffer.alloc(32, 71).toString('base64'),
  owner = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
  json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});

function fixture(assigned) {
  const store = new Store(':memory:', key),
    connection = {
      id: 'tt-login',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts: ['111', '222'],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
      isDefault: true,
    },
    sent = [];
  store.putConnection(owner, connection, {accessToken: 'synthetic-access'});
  const discovery = new AssetDiscovery(store, async url => {
    const u = new URL(String(url)),
      path = u.pathname.replace('/open_api', '');
    sent.push(path);
    if (path === '/v1.3/bc/get/')
      return json({code: 0, data: {list: [{bc_info: {bc_id: '9001'}}], page_info: {page: 1, total_page: 1}}});
    if (path === '/v1.3/bc/asset/get/') {
      assert.equal(u.searchParams.get('asset_type'), 'CATALOG');
      return json({
        code: 0,
        data: {
          list: [
            {asset_id: '5001', asset_name: 'Assigned catalog'},
            {asset_id: '5002', asset_name: 'Unassigned catalog'},
          ],
          page_info: {page: 1, total_page: 1},
        },
      });
    }
    if (path === '/v1.3/bc/asset/advertiser/assigned/')
      return json({
        code: 0,
        data: {
          list: (assigned[u.searchParams.get('asset_id')] ?? []).map(advertiser_id => ({advertiser_id})),
          page_info: {page: 1, total_page: 1},
        },
      });
    throw Error('Unexpected synthetic route ' + path);
  });
  return {store, connection, discovery, sent};
}
const discover = async f => {
  const out = await f.discovery.sync(f.connection, ['catalogs'], () => {}, {accounts: ['111', '222']});
  return out.groups[0];
};
const plan = (path, query, account) => ({
  gateway: 'tiktok_native_action',
  action: 'AMCP_STATE_READ',
  method: 'GET',
  path,
  query,
  headers: {},
  readOnly: true,
  destructive: false,
  requiresConfirmation: false,
  accountId: account,
  evidence: 'synthetic',
  warnings: [],
});

test('a catalog assigned to advertiser 111 and not to 222 is attached to 111 only; the Business Center is never an asset', async () => {
  const f = fixture({5001: ['111']});
  try {
    const group = await discover(f);
    assert.equal(group.kind, 'catalogs');
    assert.equal(group.complete, true);
    assert.deepEqual(
      group.assets.map(a => a.id + ' on ' + a.parentId),
      ['5001 on 111'],
    );
    const [asset] = group.assets;
    assert.equal(asset.containerId, '9001');
    assert.equal(asset.proof, '/v1.3/bc/asset/advertiser/assigned/');
    assert.equal(typeof asset.proofReadAt, 'number');
    // Neither the Business Center, nor the catalog assigned to nobody, is attached to anyone.
    assert.ok(!group.assets.some(a => a.id === '9001' || a.id === '5002'));
    // A catalog assigned to several held advertisers is one asset for each; an advertiser the login does not hold gets none.
    const both = fixture({5001: ['111', '222', '999']});
    try {
      assert.deepEqual((await discover(both)).assets.map(a => a.id + ' on ' + a.parentId).sort(), [
        '5001 on 111',
        '5001 on 222',
      ]);
    } finally {
      both.store.close();
    }
  } finally {
    f.store.close();
  }
});

test('an unreadable assignment fails the kind with its reason and attaches nothing', async () => {
  const f = fixture({});
  try {
    const bad = new AssetDiscovery(f.store, async url =>
      new URL(String(url)).pathname.endsWith('/bc/get/')
        ? json({code: 0, data: {list: [{bc_info: {bc_id: '9001'}}]}})
        : json({code: 40001, message: 'synthetic refusal'}),
    );
    const group = (await bad.sync(f.connection, ['catalogs'], () => {}, {accounts: ['111']})).groups[0];
    assert.equal(group.complete, false);
    assert.deepEqual(group.assets, []);
    assert.ok(group.diagnostics?.length >= 1);
  } finally {
    f.store.close();
  }
});

test('the run records a provider_assignment binding for the assigned advertiser only, and an administrator’s binding outlives it', async () => {
  const f = fixture({5001: ['111']});
  try {
    const group = await discover(f),
      hooks = tiktokCatalogBindingHooks,
      attach = (assets, complete = true) =>
        hooks.attach(f.store, f.connection, {kind: 'catalogs', assets, complete, readAt: Date.now()});
    attach(group.assets);
    assert.equal(isTiktokCatalogBound(f.store, f.connection, '111', '9001', '5001'), true);
    assert.equal(tiktokCatalogOrigin(f.store, f.connection, '111', '9001', '5001'), 'provider_assignment');
    assert.equal(isTiktokCatalogBound(f.store, f.connection, '222', '9001', '5001'), false);
    // The Business Center itself is not bound by an assignment: creating a catalog still needs an administrator's binding.
    assert.equal(isTiktokCatalogBound(f.store, f.connection, '111', '9001'), false);
    const listed = hooks.list(f.store, f.connection);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].proof, '/v1.3/bc/asset/advertiser/assigned/');
    assert.match(String(listed[0].read_at), /^\d{4}-\d{2}-\d{2}T/);
    // A complete run that no longer shows the catalog removes its assignment binding.
    attach([]);
    assert.equal(isTiktokCatalogBound(f.store, f.connection, '111', '9001', '5001'), false);
    // An administrator's binding replaces an assignment and is kept by a later run.
    attach(group.assets);
    bindTiktokCatalog(f.store, {userId: 'admin'}, f.connection, {account_id: '111', bc_id: '9001', catalog_id: '5001'});
    assert.equal(tiktokCatalogOrigin(f.store, f.connection, '111', '9001', '5001'), 'administrator');
    attach(group.assets);
    attach([]);
    assert.equal(tiktokCatalogOrigin(f.store, f.connection, '111', '9001', '5001'), 'administrator');
  } finally {
    f.store.close();
  }
});

test('the catalog scope check accepts an assigned catalog, marks the request for re-verification, and refuses the other advertiser', async () => {
  const f = fixture({5001: ['111']});
  try {
    tiktokCatalogBindingHooks.attach(f.store, f.connection, {
      kind: 'catalogs',
      assets: (await discover(f)).assets,
      complete: true,
      readAt: Date.now(),
    });
    const read = plan('/v1.3/catalog/product/get/', {bc_id: '9001', catalog_id: '5001'}, '111');
    assert.equal(
      authorizeTiktokCatalog(read, f.connection, '111', f.store, () => false),
      true,
    );
    // The mark also carries the advertisers the login holds, so the review can count the others (r25-auto-attach-tiktok-writes).
    assert.deepEqual(read.tiktokCatalogAssignment, {bc_id: '9001', catalog_id: '5001', held: ['111', '222']});
    const other = plan('/v1.3/catalog/product/get/', {bc_id: '9001', catalog_id: '5001'}, '222');
    assert.throws(
      () => authorizeTiktokCatalog(other, f.connection, '222', f.store, () => false),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
    );
    // A Business Center request is never admitted by an assignment.
    const bc = plan('/v1.3/catalog/get/', {bc_id: '9001'}, '111');
    assert.throws(
      () => authorizeTiktokCatalog(bc, f.connection, '111', f.store, () => false),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
    );
    // A request an administrator's binding admits carries no mark: it is not re-read.
    bindTiktokCatalog(f.store, {userId: 'admin'}, f.connection, {account_id: '111', bc_id: '9001', catalog_id: '5001'});
    const admin = plan('/v1.3/catalog/product/get/', {bc_id: '9001', catalog_id: '5001'}, '111');
    assert.equal(
      authorizeTiktokCatalog(admin, f.connection, '111', f.store, () => false),
      true,
    );
    assert.equal(admin.tiktokCatalogAssignment, undefined);
  } finally {
    f.store.close();
  }
});

const create = account => ({
  ...plan('/v1.3/catalog/create/', {}, account),
  method: 'POST',
  action: 'tiktok_catalog_create',
  readOnly: false,
  body: {bc_id: '9001', name: 'New catalog', catalog_type: 'ECOM', catalog_conf: {region_code: 'US', currency: 'USD'}},
});

test('a catalog create in a Business Center needs no administrator binding when TikTok lists the advertiser there, re-read at every read of the review', async () => {
  const f = fixture({});
  try {
    let listed = ['111'];
    // The review reads the login's Business Center list first, then that Business Center's advertisers (S2, r25-auto-attach-tiktok-writes).
    const asked = [],
      request = async p => {
        asked.push(p.path + ' ' + p.query.bc_id + ' ' + p.query.asset_type);
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              list: p.path === '/v1.3/bc/get/' ? [{bc_info: {bc_id: '9001'}}] : listed.map(asset_id => ({asset_id})),
            },
          },
        };
      };
    // Admitted for 111 with no binding at all, and marked.
    const mine = create('111');
    assert.equal(
      authorizeTiktokCatalog(mine, f.connection, '111', f.store, () => true),
      true,
    );
    assert.deepEqual(mine.tiktokBcMembership, {bc_id: '9001'});
    // The review's own catalog list read carries the mark and is admitted; it re-reads the list at prepare.
    const stateRead = {
      ...plan('/v1.3/catalog/get/', {bc_id: '9001', page: 1, page_size: 100}, '111'),
      tiktokCatalogState: {role: 'catalogs', bc: '9001'},
      tiktokBcMembership: mine.tiktokBcMembership,
    };
    assert.equal(
      authorizeTiktokCatalog(stateRead, f.connection, '111', f.store, () => true),
      true,
    );
    await verifyTiktokAssignment(stateRead, request);
    assert.deepEqual(asked, ['/v1.3/bc/get/ undefined undefined', '/v1.3/bc/asset/get/ 9001 ADVERTISER']);
    // Refused for 222: the Business Center does not list it.
    const other = {...stateRead, accountId: '222'};
    await assert.rejects(verifyTiktokAssignment(other, request), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
    // Execute: 111 is gone from the list, so the read of the review refuses before anything is sent.
    listed = ['333'];
    await assert.rejects(verifyTiktokAssignment(stateRead, request), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
    // A failed read, and an answer of an unknown shape, refuse too.
    for (const data of [{code: 40001}, {code: 0, data: {unexpected: true}}])
      await assert.rejects(
        verifyTiktokAssignment(stateRead, async () => ({status: 200, headers: {}, data})),
        e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
      );
    // Nothing else in the Business Center is admitted: another catalog, and the native list of every client's catalogs.
    const catalog = plan('/v1.3/catalog/product/get/', {bc_id: '9001', catalog_id: '5009'}, '111');
    catalog.tiktokBcMembership = mine.tiktokBcMembership;
    assert.throws(
      () => authorizeTiktokCatalog(catalog, f.connection, '111', f.store, () => false),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
    );
    assert.throws(
      () =>
        authorizeTiktokCatalog(
          plan('/v1.3/catalog/get/', {bc_id: '9001'}, '111'),
          f.connection,
          '111',
          f.store,
          () => false,
        ),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
    );
    // The native list carrying a mark but no review state read is not the review's own read.
    assert.throws(
      () =>
        authorizeTiktokCatalog(
          {...plan('/v1.3/catalog/get/', {bc_id: '9001'}, '111'), tiktokBcMembership: {bc_id: '9001'}},
          f.connection,
          '111',
          f.store,
          () => false,
        ),
      e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
    );
  } finally {
    f.store.close();
  }
});

test('every read of a marked request re-reads the assignment, and is refused once TikTok no longer names the advertiser', async () => {
  const marked = {
    ...plan('/v1.3/catalog/product/get/', {bc_id: '9001', catalog_id: '5001'}, '111'),
    tiktokCatalogAssignment: {bc_id: '9001', catalog_id: '5001'},
  };
  let assigned = ['111'];
  const asked = [],
    request = async p => {
      asked.push(p.path + ' ' + p.query.asset_id + ' ' + p.query.asset_type);
      return {
        status: 200,
        headers: {},
        data: {code: 0, data: {list: assigned.map(advertiser_id => ({advertiser_id}))}},
      };
    };
  // Prepare: still assigned.
  await verifyTiktokAssignment(marked, request);
  assert.deepEqual(asked, ['/v1.3/bc/asset/advertiser/assigned/ 5001 CATALOG']);
  // Execute: the assignment names another advertiser now.
  assigned = ['222'];
  await assert.rejects(verifyTiktokAssignment(marked, request), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
  // Gone entirely, or an answer of a shape this code does not read: also refused (fails closed).
  assigned = [];
  await assert.rejects(verifyTiktokAssignment(marked, request), e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'));
  await assert.rejects(
    verifyTiktokAssignment(marked, async () => ({status: 200, headers: {}, data: {code: 0, data: {unexpected: 1}}})),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
  await assert.rejects(
    verifyTiktokAssignment(marked, async () => ({status: 200, headers: {}, data: {code: 40001}})),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
  );
  // An unmarked request (an administrator's binding) makes no read.
  asked.length = 0;
  await verifyTiktokAssignment(plan('/v1.3/catalog/product/get/', {bc_id: '9001', catalog_id: '5001'}, '111'), request);
  assert.deepEqual(asked, []);
});
