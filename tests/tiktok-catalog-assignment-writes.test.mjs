import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, bc, catalog, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';
import {Registry} from '../dist/src/catalog.js';
import {ScopeGuard} from '../dist/src/scope.js';
import {bindTiktokCatalog} from '../dist/src/tiktok-catalog-scope.js';

/**
 * r25-auto-attach, TikTok catalog writes (package r25-auto-attach-tiktok-writes): a catalog that only TikTok's assignment
 * attaches (origin provider_assignment), and a catalog create admitted by Business Center membership (item 9), go through the
 * REAL scope guard and the real review pipeline: prepare, execute, the re-reads at both. Every ID is synthetic. The answer
 * shapes of the three Business Center reads are the ones the code reads (UNVERIFIED against TikTok's pages).
 */
const createBody = {
  bc_id: bc,
  name: 'Brand new catalog',
  catalog_type: 'ECOM',
  catalog_conf: {region_code: 'US', currency: 'USD'},
};
const page = list => ({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
const asked = (f, path) => f.requests.filter(r => r === 'GET ' + path).length;

/** The login's advertiser holds `account`; `assigned` is what the assignment read names; `members` what the Business Center lists. */
function fixture({assigned = [account], members = [account], bcs = [bc], assign = true, bindBc = false, ...rest} = {}) {
  const f = catalogFixture({
    bindBc,
    bindCatalog: false,
    state: {
      assigned,
      members,
      bcs,
      catalogs: [catalogRow(catalog)],
      sets: [{product_set_id: '31', product_set_name: 'Old set'}],
      feeds: [],
      products: 0,
      next: 40,
    },
    ...rest,
    provider({method, path, query, body, state}) {
      if (state.raw?.[path]) return state.raw[path];
      if (method === 'GET' && path === '/v1.3/bc/get/') return page(state.bcs.map(bc_id => ({bc_info: {bc_id}})));
      if (method === 'GET' && path === '/v1.3/bc/asset/get/') {
        assert.equal(query.asset_type, 'ADVERTISER');
        return page(state.members.map(asset_id => ({asset_id})));
      }
      if (method === 'GET' && path === '/v1.3/bc/asset/advertiser/assigned/') {
        assert.equal(query.asset_type, 'CATALOG');
        return page(state.assigned.map(advertiser_id => ({advertiser_id})));
      }
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList(state.catalogs);
      if (method === 'GET' && path === '/v1.3/catalog/set/get/') return {list: state.sets};
      if (method === 'GET' && path === '/v1.3/catalog/feed/get/') return {feed_list: state.feeds};
      if (method === 'GET' && path === '/v1.3/catalog/product/get/')
        return {list: [], page_info: {page: 1, page_size: 1, total_number: state.products, total_page: 1}};
      if (method === 'GET' && ['/v1.3/smart_plus/ad/get/', '/v1.3/ad/get/'].includes(path)) return page([]);
      if (method === 'POST' && path === '/v1.3/catalog/create/') {
        const id = String(state.next++);
        state.catalogs.push(catalogRow(id, body.catalog_type, body.name));
        return {catalog_id: id};
      }
      if (method === 'POST' && path === '/v1.3/catalog/update/') {
        state.catalogs.find(c => c.catalog_id === body.catalog_id).catalog_name = body.name;
        return {catalog_id: body.catalog_id};
      }
      if (method === 'POST' && path === '/v1.3/catalog/delete/') {
        state.catalogs = state.catalogs.filter(c => c.catalog_id !== body.catalog_id);
        state.assigned = []; // TikTok drops the assignment of a deleted catalog (UNVERIFIED; the realistic worst case).
        return {catalog_id: body.catalog_id};
      }
      if (method === 'POST' && path === '/v1.3/catalog/set/create/') {
        const id = String(state.next++);
        state.sets.push({product_set_id: id, product_set_name: body.product_set_name});
        return {product_set_id: id, product_set_name: body.product_set_name, product_count: 1};
      }
      if (method === 'POST' && path === '/v1.3/catalog/set/update/') {
        state.sets.find(s => s.product_set_id === body.product_set_id).product_set_name = body.product_set_name;
        return {product_set_id: body.product_set_id, product_set_name: body.product_set_name};
      }
      if (method === 'POST' && path === '/v1.3/catalog/set/delete/') {
        state.sets = state.sets.filter(s => !body.product_set_ids.includes(s.product_set_id));
        return {product_set_ids: body.product_set_ids};
      }
    },
  });
  if (assign)
    bindTiktokCatalog(
      f.store,
      f.owner,
      f.connection,
      {account_id: account, bc_id: bc, catalog_id: catalog},
      'provider_assignment',
    );
  return f;
}

// ---- S2: item 9 -----------------------------------------------------------------------------------------------------

test('S2: a catalog create in a Business Center that lists the advertiser passes prepare and execute through the real guard', async () => {
  const f = fixture({assign: false});
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    // The membership was read at prepare (and the login's own Business Center list before it); nothing was written.
    assert.ok(asked(f, '/v1.3/bc/get/') >= 1);
    assert.ok(asked(f, '/v1.3/bc/asset/get/') >= 1);
    assert.equal(f.writes(), 0);
    const before = asked(f, '/v1.3/bc/asset/get/');
    ok(await f.execute(p));
    assert.ok(asked(f, '/v1.3/bc/asset/get/') > before, 'execute re-reads the membership');
    assert.deepEqual(
      f.sent.map(s => s.path),
      ['/v1.3/catalog/create/'],
    );
  } finally {
    f.close();
  }
});

test('B2: a create admitted by membership alone shows the Business Center no other client’s catalog, in the review, the refusal or the answer', async () => {
  // A long ID: gate 17b (r25-frictions-batch-17b) found the short '7001' inside a random requestId UUID ('…58c7317001b6'), 2 runs in 3,000.
  const other = catalogRow('7001000999111', 'ECOM', 'Other client private catalog'),
    leaks = /7001000999111|Other client private catalog/;
  const f = fixture({assign: false});
  try {
    f.state.catalogs.push(other);
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    // Only how many catalogs the Business Center holds, and that the name is free.
    assert.equal(p.data.creative_impact.existing_catalogs, 2);
    const done = ok(await f.execute(p));
    assert.doesNotMatch(JSON.stringify(done), leaks);
    const made = f.state.catalogs.at(-1);
    assert.equal(made.catalog_name, createBody.name);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    // The same name as the other client's catalog: refused without naming it.
    const taken = await f.prepare('tiktok_catalog_create', {...createBody, name: 'OTHER client private CATALOG'});
    assertRefused(taken, 'CONFIGURATION_EXISTS', {writes: () => f.writes() - 1});
    assert.doesNotMatch(JSON.stringify(taken), leaks);
    assert.match(taken.error.message, /a catalog with this name already exists in this Business Center/i);
    assert.equal(taken.error.details?.catalog_id, undefined);
  } finally {
    f.close();
  }
  // An administrator's binding of the Business Center (the advertiser's own catalogs) keeps the whole list and the named collision.
  const bound = fixture({assign: false, bindBc: true});
  try {
    bound.state.catalogs.push(other);
    const refused = await bound.prepare('tiktok_catalog_create', {...createBody, name: 'Other client private catalog'});
    assertRefused(refused, 'CONFIGURATION_EXISTS', {writes: bound.writes});
    assert.match(JSON.stringify(refused), /7001000999111/);
  } finally {
    bound.close();
  }
});

test('S2: the create is refused when the Business Center does not list the advertiser, at prepare and at execute', async () => {
  const none = fixture({assign: false, members: ['999']});
  try {
    assertRefused(await none.prepare('tiktok_catalog_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {
      writes: none.writes,
    });
  } finally {
    none.close();
  }
  const f = fixture({assign: false});
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    f.state.members = ['999'];
    assertRefused(await f.execute(p), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
  } finally {
    f.close();
  }
});

test('S2: the create is refused when the login’s own Business Center list does not hold the bc_id, even if the advertiser is a member', async () => {
  const f = fixture({assign: false, bcs: ['9777']});
  try {
    assertRefused(await f.prepare('tiktok_catalog_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.equal(
      asked(f, '/v1.3/bc/asset/get/'),
      0,
      'the advertiser list of a Business Center the login does not hold is never read',
    );
  } finally {
    f.close();
  }
});

test('S2: an unknown answer shape of either Business Center read refuses the create (fails closed)', async () => {
  for (const path of ['/v1.3/bc/get/', '/v1.3/bc/asset/get/']) {
    const f = fixture({assign: false});
    try {
      f.state.raw = {[path]: {unexpected: true}};
      assertRefused(await f.prepare('tiktok_catalog_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {
        writes: f.writes,
      });
    } finally {
      f.close();
    }
  }
});

test('S2: an MCP caller asking for the same Business Center reads directly is still refused', async () => {
  const f = fixture({assign: false});
  try {
    for (const [action, params] of [
      ['tiktok_bc_asset_get', {bc_id: bc, asset_type: 'ADVERTISER'}],
      ['tiktok_bc_get', {}],
    ])
      assertRefused(await f.read(action, params), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.equal(asked(f, '/v1.3/bc/asset/get/') + asked(f, '/v1.3/bc/get/'), 0);
  } finally {
    f.close();
  }
});

test('S2: the real scope guard admits the two Business Center reads only when the review flags them, GET, with exactly their parameters', () => {
  const f = fixture({assign: false});
  try {
    const guard = new ScopeGuard(new Registry(), f.store),
      advertisers = {bc_id: bc, asset_type: 'ADVERTISER', page: 1, page_size: 100},
      read = (path, query, extra = {}) => ({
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
        ...extra,
      }),
      refused = plan =>
        assert.throws(
          () => guard.authorize(plan, f.connection),
          e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED'),
        );
    // Unflagged: the same requests an MCP caller could make are refused.
    refused(read('/v1.3/bc/asset/get/', advertisers));
    refused(read('/v1.3/bc/get/', {page: 1, page_size: 100}));
    // Flagged by the review: admitted.
    assert.equal(
      guard.authorize(read('/v1.3/bc/asset/get/', advertisers, {tiktokBcMembershipRead: 'advertisers'}), f.connection),
      account,
    );
    assert.equal(
      guard.authorize(read('/v1.3/bc/get/', {page: 1, page_size: 100}, {tiktokBcMembershipRead: 'list'}), f.connection),
      account,
    );
    // The flag admits nothing else: another asset type, another parameter, the other path, a write.
    refused(
      read('/v1.3/bc/asset/get/', {...advertisers, asset_type: 'CATALOG'}, {tiktokBcMembershipRead: 'advertisers'}),
    );
    refused(read('/v1.3/bc/asset/get/', {...advertisers, keyword: 'x'}, {tiktokBcMembershipRead: 'advertisers'}));
    refused(read('/v1.3/bc/asset/get/', advertisers, {tiktokBcMembershipRead: 'list'}));
    refused(read('/v1.3/bc/get/', {bc_id: bc, page: 1}, {tiktokBcMembershipRead: 'list'}));
    refused(
      read('/v1.3/bc/asset/get/', advertisers, {
        tiktokBcMembershipRead: 'advertisers',
        method: 'POST',
        readOnly: false,
      }),
    );
  } finally {
    f.close();
  }
});

// ---- S3: reviews that read an assigned catalog's product sets ----------------------------------------------------------

const setCreate = {
  bc_id: bc,
  catalog_id: catalog,
  product_set_name: 'Men over 50',
  conditions: {and: [{field: 'gender', operation: 'EQUAL', value: 'MALE'}]},
};
const S3 = [
  ['product set create', 'tiktok_catalog_set_create', setCreate],
  [
    'product set update',
    'tiktok_catalog_set_update',
    {bc_id: bc, catalog_id: catalog, product_set_id: '31', product_set_name: 'Renamed'},
  ],
  ['product set delete', 'tiktok_catalog_set_delete', {bc_id: bc, catalog_id: catalog, product_set_ids: ['31']}],
  ['catalog delete', 'tiktok_catalog_delete', {bc_id: bc, catalog_id: catalog}],
];
for (const [name, action, payload] of S3)
  test(
    'S3: ' + name + ' prepares on a catalog assigned to the advertiser and is refused once the assignment is gone',
    async () => {
      const f = fixture();
      try {
        // A catalog delete needs an empty catalog: it holds no product set here.
        if (action === 'tiktok_catalog_delete') f.state.sets = [];
        ok(await f.prepare(action, payload));
        assert.ok(asked(f, '/v1.3/bc/asset/advertiser/assigned/') >= 1, 'the assignment was re-read');
        assert.equal(f.writes(), 0);
        f.state.assigned = [];
        assertRefused(await f.prepare(action, payload), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
      } finally {
        f.close();
      }
    },
  );

test('S3: the native product set read stays refused for an MCP caller on an assignment-only catalog', async () => {
  const f = fixture();
  try {
    assertRefused(await f.read('tiktok_catalog_set_get', {bc_id: bc, catalog_id: catalog}), 'RESOURCE_SCOPE_REQUIRED', {
      writes: f.writes,
    });
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

// ---- S4: the re-read is wired into the review -------------------------------------------------------------------------

for (const [name, action, payload] of [
  ['catalog rename', 'tiktok_catalog_update', {bc_id: bc, catalog_id: catalog, name: 'Renamed catalog'}],
  ['product set create', 'tiktok_catalog_set_create', setCreate],
])
  test(
    'S4: ' +
      name +
      ' prepared on an assignment, then the assignment is removed: execute is refused and nothing is sent',
    async () => {
      const f = fixture();
      try {
        const p = ok(await f.prepare(action, payload));
        f.state.assigned = [];
        assertRefused(await f.execute(p), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
        assert.deepEqual(f.sent, []);
        // The same review on a catalog the assignment still names executes.
        const g = fixture();
        try {
          ok(await g.execute(ok(await g.prepare(action, payload))));
          assert.equal(g.sent.length, 1);
        } finally {
          g.close();
        }
      } finally {
        f.close();
      }
    },
  );

test('a catalog delete on an assignment executes and verifies, even though TikTok no longer assigns the deleted catalog', async () => {
  const f = fixture();
  try {
    f.state.sets = [];
    const del = ok(await f.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: catalog}));
    // The stub drops the assignment with the catalog: the read-back cannot re-read what no longer exists.
    ok(await f.execute(del));
    assert.equal(f.state.catalogs.length, 0);
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
  } finally {
    f.close();
  }
});

// ---- Shared-catalog disclosure ----------------------------------------------------------------------------------------

test('shared catalog: the review says how many advertisers this login does not hold are also assigned, and never names them', async () => {
  const f = fixture({assigned: [account, '777000111', '888000222']});
  try {
    const rename = ok(
      await f.prepare('tiktok_catalog_update', {bc_id: bc, catalog_id: catalog, name: 'Renamed catalog'}),
    );
    assert.equal(rename.data.creative_impact.assigned_to_other_advertisers, 2);
    assert.match(rename.data.creative_impact.shared_note, /also assigned to 2 advertisers this login does not hold/);
    assert.doesNotMatch(JSON.stringify(rename), /777000111|888000222/);
    // Writes stay allowed (the owner's rule for shared-in catalogs).
    ok(await f.execute(rename));
    assert.equal(f.sent.length, 1);
    // The product set families say it too.
    const set = ok(await f.prepare('tiktok_catalog_set_create', setCreate));
    assert.equal(set.data.creative_impact.assigned_to_other_advertisers, 2);
    assert.doesNotMatch(JSON.stringify(set), /777000111|888000222/);
  } finally {
    f.close();
  }
});

test('N14/N15: the count is against the login’s own advertisers, not the member’s narrowed list, and no held list sits in the reviewed request', async () => {
  // The login holds 123 and 124; the member is limited to 123 by an access set. 124 is the login's, 777000111 is not.
  const f = fixture({assigned: [account, '124', '777000111'], accounts: [account, '124'], limited: true});
  try {
    const rename = ok(
      await f.prepare('tiktok_catalog_update', {bc_id: bc, catalog_id: catalog, name: 'Renamed catalog'}),
    );
    assert.equal(rename.data.creative_impact.assigned_to_other_advertisers, 1);
    assert.match(rename.data.creative_impact.shared_note, /also assigned to 1 advertiser this login does not hold/);
    // The request the review shows and fingerprints carries the mark's catalog, never the list of advertisers.
    assert.doesNotMatch(JSON.stringify(rename), /"held"/);
    assert.doesNotMatch(JSON.stringify(rename), /777000111/);
    ok(await f.execute(rename));
    assert.equal(f.sent.length, 1);
  } finally {
    f.close();
  }
});

test('shared catalog: a catalog delete adds the destructive reason; one assigned only to held advertisers adds nothing', async () => {
  const f = fixture({assigned: [account, '777000111', '888000222']});
  try {
    f.state.sets = [];
    const del = ok(await f.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: catalog}));
    const text = JSON.stringify(del);
    // It is part of the destructive reason, not only of the impact note.
    assert.match(
      text,
      /"effect":"destructive","reason":"[^]*?This catalog is also assigned to 2 advertisers this login does not hold; deleting it removes it from them\./,
    );
    assert.doesNotMatch(text, /777000111|888000222/);
    assert.equal(del.data.creative_impact.assigned_to_other_advertisers, 2);
  } finally {
    f.close();
  }
  const own = fixture();
  try {
    own.state.sets = [];
    const del = ok(await own.prepare('tiktok_catalog_delete', {bc_id: bc, catalog_id: catalog}));
    assert.doesNotMatch(JSON.stringify(del), /also assigned to/);
    assert.equal(del.data.creative_impact.assigned_to_other_advertisers, undefined);
  } finally {
    own.close();
  }
});
