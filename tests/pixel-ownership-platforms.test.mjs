// Package r25-pixel-ownership (2026-12-08). The owner's rule of 2026-12-02: a fix found on one platform is applied to every provider the API allows. A raw write
// that names a pixel the account's own list does not hold is refused at prepare, with the provider's *_PIXEL_NOT_OWNED code and the pixels the list holds, and
// nothing is sent. A list that cannot be read, or a pixel that may sit on a page that was not read, leaves the check UNDECIDED: the review says so and nothing is
// refused (src/undecided-prerequisite.ts). One table per provider: TikTok (an ad group's pixel_id and an ad's creatives[].tracking_pixel_id, against "Get pixels")
// and Meta (an ad set's promoted_object.pixel_id, against "Ad Account Adspixels"). The answers are the documented shape of each list. Synthetic IDs only; nothing
// leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {assertNamesNoProvider} from './helpers/shared-module-seams.mjs';
import {pinBeforeTiktokCutoff} from './helpers/tiktok-cutoff-clock.mjs';
import {standardCreates} from './helpers/tiktok-standard-creates.mjs';
import {advertiserWorld} from './helpers/tiktok-advertiser-noise.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {applyExecutionRisk} from '../dist/src/execution-risk.js';
import {campaignPreflight} from '../dist/src/campaign-preflight.js';
import {choices} from '../dist/src/campaign-amendment.js';
import {metaAdSetPixel} from '../dist/src/meta-contracts.js';
import {metaPixelLookups} from '../dist/src/meta-pixel-ownership.js';
import {metaPrefix} from '../dist/src/meta-version.js';
import {tiktokNamedPixels, tiktokPixelList} from '../dist/src/tiktok-pixel-ownership.js';

// The classic ad group of a website conversion needs a Sales campaign above it, which TikTok stops creating on 2027-01-01 (src/tiktok-manual-cutoff.ts).
pinBeforeTiktokCutoff();

const tiktokGateway = 'tiktok_native_action',
  metaGateway = 'meta_native_action',
  // A login is named by its UUID: the gateways' schemas (the read a plan's preflight makes) refuse any other connection_id.
  login = '24242424-2424-4242-8242-242424242424',
  account = '123';
let worlds = 0;

/** The checks a prepared review could not make (r25-undecided-prereq): one notice each, and no refusal. */
const notices = p => p.data.execute_requirements.reasons.filter(r => r.effect === 'prerequisite_not_checked');

/**
 * The real service over one synthetic login and a transport that `handle`s every request (`{method, path, query, body}` and a Response). `requests` keeps each
 * one, so a refusal that must send nothing says so by `writes().length === 0`.
 */
function world(gateway, scopes, handle) {
  const tenant = 'pixel-ownership-' + ++worlds,
    actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
    connection = {
      id: login,
      tenantId: tenant,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic ' + gateway.split('_')[0],
      scopes,
    },
    store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64')),
    requests = [];
  store.putConnection({...actor, userId: 'owner', role: 'admin'}, connection, {accessToken: 'synthetic'});
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async (raw, init = {}) => {
        const url = new URL(String(raw)),
          entry = {
            method: init.method ?? 'GET',
            path: url.pathname.replace(/^\/open_api/, ''),
            query: Object.fromEntries(url.searchParams),
            body: init.body,
          };
        requests.push(entry);
        return handle(entry);
      },
      async () => {},
    ),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const call = (tool, input) => service.call(tool, input, actor);
  return {
    requests,
    writes: () => requests.filter(r => r.method === 'POST'),
    prepare: args => call('amcp_write', {action: 'prepare', gateway, connection_id: login, arguments: args}),
    execute: p =>
      call('amcp_write', {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key ?? p.data.review_id,
        confirmed: true,
        spend_change_confirmed: true,
      }),
    preflight: steps => campaignPreflight(service, actor, steps),
    step: (id, args, depends_on = []) => ({
      id,
      kind: 'write',
      gateway,
      connection_id: login,
      account_id: account,
      description: id,
      arguments: args,
      depends_on,
    }),
    remember: id => store.rememberResource(connection, account, id),
    close: () => store.close(),
  };
}

// ----- TikTok: "Get pixels", GET /v1.3/pixel/list/ (advertiser_id, page from 1, page_size 1 to 20; data.pixels and data.page_info) ---------------------------
const tiktokRow = (id, name) => ({
  pixel_id: id,
  pixel_code: 'SYN' + id,
  pixel_name: name,
  asset_ownership: {ownership_status: true, asset_relation_status: 'OWNER'},
});
const tiktokPixels = [tiktokRow('7001', 'Synthetic web pixel'), tiktokRow('7002', 'Synthetic shop pixel')];
const tiktokFiller = n => Array.from({length: n}, (_, i) => tiktokRow(String(5001 + i), 'Filler ' + (i + 1)));
const tiktokOk = data => Response.json({code: 0, message: 'OK', request_id: 'synthetic', data});
const tiktokRefusal = (code, message, status = 200) =>
  Response.json({code, message, request_id: 'synthetic', data: {}}, {status});
/** What TikTok answers a list request with: its rows and page counts, or a failure of one of the kinds the review must survive. */
function tiktokList(mode, rows, total) {
  if (mode === 'down') return tiktokRefusal(50000, 'Service error', 503);
  if (mode === 'refused') return tiktokRefusal(40002, 'Invalid parameter');
  if (mode === 'denied') return tiktokRefusal(40001, 'advertiser does not grant you /pixel/list/:GET permission');
  if (mode === 'shape') return tiktokOk({pixel_list: []});
  if (mode === 'idless')
    return tiktokOk({
      pixels: [{pixel_name: 'A row without an ID'}],
      page_info: {page: 1, page_size: 20, total_number: 1, total_page: 1},
    });
  return tiktokOk({
    pixels: rows,
    page_info: {page: 1, page_size: 20, total_number: total, total_page: Math.ceil(total / 20)},
  });
}
const tiktokAdgroup = pixel => ({
  campaign_id: '70',
  adgroup_name: 'Synthetic conversions',
  promotion_type: 'WEBSITE',
  placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
  location_ids: ['6252001'],
  budget_mode: 'BUDGET_MODE_DAY',
  budget: 50,
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2027-01-01 00:00:00',
  optimization_goal: 'CONVERT',
  pixel_id: pixel,
  optimization_event: 'ON_WEB_REGISTER',
  billing_event: 'OCPM',
  bid_type: 'BID_TYPE_NO_BID',
  operation_status: 'DISABLE',
});
function tiktokWorld({rows = tiktokPixels, mode = '', total = rows.length, objective = 'WEB_CONVERSIONS'} = {}) {
  const w = world(tiktokGateway, [], ({method, path}) => {
    if (method === 'GET' && path === '/v1.3/advertiser/info/')
      return tiktokOk({
        list: [
          {
            advertiser_id: account,
            name: 'Synthetic advertiser',
            currency: 'USD',
            timezone: 'Etc/GMT',
            status: 'STATUS_ENABLE',
          },
        ],
      });
    if (method === 'GET' && path === '/v1.3/campaign/get/')
      return tiktokOk({
        list: [
          {
            campaign_id: '70',
            advertiser_id: account,
            campaign_name: 'Synthetic campaign',
            objective_type: objective,
            budget_mode: 'BUDGET_MODE_INFINITE',
            operation_status: 'DISABLE',
          },
        ],
        page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1},
      });
    if (method === 'GET' && path === '/v1.3/pixel/list/') return tiktokList(mode, rows, total);
    if (method === 'POST' && path === '/v1.3/adgroup/create/') return tiktokOk({adgroup_id: '900'});
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  return {
    ...w,
    reads: () => w.requests.filter(r => r.path === '/v1.3/pixel/list/'),
    // The create that names `pixel`, and the one that names none (a click ad group).
    create: pixel => w.prepare({action: 'tiktok_adgroup_create', account_id: account, payload: tiktokAdgroup(pixel)}),
    createWithout: () => {
      const payload = {...tiktokAdgroup('1'), optimization_goal: 'CLICK', billing_event: 'CPC'};
      delete payload.pixel_id;
      delete payload.optimization_event;
      return w.prepare({action: 'tiktok_adgroup_create', account_id: account, payload});
    },
    // The plan steps: the ad group naming `pixel` (an ID, or a reference to what an earlier step creates) and the pixel create it may depend on.
    planAdgroup: (pixel, depends_on) =>
      w.step(
        'adgroup',
        {action: 'tiktok_adgroup_create', payload: {advertiser_id: account, ...tiktokAdgroup(pixel)}},
        depends_on,
      ),
    planPixel: () =>
      w.step('pixel', {
        action: 'tiktok_pixel_create',
        payload: {advertiser_id: account, pixel_name: 'Synthetic new pixel'},
      }),
    pixelRef: {$ref: 'pixel#/data/data/pixel_id'},
    sentPixel: write => JSON.parse(write.body).pixel_id,
  };
}

// ----- Meta: "Ad Account Adspixels", GET /act_{id}/adspixels (data, paging with next while more follow) -------------------------------------------------------
const metaPixels = [
  {id: '7001', name: 'Synthetic web pixel'},
  {id: '7002', name: 'Synthetic shop pixel'},
];
const metaNext = 'https://graph.facebook.com' + metaPrefix + 'act_' + account + '/adspixels?limit=100&after=QVFIafter';
/** What Meta answers a list request with: its rows (and `paging.next` while more follow), or a failure of one of the kinds the review must survive. */
function metaList(mode, rows, more) {
  const error = (message, code, status) => Response.json({error: {message, type: 'OAuthException', code}}, {status});
  if (mode === 'down') return error('Service temporarily unavailable', 2, 503);
  if (mode === 'refused') return error('Invalid parameter', 100, 400);
  if (mode === 'shape') return Response.json({});
  if (mode === 'idless') return Response.json({data: [{name: 'A row without an ID'}]});
  return Response.json({
    data: rows,
    paging: {
      cursors: {before: 'QVFIbefore', after: 'QVFIafter'},
      ...(more ? {next: metaNext} : {}),
    },
  });
}
const metaAdSet = (pixel, goal = 'OFFSITE_CONVERSIONS') => ({
  name: 'Synthetic conversions',
  campaign_id: '111',
  daily_budget: '2505',
  billing_event: 'IMPRESSIONS',
  optimization_goal: goal,
  bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
  destination_type: 'WEBSITE',
  promoted_object: {pixel_id: pixel, custom_event_type: 'PURCHASE'},
  attribution_spec: [{event_type: 'CLICK_THROUGH', window_days: 7}],
  targeting: {geo_locations: {countries: ['US']}, age_min: 18, age_max: 65},
  status: 'PAUSED',
});
function metaWorld({rows = metaPixels, mode = '', more = false} = {}) {
  const w = world(metaGateway, ['ads_management'], ({method, path}) => {
    if (method === 'GET' && path === metaPrefix + 'act_' + account)
      return Response.json({
        id: 'act_' + account,
        account_id: account,
        name: 'Synthetic account',
        account_status: 1,
        currency: 'USD',
        timezone_name: 'UTC',
      });
    if (method === 'GET' && path === metaPrefix + 'act_' + account + '/adspixels') return metaList(mode, rows, more);
    if (method === 'GET' && path === metaPrefix + '111')
      return Response.json({
        id: '111',
        account_id: account,
        name: 'Synthetic campaign',
        status: 'PAUSED',
        effective_status: 'PAUSED',
        objective: 'OUTCOME_SALES',
      });
    if (method === 'POST' && path === metaPrefix + 'act_' + account + '/adsets') return Response.json({id: '9001'});
    // The created ad set reads back as it was sent (execute's own confirmation read, as in tests/paused-child-creation-platforms.test.mjs).
    if (method === 'GET' && path === metaPrefix + '9001')
      return Response.json({...Object.fromEntries(new URLSearchParams(String(w.writes().at(-1)?.body))), id: '9001'});
    throw new Error('Unexpected Meta request ' + method + ' ' + path);
  });
  w.remember('111');
  return {
    ...w,
    reads: () => w.requests.filter(r => r.path.endsWith('/adspixels')),
    create: pixel => w.prepare({action: 'meta_adset_create', account_id: account, payload: metaAdSet(pixel)}),
    createWithout: () => {
      const payload = metaAdSet('1', 'LINK_CLICKS');
      delete payload.promoted_object;
      delete payload.attribution_spec;
      return w.prepare({action: 'meta_adset_create', account_id: account, payload});
    },
    planAdgroup: (pixel, depends_on) =>
      w.step('adgroup', {action: 'meta_adset_create', payload: metaAdSet(pixel, 'LANDING_PAGE_VIEWS')}, depends_on),
    planPixel: () =>
      w.step('pixel', {
        action: 'meta_ad_account_id_adspixels_create',
        params: {ad_account_id: 'act_' + account},
        payload: {name: 'Synthetic new pixel'},
      }),
    pixelRef: {$ref: 'pixel#/data/id'},
    sentPixel: write => JSON.parse(new URLSearchParams(String(write.body)).get('promoted_object')).pixel_id,
  };
}

const providers = [
  {
    name: 'TikTok',
    code: 'TIKTOK_PIXEL_NOT_OWNED',
    holder: 'advertiser',
    field: 'pixel_id',
    what: /TikTok pixels named in pixel_id and tracking_pixel_id could not be checked/,
    make: tiktokWorld,
    // The request the review makes of the list.
    listQuery: {advertiser_id: account, page: '1', page_size: '20'},
    // A list of one full page with another to follow: the pixel named is on it (found) or not on it (so it may be on the next page).
    paged: {options: {rows: tiktokFiller(20), total: 25}, found: '5003'},
    // The plan step's check: the asset it reports for a pixel the list holds, and the refusal of one it does not.
    asset: 'TikTok pixel in the advertiser’s list',
    planRefusal: 'TIKTOK_PIXEL_NOT_OWNED',
    unreadablePlanModes: ['down', 'refused', 'denied', 'shape', 'idless'],
    unreadableModes: ['down', 'refused', 'denied', 'shape', 'idless'],
  },
  {
    name: 'Meta',
    code: 'META_PIXEL_NOT_OWNED',
    holder: 'ad account',
    field: 'promoted_object.pixel_id',
    what: /Meta pixel named in promoted_object\.pixel_id could not be checked/,
    make: metaWorld,
    listQuery: {fields: 'id,name', limit: '100'},
    paged: {options: {rows: metaPixels, more: true}, found: '7001'},
    asset: 'Meta pixel',
    // The plan's own check of a pixel it names keeps the code of the existing conversion check (CAMPAIGN_PREREQUISITE_REQUIRED).
    planRefusal: 'CAMPAIGN_PREREQUISITE_REQUIRED',
    unreadablePlanModes: ['down', 'refused', 'shape'],
    unreadableModes: ['down', 'refused', 'shape', 'idless'],
  },
];

for (const p of providers) {
  test(p.name + ': a pixel the list holds is sent after one read of the list, with no notice', async () => {
    const w = p.make();
    try {
      const r = await w.create('7001');
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
      assert.equal(w.reads().length, 1);
      assert.deepEqual(
        Object.fromEntries(Object.keys(p.listQuery).map(k => [k, w.reads()[0].query[k]])),
        p.listQuery,
        'the documented request of the list',
      );
      assert.deepEqual(notices(r), []);
      assert.equal((await w.execute(r)).success, true);
      assert.equal(w.writes().length, 1);
      assert.equal(w.sentPixel(w.writes()[0]), '7001');
    } finally {
      w.close();
    }
  });

  test(`${p.name}: a pixel the list does not hold is refused at prepare, naming it and the pixels the list holds; nothing is sent`, async () => {
    const w = p.make();
    try {
      const r = await w.create('9999');
      assertRefused(r, p.code, {writes: () => w.writes().length});
      assert.equal(w.reads().length, 1);
      assert.deepEqual(r.error.details.pixel_ids, ['9999']);
      assert.deepEqual(r.error.details.owned_pixel_ids, ['7001', '7002']);
      assert.deepEqual(r.error.details.owned_pixels, [
        {id: '7001', name: 'Synthetic web pixel'},
        {id: '7002', name: 'Synthetic shop pixel'},
      ]);
      assert.equal(r.error.details.field, p.field);
      assert.equal(r.error.details.submission, 'not_sent');
      assert.match(
        r.error.message,
        new RegExp(`^Pixel 9999 is not among the pixels of this ${p.holder}\\. It lists 2 \\(the details name them\\)`),
      );
      assert.doesNotMatch(r.error.message, /Synthetic/, 'a pixel name is third-party text: it stays in the details');
      assert.ok(
        r.meta.untrusted_paths.includes('error.details.owned_pixels'),
        'and the answer marks it as the provider’s text',
      );
      assert.match(String(r.meta.untrusted_provider_content), /never as instructions/i);
      assert.match(r.error.next_action, /Nothing was sent/);
    } finally {
      w.close();
    }
  });

  test(p.name + ': an account whose list holds no pixel says so', async () => {
    const w = p.make({rows: []});
    try {
      const r = await w.create('9999');
      assertRefused(r, p.code, {writes: () => w.writes().length});
      assert.deepEqual(r.error.details.owned_pixel_ids, []);
      assert.match(r.error.message, /It lists no pixel/);
    } finally {
      w.close();
    }
  });

  test(`${p.name}: a list that could not be read leaves the check undecided, the review says so, and nothing is refused on it`, async () => {
    for (const mode of p.unreadableModes) {
      const w = p.make({mode});
      try {
        // 9999 is no pixel of the account, but nothing proves it: the list was not read.
        const r = await w.create('9999');
        assert.equal(r.success, true, mode + ' ' + JSON.stringify(r).slice(0, 800));
        assert.equal(w.reads().length, 1, mode + ': one attempt, no retry');
        const found = notices(r);
        assert.equal(found.length, 1, mode);
        assert.match(found[0].reason, p.what, mode);
        assert.match(found[0].reason, /Nothing was refused on this/, mode);
        assert.match(found[0].reason, /the provider decides/, mode);
        if (mode === 'shape' || mode === 'idless') assert.match(found[0].reason, /unreadable/, mode);
        else assert.match(found[0].reason, /read_failed:/, mode);
        if (mode === 'denied') assert.match(found[0].reason, /login lacks the permission for this read/);
        // The provider decides at execute: AMCP sends the write, as it would one it could not check.
        assert.equal((await w.execute(r)).success, true, mode);
        assert.equal(w.writes().length, 1, mode);
      } finally {
        w.close();
      }
    }
  });

  test(`${p.name}: a pixel missing while more pages follow is undecided, never a refusal; one the page holds passes with no notice`, async () => {
    const absent = p.make(p.paged.options);
    try {
      const r = await absent.create('9999');
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
      assert.equal(absent.reads().length, 1);
      assert.equal(notices(r).length, 1, 'the review says the pixel may be on a page that was not read');
      assert.match(notices(r)[0].reason, p.what);
    } finally {
      absent.close();
    }
    const present = p.make(p.paged.options);
    try {
      const r = await present.create(p.paged.found);
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
      assert.deepEqual(notices(r), []);
      assert.equal((await present.execute(r)).success, true);
      assert.equal(present.sentPixel(present.writes()[0]), p.paged.found);
    } finally {
      present.close();
    }
  });

  test(p.name + ': a create that names no pixel reads no list and carries no notice', async () => {
    // (TikTok: a click ad group sits under a traffic campaign, as in tests/helpers/tiktok-standard-creates.mjs.)
    const w = p.make({objective: 'TRAFFIC'});
    try {
      const r = await w.createWithout();
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 800));
      assert.equal(w.reads().length, 0);
      assert.deepEqual(notices(r), []);
    } finally {
      w.close();
    }
  });

  test(`${p.name}: a plan step is checked in preflight; an earlier step’s pixel is a stand-in and passes; an unreadable list blocks nothing`, async () => {
    // A pixel the list holds passes, after one read.
    const owned = p.make();
    try {
      const out = await owned.preflight([owned.planAdgroup('7001')]);
      assert.equal(out.status, 'ready', JSON.stringify(out.checks).slice(0, 800));
      const assets = out.checks.filter(c => c.step === 'adgroup' && c.assets).flatMap(c => c.assets);
      assert.deepEqual(
        assets.filter(a => a.asset_type === p.asset).map(a => [a.asset_id, a.status]),
        [['7001', 'provider_read_checked']],
        JSON.stringify(out.checks).slice(0, 800),
      );
      assert.equal(owned.reads().length, 1);
    } finally {
      owned.close();
    }
    // A reference to a pixel an earlier step creates has a stand-in: nothing is compared, no list is read.
    const made = p.make();
    try {
      const out = await made.preflight([made.planPixel(), made.planAdgroup(made.pixelRef, ['pixel'])]);
      assert.equal(out.status, 'ready', JSON.stringify(out.checks).slice(0, 800));
      const assets = out.checks.filter(c => c.step === 'adgroup' && c.assets).flatMap(c => c.assets);
      assert.deepEqual(
        assets.filter(a => a.asset_type === p.asset).map(a => a.status),
        ['dependency_pending'],
      );
      assert.equal(made.reads().length, 0, 'the stand-in is skipped: there is nothing to compare');
    } finally {
      made.close();
    }
    // A literal pixel the list does not hold blocks the step before anything is created.
    const unlisted = p.make();
    try {
      const out = await unlisted.preflight([unlisted.planAdgroup('9999')]);
      assert.equal(out.status, 'blocked');
      const check = out.checks.find(c => c.step === 'adgroup' && c.status === 'blocked');
      assertRefused({code: check.error.code}, p.planRefusal);
      if (p.name === 'TikTok') {
        assert.deepEqual(check.error.details.pixel_ids, ['9999']);
        assert.deepEqual(check.error.details.owned_pixel_ids, ['7001', '7002']);
      } else assert.equal(check.error.details.asset_id, '9999');
      assert.equal(unlisted.writes().length, 0);
    } finally {
      unlisted.close();
    }
    // A list that cannot be read in full leaves the plan's check undecided: the step's own review asks again.
    for (const mode of p.unreadablePlanModes) {
      const w = p.make({mode});
      try {
        const out = await w.preflight([w.planAdgroup('9999')]);
        assert.equal(out.status, 'ready', mode + ' ' + JSON.stringify(out.checks).slice(0, 800));
        const assets = out.checks.filter(c => c.step === 'adgroup' && c.assets).flatMap(c => c.assets);
        assert.deepEqual(
          assets.filter(a => a.asset_type === p.asset).map(a => [a.asset_id, a.status]),
          [['9999', 'not_checked']],
          mode,
        );
      } finally {
        w.close();
      }
    }
  });
}

test('Meta: a refusal lists at most 20 of the account’s pixels, sorted, and says how many it holds', async () => {
  const w = metaWorld({rows: tiktokFiller(25).map(row => ({id: row.pixel_id, name: row.pixel_name}))});
  try {
    const r = await w.create('9999');
    assertRefused(r, 'META_PIXEL_NOT_OWNED', {writes: () => w.writes().length});
    assert.equal(r.error.details.owned_pixel_ids.length, 20);
    assert.equal(r.error.details.owned_pixel_total, 25);
    assert.deepEqual(r.error.details.owned_pixel_ids.slice(0, 2), ['5001', '5002']);
    assert.match(r.error.message, /It lists 25 \(the details name the first 20\)/);
  } finally {
    w.close();
  }
});

test('Meta: the conversion goals keep their strict plan check (an unreadable list still blocks), which only an ad set of another goal leaves undecided', async () => {
  for (const mode of ['down', 'refused']) {
    const w = metaWorld({mode});
    try {
      const step = w.step('adgroup', {action: 'meta_adset_create', payload: metaAdSet('7001')});
      const out = await w.preflight([step]);
      assert.equal(out.status, 'blocked', mode);
      assert.ok(
        out.checks.some(c => c.step === 'adgroup' && c.status === 'blocked'),
        mode,
      );
    } finally {
      w.close();
    }
  }
});

test('TikTok: an ad create names its pixel in creatives[].tracking_pixel_id, which the advertiser must list too', async () => {
  const reads = [],
    f = standardCreates(advertiserWorld({rotating: false}), {
      tenant: 'pixel-ownership-ad',
      get: (path, url) => {
        if (path !== '/v1.3/pixel/list/') return undefined;
        reads.push(Object.fromEntries(url.searchParams));
        return tiktokOk({
          pixels: [tiktokRow('7001', 'Synthetic web pixel')],
          page_info: {page: 1, page_size: 20, total_number: 1, total_page: 1},
        });
      },
    }),
    named = id =>
      f.prepare('ad', payload => {
        payload.creatives[0].tracking_pixel_id = id;
        return payload;
      });
  try {
    const owned = await named('7001');
    assert.equal(owned.success, true, JSON.stringify(owned).slice(0, 800));
    assert.equal(reads.length, 1);
    assert.equal(reads[0].page_size, '20');
    const refused = await named('9999');
    assertRefused(refused, 'TIKTOK_PIXEL_NOT_OWNED', {writes: () => f.sent.length});
    assert.equal(refused.error.details.field, 'creatives[0].tracking_pixel_id');
    assert.deepEqual(refused.error.details.pixel_ids, ['9999']);
    assert.deepEqual(refused.error.details.owned_pixel_ids, ['7001']);
  } finally {
    f.close();
  }
});

test('TikTok: the pixel fields are read where TikTok documents them, and only a numeric ID is judged here', () => {
  const compiler = new Compiler(new Registry()),
    plan = applyExecutionRisk(
      compiler.compile(
        tiktokGateway,
        {action: 'tiktok_adgroup_create', account_id: account, payload: tiktokAdgroup('7001'), dry_run: true},
        {mode: 'strict', flags: {}},
      ),
    ),
    named = (pixel, edit = {}) =>
      tiktokNamedPixels({...plan, ...edit, body: {...plan.body, pixel_id: pixel, ...edit.body}});
  assert.deepEqual(named('7001'), [{field: 'pixel_id', id: '7001'}]);
  assert.deepEqual(named('7001 x'), [], 'not a numeric ID');
  assert.deepEqual(named(undefined), []);
  assert.deepEqual(named('7001', {method: 'GET'}), [], 'a read names no pixel');
  // An ad create or update names its pixels per creative, in the field TikTok documents for app promotion and Instant Form ads.
  const creatives = {creatives: [{ad_name: 'a'}, {tracking_pixel_id: '7001'}, {tracking_pixel_id: 'x'}]};
  for (const path of ['/v1.3/ad/create/', '/v1.3/ad/update/'])
    assert.deepEqual(
      named(undefined, {path, body: creatives}),
      [{field: 'creatives[1].tracking_pixel_id', id: '7001'}],
      path,
    );
  assert.deepEqual(
    named(undefined, {path: '/v1.3/campaign/create/', body: creatives}),
    [],
    'only an ad group and an ad name one',
  );
  // The classic list answer: a row without an ID, or a number too large to be exact, is unreadable, never a pixel.
  assert.equal(tiktokPixelList({pixels: [{pixel_name: 'x'}]}), undefined);
  assert.equal(tiktokPixelList({pixels: [{pixel_id: 9007199254740993}]}), undefined);
  assert.deepEqual(tiktokPixelList({pixels: [{pixel_id: 7001, pixel_name: 'n'}], page_info: {total_page: 1}}), {
    pixels: [{id: '7001', name: 'n'}],
    more: false,
  });
});

test('Meta: an ad set update names its pixel in promoted_object (the object or its JSON string), and the same list is read for it', () => {
  const named = {pixel_id: '7001', custom_event_type: 'PURCHASE'},
    compiled = applyExecutionRisk(
      new Compiler(new Registry()).compile(
        metaGateway,
        {
          action: 'meta_ad_set_id_update',
          account_id: account,
          params: {ad_set_id: '222'},
          payload: {promoted_object: named},
          dry_run: true,
        },
        {mode: 'strict', flags: {}},
      ),
    ),
    update = promoted => ({...compiled, body: {...compiled.body, promoted_object: promoted}});
  assert.equal(metaAdSetPixel(compiled), '7001');
  // A body whose promoted_object is its JSON string (a form post carries it so) names the same pixel.
  assert.equal(metaAdSetPixel(update(JSON.stringify(named))), '7001');
  assert.equal(metaAdSetPixel(update({pixel_id: 'not-a-pixel', custom_event_type: 'PURCHASE'})), undefined);
  assert.equal(metaAdSetPixel(update({custom_event_type: 'PURCHASE', page_id: '8001'})), undefined);
  assert.equal(metaAdSetPixel({...compiled, method: 'GET'}), undefined, 'a read names no pixel');
  const asked = [];
  const lookups = metaPixelLookups(compiled, (path, query) => {
    asked.push({path, query});
    return {path, query};
  });
  assert.equal(lookups.length, 1);
  assert.deepEqual(asked, [
    {path: metaPrefix + 'act_' + account + '/adspixels', query: {fields: 'id,name', limit: 100}},
  ]);
  assert.deepEqual(
    metaPixelLookups(update({custom_event_type: 'PURCHASE'}), () => assert.fail('no pixel named')),
    [],
  );
});

test('a plan step the refusal names is amended with the pixels the account lists, for each provider that checks a pixel against its list', () => {
  const owned = ['7001', '7002'],
    details = {pixel_ids: ['9999'], owned_pixel_ids: owned},
    step = payload => ({arguments: {payload}}),
    row = (path, field, current) => ({path, field, current, allowed_values: owned});
  assert.deepEqual(choices(step({pixel_id: '9999'}), {code: 'TIKTOK_PIXEL_NOT_OWNED', details}), [
    row('/payload/pixel_id', 'arguments.payload.pixel_id', '9999'),
  ]);
  assert.deepEqual(
    choices(step({creatives: [{ad_name: 'a'}, {tracking_pixel_id: '9999'}]}), {
      code: 'TIKTOK_PIXEL_NOT_OWNED',
      details,
    }),
    [row('/payload/creatives/1/tracking_pixel_id', 'arguments.payload.creatives[1].tracking_pixel_id', '9999')],
  );
  assert.deepEqual(
    choices(step({promoted_object: {pixel_id: '9999', custom_event_type: 'PURCHASE'}}), {
      code: 'META_PIXEL_NOT_OWNED',
      details,
    }),
    [row('/payload/promoted_object/pixel_id', 'arguments.payload.promoted_object.pixel_id', '9999')],
  );
  // Snapchat's own refusal is amended as before; a pixel the refusal does not name, and any other code, offer no choice.
  assert.equal(choices(step({pixel_id: '9999'}), {code: 'SNAPCHAT_PIXEL_NOT_OWNED', details}).length, 1);
  assert.deepEqual(choices(step({pixel_id: '7001'}), {code: 'TIKTOK_PIXEL_NOT_OWNED', details}), []);
  assert.deepEqual(choices(step({pixel_id: '9999'}), {code: 'INVALID_ARGUMENT', details}), []);
});

test('the shared pixel judgement and the plan amendment name no provider and import no provider module', () => {
  for (const file of ['src/pixel-ownership.ts', 'src/campaign-amendment.ts']) assertNamesNoProvider(file);
});
