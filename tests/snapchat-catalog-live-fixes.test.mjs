import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * Package r25-catalog-live-fixes: the lead's live run of 2026-11-30 (a Snapchat catalog created, renamed and deleted on a test
 * ad account). Snapchat's "Dynamic Product Ads" reference (read 2026-11-30): a catalog's `source` is "set automatically on creation"
 * (read only), "The API expects the entire object when updating any fields", only `name` and `event_sources` update, NOT_FOUND
 * is the documented error of a missing catalog, and a delete answers {request_status: SUCCESS, catalogs: []}. The live refusals
 * below are in the shape the lead saw: HTTP 200, request_status ERROR, a sub_request_status ERROR with its reason.
 */
before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});
const gateway = 'snapchat_native_action',
  registry = new Registry(),
  account = 'acct1',
  actor = {tenantId: 'snap-catalog-live', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const settings = {commerce_settings: {native_checkout_eligibility: 'INELIGIBLE'}, visibility_type: 'EXTERNAL'};
const refusal = reason =>
  Response.json({
    request_status: 'ERROR',
    request_id: 'synthetic-request',
    catalogs: [{sub_request_status: 'ERROR', sub_request_error_reason: reason}],
  });
function fixture(mode = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 68).toString('base64'));
  store.putConnection(
    owner,
    {
      id: '66666666-6666-4666-8666-666666666667',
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
        source: 'BUSINESS_MANAGER',
        settings,
        default_product_set_id: 'ps-d1',
        event_sources: [{id: 'px-1', type: 'PIXEL'}],
      },
    ],
    [
      'cat-empty',
      {
        id: 'cat-empty',
        name: 'Empty',
        organization_id: 'org-1',
        vertical: 'COMMERCE',
        source: 'BUSINESS_MANAGER',
        settings,
        default_product_set_id: 'ps-d2',
      },
    ],
  ]);
  const sent = [];
  const ok = (key, row, rows) =>
    Response.json({request_status: 'SUCCESS', [key]: rows.map(x => ({sub_request_status: 'SUCCESS', [row]: x}))});
  const transport = new NativeTransport(
    async (url, init) => {
      const path = new URL(String(url)).pathname,
        method = init.method;
      if (method === 'GET') {
        if (path === '/v1/adaccounts/' + account)
          return ok('adaccounts', 'adaccount', [{id: account, organization_id: 'org-1'}]);
        if (path === '/v1/adaccounts/' + account + '/pixels')
          return ok('pixels', 'pixel', [{id: 'px-1'}, {id: 'px-2'}]);
        if (path === '/v1/organizations/org-1/catalogs') return ok('catalogs', 'catalog', [...catalogs.values()]);
        let m = /^\/v1\/catalogs\/([\w-]+)\/product_feeds$/.exec(path);
        if (m) return ok('product_feeds', 'product_feed', []);
        m = /^\/v1\/catalogs\/([\w-]+)\/product_sets$/.exec(path);
        if (m) return ok('product_sets', 'product_set', [{id: catalogs.get(m[1])?.default_product_set_id}]);
        m = /^\/v1\/catalogs\/([\w-]+)$/.exec(path);
        if (m && catalogs.has(m[1])) return ok('catalogs', 'catalog', [catalogs.get(m[1])]);
        // What the lead saw for the deleted catalog: HTTP 200 with an unsuccessful result, not an HTTP 404.
        if (m) return refusal('Catalog not found');
        throw Error('Unexpected read ' + path);
      }
      const b = init.body ? JSON.parse(String(init.body)) : {};
      sent.push({method, path, body: b});
      if (mode.refuse) return refusal(mode.refuse);
      if (mode.status) return new Response('', {status: mode.status});
      if (mode.empty) return Response.json({request_status: 'SUCCESS', catalogs: []});
      let answer;
      if (path === '/v1/organizations/org-1/catalogs' && method === 'POST') {
        const c = {
          ...b.catalogs[0],
          id: 'cat-new',
          source: 'BUSINESS_MANAGER',
          settings,
          default_product_set_id: 'ps-dn',
        };
        if (!mode.dropped) catalogs.set(c.id, c);
        answer = ok('catalogs', 'catalog', [c]);
      } else if (path === '/v1/organizations/org-1/catalogs' && method === 'PUT') {
        // Snapchat's contract: the whole object, and an omitted source reads as a switch of source.
        if (b.catalogs[0].source !== 'BUSINESS_MANAGER')
          return refusal(
            'Error code: CAT_VALIDATION_ERROR_CANNOT_SWITCH_CATALOG_SOURCE, message: Catalog source cannot be switched.',
          );
        const c = {...catalogs.get(b.catalogs[0].id), ...b.catalogs[0]};
        if (!mode.dropped) catalogs.set(c.id, c);
        answer = ok('catalogs', 'catalog', [c]);
      } else {
        const m = /^\/v1\/catalogs\/([\w-]+)$/.exec(path);
        if (!m || method !== 'DELETE') throw Error('Unexpected write ' + method + ' ' + path);
        if (!mode.dropped) catalogs.delete(m[1]);
        answer = Response.json({request_status: 'SUCCESS', catalogs: []});
      }
      if (mode.lose) throw new TypeError('synthetic lost response');
      return answer;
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
  const call = (tool, args) => service.call(tool, args, actor);
  const prepare = (action, params, payload) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      arguments: {action, account_id: account, params, ...(payload ? {payload} : {})},
    });
  const org = {organization_id: 'org-1'};
  const create = catalog =>
    prepare('snapchat_organizations_organization_id_catalogs_create', org, {
      catalogs: [{organization_id: 'org-1', ...catalog}],
    });
  const update = catalog =>
    prepare('snapchat_organizations_organization_id_catalogs_update', org, {
      catalogs: [{organization_id: 'org-1', ...catalog}],
    });
  const remove = id => prepare('snapchat_catalogs_catalog_id_delete', {catalog_id: id});
  const execute = p =>
    call('amcp_write', {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.idempotency_key,
      confirmed: true,
    });
  const status = p => call('amcp_write', {action: 'status', review_id: p.data.review_id});
  const reconcile = p => call('amcp_write', {action: 'reconcile', review_id: p.data.review_id});
  const verify = p => call('amcp_campaign', {action: 'verify', review_id: p.data.review_id});
  return {store, sent, catalogs, create, update, remove, execute, status, reconcile, verify, mode};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
  return r;
};
const shop = {id: 'cat-1', name: 'Renamed', vertical: 'COMMERCE', event_sources: [{id: 'px-1', type: 'PIXEL'}]};

test('1: an update carries the catalog source and settings as the review read them, shows them unchanged, and Snapchat accepts it', async () => {
  const f = fixture();
  try {
    const p = ok(await f.update(shop));
    // The review shows the carried source as the catalog has it: the same value before and after.
    const row = p.data.summary.changes.find(x => x.field === 'source');
    assert.deepEqual([row?.old, row?.new], ['BUSINESS_MANAGER', 'BUSINESS_MANAGER']);
    ok(await f.execute(p));
    const put = f.sent.find(x => x.method === 'PUT').body.catalogs[0];
    assert.equal(put.source, 'BUSINESS_MANAGER');
    assert.deepEqual(put.settings, settings);
    assert.equal(put.name, 'Renamed');
    assert.equal(f.catalogs.get('cat-1').name, 'Renamed');
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('1: naming the unchanged source is the same request; changing the source or the settings is refused before anything is sent', async () => {
  const f = fixture();
  try {
    ok(await f.update({...shop, source: 'BUSINESS_MANAGER', settings}));
    assertRefused(await f.update({...shop, source: 'FEED'}), 'INVALID_SNAPCHAT_CATALOG');
    assertRefused(
      await f.update({...shop, settings: {...settings, visibility_type: 'INTERNAL'}}),
      'INVALID_SNAPCHAT_CATALOG',
    );
    assert.equal(f.sent.length, 0);
  } finally {
    f.store.close();
  }
});

test('2: a definite refusal in a 200 answer (request_status ERROR, sub-request ERROR with a reason) is rejected, nothing applied, and the write is prepared again', async () => {
  const f = fixture({
    refuse:
      'Error code: CAT_VALIDATION_ERROR_CANNOT_SWITCH_CATALOG_SOURCE, message: Catalog source cannot be switched.',
  });
  try {
    const p = ok(await f.update(shop));
    const first = await f.execute(p);
    assertRefused(first, 'PLATFORM_ERROR');
    assert.equal(first.error.details.submission, 'rejected', JSON.stringify(first.error).slice(0, 700));
    assert.equal(first.error.details.key_retired, true);
    assert.equal((await f.status(p)).data.state, 'rejected');
    assert.equal(f.catalogs.get('cat-1').name, 'Shop');
    f.mode.refuse = undefined;
    const again = ok(await f.update(shop));
    assert.notEqual(again.data.review_id, p.data.review_id);
    ok(await f.execute(again));
  } finally {
    f.store.close();
  }
});

for (const [name, mode, code, state = 'uncertain'] of [
  ['a lost response', {lose: true}, 'WRITE_OUTCOME_UNCERTAIN'],
  ['an HTTP 502 without a body', {status: 502}, 'UPSTREAM_ERROR'],
  ['a SUCCESS answer without the catalog', {empty: true}, 'WRITE_PARTIAL_OR_FAILED', 'failed'],
])
  test('2: ' + name + ' is never recorded as rejected', async () => {
    const f = fixture(mode);
    try {
      const p = ok(await f.update(shop));
      const first = await f.execute(p);
      assertRefused(first, code);
      assert.notEqual(first.error.details?.submission, 'rejected', JSON.stringify(first.error).slice(0, 500));
      assert.equal((await f.status(p)).data.state, state);
    } finally {
      f.store.close();
    }
  });

test('3: a lost update is reconciled from the organization catalogs: applied, and not applied', async () => {
  const applied = fixture({lose: true});
  try {
    const p = ok(await applied.update(shop));
    assertRefused(await applied.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    const r = await applied.reconcile(p);
    assert.equal(r.data.classification, 'appears_applied', JSON.stringify(r.data).slice(0, 700));
    assert.equal(applied.sent.length, 1, 'reconcile sends nothing');
  } finally {
    applied.store.close();
  }
  const dropped = fixture({lose: true, dropped: true});
  try {
    const p = ok(await dropped.update(shop));
    assertRefused(await dropped.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    const r = await dropped.reconcile(p);
    assert.equal(r.data.classification, 'appears_not_applied', JSON.stringify(r.data).slice(0, 700));
  } finally {
    dropped.store.close();
  }
});

test('3: a lost delete is reconciled: gone is applied, still there is not applied', async () => {
  const applied = fixture({lose: true});
  try {
    const p = ok(await applied.remove('cat-empty'));
    assertRefused(await applied.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    const r = await applied.reconcile(p);
    assert.equal(r.data.classification, 'appears_applied', JSON.stringify(r.data).slice(0, 700));
  } finally {
    applied.store.close();
  }
  const dropped = fixture({lose: true, dropped: true});
  try {
    const p = ok(await dropped.remove('cat-empty'));
    assertRefused(await dropped.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    const r = await dropped.reconcile(p);
    assert.equal(r.data.classification, 'appears_not_applied', JSON.stringify(r.data).slice(0, 700));
  } finally {
    dropped.store.close();
  }
});

test('3: a lost create is found by its name among the organization catalogs, and is not found when nothing was made', async () => {
  const body = {name: 'DNU Probe', vertical: 'COMMERCE', event_sources: [{id: 'px-1', type: 'PIXEL'}]};
  const applied = fixture({lose: true});
  try {
    const p = ok(await applied.create(body));
    assertRefused(await applied.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    const r = await applied.reconcile(p);
    assert.equal(r.data.classification, 'appears_applied', JSON.stringify(r.data).slice(0, 700));
  } finally {
    applied.store.close();
  }
  const dropped = fixture({lose: true, dropped: true});
  try {
    const p = ok(await dropped.create(body));
    assertRefused(await dropped.execute(p), 'WRITE_OUTCOME_UNCERTAIN');
    const r = await dropped.reconcile(p);
    assert.equal(r.data.classification, 'appears_not_applied', JSON.stringify(r.data).slice(0, 700));
  } finally {
    dropped.store.close();
  }
});

test('4: a delete is verified gone when Snapchat answers the catalog read with an unsuccessful result', async () => {
  const f = fixture();
  try {
    const p = ok(await f.remove('cat-empty'));
    ok(await f.execute(p));
    const v = ok(await f.verify(p));
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 900));
  } finally {
    f.store.close();
  }
});

test('4: a delete that left the catalog in the organization is not verified', async () => {
  const f = fixture({dropped: true});
  try {
    const p = ok(await f.remove('cat-empty'));
    ok(await f.execute(p));
    const v = await f.verify(p);
    assert.notEqual(v.data?.status, 'verified', JSON.stringify(v).slice(0, 900));
  } finally {
    f.store.close();
  }
});

test('5: the review names one catalog by name and ID, in the singular, with no phantom organization target', async () => {
  const f = fixture();
  try {
    const c = ok(await f.create({name: 'DNU Probe', vertical: 'COMMERCE'}));
    assert.equal(c.data.summary.entity, 'catalog');
    assert.match(c.data.summary.text, /^Create 1 catalog in account /);
    assert.doesNotMatch(c.data.summary.text, /catalogs/);
    const u = ok(await f.update(shop));
    assert.match(u.data.summary.text, /^Update 1 catalog in account /);
    const ids = JSON.stringify(u.data.summary.changes.map(x => x.id ?? x.ids ?? null));
    assert.doesNotMatch(ids, /org-1/, 'the organization is the path, not a target');
    assert.ok(u.data.summary.changes.every(x => /catalog/.test(x.object)));
    const d = ok(await f.remove('cat-empty'));
    const reason = d.data.execute_requirements.reasons.find(r => r.effect === 'destructive').reason;
    assert.match(reason, /^This deletes or removes catalog "Empty" \(cat-empty\)/);
    assert.doesNotMatch(reason, /DELETE \/v1/);
  } finally {
    f.store.close();
  }
});
