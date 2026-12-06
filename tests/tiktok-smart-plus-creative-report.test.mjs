import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

/**
 * r25-m4b-smartinsight (R7): the guided Upgraded Smart+ creative reports. API for Business v1.3 "Run an Upgraded Smart+ Creative Overview Report" and
 * "...Breakdown Report" (read 2026-12-05): the overview has no time breakdown; the campaign, ad group and ad ID lists hold 200 and exclude one another;
 * the four creative ID lists share 400; a window is 365 days, and 7 with stat_time_hour. Every refusal is made before any request.
 */
const TIKTOK = '37373737-3737-4373-8373-373737373737',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-material-report', userId: 'reader', role: 'reader'};
function fixture(t) {
  const store = new Store(':memory:', Buffer.alloc(32, 97).toString('base64'));
  t.after(() => store.close());
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const calls = [],
    service = new MirrorService(
      new Registry(),
      store,
      new NativeTransport(async (raw, init = {}) => {
        const u = new URL(String(raw));
        calls.push({
          path: u.pathname.replace(/^\/open_api/, ''),
          method: init.method,
          query: Object.fromEntries(u.searchParams),
        });
        return Response.json({
          code: 0,
          message: 'OK',
          request_id: 'r',
          data: {list: [], page_info: {page: 1, page_size: 10, total_number: 0, total_page: 0}},
        });
      }),
      undefined,
      {allowWrites: false, requireBeforeState: true, maxBudgetChange: 0},
    );
  return {
    calls,
    run: (kind, query, dry = false) =>
      service.call(
        gateway,
        {
          action: 'tiktok_smart_plus_material_report_' + kind + '_run',
          account_id: account,
          connection_id: TIKTOK,
          query,
          aggregate_pages: false,
          dry_run: dry,
        },
        actor,
      ),
  };
}
const window = {start_date: '2026-11-01', end_date: '2026-11-30'};
const ids = (n, p = 'm') => Array.from({length: n}, (_, i) => p + i);

test('a valid overview and a valid breakdown are sent as written', async t => {
  const f = fixture(t);
  const a = await f.run('overview', {
    dimensions: ['campaign_id', 'main_material_id'],
    metrics: ['spend', 'impressions'],
    filtering: {campaign_ids: ids(200, 'c'), main_material_types: ['VIDEO_SPARK_ADS'], main_material_ids: ids(400)},
    ...window,
  });
  assert.equal(a.success, true, JSON.stringify(a).slice(0, 400));
  const b = await f.run('breakdown', {dimensions: ['main_material_id', 'stat_time_day'], ...window, page_size: 100});
  assert.equal(b.success, true, JSON.stringify(b).slice(0, 400));
  const lifetime = await f.run('overview', {
    dimensions: ['smart_plus_ad_id', 'ad_text_entity_id'],
    query_lifetime: true,
  });
  assert.equal(lifetime.success, true, JSON.stringify(lifetime).slice(0, 400));
  assert.deepEqual(
    f.calls.map(c => c.path),
    [
      '/v1.3/smart_plus/material_report/overview/',
      '/v1.3/smart_plus/material_report/breakdown/',
      '/v1.3/smart_plus/material_report/overview/',
    ],
  );
});

test('the 400-ID rule names the split, and the other limits refuse before any request', async t => {
  const f = fixture(t);
  const split = await f.run('overview', {
    dimensions: ['campaign_id', 'main_material_id'],
    filtering: {
      main_material_types: ['VIDEO_SPARK_ADS'],
      main_material_ids: ids(300),
      ad_text_entity_ids: ids(101, 't'),
    },
    ...window,
  });
  assertRefused(split, 'INVALID_TIKTOK_MATERIAL_REPORT');
  assert.match(JSON.stringify(split), /Split it into 2 requests/);
  const refused = [
    // no time breakdown in the overview
    ['overview', {dimensions: ['campaign_id', 'stat_time_day'], ...window}],
    ['overview', {dimensions: ['campaign_id']}],
    ['overview', {dimensions: ['campaign_id'], start_date: '2025-01-01', end_date: '2026-11-30'}],
    ['overview', {dimensions: ['campaign_id'], filtering: {campaign_ids: ids(201, 'c')}, ...window}],
    ['overview', {dimensions: ['campaign_id'], filtering: {campaign_ids: ['1'], adgroup_ids: ['2']}, ...window}],
    ['overview', {dimensions: ['campaign_id'], filtering: {main_material_ids: ['1']}, ...window}],
    ['overview', {dimensions: ['campaign_id'], filtering: {main_material_types: ['NO_SUCH_TYPE']}, ...window}],
    ['overview', {dimensions: ['campaign_id'], page_size: 101, ...window}],
    [
      'breakdown',
      {dimensions: ['stat_time_hour', 'main_material_id'], start_date: '2026-11-01', end_date: '2026-11-09'},
    ],
    ['breakdown', {dimensions: ['main_material_id'], sort_type: 'UP', ...window}],
  ];
  for (const [kind, query] of refused) assertRefused(await f.run(kind, query), 'INVALID_TIKTOK_MATERIAL_REPORT');
  assert.equal(f.calls.length, 0, 'nothing was sent');
});

test('a dimension, filter or metric the pages do not list is sent with a warning, never refused', async t => {
  const f = fixture(t);
  const overview = await f.run('overview', {
    dimensions: ['campaign_id', 'smart_plus_creative_id'],
    filtering: {campaign_ids: [], some_new_filter: ['1']},
    metrics: [],
    ...window,
  });
  assert.equal(overview.success, true, JSON.stringify(overview).slice(0, 500));
  // The live read carries the warning too (shared path: src/service.ts native read outcome), as the dry run shows it in request.warnings.
  assert.match(
    JSON.stringify(overview.data.warnings),
    /smart_plus_creative_id is not a dimension the overview report page lists/,
  );
  const dry = await f.run(
    'overview',
    {
      dimensions: ['campaign_id', 'smart_plus_creative_id'],
      filtering: {campaign_ids: [], some_new_filter: ['1']},
      metrics: [],
      ...window,
    },
    true,
  );
  assert.match(JSON.stringify(dry), /smart_plus_creative_id is not a dimension the overview report page lists/);
  // Listed on the overview page, not on the breakdown page's list.
  const breakdown = await f.run('breakdown', {dimensions: ['ad_id', 'stat_time_day'], ...window});
  assert.equal(breakdown.success, true, JSON.stringify(breakdown).slice(0, 500));
  const dryBreakdown = await f.run('breakdown', {dimensions: ['ad_id', 'stat_time_day'], ...window}, true);
  assert.match(JSON.stringify(dryBreakdown), /ad_id is not a dimension the breakdown report page lists/);
  // The four levels are listed on the breakdown run page too (last look S3-2).
  const levels = await f.run('breakdown', {dimensions: ['campaign_id', 'stat_time_day'], ...window}, true);
  assert.doesNotMatch(JSON.stringify(levels), /is not a dimension/);
  const listed = await f.run('breakdown', {dimensions: ['main_material_id', 'stat_time_day'], ...window}, true);
  assert.doesNotMatch(JSON.stringify(listed), /is not a dimension/);
  assert.equal(f.calls.length, 2);
});

test('every broken rule is named at once', async t => {
  const f = fixture(t),
    r = await f.run('overview', {
      dimensions: ['campaign_id', 'stat_time_day'],
      filtering: {campaign_ids: ['1'], adgroup_ids: ['2']},
      page_size: 500,
      ...window,
    });
  assertRefused(r, 'INVALID_TIKTOK_MATERIAL_REPORT');
  assert.match(JSON.stringify(r), /no time breakdown/);
  assert.match(JSON.stringify(r), /page_size/);
  assert.equal(f.calls.length, 0);
});

test('the independent rules inside the filter and the paging are named together (last look S3-1)', async t => {
  const f = fixture(t),
    r = await f.run('overview', {
      dimensions: ['campaign_id'],
      filtering: {campaign_ids: ids(201, 'c'), main_material_types: ['NOT_A_TYPE']},
      sort_type: 'UP',
      page_size: 500,
      ...window,
    });
  assertRefused(r, 'INVALID_TIKTOK_MATERIAL_REPORT');
  const fields = r.error.details.violations.map(v => v.field).sort();
  assert.deepEqual(fields, ['filtering.campaign_ids', 'filtering.main_material_types', 'page_size', 'sort_type']);
  assert.equal(f.calls.length, 0);
});
