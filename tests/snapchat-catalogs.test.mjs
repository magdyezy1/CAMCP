import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {snapCatalogStateChecks} from '../dist/src/snapchat-catalogs.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * Snapchat product catalogs, opened by the owner on 2026-09-29. Snapchat's "Dynamic Product Ads" reference (read
 * 2026-09-29): organization catalogs (at most 200), name 1-375 characters, vertical, event_sources; an update "expects
 * the entire object"; DELETE /v1/catalogs/{catalog_id}; Organization Admin required.
 */
const gateway = 'snapchat_native_action',
  registry = new Registry(),
  account = 'acct1',
  actor = {tenantId: 'snap-catalogs', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 67).toString('base64'));
  store.putConnection(
    owner,
    {
      id: '66666666-6666-4666-8666-666666666666',
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic Snap',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const catalogs = new Map([
    [
      'cat-1',
      {
        id: 'cat-1',
        name: 'Shop',
        organization_id: 'org-1',
        vertical: 'COMMERCE',
        default_product_set_id: 'ps-d1',
        event_sources: [
          {id: 'px-1', type: 'PIXEL'},
          {id: 'px-2', type: 'PIXEL'},
        ],
      },
    ],
    [
      'cat-empty',
      {id: 'cat-empty', name: 'Empty', organization_id: 'org-1', vertical: 'COMMERCE', default_product_set_id: 'ps-d2'},
    ],
  ]);
  const feeds = {'cat-1': [{id: 'feed-1', catalog_id: 'cat-1', name: 'Feed'}], 'cat-empty': []};
  const sets = {'cat-1': [{id: 'ps-d1'}, {id: 'ps-7'}], 'cat-empty': [{id: 'ps-d2'}]};
  const calls = [];
  // `lose`: Snapchat received a write and its answer was lost on the way (the write may have been applied).
  let writes = 0,
    lose = false;
  const ok = (key, row, rows) =>
    Response.json({request_status: 'SUCCESS', [key]: rows.map(x => ({sub_request_status: 'SUCCESS', [row]: x}))});
  const transport = new NativeTransport(
    async (url, init) => {
      const u = new URL(String(url)),
        path = u.pathname,
        method = init.method;
      calls.push({method, path});
      if (method === 'GET') {
        if (path === '/v1/adaccounts/' + account)
          return ok('adaccounts', 'adaccount', [{id: account, organization_id: 'org-1'}]);
        if (path === '/v1/adaccounts/' + account + '/pixels')
          return ok('pixels', 'pixel', [{id: 'px-1'}, {id: 'px-2'}, {id: 'px-3'}]);
        if (path === '/v1/organizations/org-1/catalogs') return ok('catalogs', 'catalog', [...catalogs.values()]);
        let m = /^\/v1\/catalogs\/([\w-]+)\/product_feeds$/.exec(path);
        if (m) return ok('product_feeds', 'product_feed', feeds[m[1]] ?? []);
        m = /^\/v1\/catalogs\/([\w-]+)\/product_sets$/.exec(path);
        if (m) return ok('product_sets', 'product_set', sets[m[1]] ?? []);
        m = /^\/v1\/catalogs\/([\w-]+)$/.exec(path);
        if (m && catalogs.has(m[1])) return ok('catalogs', 'catalog', [catalogs.get(m[1])]);
        if (m) return Response.json({request_status: 'ERROR'}, {status: 404});
        throw Error('Unexpected read ' + path);
      }
      writes++;
      if (lose) throw new TypeError('synthetic lost response');
      const b = init.body ? JSON.parse(String(init.body)) : {};
      if (path === '/v1/organizations/org-1/catalogs' && method === 'POST') {
        const c = {...b.catalogs[0], id: 'cat-new', default_product_set_id: 'ps-dn'};
        catalogs.set(c.id, c);
        return ok('catalogs', 'catalog', [c]);
      }
      if (path === '/v1/organizations/org-1/catalogs' && method === 'PUT') {
        const c = {...catalogs.get(b.catalogs[0].id), ...b.catalogs[0]};
        catalogs.set(c.id, c);
        return ok('catalogs', 'catalog', [c]);
      }
      const m = /^\/v1\/catalogs\/([\w-]+)$/.exec(path);
      if (m && method === 'DELETE') {
        catalogs.delete(m[1]);
        return Response.json({request_status: 'SUCCESS', catalogs: []});
      }
      throw Error('Unexpected write ' + method + ' ' + path);
    },
    async () => {},
    30000,
    8 * 1024 * 1024,
    100,
  );
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const prepare = (action, params, payload) =>
    service.call(
      'amcp_write',
      {action: 'prepare', gateway, arguments: {action, account_id: account, params, ...(payload ? {payload} : {})}},
      actor,
    );
  const create = (catalog, org = 'org-1') =>
    prepare(
      'snapchat_organizations_organization_id_catalogs_create',
      {organization_id: org},
      {catalogs: [{organization_id: org, ...catalog}]},
    );
  const update = catalog =>
    prepare(
      'snapchat_organizations_organization_id_catalogs_update',
      {organization_id: 'org-1'},
      {catalogs: [{organization_id: 'org-1', ...catalog}]},
    );
  // r25-auto-meta-snap: a write that names no organization anywhere (path and catalog) is made in the ad account's own.
  const createOwn = catalog =>
    prepare('snapchat_organizations_organization_id_catalogs_create', {}, {catalogs: [catalog]});
  const updateOwn = catalog =>
    prepare('snapchat_organizations_organization_id_catalogs_update', {}, {catalogs: [catalog]});
  const remove = id => prepare('snapchat_catalogs_catalog_id_delete', {catalog_id: id});
  const execute = p =>
    service.call(
      'amcp_write',
      {action: 'execute', review_id: p.data.review_id, idempotency_key: p.data.idempotency_key, confirmed: true},
      actor,
    );
  const verify = p => service.call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}, actor);
  return {
    store,
    calls,
    catalogs,
    prepare,
    create,
    update,
    createOwn,
    updateOwn,
    remove,
    execute,
    verify,
    writes: () => writes,
    setLose: value => {
      lose = value;
    },
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
  return r;
};
const refused = (r, code) => assert.equal(r.error?.code, code, JSON.stringify(r).slice(0, 700));

test('a COMMERCE catalog is created in the ad account organization with its pixels, and read back', async () => {
  const f = fixture();
  try {
    const p = ok(
      await f.create({name: 'Riyadh shop', vertical: 'COMMERCE', event_sources: [{id: 'px-3', type: 'PIXEL'}]}),
    );
    assert.equal(p.data.creative_impact.operation, 'create');
    ok(await f.execute(p));
    const v = ok(await f.verify(p));
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 900));
    refused(
      await f.create({name: 'X', vertical: 'COMMERCE', event_sources: [{id: 'px-99', type: 'PIXEL'}]}),
      'STATE_TARGET_MISMATCH',
    );
    refused(await f.create({name: 'X', vertical: 'COMMERCE'}, 'org-2'), 'STATE_TARGET_MISMATCH');
  } finally {
    f.store.close();
  }
});

test('shapes are refused before any request: batches, other verticals, apps, partial updates', async () => {
  const f = fixture();
  try {
    for (const catalog of [
      {name: 'X', vertical: 'HOTELS'},
      {name: 'X', vertical: 'COMMERCE', event_sources: [{id: 'app-1', type: 'MOBILE_APP'}]},
      {name: '', vertical: 'COMMERCE'},
      {name: 'X', vertical: 'COMMERCE', source: 'FEED'},
    ])
      assert.equal((await f.create(catalog)).success, false, JSON.stringify(catalog));
    assert.equal(f.calls.length, 0);
  } finally {
    f.store.close();
  }
});

// r25-update-shapes: "The API expects the entire object" (Dynamic Product Ads): an update that names only what it changes is no longer refused, the
// review puts the other attributes back from the catalog's live read, and says so.
test('an update that names only the id and the name is prepared whole from the catalog’s live read, each restated attribute shown', async () => {
  const f = fixture();
  try {
    const p = ok(await f.update({id: 'cat-1', name: 'Renamed'}));
    const sent = p.data.request.body.catalogs[0];
    assert.equal(sent.name, 'Renamed');
    assert.equal(sent.vertical, 'COMMERCE');
    assert.deepEqual(sent.event_sources.map(x => x.id).sort(), ['px-1', 'px-2']);
    assert.equal(p.data.creative_impact.restated_unchanged.vertical, 'COMMERCE');
    assert.deepEqual(p.data.creative_impact.changed.name.after, 'Renamed');
    assert.equal(p.data.creative_impact.may_affect_serving, false);
  } finally {
    f.store.close();
  }
});

// r25-update-shapes: EXECUTE sends the whole catalog prepare reviewed. An event source the catalog already holds is its own: a pixel of a sibling ad account
// passes prepare (the caller named none) and must not fail execute, which sees the restated sources.
test('a partial update of a catalog that holds a pixel of a sibling account is executed whole, and refused as STATE_CHANGED when the catalog changed since', async () => {
  const f = fixture();
  try {
    f.catalogs.get('cat-1').event_sources = [
      {id: 'px-1', type: 'PIXEL'},
      {id: 'px-9', type: 'PIXEL'},
    ];
    const p = ok(await f.update({id: 'cat-1', name: 'Renamed'}));
    ok(await f.execute(p));
    const after = f.catalogs.get('cat-1');
    assert.equal(after.name, 'Renamed');
    assert.deepEqual(after.event_sources.map(x => x.id).sort(), ['px-1', 'px-9']);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    const q = ok(await f.update({id: 'cat-1', name: 'Renamed again'}));
    f.catalogs.get('cat-1').vertical = 'COMMERCE';
    f.catalogs.get('cat-1').name = 'Changed by someone else';
    const changed = await f.execute(q);
    assert.equal(changed.error?.code, 'STATE_CHANGED', JSON.stringify(changed).slice(0, 400));
    assert.equal(f.writes(), 1);
  } finally {
    f.store.close();
  }
});

// r25-update-shapes-rest item 4: a pixel the caller ADDS (not held in the read) is still judged, though the catalog's own sources are exempt.
test('an update that adds a pixel of no ad account is refused, with the held sources restated', async () => {
  const f = fixture();
  try {
    refused(
      await f.update({
        id: 'cat-1',
        event_sources: [
          {id: 'px-1', type: 'PIXEL'},
          {id: 'px-99', type: 'PIXEL'},
        ],
      }),
      'STATE_TARGET_MISMATCH',
    );
    assert.equal(f.writes(), 0);
  } finally {
    f.store.close();
  }
});

test('an update sends the whole catalog and says which event sources it drops', async () => {
  const f = fixture();
  try {
    const p = ok(
      await f.update({id: 'cat-1', name: 'Shop', vertical: 'COMMERCE', event_sources: [{id: 'px-1', type: 'PIXEL'}]}),
    );
    assert.match(p.data.creative_impact.warning, /drops event source\(s\) px-2/);
    ok(await f.execute(p));
    const v = ok(await f.verify(p));
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 900));
  } finally {
    f.store.close();
  }
});

test('only an empty catalog is deleted: no feed, no product set but the default', async () => {
  const f = fixture();
  try {
    const full = await f.remove('cat-1');
    refused(full, 'CATALOG_NOT_EMPTY');
    assert.match(full.error.message, /its product feed and 1 product set/);
    assert.match(full.error.remedy.action, /Nothing was submitted.*each with its own review/);
    refused(await f.remove('cat-other'), 'STATE_TARGET_MISMATCH');
    const p = ok(await f.remove('cat-empty'));
    ok(await f.execute(p));
    const v = ok(await f.verify(p));
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 900));
  } finally {
    f.store.close();
  }
});

// r25-auto-meta-snap (owner, 2026-12-01: "i shouldn't ask my users to input every single ID"): a catalog belongs to the ad account's own
// organization, which Snapchat's read of the account already proves, so a write that names none is made in it, and the review says so.
test('a catalog write that names no organization is made in the ad account’s own, which the review states and the request carries', async () => {
  const f = fixture();
  try {
    const p = ok(
      await f.createOwn({name: 'Riyadh shop', vertical: 'COMMERCE', event_sources: [{id: 'px-3', type: 'PIXEL'}]}),
    );
    assert.equal(p.data.creative_impact.organization_id, 'org-1');
    assert.match(
      p.data.creative_impact.organization_found_automatically,
      /^Organization org-1, found automatically: the ad account’s own organization/,
    );
    // The reviewed request holds the organization in its path and its catalog, never the name the compile gave the path.
    const stored = f.store.documents(actor.tenantId, 'write_review')[0].plan;
    assert.equal(stored.path, '/v1/organizations/org-1/catalogs');
    assert.equal(stored.body.catalogs[0].organization_id, 'org-1');
    ok(await f.execute(p));
    assert.equal(f.catalogs.get('cat-new').organization_id, 'org-1');
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    assert.ok(!f.calls.some(c => c.path.includes('account-organization')), 'the name is never sent');
    // An update names no organization either, and the catalog it sends back is whole.
    const u = ok(
      await f.updateOwn({
        id: 'cat-1',
        name: 'Shop',
        vertical: 'COMMERCE',
        event_sources: [{id: 'px-1', type: 'PIXEL'}],
      }),
    );
    assert.equal(u.data.creative_impact.organization_id, 'org-1');
    assert.match(u.data.creative_impact.organization_found_automatically, /^Organization org-1, found automatically/);
    assert.match(u.data.creative_impact.warning, /drops event source\(s\) px-2/);
  } finally {
    f.store.close();
  }
});

test('a catalog that names the organization in its path but not in the catalog takes the path’s, which is proven to be the account’s', async () => {
  const f = fixture();
  try {
    const p = ok(
      await f.prepare(
        'snapchat_organizations_organization_id_catalogs_create',
        {organization_id: 'org-1'},
        {catalogs: [{name: 'Riyadh shop', vertical: 'COMMERCE'}]},
      ),
    );
    assert.equal(f.store.documents(actor.tenantId, 'write_review')[0].plan.body.catalogs[0].organization_id, 'org-1');
    assert.equal(p.data.creative_impact.organization_found_automatically, undefined, 'the person named it');
    // The same call for another organization is refused by the account read, as before.
    assertRefused(
      await f.prepare(
        'snapchat_organizations_organization_id_catalogs_create',
        {organization_id: 'org-2'},
        {catalogs: [{name: 'Riyadh shop', vertical: 'COMMERCE'}]},
      ),
      'STATE_TARGET_MISMATCH',
    );
  } finally {
    f.store.close();
  }
});

test('an organization the request names that is not the ad account’s is refused as before, and the refusal never names the account’s own', async () => {
  const f = fixture();
  try {
    const refused = await f.create({name: 'X', vertical: 'COMMERCE'}, 'org-2');
    assertRefused(refused, 'STATE_TARGET_MISMATCH', {writes: () => f.writes()});
    assert.match(refused.error.message, /Leave organization_id out/);
    assert.ok(!JSON.stringify(refused).includes('org-1'), 'an agency’s organization holds other clients’ accounts');
    // A catalog that names another organization than its path is refused offline, before any request.
    const before = f.calls.length;
    const mixed = await f.prepare(
      'snapchat_organizations_organization_id_catalogs_create',
      {organization_id: 'org-1'},
      {catalogs: [{organization_id: 'org-2', name: 'X', vertical: 'COMMERCE'}]},
    );
    assertRefused(mixed, 'INVALID_SNAPCHAT_CATALOG');
    assert.equal(f.calls.length, before);
  } finally {
    f.store.close();
  }
});

test('a review that still holds the name the compile gave the organization is completed at prepare and never executed', () => {
  const plan = () => ({
    gateway,
    accountId: account,
    action: 'snapchat_organizations_organization_id_catalogs_create',
    method: 'POST',
    path: '/v1/organizations/account-organization/catalogs',
    query: {},
    headers: {},
    body: {catalogs: [{name: 'X', vertical: 'COMMERCE'}]},
    readOnly: false,
    destructive: false,
    requiresConfirmation: true,
    evidence: 'synthetic',
    warnings: [],
  });
  const state = [{organization_id: 'org-1', catalogs: []}];
  const prepared = plan();
  snapCatalogStateChecks(prepared, state, true);
  assert.equal(prepared.path, '/v1/organizations/org-1/catalogs');
  assert.equal(prepared.body.catalogs[0].organization_id, 'org-1');
  assert.throws(
    () => snapCatalogStateChecks(plan(), state, false),
    e => assertRefused(e, 'INCOMPLETE_STATE'),
  );
  assert.throws(
    () => snapCatalogStateChecks(plan(), [{catalogs: []}], true),
    e => assertRefused(e, 'INCOMPLETE_STATE'),
  );
  // A write that names its organization everywhere is left as it is, at prepare and at execute.
  const named = plan();
  named.path = '/v1/organizations/org-1/catalogs';
  named.body.catalogs[0].organization_id = 'org-1';
  snapCatalogStateChecks(named, state, true);
  snapCatalogStateChecks(named, state, false);
  assert.equal(named.path, '/v1/organizations/org-1/catalogs');
});

// The lead's D2 (2026-12-01, the owner's floor of no duplicate writes): an organization left out and the same organization typed are one create to
// the guard against creating twice, whichever is prepared first. The organization is filled from Snapchat's own read of the ad account, after the
// request was first identified, so the guard compares the identity of the filled request too.
test('a catalog that leaves its organization out and the same catalog that names it are one create to the guard, in either order', async () => {
  const catalog = {name: 'Riyadh shop', vertical: 'COMMERCE', event_sources: [{id: 'px-3', type: 'PIXEL'}]},
    make = (f, kind) => (kind === 'omitted' ? f.createOwn(catalog) : f.create(catalog)),
    identity = (f, r) => f.store.document(actor.tenantId, 'write_review', r.data.review_id).request_identity;
  for (const [first, second] of [
    ['omitted', 'typed'],
    ['typed', 'omitted'],
  ]) {
    const label = first + ' then ' + second;
    // The first create completed: the second is prepared with the warning that names it.
    const done = fixture();
    try {
      const a = ok(await make(done, first));
      ok(await done.execute(a));
      const b = ok(await make(done, second));
      assert.equal(b.data.duplicate_warning?.earlier_review_id, a.data.review_id, label);
      assert.equal(identity(done, b), identity(done, a), label + ': one request, one identity');
    } finally {
      done.store.close();
    }
    // The first create's answer was lost, so it may have been applied: the second is refused as an identical create, and nothing is sent.
    const lost = fixture();
    try {
      const a = ok(await make(lost, first));
      // Prepared, neither sent: the same request has the same identity, typed or found.
      assert.equal(
        identity(lost, ok(await make(lost, second))),
        identity(lost, a),
        label + ': one request, one identity',
      );
      lost.setLose(true);
      assertRefused(await lost.execute(a), 'WRITE_OUTCOME_UNCERTAIN');
      lost.setLose(false);
      const sent = lost.writes(),
        b = await make(lost, second);
      assertRefused(b, 'DUPLICATE_OF_UNCERTAIN_WRITE');
      assert.equal(b.error.details.earlier_match, 'identical', label);
      assert.equal(b.error.details.earlier_review_id, a.data.review_id, label);
      assert.equal(lost.writes(), sent, label + ': nothing more was sent');
    } finally {
      lost.store.close();
    }
  }
});

test('the ledger lists the catalog writes; catalog roles stay blocked', () => {
  const rows = actionContracts(registry);
  assert.deepEqual(
    rows
      .filter(r => r.family === 'snapchat_catalogs')
      .map(r => r.action)
      .sort(),
    [
      'snapchat_catalog_delete',
      'snapchat_catalogs_catalog_id_delete',
      'snapchat_organizations_organization_id_catalogs_create',
      'snapchat_organizations_organization_id_catalogs_update',
    ],
  );
  assert.equal(rows.find(r => r.action === 'snapchat_catalog_role_create')?.status, 'blocked_write');
});
