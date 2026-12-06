import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {assertRefused} from './helpers/assert-refused.mjs';
import {overCap, pageOf} from './helpers/tiktok-page-caps.mjs';
import {
  TIKTOK,
  account,
  bc,
  catalog,
  catalogFixture,
  catalogList,
  catalogRow,
  ok,
} from './helpers/tiktok-catalog-fixture.mjs';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {ScopeGuard} from '../dist/src/scope.js';
import {bindTiktokCatalog} from '../dist/src/tiktok-catalog-scope.js';

/**
 * r25-tiktok-bc-auto (owner 2026-12-01: "i shouldn't ask my users to input every single BC id to every ad account"): a catalog request that
 * names no `bc_id` has it found from the login itself (the login's Business Centers whose ADVERTISER assets list the advertiser, and whose
 * CATALOG assets list the catalog when the request names one), through the real review pipeline and the real scope guard. The filled
 * `bc_id` then meets the unchanged checks. Every ID is synthetic. The answer shapes of the Business Center reads are the ones the code reads
 * (UNVERIFIED against TikTok's pages, see src/tiktok-catalog-scope.ts).
 */
const other = '777000111', // another client's advertiser, in the same Business Center
  otherCatalog = '7001', // another client's catalog
  shop = {name: 'Shop BC', advertisers: [account, other], catalogs: [catalog, otherCatalog]},
  unrelated = {name: 'Unrelated BC', advertisers: ['888000333'], catalogs: ['7999']},
  createBody = {name: 'Brand new catalog', catalog_type: 'ECOM', catalog_conf: {region_code: 'US', currency: 'USD'}},
  // Another client's IDs and Business Centers, as the JSON shows them: quoted (a 4-digit run alone could be a request ID or a duration).
  leaks = /"(?:7001|7999|9002)"|\b(?:777000111|888000333)\b|Unrelated BC/;
const asked = (f, path) => f.requests.filter(r => r === 'GET ' + path).length;
/** Whether the answer marks `path` as a provider's text: an entry of meta.untrusted_paths that is the path or holds it. */
const untrustedAt = (r, path) =>
  !!r.meta?.untrusted_provider_content &&
  (r.meta.untrusted_paths ?? []).some(p => path === p || path.startsWith(p + '.'));

/** The login's Business Centers (`centers`, by ID), each with the advertisers and catalogs it lists; `assign` names the catalog TikTok assigns. */
function fixture({centers = {[bc]: shop}, assign = false, bindBc = false, ...rest} = {}) {
  const f = catalogFixture({
    bindBc,
    bindCatalog: false,
    state: {
      centers,
      assigned: [account],
      catalogs: [catalogRow(catalog)],
      sets: [],
      feeds: [],
      products: 0,
      next: 40,
      // The catalog reads and the Business Center asset reads the provider was asked for, with their queries.
      seen: [],
      assetReads: [],
    },
    ...rest,
    provider({method, path, query, body, state}) {
      if (state.raw?.[path]) return state.raw[path];
      const refused = overCap(path, query);
      if (refused) return Response.json(refused);
      if (method === 'GET' && path === '/v1.3/bc/get/')
        return pageOf(
          state.bcRows ??
            Object.entries(state.centers).map(([bc_id, c]) => ({bc_info: {bc_id, ...(c.name ? {name: c.name} : {})}})),
          query,
        ).data;
      if (method === 'GET' && path === '/v1.3/bc/asset/get/') {
        state.assetReads.push(query);
        // r25-tiktok-error-truths F2: a Business Center that cannot hold the asked type (TikTok's asset_type refusal, observed live 2026-12-06).
        if (query.asset_type === 'ADVERTISER') state.advertiserReads = (state.advertiserReads ?? 0) + 1;
        if (
          state.notHeld?.[query.asset_type]?.includes(query.bc_id) ||
          (query.asset_type === 'ADVERTISER' && state.advertiserReads >= (state.refuseAdvertiserFrom ?? Infinity))
        )
          return Response.json({
            code: 40002,
            message:
              'asset_type: value is not one of the allowed values, value is ' +
              query.asset_type +
              ' ,correct is MANAGED_BUSINESS_ACCOUNT, TT_ACCOUNT',
            request_id: 'synthetic',
          });
        const c = state.centers[query.bc_id];
        assert.ok(c, 'a read of a Business Center this login does not list: ' + query.bc_id);
        assert.ok(['ADVERTISER', 'CATALOG'].includes(query.asset_type), 'asset_type ' + query.asset_type);
        const rows = query.asset_type === 'ADVERTISER' ? c.advertisers : c.catalogs;
        return pageOf(
          rows.map(asset_id => ({asset_id})),
          query,
        ).data;
      }
      if (method === 'GET' && path === '/v1.3/bc/asset/advertiser/assigned/')
        return pageOf(
          state.assigned.map(advertiser_id => ({advertiser_id})),
          query,
        ).data;
      if (method === 'GET' && path === '/v1.3/catalog/get/') {
        state.seen.push({path, query});
        return catalogList(state.catalogs);
      }
      if (method === 'GET' && path === '/v1.3/catalog/set/get/') {
        state.seen.push({path, query});
        return {list: state.sets};
      }
      if (method === 'GET' && path === '/v1.3/catalog/feed/get/') return {feed_list: state.feeds};
      if (method === 'GET' && path === '/v1.3/catalog/product/get/')
        return {list: [], page_info: {page: 1, page_size: 1, total_number: state.products, total_page: 1}};
      if (method === 'POST' && path === '/v1.3/catalog/create/') {
        const id = String(state.next++);
        state.catalogs.push(catalogRow(id, body.catalog_type, body.name));
        return {catalog_id: id};
      }
      if (method === 'POST' && path === '/v1.3/catalog/update/') {
        state.catalogs.find(c => c.catalog_id === body.catalog_id).catalog_name = body.name;
        return {catalog_id: body.catalog_id};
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

// ---- A create that names no Business Center ------------------------------------------------------------------------

test('a catalog create that names no Business Center finds the one that lists the advertiser, says so, and executes', async () => {
  const f = fixture({centers: {[bc]: shop, 9002: unrelated}});
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    // The reviewed request holds the Business Center that was found, and the review states how.
    assert.equal(p.data.request.body.bc_id, bc);
    assert.deepEqual(p.data.found_automatically.business_center, {id: bc, name: 'Shop BC'});
    // AMCP's sentence names the Business Center by its ID: the name is TikTok's text, and stays in `business_center`.
    assert.equal(
      p.data.found_automatically.message,
      'Business Center 9001, found automatically: it lists this advertiser.',
    );
    // The person approving on the website reads it too (the sentence, not the name), and it asks for no flag.
    assert.deepEqual(
      p.data.execute_requirements.reasons.filter(r => r.effect === 'found_automatically'),
      [{effect: 'found_automatically', reason: 'Business Center 9001, found automatically: it lists this advertiser.'}],
    );
    // The name is at one place only, and the answer marks that place as a provider's text, as it marks the rest of `data`.
    assert.equal(JSON.stringify(p).split('Shop BC').length - 1, 1, 'the name is at one place only');
    assert.ok(untrustedAt(p, 'data.found_automatically.business_center.name'));
    // The login's own Business Center list was read (to find it, and again to admit the create); nothing was written.
    assert.ok(asked(f, '/v1.3/bc/get/') >= 2);
    assert.equal(f.writes(), 0);
    const before = asked(f, '/v1.3/bc/asset/get/');
    ok(await f.execute(p));
    assert.ok(asked(f, '/v1.3/bc/asset/get/') > before, 'execute re-reads the membership of the Business Center');
    assert.deepEqual(
      f.sent.map(s => [s.path, s.body.bc_id]),
      [['/v1.3/catalog/create/', bc]],
    );
    // No other client's advertiser, catalog or Business Center in the review, its answer or the execution.
    assert.doesNotMatch(JSON.stringify(p), leaks);
  } finally {
    f.close();
  }
});

test('r25-tiktok-error-truths F2: a Business Center that cannot hold advertisers holds none, and the search goes on with the others', async () => {
  const f = fixture({centers: {9002: unrelated, [bc]: shop}});
  f.state.notHeld = {ADVERTISER: ['9002']};
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    assert.equal(p.data.request.body.bc_id, bc);
    assert.ok(
      f.state.assetReads.some(q => q.bc_id === '9002' && q.asset_type === 'ADVERTISER'),
      'the refusing Business Center was asked',
    );
  } finally {
    f.close();
  }
  // every Business Center refusing leaves none: the advertiser is in no Business Center (the old answer), not a failed read
  const none = fixture({centers: {9002: unrelated}});
  none.state.notHeld = {ADVERTISER: ['9002']};
  try {
    const r = await none.prepare('tiktok_catalog_create', createBody);
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {writes: none.writes});
    assert.match(r.error.message, /not a member of a Business Center that holds advertiser/);
  } finally {
    none.close();
  }
});

test('a Business Center that was found is the same request as one that was typed: one review identity', async () => {
  const found = fixture(),
    typed = fixture();
  try {
    const a = ok(await found.prepare('tiktok_catalog_create', createBody)),
      b = ok(await typed.prepare('tiktok_catalog_create', {...createBody, bc_id: bc})),
      review = (f, p) => f.store.document('catalog-writes', 'write_review', p.data.review_id);
    assert.deepEqual(review(found, a).plan.body, review(typed, b).plan.body);
    assert.equal(review(found, a).request_identity, review(typed, b).request_identity);
    assert.equal(b.data.found_automatically, undefined);
  } finally {
    found.close();
    typed.close();
  }
});

test('a typed bc_id behaves as it always did: no search, and another Business Center is never put in its place', async () => {
  // An administrator-bound Business Center: no Business Center read at all, whatever else the login belongs to.
  const bound = fixture({
    bindBc: true,
    centers: {[bc]: shop, 9003: {name: 'Partner BC', advertisers: [account], catalogs: []}},
  });
  try {
    const p = ok(await bound.prepare('tiktok_catalog_create', {...createBody, bc_id: bc}));
    assert.equal(p.data.found_automatically, undefined);
    assert.equal(
      bound.requests.filter(r => r.includes('/v1.3/bc/')).length,
      0,
      'a bound, typed Business Center is not searched for',
    );
  } finally {
    bound.close();
  }
  // A typed Business Center that does not list the advertiser is refused, though another one does.
  const wrong = fixture({centers: {[bc]: shop, 9003: {name: 'Empty BC', advertisers: ['999000111'], catalogs: []}}});
  try {
    assertRefused(
      await wrong.prepare('tiktok_catalog_create', {...createBody, bc_id: '9003'}),
      'RESOURCE_SCOPE_REQUIRED',
      {
        writes: wrong.writes,
      },
    );
    // Only the typed Business Center's own list was read (its membership check): the others were never searched.
    assert.deepEqual(
      wrong.state.assetReads.map(q => q.bc_id),
      ['9003'],
    );
  } finally {
    wrong.close();
  }
});

test('two Business Centers list the advertiser: the refusal lists only those two, each with its own call, and chooses none', async () => {
  const partner = {name: 'Partner BC', advertisers: [account], catalogs: []},
    f = fixture({centers: {[bc]: shop, 9003: partner, 9002: unrelated}});
  try {
    const r = await f.prepare('tiktok_catalog_create', createBody);
    assertRefused(r, 'BUSINESS_CENTER_CHOICE_REQUIRED', {writes: f.writes});
    // Only those two: their IDs in the sentence, their IDs and names in the details, which the answer marks as TikTok's text.
    assert.deepEqual(
      r.error.details.candidates.map(({next_call: _call, ...c}) => c),
      [
        {id: bc, name: 'Shop BC'},
        {id: '9003', name: 'Partner BC'},
      ],
    );
    assert.match(r.error.message, /Business Center of this login: 9001, 9003\. Ask the user which one/);
    assert.doesNotMatch(r.error.message, /Shop BC|Partner BC/);
    assert.ok(untrustedAt(r, 'error.details.candidates'));
    assert.doesNotMatch(JSON.stringify(r), leaks);
    // No call that chooses: none on the error, in its details, its workflow or its next action; one call for each candidate and no more.
    assert.equal(r.error.details.next_call, undefined);
    assert.equal(r.error.next_call, undefined);
    assert.equal(r.meta.workflow?.next_call, undefined);
    assert.doesNotMatch(String(r.error.next_action), /next_call/);
    assert.equal(JSON.stringify(r).match(/"next_call"/g).length, 2);
    // Each candidate's call prepares the same request in its own Business Center: the chosen bc_id is in the body of the review.
    for (const c of r.error.details.candidates) {
      assert.equal(c.next_call.tool, 'amcp_write');
      const again = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(again.data.request.body.bc_id, c.id);
      assert.equal(f.store.document('catalog-writes', 'write_review', again.data.review_id).plan.body.bc_id, c.id);
      assert.equal(again.data.found_automatically, undefined, 'a Business Center that was named is not "found"');
    }
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('no Business Center of the login lists the advertiser: the refusal says why, never to bind, and nothing is written', async () => {
  const f = fixture({centers: {[bc]: {name: 'Other agency BC', advertisers: [other], catalogs: [otherCatalog]}}});
  try {
    const r = await f.prepare('tiktok_catalog_create', createBody);
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {
      writes: f.writes,
      message: /login.s user is not a member of a Business Center that holds advertiser 123/,
    });
    assert.match(
      r.error.message,
      /TikTok keeps catalogs in Business Centers: add this user to that Business Center in TikTok, or sign in with a user who is, then Sync\./,
    );
    assert.doesNotMatch(r.error.message, /bind/i);
    assert.doesNotMatch(JSON.stringify(r), /"7001"|\b777000111\b|Other agency BC/);
    assert.deepEqual(
      [...new Set(f.requests)],
      ['GET /v1.3/bc/get/', 'GET /v1.3/bc/asset/get/'],
      'only the two lists were read',
    );
  } finally {
    f.close();
  }
});

test('a stored attachment is never enough: one the live read no longer confirms admits nothing', async () => {
  const f = fixture({centers: {[bc]: {name: 'Shop BC', advertisers: [other], catalogs: []}}});
  try {
    // The automatic run once attached this Business Center to the advertiser; TikTok no longer lists the advertiser in it.
    f.store.putDocument('catalog-writes', 'website_assets', TIKTOK, {
      groups: [
        {
          kind: 'business_center_links',
          complete: true,
          checkedAt: Date.now(),
          assets: [
            {
              id: bc,
              kind: 'business_center_links',
              name: 'Shop BC',
              parentId: account,
              proof: '/v1.3/bc/asset/get/',
              source: 'vendor',
            },
          ],
        },
      ],
      selected: [],
      lastSync: Date.now(),
    });
    assertRefused(await f.prepare('tiktok_catalog_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.equal(f.sent.length, 0);
  } finally {
    f.close();
  }
});

// ---- An existing catalog, named by catalog_id alone --------------------------------------------------------------------

test('a catalog write by catalog_id alone goes to the Business Center that lists both the advertiser and the catalog, admitted by TikTok’s assignment', async () => {
  // Two Business Centers list the advertiser; only one lists the catalog, so only that one is a candidate.
  const f = fixture({
    assign: true,
    centers: {[bc]: shop, 9003: {name: 'Partner BC', advertisers: [account], catalogs: []}},
  });
  try {
    const p = ok(await f.prepare('tiktok_catalog_update', {catalog_id: catalog, name: 'Renamed catalog'}));
    assert.equal(p.data.request.body.bc_id, bc);
    assert.match(
      p.data.found_automatically.message,
      /found automatically: it lists this advertiser and this catalog\./,
    );
    assert.ok(asked(f, '/v1.3/bc/asset/advertiser/assigned/') >= 1, 'TikTok’s assignment was re-read');
    ok(await f.execute(p));
    assert.deepEqual(
      f.sent.map(s => [s.path, s.body.bc_id, s.body.catalog_id]),
      [['/v1.3/catalog/update/', bc, catalog]],
    );
    assert.doesNotMatch(JSON.stringify(p), /Partner BC|"9003"|"7001"/);
  } finally {
    f.close();
  }
});

test('an assignment that TikTok has withdrawn since still stops the write the found Business Center would admit', async () => {
  const f = fixture({assign: true});
  try {
    const p = ok(await f.prepare('tiktok_catalog_update', {catalog_id: catalog, name: 'Renamed catalog'}));
    f.state.assigned = [];
    assertRefused(await f.execute(p), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.deepEqual(f.sent, []);
  } finally {
    f.close();
  }
});

test('the advertiser is listed but the catalog is in none of its Business Centers, or in two', async () => {
  const none = fixture({
    assign: true,
    centers: {[bc]: {name: 'Shop BC', advertisers: [account], catalogs: [otherCatalog]}},
  });
  try {
    const r = await none.prepare('tiktok_catalog_update', {catalog_id: catalog, name: 'Renamed catalog'});
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {
      writes: none.writes,
      message: /no Business Center that lists it also lists catalog 5001/,
    });
    assert.doesNotMatch(JSON.stringify(r), /"7001"/);
  } finally {
    none.close();
  }
  const two = fixture({
    assign: true,
    centers: {[bc]: shop, 9003: {name: 'Mirror BC', advertisers: [account], catalogs: [catalog]}},
  });
  try {
    const r = await two.prepare('tiktok_catalog_update', {catalog_id: catalog, name: 'Renamed catalog'});
    assertRefused(r, 'BUSINESS_CENTER_CHOICE_REQUIRED', {writes: two.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => c.id),
      [bc, '9003'],
    );
    assert.doesNotMatch(JSON.stringify(r), /"7001"/);
  } finally {
    two.close();
  }
});

test('a catalog TikTok does not assign, create or bind is refused with what TikTok lacks, not a request to bind', async () => {
  const f = fixture();
  try {
    const r = await f.prepare('tiktok_catalog_update', {catalog_id: catalog, name: 'Renamed catalog'});
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {
      writes: f.writes,
      message: /TikTok does not assign it to the advertiser/,
    });
    assert.match(r.error.message, /Assign the catalog to this advertiser in TikTok Business Center, then Sync/);
    assert.doesNotMatch(r.error.message, /must bind/);
    assert.match(r.error.message, /optional override/);
  } finally {
    f.close();
  }
});

// ---- Native reads ------------------------------------------------------------------------------------------------------

test('a native catalog read by catalog_id alone finds its Business Center, says so, and reads that catalog only', async () => {
  const f = fixture({assign: true, centers: {[bc]: shop, 9002: unrelated}});
  try {
    const r = ok(await f.read('tiktok_catalog_get', {catalog_id: catalog}));
    assert.deepEqual(r.data.found_automatically.business_center, {id: bc, name: 'Shop BC'});
    // AMCP's sentence has the ID only; the name is TikTok's text, at one place, under `data`, which the answer marks as such.
    assert.equal(
      r.data.found_automatically.message,
      'Business Center 9001, found automatically: it lists this advertiser and this catalog.',
    );
    assert.equal(JSON.stringify(r).split('Shop BC').length - 1, 1, 'the name is at one place only');
    assert.ok(untrustedAt(r, 'data.found_automatically.business_center.name'));
    assert.deepEqual(f.state.seen.at(-1), {path: '/v1.3/catalog/get/', query: {bc_id: bc, catalog_id: catalog}});
    assert.doesNotMatch(JSON.stringify(r.data.found_automatically), leaks);
  } finally {
    f.close();
  }
  // A caller that named the Business Center gets a read with no search and no statement.
  const typed = fixture({bindBc: true, bindCatalog: true});
  try {
    const r = ok(await typed.read('tiktok_catalog_get', {bc_id: bc, catalog_id: catalog}));
    assert.equal(r.data.found_automatically, undefined);
    assert.equal(typed.requests.filter(x => x.includes('/v1.3/bc/')).length, 0);
  } finally {
    typed.close();
  }
});

test('a native read of a Business Center’s whole catalog list is refused where the Business Center lists another advertiser, and says where the catalogs are shown', async () => {
  const f = fixture({assign: true});
  try {
    // The Business Center also lists another client's advertiser, so its catalog list may show that client's catalogs.
    const r = await f.read('tiktok_catalog_get', {});
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {
      message: /Name a catalog \(catalog_id\) that TikTok assigns to this advertiser/,
    });
    assert.match(r.error.message, /the website lists them under Catalogs on this login/);
    assert.match(r.error.message, /optional override/);
    assert.doesNotMatch(r.error.message, /must bind/);
    assert.deepEqual(f.state.seen, [], 'the catalog list was never requested');
    assert.doesNotMatch(JSON.stringify(r), leaks);
  } finally {
    f.close();
  }
});

// ---- A Business Center-wide catalog list, proved to hold nobody else's advertiser (R4) --------------------------------------

const own = {name: 'Own BC', advertisers: [account], catalogs: [catalog]};

test('a Business Center that lists only advertisers the actor sees has its whole catalog list read, with no binding, and says so', async () => {
  const f = fixture({centers: {[bc]: own}});
  try {
    const r = ok(await f.read('tiktok_catalog_get', {}));
    assert.equal(r.data.found_automatically.business_center.id, bc);
    assert.equal(
      r.data.found_automatically.message,
      'Business Center 9001, found automatically: it lists this advertiser. TikTok’s advertiser list of it holds only advertisers you can see, so its whole catalog list is read.',
    );
    assert.deepEqual(f.state.seen, [{path: '/v1.3/catalog/get/', query: {bc_id: bc}}]);
    // The advertiser list was read to its end for it, then the catalog list: and again at every such read.
    const reads = f.state.assetReads.length;
    ok(await f.read('tiktok_catalog_get', {}));
    assert.ok(f.state.assetReads.length > reads, 'the advertiser list is read again at the next read');
    // Another Business Center's read is a read of the Business Center it names, never of this one.
    assertRefused(await f.read('tiktok_catalog_get', {bc_id: '9555'}), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
  } finally {
    f.close();
  }
});

test('r25-tiktok-error-truths S2-1: an asset_type refusal of the proof read is no proof: the only Business Center skipped, or refused after the search, keeps the whole catalog list refused', async () => {
  // the search found the Business Center, then TikTok contradicts itself at the proof read (the second advertiser read): never an empty list that admits
  const f = fixture({centers: {[bc]: own}});
  f.state.refuseAdvertiserFrom = 2;
  try {
    assertRefused(await f.read('tiktok_catalog_get', {}), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.deepEqual(f.state.seen, []);
  } finally {
    f.close();
  }
  // the only Business Center is skipped from the start: nothing is found, nothing admitted
  const none = fixture({centers: {[bc]: own}});
  none.state.notHeld = {ADVERTISER: [bc]};
  try {
    assertRefused(await none.read('tiktok_catalog_get', {}), 'RESOURCE_SCOPE_REQUIRED', {writes: none.writes});
    assert.deepEqual(none.state.seen, []);
  } finally {
    none.close();
  }
});

test('one advertiser the actor does not see in the Business Center keeps the whole catalog list refused', async () => {
  const f = fixture({centers: {[bc]: {...own, advertisers: [account, other]}}});
  try {
    assertRefused(await f.read('tiktok_catalog_get', {}), 'RESOURCE_SCOPE_REQUIRED', {
      message: /Name a catalog \(catalog_id\) that TikTok assigns to this advertiser/,
    });
    assert.deepEqual(f.state.seen, []);
  } finally {
    f.close();
  }
});

test('a member limited to one client does not see the login’s other advertiser: a Business Center that lists both keeps the list refused, for them only', async () => {
  const shared = {...own, advertisers: [account, '124']},
    limited = fixture({accounts: [account, '124'], limited: true, centers: {[bc]: shared}});
  try {
    assertRefused(await limited.read('tiktok_catalog_get', {}), 'RESOURCE_SCOPE_REQUIRED', {writes: limited.writes});
    assert.deepEqual(limited.state.seen, []);
  } finally {
    limited.close();
  }
  // The same login for someone who sees both advertisers: nothing in the Business Center is another client's.
  const everyone = fixture({accounts: [account, '124'], centers: {[bc]: shared}});
  try {
    const r = ok(await everyone.read('tiktok_catalog_get', {}));
    assert.equal(r.data.found_automatically.business_center.id, bc);
    assert.deepEqual(everyone.state.seen, [{path: '/v1.3/catalog/get/', query: {bc_id: bc}}]);
  } finally {
    everyone.close();
  }
});

test('an advertiser list longer than ten pages is partial: the whole catalog list stays refused, whoever is on it', async () => {
  // Every row is the actor's own advertiser, yet the list is not read to its end (eleven pages of fifty).
  const f = fixture({centers: {[bc]: {...own, advertisers: Array.from({length: 501}, () => account)}}});
  try {
    assertRefused(await f.read('tiktok_catalog_get', {}), 'RESOURCE_SCOPE_REQUIRED', {
      message: /Name a catalog \(catalog_id\)/,
    });
    assert.deepEqual(f.state.seen, []);
    // One read to find the Business Center, then the ten pages the proof reads: never a page beyond.
    assert.equal(f.state.assetReads.length, 11);
  } finally {
    f.close();
  }
});

test('the product set read: found and admitted for a bound catalog, still refused for an assignment alone, with the reason', async () => {
  const bound = fixture();
  try {
    bindTiktokCatalog(bound.store, bound.owner, bound.connection, {
      account_id: account,
      bc_id: bc,
      catalog_id: catalog,
    });
    const r = ok(await bound.read('tiktok_catalog_set_get', {catalog_id: catalog}));
    assert.equal(r.data.found_automatically.business_center.id, bc);
    assert.deepEqual(bound.state.seen.at(-1), {
      path: '/v1.3/catalog/set/get/',
      query: {bc_id: bc, catalog_id: catalog},
    });
  } finally {
    bound.close();
  }
  const assigned = fixture({assign: true});
  try {
    const r = await assigned.read('tiktok_catalog_set_get', {catalog_id: catalog});
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED', {
      message: /re-reads that assignment only inside the review of a change/,
    });
    assert.ok(!assigned.requests.includes('GET /v1.3/catalog/set/get/'), 'the product sets were never requested');
  } finally {
    assigned.close();
  }
});

// ---- Limits, unreadable answers ----------------------------------------------------------------------------------------

test('more Business Centers than ten pages of fifty: ASSET_SYNC_LIMIT, within TikTok’s page cap, and the caller is asked for bc_id', async () => {
  const f = fixture({centers: {}});
  try {
    f.state.bcRows = Array.from({length: 501}, (_, i) => ({bc_info: {bc_id: String(10000 + i)}}));
    const r = await f.prepare('tiktok_catalog_create', createBody);
    assertRefused(r, 'ASSET_SYNC_LIMIT', {
      writes: f.writes,
      message: /more Business Centers than one search reads.*\(bc_id\)/,
    });
    assert.equal(asked(f, '/v1.3/bc/get/'), 10);
    assert.equal(asked(f, '/v1.3/bc/asset/get/'), 0);
  } finally {
    f.close();
  }
});

test('a Business Center whose advertiser list is longer than ten pages cannot be ruled out: fewer than two candidates is not an answer', async () => {
  const long = {name: 'Huge BC', advertisers: Array.from({length: 501}, (_, i) => String(50000 + i)), catalogs: []};
  // Nothing else lists the advertiser: AMCP cannot say "not a member".
  const none = fixture({centers: {[bc]: long}});
  try {
    assertRefused(await none.prepare('tiktok_catalog_create', createBody), 'ASSET_SYNC_LIMIT', {
      writes: none.writes,
      message: /cannot tell whether it holds this request/,
    });
    assert.equal(asked(none, '/v1.3/bc/asset/get/'), 10);
  } finally {
    none.close();
  }
  // One Business Center lists it, another cannot be ruled out: not "exactly one" either.
  const one = fixture({centers: {[bc]: shop, 9003: long}});
  try {
    assertRefused(await one.prepare('tiktok_catalog_create', createBody), 'ASSET_SYNC_LIMIT', {writes: one.writes});
  } finally {
    one.close();
  }
  // Two that list it are a choice, whatever else cannot be ruled out.
  const two = fixture({
    centers: {[bc]: shop, 9004: {name: 'Second BC', advertisers: [account], catalogs: []}, 9003: long},
  });
  try {
    assertRefused(await two.prepare('tiktok_catalog_create', createBody), 'BUSINESS_CENTER_CHOICE_REQUIRED', {
      writes: two.writes,
    });
  } finally {
    two.close();
  }
});

test('one search reads TikTok at most forty times', async () => {
  const centers = Object.fromEntries(
    Array.from({length: 45}, (_, i) => [String(9100 + i), {name: 'BC ' + i, advertisers: [other], catalogs: []}]),
  );
  const f = fixture({centers});
  try {
    assertRefused(await f.prepare('tiktok_catalog_create', createBody), 'ASSET_SYNC_LIMIT', {
      writes: f.writes,
      message: /more than 40 reads of TikTok/,
    });
    assert.ok(f.requests.length <= 40, 'asked ' + f.requests.length + ' times');
  } finally {
    f.close();
  }
});

test('an answer of a shape this code does not read refuses (fails closed), and a refusal of TikTok’s own keeps its code', async () => {
  for (const path of ['/v1.3/bc/get/', '/v1.3/bc/asset/get/']) {
    const f = fixture();
    try {
      f.state.raw = {[path]: {unexpected: true}};
      assertRefused(await f.prepare('tiktok_catalog_create', createBody), 'RESOURCE_SCOPE_REQUIRED', {
        writes: f.writes,
      });
    } finally {
      f.close();
    }
  }
  const refused = fixture();
  try {
    refused.state.raw = {'/v1.3/bc/get/': Response.json({code: 40001, message: 'synthetic refusal', request_id: 'r'})};
    assertRefused(await refused.prepare('tiktok_catalog_create', createBody), 'PROVIDER_ACCESS_DENIED', {
      writes: refused.writes,
    });
  } finally {
    refused.close();
  }
});

// ---- What stays refused, and what never leaves ------------------------------------------------------------------------

test('an MCP caller’s own Business Center reads are refused, the asset lists of both types included', async () => {
  const f = fixture();
  try {
    for (const [action, params] of [
      ['tiktok_bc_get', {}],
      ['tiktok_bc_asset_get', {bc_id: bc, asset_type: 'ADVERTISER'}],
      ['tiktok_bc_asset_get', {bc_id: bc, asset_type: 'CATALOG'}],
    ])
      assertRefused(await f.read(action, params), 'RESOURCE_SCOPE_REQUIRED', {writes: f.writes});
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('the real scope guard admits the catalog list of a Business Center only when the search flags it, with exactly its parameters', () => {
  const f = fixture();
  try {
    const guard = new ScopeGuard(new Registry(), f.store),
      query = {bc_id: bc, asset_type: 'CATALOG', page: 1, page_size: 50},
      read = (path, q, extra = {}) => ({
        gateway: 'tiktok_native_action',
        action: 'AMCP_STATE_READ',
        method: 'GET',
        path,
        query: q,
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
    refused(read('/v1.3/bc/asset/get/', query));
    assert.equal(
      guard.authorize(read('/v1.3/bc/asset/get/', query, {tiktokBcMembershipRead: 'catalogs'}), f.connection),
      account,
    );
    // Each flag admits its own asset type only.
    refused(read('/v1.3/bc/asset/get/', query, {tiktokBcMembershipRead: 'advertisers'}));
    refused(read('/v1.3/bc/asset/get/', {...query, asset_type: 'ADVERTISER'}, {tiktokBcMembershipRead: 'catalogs'}));
    refused(read('/v1.3/bc/asset/get/', {...query, asset_type: 'PIXEL'}, {tiktokBcMembershipRead: 'catalogs'}));
    refused(read('/v1.3/bc/asset/get/', {...query, keyword: 'x'}, {tiktokBcMembershipRead: 'catalogs'}));
    refused(read('/v1.3/bc/asset/get/', {...query, bc_id: '../9001'}, {tiktokBcMembershipRead: 'catalogs'}));
    refused(read('/v1.3/bc/get/', {page: 1}, {tiktokBcMembershipRead: 'catalogs'}));
    refused(read('/v1.3/bc/asset/get/', query, {tiktokBcMembershipRead: 'catalogs', method: 'POST', readOnly: false}));
  } finally {
    f.close();
  }
});

test('the whole-list mark admits one Business Center’s catalog list read and nothing else, and a caller cannot send it', async () => {
  const f = fixture();
  try {
    const guard = new ScopeGuard(new Registry(), f.store),
      read = (query, extra = {}) => ({
        gateway: 'tiktok_native_action',
        action: 'tiktok_catalog_get',
        method: 'GET',
        path: '/v1.3/catalog/get/',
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
    assert.equal(guard.authorize(read({bc_id: bc}, {tiktokBcOwn: {bc_id: bc}}), f.connection), account);
    refused(read({bc_id: bc}));
    // The mark names one Business Center; a catalog needs its own binding, whatever the Business Center holds.
    refused(read({bc_id: '9002'}, {tiktokBcOwn: {bc_id: bc}}));
    refused(read({bc_id: bc, catalog_id: catalog}, {tiktokBcOwn: {bc_id: bc}}));
    // It is the plan's own field, which no argument of a call reaches: the compiler never copies it from a call, so a read that
    // names it (at the top, or as a parameter, which is TikTok's) is the unmarked read the checks above refuse.
    for (const input of [
      {action: 'tiktok_catalog_get', advertiser_id: account, params: {bc_id: bc}, tiktokBcOwn: {bc_id: bc}},
      {action: 'tiktok_catalog_get', advertiser_id: account, params: {bc_id: bc, tiktokBcOwn: {bc_id: bc}}},
    ]) {
      let compiled;
      try {
        compiled = new Compiler(new Registry()).compile('tiktok_native_action', input, {mode: 'strict', flags: {}});
      } catch (e) {
        compiled = e;
      }
      assert.equal(compiled.tiktokBcOwn, undefined);
      if (!(compiled instanceof Error)) refused(compiled);
    }
  } finally {
    f.close();
  }
});

test('an inspect sends nothing, accepts a request that names no Business Center, and still refuses a malformed bc_id', async () => {
  const f = fixture();
  try {
    for (const [action, payload] of [
      ['tiktok_catalog_create', createBody],
      ['tiktok_catalog_update', {catalog_id: catalog, name: 'Renamed catalog'}],
      [
        'tiktok_catalog_set_create',
        {
          catalog_id: catalog,
          product_set_name: 'Men',
          conditions: {and: [{field: 'gender', operation: 'EQUAL', value: 'MALE'}]},
        },
      ],
    ]) {
      const r = ok(await f.inspect(action, payload));
      assert.equal(r.data.review_contract_supported, true, action);
      assert.equal(r.data.network_requests, 0, action);
    }
    assert.equal(f.requests.length, 0);
    const bad = ok(await f.inspect('tiktok_catalog_create', {...createBody, bc_id: '../9001'}));
    assert.equal(bad.data.review_contract_supported, false);
    assert.equal(bad.data.error.code, 'INVALID_TIKTOK_CATALOG');
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('a member limited to one advertiser gets the Business Center of that advertiser only, and no other advertiser’s is ever read', async () => {
  const f = fixture({
    accounts: [account, '124'],
    limited: true,
    centers: {[bc]: {...shop, advertisers: [account, '124', other]}},
  });
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', createBody));
    assert.equal(p.data.request.body.bc_id, bc);
    assert.doesNotMatch(JSON.stringify(p), /"124"|\b777000111\b/);
    // The login's other advertiser is outside the member's set: refused before anything is read.
    const before = f.requests.length;
    assertRefused(
      await f.call('amcp_write', {
        action: 'prepare',
        gateway: 'tiktok_native_action',
        connection_id: TIKTOK,
        arguments: {action: 'tiktok_catalog_create', account_id: '124', payload: createBody},
      }),
      'ACCOUNT_SCOPE_RESTRICTED',
      {writes: f.writes},
    );
    assert.equal(f.requests.length, before);
  } finally {
    f.close();
  }
});

test('a read that two Business Centers could mean offers one call for each, and each call reads its own Business Center', async () => {
  const f = fixture({centers: {[bc]: shop, 9003: {name: 'Mirror BC', advertisers: [account], catalogs: [catalog]}}});
  try {
    // Both are bound for the catalog, so each call is admitted once its Business Center is named.
    for (const id of [bc, '9003'])
      bindTiktokCatalog(f.store, f.owner, f.connection, {account_id: account, bc_id: id, catalog_id: catalog});
    const r = await f.read('tiktok_catalog_get', {catalog_id: catalog});
    assertRefused(r, 'BUSINESS_CENTER_CHOICE_REQUIRED');
    assert.equal(r.error.details.next_call, undefined);
    assert.equal(JSON.stringify(r).match(/"next_call"/g).length, 2, 'one call for each candidate and no more');
    assert.ok(untrustedAt(r, 'error.details.candidates'));
    for (const c of r.error.details.candidates) {
      assert.equal(c.next_call.tool, 'tiktok_native_action');
      const again = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(again.data.found_automatically, undefined, 'a Business Center that was named is not "found"');
      // The chosen Business Center is what the provider was asked for, in the query.
      assert.deepEqual(f.state.seen.at(-1), {path: '/v1.3/catalog/get/', query: {bc_id: c.id, catalog_id: catalog}});
    }
    assert.equal(f.state.seen.length, 2);
  } finally {
    f.close();
  }
});

test('an actor who cannot use the advertiser is refused before any TikTok request, by a read and by a prepare', async () => {
  const read = advertiser => ({
      action: 'tiktok_catalog_get',
      advertiser_id: advertiser,
      connection_id: TIKTOK,
      params: {catalog_id: catalog},
    }),
    prepare = advertiser => ({
      action: 'prepare',
      gateway: 'tiktok_native_action',
      connection_id: TIKTOK,
      arguments: {action: 'tiktok_catalog_create', account_id: advertiser, payload: createBody},
    });
  // An advertiser the login does not hold.
  const login = fixture();
  try {
    assertRefused(await login.call('tiktok_native_action', read('999')), 'CONNECTION_REQUIRED');
    assertRefused(await login.call('amcp_write', prepare('999')), 'CONNECTION_REQUIRED', {writes: login.writes});
    assert.equal(login.requests.length, 0);
  } finally {
    login.close();
  }
  // An advertiser of the login that is outside the member's client access set.
  const member = fixture({accounts: [account, '124'], limited: true});
  try {
    assertRefused(await member.call('tiktok_native_action', read('124')), 'ACCOUNT_SCOPE_RESTRICTED');
    assertRefused(await member.call('amcp_write', prepare('124')), 'ACCOUNT_SCOPE_RESTRICTED', {writes: member.writes});
    assert.equal(member.requests.length, 0);
  } finally {
    member.close();
  }
});

test('a request that names no advertiser is not searched for: the scope check refuses it and says what to name', async () => {
  const f = fixture();
  try {
    const r = await f.call('tiktok_native_action', {
      action: 'tiktok_catalog_get',
      connection_id: TIKTOK,
      params: {catalog_id: catalog},
    });
    assertRefused(r, 'RESOURCE_SCOPE_REQUIRED');
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('every catalog route of the captured catalog takes a Business Center, but the one the search leaves out', () => {
  const captured = JSON.parse(
      fs.readFileSync(new URL('../.mirror/CATALOG/tiktok_native_action.json', import.meta.url), 'utf8'),
    ),
    routes = captured.actions.filter(a => /^\/v1\.3\/catalog\//.test(a.path));
  assert.ok(routes.length > 30);
  assert.deepEqual(
    [...new Set(routes.filter(a => !a.required.includes('bc_id')).map(a => a.path))],
    ['/v1.3/catalog/location_currency/get/'],
  );
});
