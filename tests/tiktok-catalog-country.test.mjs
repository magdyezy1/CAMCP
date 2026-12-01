import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, bc, catalogFixture, catalogList, catalogRow, ok} from './helpers/tiktok-catalog-fixture.mjs';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {tiktokCreated} from '../dist/src/tiktok-write-reconciliation.js';

/**
 * r25-tiktok-catalog-country (lead, 2026-12-01; the owner's live check of the same day): TikTok's live catalog create refused every pair of region
 * and currency (code 40002, "the currency must match the selected country") although both reference lists agreed, and the body was exactly the
 * documented one. TikTok's own get-catalogs answer names the field `catalog_conf.country`, and the page's v1.2 to v1.3 table says only that
 * `country` was renamed `region_code`, so AMCP now sends `country` equal to `region_code`, in the plan's body itself, and admits the documented
 * `catalog_conf.channel`. Everything here goes through the real compiler and the real review pipeline; the body the transport is handed is
 * `f.sent`. Every ID and code is synthetic.
 */
const CREATE = '/v1.3/catalog/create/',
  REGIONS = '/v1.3/catalog/available_country/get/',
  LOCATIONS = '/v1.3/catalog/location_currency/get/',
  typed = {
    bc_id: bc,
    name: 'Brand new catalog',
    catalog_type: 'ECOM',
    catalog_conf: {region_code: 'SA', currency: 'SAR'},
  },
  // What TikTok is sent: the typed body and `country`, equal to the region.
  wire = {...typed, catalog_conf: {...typed.catalog_conf, country: 'SA'}},
  withConf = (conf, body = typed) => ({...body, catalog_conf: conf});
const review = (f, p) => f.store.document('catalog-writes', 'write_review', p.data.review_id),
  sentTo = (f, path) => f.queries.filter(q => q.path === path),
  compile = (payload, action = 'tiktok_catalog_create') =>
    new Compiler(new Registry()).compile(
      'tiktok_native_action',
      {action, advertiser_id: account, payload},
      {mode: 'strict', flags: {}},
    );

/** The login's Business Center is bound by an administrator; the two reference lists are the helper's defaults (SA lists only SAR). */
function fixture() {
  return catalogFixture({
    bindBc: true,
    bindCatalog: false,
    state: {catalogs: [catalogRow()], next: 40},
    provider({method, path, body, state}) {
      if (state.raw?.[path]) return state.raw[path];
      if (method === 'GET' && path === '/v1.3/catalog/get/') return catalogList(state.catalogs);
      if (method === 'POST' && path === CREATE) {
        const id = String(state.next++);
        state.catalogs.push(catalogRow(id, body.catalog_type, body.name));
        return {catalog_id: id};
      }
    },
  });
}

// ---- The body: country is put in by the compiler, equal to the region -----------------------------------------------------

test('the compiler puts country in the plan’s body, equal to region_code, and changes nothing else of any request', () => {
  const input = structuredClone(typed),
    plan = compile(input);
  assert.deepEqual(plan.body, wire);
  assert.deepEqual(input, typed, 'the caller’s own input is not changed');
  // A country that was typed and equals the region is the same body.
  assert.deepEqual(plan.body, compile(withConf({...typed.catalog_conf, country: 'SA'})).body);
  // A country that differs is the caller's: the compiler never refuses and never changes it, the shape check does.
  assert.equal(compile(withConf({...typed.catalog_conf, country: 'US'})).body.catalog_conf.country, 'US');
  // A region that is no text has no country put beside it: the shape check refuses the region.
  for (const conf of [{currency: 'SAR'}, {region_code: '  ', currency: 'SAR'}, {region_code: 5, currency: 'SAR'}])
    assert.deepEqual(compile(withConf(conf)).body.catalog_conf, conf);
  // The other catalog routes carry no catalog_conf and gain nothing.
  const rename = {bc_id: bc, catalog_id: '5001', name: 'Renamed catalog'};
  assert.deepEqual(compile(rename, 'tiktok_catalog_update').body, rename);
  // Nothing else is filled here: a currency is found when the review is prepared (it reads TikTok), and a channel is never filled.
  assert.deepEqual(compile(withConf({region_code: 'SA'})).body.catalog_conf, {region_code: 'SA', country: 'SA'});
  assert.equal(Object.hasOwn(plan.body.catalog_conf, 'channel'), false);
});

test('the shape check admits a plan with the country, one stored before this change without it, and refuses a country that is not the region', () => {
  const plan = compile(typed);
  assert.doesNotThrow(() => assertWriteShape(plan));
  // A review stored before AMCP added country has none, and still passes at execute.
  assert.doesNotThrow(() => assertWriteShape({...plan, body: typed}));
  for (const country of ['US', 'sa', ' SA', 'SA ', '', null, 5, ['SA'], {}, false]) {
    const refused = {...plan, body: withConf({region_code: 'SA', currency: 'SAR', country})};
    assert.throws(
      () => assertWriteShape(refused),
      e =>
        assertRefused(e, 'INVALID_TIKTOK_CATALOG') &&
        e.details.field === 'catalog_conf.country' &&
        /catalog_conf\.region_code/.test(e.message),
      JSON.stringify(country),
    );
  }
});

test('a create without country is sent with country equal to region_code, and inspect, prepare and execute all show it', async () => {
  const f = fixture();
  try {
    const i = ok(await f.inspect('tiktok_catalog_create', typed));
    assert.equal(i.data.review_contract_supported, true);
    assert.equal(i.data.network_requests, 0);
    assert.deepEqual(i.data.request.body, wire);
    assert.equal(f.requests.length, 0, 'an inspect sends nothing');
    const p = ok(await f.prepare('tiktok_catalog_create', typed));
    assert.deepEqual(p.data.request.body, wire);
    assert.deepEqual(review(f, p).plan.body, wire);
    assert.equal(f.writes(), 0);
    ok(await f.execute(p));
    // The body handed to the transport is the one the review showed, and nothing else was written.
    assert.deepEqual(f.sent, [{path: CREATE, body: wire}]);
    assert.deepEqual(typed.catalog_conf, {region_code: 'SA', currency: 'SAR'}, 'the caller’s own input is not changed');
  } finally {
    f.close();
  }
});

test('a currency that is left out is found and country is put in: both are in the body that is shown and sent', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', withConf({region_code: 'SA'})));
    assert.deepEqual(p.data.request.body.catalog_conf, {region_code: 'SA', currency: 'SAR', country: 'SA'});
    // Only the currency was found: the country is AMCP's own sentence of the request, not a value found for the caller.
    assert.equal(p.data.found_automatically.currency.code, 'SAR');
    assert.equal(p.data.found_automatically.country, undefined);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: CREATE, body: wire}]);
  } finally {
    f.close();
  }
});

test('a typed country that equals the region and none are one request to the guard against creating twice', async () => {
  const left = fixture(),
    named = fixture();
  try {
    const a = ok(await left.prepare('tiktok_catalog_create', typed)),
      b = ok(await named.prepare('tiktok_catalog_create', withConf({...typed.catalog_conf, country: 'SA'})));
    assert.deepEqual(review(left, a).plan.body, review(named, b).plan.body);
    assert.equal(review(left, a).request_identity, review(named, b).request_identity);
    ok(await named.execute(b));
    assert.deepEqual(named.sent, [{path: CREATE, body: wire}]);
  } finally {
    left.close();
    named.close();
  }
  // The guard itself: a create that completed is recognized as identical by one that names the country, and by one that does not.
  for (const again of [typed, withConf({...typed.catalog_conf, country: 'SA'})]) {
    const f = fixture();
    try {
      const first = ok(await f.prepare('tiktok_catalog_create', typed));
      ok(await f.execute(first));
      // The catalog is gone from TikTok's list again (so its name is free to prepare), and the create is a completed twin.
      f.state.catalogs.pop();
      const second = ok(await f.prepare('tiktok_catalog_create', again));
      assert.equal(second.data.duplicate_warning?.earlier_review_id, first.data.review_id);
      assert.equal(review(f, second).request_identity, review(f, first).request_identity);
    } finally {
      f.close();
    }
  }
});

// ---- A country that is not the region is refused, with nothing sent -----------------------------------------------------------

test('a country that is not the region is refused at inspect and at prepare, naming region_code as the field to set, and nothing is sent', async () => {
  const f = fixture();
  try {
    for (const country of ['US', 'sa', ' SA', 'SA ', '', null, 5, ['SA']]) {
      const bad = withConf({...typed.catalog_conf, country});
      const i = ok(await f.inspect('tiktok_catalog_create', bad));
      assert.equal(i.data.review_contract_supported, false, JSON.stringify(country));
      assert.equal(i.data.error.code, 'INVALID_TIKTOK_CATALOG');
      assert.equal(i.data.error.details.field, 'catalog_conf.country');
      const r = await f.prepare('tiktok_catalog_create', bad);
      assertRefused(r, 'INVALID_TIKTOK_CATALOG', {
        writes: f.writes,
        message:
          /catalog_conf\.country must equal catalog_conf\.region_code.*Set the region in catalog_conf\.region_code/,
      });
      assert.equal(r.error.details.field, 'catalog_conf.country');
    }
    assert.deepEqual(f.sent, []);
    // The region and the currency are typed, so nothing of TikTok was read either.
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
  // A currency that is left out is looked up first (a read), and the refusal still comes before anything is written.
  const left = fixture();
  try {
    const r = await left.prepare('tiktok_catalog_create', withConf({region_code: 'SA', country: 'US'}));
    assertRefused(r, 'INVALID_TIKTOK_CATALOG', {writes: left.writes});
    assert.equal(r.error.details.field, 'catalog_conf.country');
    assert.deepEqual(left.sent, []);
  } finally {
    left.close();
  }
  // A country alone does not stand in for a region: the region is what is required.
  const alone = fixture();
  try {
    const r = await alone.prepare('tiktok_catalog_create', withConf({country: 'SA', currency: 'SAR'}));
    assertRefused(r, 'INVALID_TIKTOK_CATALOG', {writes: alone.writes});
    assert.equal(r.error.details.field, 'catalog_conf.region_code');
  } finally {
    alone.close();
  }
});

test('the pre-check, the currency fill and the duplicate-name check go on reading region_code, and country changes none of their reads or refusals', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', typed));
    assert.deepEqual(
      p.data.state_reads.map(r => r.path),
      ['/v1.3/catalog/get/', REGIONS, LOCATIONS],
    );
    assert.deepEqual(
      sentTo(f, REGIONS).map(q => q.query),
      [{bc_id: bc}],
    );
    assert.deepEqual(
      sentTo(f, LOCATIONS).map(q => q.query),
      [{}],
    );
    // A region TikTok does not list, a currency it does not list for the region, and a name the Business Center holds: all refused as before.
    const region = await f.prepare('tiktok_catalog_create', withConf({region_code: 'FR', currency: 'EUR'}));
    assertRefused(region, 'INVALID_TIKTOK_CATALOG', {writes: f.writes, message: /does not list region FR/});
    assert.equal(region.error.details.field, 'catalog_conf.region_code');
    const currency = await f.prepare('tiktok_catalog_create', withConf({region_code: 'SA', currency: 'USD'}));
    assertRefused(currency, 'INVALID_TIKTOK_CATALOG', {
      writes: f.writes,
      message: /does not list currency USD for region SA/,
    });
    assert.equal(currency.error.details.field, 'catalog_conf.currency');
    assertRefused(await f.prepare('tiktok_catalog_create', {...typed, name: 'STORE catalog'}), 'CONFIGURATION_EXISTS', {
      writes: f.writes,
    });
    assert.deepEqual(f.sent, []);
  } finally {
    f.close();
  }
});

test('a lost create is still looked up by name, region and currency: country in the body changes nothing of the lookup', () => {
  const plan = compile(typed),
    claimedAt = Date.now(),
    lookup = tiktokCreated(
      plan,
      (path, query) => ({gateway: 'tiktok_native_action', method: 'GET', path, query, headers: {}}),
      {state: [], claimedAt},
    ),
    answer = rows => ({
      data: {
        code: 0,
        data: {list: rows, page_info: {page: 1, page_size: 100, total_number: rows.length, total_page: 1}},
      },
    }),
    mine = {
      catalog_id: '5200',
      catalog_name: typed.name,
      catalog_type: 'ECOM',
      // TikTok's own answer names the region `country`.
      catalog_conf: {country: 'SA', currency: 'SAR'},
      create_time: new Date(claimedAt + 1000).toISOString().slice(0, 19).replace('T', ' '),
    };
  assert.equal(plan.body.catalog_conf.country, 'SA');
  assert.deepEqual(
    lookup.match([answer([mine])]).found.map(x => x.id),
    ['5200'],
  );
  // The same name in another region or another currency is another object: a doubt, never this create's.
  for (const catalog_conf of [
    {country: 'US', currency: 'SAR'},
    {country: 'SA', currency: 'USD'},
  ]) {
    const other = lookup.match([answer([{...mine, catalog_conf}])]);
    assert.equal(other.found.length, 0);
    assert.equal(other.undated.length, 1);
  }
});

// ---- The channel ------------------------------------------------------------------------------------------------------------

test('catalog_conf.channel PARTNER and CLIENT are admitted, shown and sent as given, and AMCP fills none', async () => {
  for (const channel of ['PARTNER', 'CLIENT']) {
    const f = fixture(),
      conf = {...typed.catalog_conf, channel},
      sent = withConf({...conf, country: 'SA'});
    try {
      const i = ok(await f.inspect('tiktok_catalog_create', withConf(conf)));
      assert.equal(i.data.review_contract_supported, true, channel);
      assert.deepEqual(i.data.request.body, sent);
      const p = ok(await f.prepare('tiktok_catalog_create', withConf(conf)));
      assert.deepEqual(p.data.request.body, sent);
      // The review shows it, and says it is as permanent as the region and the currency.
      assert.equal(p.data.creative_impact.channel, channel);
      assert.match(
        p.data.creative_impact.effect,
        /Its region and currency, and its channel, cannot be changed afterwards\./,
      );
      ok(await f.execute(p));
      assert.deepEqual(f.sent, [{path: CREATE, body: sent}]);
    } finally {
      f.close();
    }
  }
  // A create that names no channel sends none, and its review shows none.
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', typed));
    assert.equal(Object.hasOwn(p.data.creative_impact, 'channel'), false);
    assert.match(p.data.creative_impact.effect, /Its region and currency cannot be changed afterwards\./);
    ok(await f.execute(p));
    assert.equal(Object.hasOwn(f.sent[0].body.catalog_conf, 'channel'), false);
  } finally {
    f.close();
  }
});

test('any other channel is refused, and so is a channel outside catalog_conf, with the fields the page leaves open: nothing is sent', async () => {
  const f = fixture();
  try {
    for (const channel of ['partner', 'Client', 'DIRECT', '', ' CLIENT', null, 5, true, ['CLIENT'], {}]) {
      const bad = withConf({...typed.catalog_conf, channel});
      const i = ok(await f.inspect('tiktok_catalog_create', bad));
      assert.equal(i.data.review_contract_supported, false, JSON.stringify(channel));
      assert.equal(i.data.error.code, 'INVALID_TIKTOK_CATALOG');
      const r = await f.prepare('tiktok_catalog_create', bad);
      assertRefused(r, 'INVALID_TIKTOK_CATALOG', {
        writes: f.writes,
        message: /catalog_conf\.channel must be PARTNER or CLIENT/,
      });
      assert.equal(r.error.details.field, 'catalog_conf.channel', JSON.stringify(channel));
    }
    // A top-level channel is no field of the request, as before; the message says where the page puts it.
    for (const channel of ['CLIENT', 'PARTNER']) {
      const r = await f.prepare('tiktok_catalog_create', {...typed, channel});
      assertRefused(r, 'INVALID_TIKTOK_CATALOG', {writes: f.writes, message: /catalog_conf\.channel/});
      assert.equal(r.error.details.field, 'channel');
      const both = await f.prepare('tiktok_catalog_create', {...withConf({...typed.catalog_conf, channel}), channel});
      assertRefused(both, 'INVALID_TIKTOK_CATALOG', {writes: f.writes});
      assert.equal(both.error.details.field, 'channel');
    }
    // The two fields the page leaves open stay out, beside the ones that are admitted.
    for (const [payload, field] of [
      [{...typed, additional_config_list: []}, 'additional_config_list'],
      [withConf({...typed.catalog_conf, channel: 'CLIENT', is_multi_country: true}), 'catalog_conf.is_multi_country'],
    ]) {
      const r = await f.prepare('tiktok_catalog_create', payload);
      assertRefused(r, 'INVALID_TIKTOK_CATALOG', {writes: f.writes});
      assert.equal(r.error.details.field, field);
    }
    assert.deepEqual(f.sent, []);
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

// ---- The review's text --------------------------------------------------------------------------------------------------------

test('the review lists country beside region_code and says in one AMCP sentence that AMCP sends it, and why', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_catalog_create', typed)),
      impact = p.data.creative_impact;
    assert.equal(impact.region_code, 'SA');
    assert.equal(impact.country, 'SA');
    assert.equal(impact.currency, 'SAR');
    assert.match(
      impact.country_note,
      /^AMCP sends catalog_conf\.country with the same value as region_code: .*refused a request that named the region only as region_code.*calls the field country\.$/,
    );
    assert.doesNotMatch(impact.country_note, /\. /, 'one sentence');
    // The summary's row of what the request sets holds the whole catalog_conf, so the country is listed there too.
    const row = p.data.summary.changes.find(r => r.field === 'catalog_conf');
    assert.deepEqual(JSON.parse(row.new), wire.catalog_conf);
    assert.equal(
      p.data.summary.authority,
      'The exact native request below is what is sent; this line only summarizes it.',
    );
  } finally {
    f.close();
  }
});

test('a pair that could not be checked is prepared with the note it always had, and the country in its body', async () => {
  const f = fixture();
  try {
    f.state.raw = {[REGIONS]: {unexpected: true}};
    // The Business Center's regions cannot be read: TikTok decides, and what it is sent is still the reviewed body.
    const p = ok(await f.prepare('tiktok_catalog_create', withConf({region_code: 'DE', currency: 'EUR'})));
    assert.deepEqual(p.data.creative_impact.region_currency_not_checked, ['regions']);
    assert.match(p.data.creative_impact.region_currency_note, /could not read TikTok’s list of regions/);
    assert.equal(p.data.creative_impact.country, 'DE');
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: CREATE, body: withConf({region_code: 'DE', currency: 'EUR', country: 'DE'})}]);
  } finally {
    f.close();
  }
});
