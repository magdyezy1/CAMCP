import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {offerParkedProviders} from './helpers/parked-providers.mjs';

// Criteo is parked (ARC-01, P9): this suite exercises it, so it offers it like a
// deployment whose AMCP_PROVIDERS names it.
offerParkedProviders('criteo');

/**
 * Blocked writes with a known reason say it, in the ledger and in the refusal: two F-58 candidates blocked on evidence,
 * and LinkedIn routes that duplicate an account-scoped route AMCP reviews (Microsoft Learn, li-lms-2026-09).
 */
const registry = new Registry(),
  actor = {tenantId: 'withheld', userId: 'owner', role: 'admin'};
const cases = [
  [
    'linkedin_native_action',
    'linkedin_rest_creatives_post',
    {payload: {}},
    /linkedin_rest_ad_accounts_ad_account_id_creatives_post/,
  ],
  [
    'linkedin_native_action',
    'linkedin_rest_ad_campaigns_post',
    {payload: {}},
    /linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_post/,
  ],
  [
    'x_ads_native_action',
    'x_accounts_account_id_targeting_criteria_targeting_criterion_id_put',
    {params: {targeting_criterion_id: 'dpl3a6'}, payload: {}},
    /delete it and create the new one/,
  ],
  [
    'snapchat_native_action',
    'snapchat_adaccounts_ad_account_id_creatives_creative_id_update',
    {
      account_id: '82225ba6-7559-4000-9663-bace8adff5f2',
      params: {
        ad_account_id: '82225ba6-7559-4000-9663-bace8adff5f2',
        creative_id: '7d4ce4d3-db51-4b9c-8841-0992fc589484',
      },
      payload: {creatives: [{id: '7d4ce4d3-db51-4b9c-8841-0992fc589484', name: 'Creative'}]},
    },
    /snapchat_adaccounts_ad_account_id_creatives_update/,
  ],
  [
    'meta_native_action',
    'meta_ad_account_id_campaigns_delete',
    {account_id: '123', params: {ad_account_id: '123', delete_strategy: 'DELETE_ANY', object_count: 5}},
    /meta_campaign_id_delete/,
  ],
  [
    'tiktok_native_action',
    'tiktok_creative_portfolio_delete',
    {payload: {advertiser_id: '1', creative_portfolio_ids: ['2']}},
    /no delete/,
  ],
  [
    'tiktok_native_action',
    'tiktok_catalog_set_upload',
    {
      payload: {
        advertiser_id: '1',
        bc_id: '2',
        catalog_id: '3',
        product_set_name: 'Shoes',
        file: 'x',
        file_signature: 'y',
      },
    },
    // r25-m4b-catalogs: the 2026-09 reason (an unreadable portal) was stale; every catalog write but the multipart set upload has a family.
    /multipart\/form-data/,
  ],
  [
    'google_ads_native_action',
    'CREATE_CAMPAIGN_BID_MODIFIER',
    {
      account_id: '1234567890',
      params: {customer_id: '1234567890'},
      payload: {operations: [{create: {interactionType: {type: 'CALLS'}, bidModifier: 1.5}}]},
    },
    /Output only.*campaignBidModifiers update and remove/,
  ],
  [
    'dv360_native_action',
    'DV360_ADVERTISERS_LINE_ITEMS_YOUTUBE_ASSET_TYPES_YOUTUBE_ASSET_ASSOCIATIONS_CREATE',
    {
      account_id: null,
      params: {advertiserId: '1', lineItemId: '2', youtubeAssetType: 'YOUTUBE_ASSET_TYPE_LOCATION'},
      body: {},
    },
    /informed subset of users/,
  ],
  [
    'dv360_native_action',
    'DV360_FLOODLIGHT_GROUPS_PATCH',
    {account_id: null, params: {floodlightGroupId: '3', partnerId: '4', updateMask: 'lookbackWindow'}, body: {}},
    /partner context/,
  ],
  [
    'tiktok_native_action',
    'tiktok_catalog_set_upload',
    {
      payload: {
        advertiser_id: '1',
        bc_id: '2',
        catalog_id: '3',
        product_set_name: 'Shoes',
        file: 'x',
        file_signature: 'y',
      },
    },
    /Catalog Manager/,
  ],
];

test('the refusal of a withheld write carries its reason, before any request', async () => {
  const store = new Store(':memory:'),
    calls = [],
    service = new MirrorService(
      registry,
      store,
      new NativeTransport(async url => {
        calls.push(String(url));
        throw Error('No network');
      }),
    );
  try {
    for (const [gateway, action, args, reason] of cases) {
      // account_id: null leaves it out, for gateways that name the account in params (DV360's advertiserId).
      const call = Object.fromEntries(Object.entries({action, account_id: '1', ...args}).filter(([, v]) => v !== null));
      const r = await service.call('amcp_write', {action: 'inspect', gateway, arguments: call}, actor);
      assert.equal(r.data?.review_contract_supported ?? false, false, action);
      assert.match(JSON.stringify(r), reason, action + ': ' + JSON.stringify(r).slice(0, 500));
    }
    assert.equal(calls.length, 0);
  } finally {
    store.close();
  }
});

test('the ledger records the same reasons', () => {
  const rows = actionContracts(registry);
  // Business Profile names its writes by operation and action.
  assert.match(
    rows.find(r => r.gateway === 'google_business_native_action' && r.action === 'COMPLETE_VERIFICATION')?.reason ?? '',
    /Account setup, which the owner kept blocked/,
  );
  for (const [gateway, action, , reason] of cases) {
    const row = rows.find(r => r.gateway === gateway && r.action === action);
    assert.equal(row?.status, 'blocked_write', action);
    assert.match(row.reason, reason, action);
  }
});

test("Criteo's supply-side writes say so, in the refusal and the ledger", async () => {
  const store = new Store(':memory:'),
    calls = [],
    service = new MirrorService(
      registry,
      store,
      new NativeTransport(async url => {
        calls.push(String(url));
        throw Error('No network');
      }),
    );
  try {
    const r = await service.call(
      'amcp_write',
      {
        action: 'inspect',
        gateway: 'criteo_native_action',
        arguments: {
          operation: 'criteo_catalog_ops',
          arguments: {
            action: 'UPDATE_KEYWORD_REVIEWS',
            account_id: '123',
            params: {'line-item-id': '456'},
            payload: {data: {attributes: {keywords: [{phrase: 'pasta', reviewState: 'Approved'}]}}},
          },
        },
      },
      actor,
    );
    assert.equal(r.data?.review_contract_supported ?? false, false);
    assert.match(JSON.stringify(r), /retailer reviewer approve or reject/);
    assert.equal(calls.length, 0);
  } finally {
    store.close();
  }
  const rows = actionContracts(registry).filter(r => r.gateway === 'criteo_native_action');
  assert.match(rows.find(r => r.action === 'UPDATE_KEYWORD_REVIEWS').reason, /Supply side/);
  for (const action of [
    'GENERATE_ASYNC_FILL_RATE_REPORT',
    'GENERATE_ASYNC_REVENUE_REPORT',
    'GENERATE_ASYNC_UNFILLED_PLACEMENTS_REPORT',
  ])
    assert.match(rows.find(r => r.action === action).reason, /Supply Side Reporting \(SSP\)/, action);
});

test('the remaining X, Meta, TikTok and LinkedIn candidates carry their reason', async () => {
  const rows = actionContracts(registry);
  const reason = (gateway, action) => {
    const row = rows.find(r => r.gateway === gateway && r.action === action);
    assert.equal(row?.status, 'blocked_write', action);
    return row.reason;
  };
  for (const action of [
    'x_accounts_account_id_do_not_reach_lists_post',
    'x_accounts_account_id_do_not_reach_lists_do_not_reach_list_id_delete',
  ])
    assert.match(reason('x_ads_native_action', action), /Personal data, not yet opened on X/, action);
  for (const action of ['tiktok_optimizer_rule_create', 'tiktok_optimizer_rule_update'])
    assert.match(reason('tiktok_native_action', action), /owner unblocked automated rules/, action);
  assert.match(reason('meta_native_action', 'meta_ad_account_id_recommendations_create'), /recommendation_signature/);
  assert.match(reason('meta_native_action', 'meta_ad_account_id_tracking_create'), /no update or deletion/);
  assert.match(reason('meta_native_action', 'meta_business_id_event_source_groups_create'), /whole business/);
  assert.match(reason('meta_native_action', 'meta_ad_account_id_adpreviews_create'), /generatepreviews/);
  assert.match(reason('meta_native_action', 'meta_user_id_ad_studies_create'), /meta_business_id_ad_studies_create/);
  assert.match(reason('tiktok_native_action', 'tiktok_pixel_track'), /Personal data, not yet opened/);
  assert.match(reason('linkedin_native_action', 'linkedin_rest_example_post'), /placeholder/);
  const tiktok = rows.filter(
    r => r.gateway === 'tiktok_native_action' && r.status === 'blocked_write' && /^Blocked on evidence/.test(r.reason),
  );
  // 40 since r25-m4b-smartpush (A2): tiktok_tt_video_authorize_apply and tiktok_tt_video_unbind have reviewed families, so they are no
  // longer blocked on evidence (42 before). 20 since r25-m4b-catalogs: the 20 catalog writes left this list (their 2026-09 reason, an unreadable
  // portal, was stale): nineteen have a reviewed family and the multipart set upload says why it is blocked (checked below), so the 20 that remain are
  // exactly the non-catalog rows this count held before.
  // 19 since r25-m4b-smartinsight: tiktok_smart_plus_ad_appeal has a reviewed family.
  assert.equal(tiktok.length, 19, tiktok.map(r => r.action).join(' '));
  // Every other catalog write has a reviewed family: only the multipart product set upload stays blocked, with its own reason.
  const blocked = rows.filter(
    r => r.gateway === 'tiktok_native_action' && r.action.startsWith('tiktok_catalog_') && r.status === 'blocked_write',
  );
  assert.deepEqual(
    blocked.map(r => r.action),
    ['tiktok_catalog_set_upload'],
  );
  assert.match(blocked[0].reason, /multipart\/form-data/);
  // The refusal says it too, before any request.
  const store = new Store(':memory:'),
    calls = [],
    service = new MirrorService(
      registry,
      store,
      new NativeTransport(async url => {
        calls.push(String(url));
        throw Error('No network');
      }),
    );
  try {
    const r = await service.call(
      'amcp_write',
      {
        action: 'inspect',
        gateway: 'tiktok_native_action',
        arguments: {action: 'tiktok_split_test_create', account_id: '1', payload: {advertiser_id: '1'}},
      },
      actor,
    );
    assert.match(JSON.stringify(r), /Reporting and Authentication pages without signing in/);
    assert.equal(calls.length, 0);
  } finally {
    store.close();
  }
});

test('personal-data writes not yet opened say why: Google Customer Match, and platforms waiting their turn', () => {
  const rows = actionContracts(registry);
  const reason = (gateway, action) => {
    const row = rows.find(r => r.gateway === gateway && r.action === action);
    assert.equal(row?.status, 'blocked_write', action);
    return row.reason;
  };
  for (const action of [
    'CREATE_OFFLINE_USER_DATA_JOB',
    'ADD_OFFLINE_USER_DATA_JOB_OPERATIONS',
    'RUN_OFFLINE_USER_DATA_JOB',
    'google_ads_v23_offline_user_data_job_create_offline_user_data_job',
    'google_ads_v23_offline_user_data_job_add_offline_user_data_job_operations',
    'google_ads_v23_offline_user_data_job_run_offline_user_data_job',
    'google_ads_v23_user_data_upload_user_data',
  ])
    assert.match(
      reason('google_ads_native_action', action),
      /CUSTOMER_NOT_ALLOWLISTED_FOR_THIS_FEATURE.*Data Manager API.*google_customer_match/,
      action,
    );
  for (const action of ['UPLOAD_CLICK_CONVERSIONS', 'google_ads_v23_conversion_upload_upload_click_conversions'])
    assert.match(
      reason('google_ads_native_action', action),
      /December 17, 2025 and June 15, 2026.*Data Manager API.*google_offline_conversions/,
      action,
    );
  for (const action of ['UPLOAD_CALL_CONVERSIONS', 'google_ads_v23_conversion_upload_upload_call_conversions'])
    assert.match(reason('google_ads_native_action', action), /callerId in E\.164.*only hashed/, action);
  for (const [gateway, action, platform] of [
    [
      'dv360_native_action',
      'DV360_FIRST_PARTY_AND_PARTNER_AUDIENCES_EDIT_CUSTOMER_MATCH_MEMBERS',
      'Display & Video 360',
    ],
    ['linkedin_native_action', 'linkedin_rest_dmp_segments_segment_id_users_post', 'LinkedIn'],
    ['tiktok_native_action', 'tiktok_dmp_custom_audience_file_upload', 'TikTok'],
  ])
    assert.match(reason(gateway, action), new RegExp('Personal data, not yet opened on ' + platform), action);
});

test('LinkedIn writes behind permissions AMCP does not request say so, and Meta place page sets are permanent', () => {
  const rows = actionContracts(registry);
  const reason = (gateway, action) => {
    const row = rows.find(r => r.gateway === gateway && r.action === action);
    assert.equal(row?.status, 'blocked_write', action);
    return row.reason;
  };
  for (const action of [
    'linkedin_rest_ad_page_sets_post',
    'linkedin_rest_ad_segment_sources_source_urn_li_ad_page_set_id_segment_urn_li_ad_segment_id_put',
    'linkedin_rest_ad_segment_sources_source_urn_li_ad_page_set_id_segment_urn_li_ad_segment_id_delete',
    'linkedin_rest_dmp_segments_segment_id_business_objective_based_audiences_post',
    'linkedin_rest_dmp_segments_segment_id_business_objective_based_audiences_audience_id_post',
    'linkedin_rest_dmp_segments_segment_id_business_objective_based_audiences_audience_id_delete',
    'linkedin_rest_dmp_segments_segment_id_destinations_post',
    'linkedin_rest_dmp_segments_segment_id_companies_post',
  ])
    assert.match(reason('linkedin_native_action', action), /rw_dmp_segments.*owner's decision/, action);
  assert.match(
    reason('linkedin_native_action', 'linkedin_rest_dmp_segments_segment_id_companies_post'),
    /personal-data policy/,
  );
  assert.match(reason('linkedin_native_action', 'linkedin_rest_ad_segments_segment_id_post'), /pages disagree/);
  assert.match(reason('linkedin_native_action', 'linkedin_rest_media_plans_post'), /rw_media_plans/);
  assert.match(reason('meta_native_action', 'meta_ad_account_id_ad_place_page_sets_create'), /no update or deletion/);
  assert.match(reason('linkedin_native_action', 'linkedin_rest_global_publisher_list_post'), /www\.linkedin\.com/);
  assert.match(reason('linkedin_native_action', 'linkedin_rest_ad_previews_post'), /amcp_ad_previews/);
});
