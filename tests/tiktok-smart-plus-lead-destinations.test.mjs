import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * The Upgraded Smart+ lead generation destinations beyond the Instant Form (package r25-m4b-smartlead): a website form, TikTok direct messages,
 * instant messaging apps, a phone call and several destinations, each as the guides "Create an Upgraded Smart+ Lead Generation Campaign with ..."
 * give them (read 2026-11-29). The phone number is the business's own (the owner's O4, 2026-11-29: yes), shown masked but for its last four digits
 * and never in a log, an audit row or an error detail. Every number here is synthetic.
 */
const TIKTOK = '31313131-3131-4313-8313-313131313131',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-smart-plus-lead-destinations', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 89).toString('base64');
const PHONE = '5550143987',
  LAST4 = '3987';
const campaigns = {
  85: {
    campaign_id: '85',
    objective_type: 'LEAD_GENERATION',
    budget_optimize_on: true,
    budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    budget: 300,
    operation_status: 'DISABLE',
    catalog_enabled: false,
    is_search_campaign: false,
  },
  80: {
    campaign_id: '80',
    objective_type: 'WEB_CONVERSIONS',
    sales_destination: 'WEBSITE',
    budget_optimize_on: true,
    budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
    budget: 500,
    operation_status: 'DISABLE',
    catalog_enabled: false,
    is_search_campaign: false,
  },
  90: {
    campaign_id: '90',
    objective_type: 'LEAD_GENERATION',
    budget_optimize_on: false,
    budget_mode: 'BUDGET_MODE_INFINITE',
    budget: 0,
    operation_status: 'DISABLE',
    catalog_enabled: false,
    is_search_campaign: true,
  },
};
const pixels = {
  7001: {pixel_id: '7001', pixel_code: 'C7001', pixel_name: 'Site pixel', asset_ownership: {ownership_status: true}},
};
const autoMessages = {
  9001: {auto_message_id: '9001', auto_message_type: 'WELCOME_MESSAGE', audit_status: 'PASS'},
  9002: {auto_message_id: '9002', auto_message_type: 'WELCOME_MESSAGE', audit_status: 'REJECTED'},
};
// Message event sets by Messenger page: 111 has one matched set, 222 has none matched but two to choose from.
const eventSets = {
  111: {matched_event_set: {message_event_set_id: '6001'}, message_event_set_list: [{message_event_set_id: '6001'}]},
  222: {message_event_set_list: [{message_event_set_id: '6002'}, {message_event_set_id: '6003'}]},
};
const groupRows = {
  400: {
    adgroup_id: '400',
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'EXTERNAL_WEBSITE',
    optimization_goal: 'CONVERT',
  },
  401: {adgroup_id: '401', promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE', optimization_goal: 'CLICK'},
  402: {
    adgroup_id: '402',
    promotion_type: 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE',
    optimization_goal: 'CLICK',
    messaging_app_type: 'MESSENGER',
  },
  403: {
    adgroup_id: '403',
    promotion_type: 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE',
    optimization_goal: 'CLICK',
    messaging_app_type: 'IM_URL',
  },
  404: {adgroup_id: '404', promotion_type: 'LEAD_GEN_CLICK_TO_CALL', optimization_goal: 'CLICK'},
  405: {
    adgroup_id: '405',
    promotion_type: 'LEAD_GENERATION_MULTI_DESTINATION',
    optimization_goal: 'LEADS',
    optimization_locations: [
      {promotion_type: 'LEAD_GENERATION', promotion_target_type: 'INSTANT_PAGE', optimization_event: 'FORM'},
      {promotion_type: 'LEAD_GENERATION', promotion_target_type: 'EXTERNAL_WEBSITE', optimization_event: 'FORM'},
    ],
  },
  406: {adgroup_id: '406', promotion_type: 'WEBSITE', optimization_goal: 'CONVERT'},
  407: {
    adgroup_id: '407',
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'INSTANT_PAGE',
    optimization_goal: 'LEAD_GENERATION',
  },
  408: {
    adgroup_id: '408',
    promotion_type: 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE',
    optimization_goal: 'CONVERSATION',
    messaging_app_type: 'MESSENGER',
  },
};
function fixture() {
  const store = new Store(':memory:', key);
  store.putConnection(
    owner,
    {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const groups = new Map(
      Object.entries(groupRows).map(([id, row]) => [
        id,
        {...row, placement_type: 'PLACEMENT_TYPE_AUTOMATIC', operation_status: 'DISABLE'},
      ]),
    ),
    ads = {},
    requests = [],
    adgroupWrites = [],
    adWrites = [];
  const behaviour = {mode: ''};
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET',
      q = k => u.searchParams.get(k);
    requests.push(
      method + ' ' + path + (path.includes('message_event_set') ? ' ' + q('messaging_app_account_id') : ''),
    );
    const page = list => ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    if (path === '/v1.3/advertiser/info/')
      return ok({
        list: [{advertiser_id: account, name: 'Synthetic advertiser', currency: 'SAR', status: 'STATUS_ENABLE'}],
      });
    if (path === '/v1.3/smart_plus/campaign/get/')
      return page(
        JSON.parse(q('filtering'))
          .campaign_ids.filter(id => campaigns[id])
          .map(id => structuredClone(campaigns[id])),
      );
    if (path === '/v1.3/pixel/list/') {
      const p = pixels[q('pixel_id')];
      return ok({
        pixels: p ? [structuredClone(p)] : [],
        page_info: {page: 1, page_size: 10, total_number: p ? 1 : 0, total_page: 1},
      });
    }
    if (path === '/v1.3/ctm/message_event_set/get/')
      return ok(structuredClone(eventSets[q('messaging_app_account_id')] ?? {message_event_set_list: []}));
    if (path === '/v1.3/creative/auto_message/get/') {
      const m = autoMessages[q('auto_message_id')];
      return ok({list: m ? [structuredClone(m)] : []});
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/adgroup/create/') {
      const b = JSON.parse(init.body);
      adgroupWrites.push(b);
      if (behaviour.mode === 'denied')
        return Response.json({code: 40118, message: 'The advertiser is not on the allowlist', request_id: 'r' + ++n});
      const {advertiser_id, request_id, ...stored} = b;
      const read = {
        ...stored,
        adgroup_id: '9200000000000001',
        targeting_spec: {brand_safety_type: 'EXPANDED_INVENTORY', gender: 'GENDER_UNLIMITED', ...b.targeting_spec},
        placements: b.placements ? [...b.placements].reverse() : undefined,
        budget_mode: b.budget_mode ?? 'BUDGET_MODE_INFINITE',
        budget: b.budget ?? 0,
        ...(b.phone_info ? {phone_info: {}} : {}),
      };
      groups.set(read.adgroup_id, read);
      return ok(structuredClone(read));
    }
    if (path === '/v1.3/smart_plus/adgroup/get/') {
      const ids = JSON.parse(q('filtering')).adgroup_ids;
      return page(ids.filter(i => groups.has(i)).map(i => structuredClone(groups.get(i))));
    }
    if (path === '/v1.3/smart_plus/ad/get/') {
      const f = JSON.parse(q('filtering'));
      return page(
        Object.values(ads)
          .filter(a =>
            f.smart_plus_ad_ids
              ? f.smart_plus_ad_ids.includes(a.smart_plus_ad_id)
              : f.adgroup_ids.includes(a.adgroup_id),
          )
          .map(a => structuredClone(a)),
      );
    }
    if (path === '/v1.3/identity/info/')
      return ok({
        identity_info: {
          identity_id: q('identity_id'),
          identity_type: q('identity_type'),
          available_status: 'AVAILABLE',
          can_pull_video: true,
          is_gpppa: false,
        },
      });
    if (path === '/v1.3/identity/video/info/')
      return ok({
        video_details: JSON.parse(q('item_ids')).map(id => ({
          item_id: id,
          item_type: 'VIDEO',
          status: 'ITEM_STATUS_HESITATE_RECOMMEND',
        })),
      });
    if (path === '/v1.3/creative/portfolio/get/')
      return ok({portfolio_content: [{asset_ids: ['201781'], asset_content: 'learn_more'}]});
    if (path === '/v1.3/page/get/') {
      const list =
        q('status') === 'PUBLISHED' && q('business_type') === 'LEAD_GEN'
          ? [{page_id: '7700149', status: 'PUBLISHED'}]
          : [];
      return ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/ad/create/') {
      const b = JSON.parse(init.body);
      adWrites.push(b);
      if (behaviour.mode === 'echo-number')
        return Response.json({
          code: 40002,
          message: 'The phone number ' + b.ad_configuration.phone_info.phone_number + ' is not valid',
          request_id: 'r' + ++n,
        });
      if (behaviour.mode === 'denied-ad')
        return Response.json({code: 40118, message: 'The advertiser is not on the allowlist', request_id: 'r' + ++n});
      const id = String(6000 + adWrites.length);
      const {advertiser_id, ...rest} = b;
      ads[id] = {...rest, smart_plus_ad_id: id};
      return ok(structuredClone(ads[id]));
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  const prepare = (action, payload) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: TIKTOK,
      arguments: {action, account_id: account, payload},
    });
  const execute = id => call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true});
  const verify = id => call('amcp_campaign', {action: 'verify', review_id: id});
  return {
    store,
    requests,
    adgroupWrites,
    adWrites,
    ads,
    behaviour,
    prepareGroup: p => prepare('tiktok_smart_plus_adgroup_create', p),
    prepareAd: p => prepare('tiktok_smart_plus_ad_create', p),
    execute,
    verify,
    audit: () => JSON.stringify(store.audit(actor.tenantId, 500)),
  };
}
const fieldOf = r => r.error?.details?.field;

// ---------------------------------------------------------------------------------------------------------------------------
// Ad groups
// ---------------------------------------------------------------------------------------------------------------------------
const group = (extra = {}) => ({
  request_id: '820200300401',
  campaign_id: '85',
  operation_status: 'DISABLE',
  adgroup_name: 'Smart+ lead destination',
  bid_type: 'BID_TYPE_NO_BID',
  targeting_optimization_mode: 'AUTOMATIC',
  targeting_spec: {location_ids: ['1562822'], spc_audience_age: 'OVER_EIGHTEEN'},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-10-01 00:00:00',
  placement_type: 'PLACEMENT_TYPE_NORMAL',
  placements: ['PLACEMENT_TIKTOK'],
  ...extra,
});
const website = (extra = {}) =>
  group({
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'EXTERNAL_WEBSITE',
    optimization_goal: 'CONVERT',
    pixel_id: '7001',
    optimization_event: 'FORM',
    billing_event: 'OCPM',
    ...extra,
  });
const dm = (extra = {}) =>
  group({
    promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
    optimization_goal: 'CLICK',
    billing_event: 'CPC',
    ...extra,
  });
const im = (extra = {}) =>
  group({
    promotion_type: 'LEAD_GEN_CLICK_TO_SOCIAL_MEDIA_APP_MESSAGE',
    optimization_goal: 'CLICK',
    billing_event: 'CPC',
    messaging_app_type: 'MESSENGER',
    messaging_app_account_id: '111',
    ...extra,
  });
const phone = (extra = {}) =>
  group({promotion_type: 'LEAD_GEN_CLICK_TO_CALL', optimization_goal: 'CLICK', billing_event: 'CPC', ...extra});
const multi = (extra = {}) =>
  group({
    promotion_type: 'LEAD_GENERATION_MULTI_DESTINATION',
    optimization_goal: 'LEADS',
    optimization_event: 'FORM',
    optimization_locations: [
      {promotion_type: 'LEAD_GENERATION', promotion_target_type: 'EXTERNAL_WEBSITE', optimization_event: 'FORM'},
      {promotion_type: 'LEAD_GENERATION', promotion_target_type: 'INSTANT_PAGE', optimization_event: 'FORM'},
    ],
    pixel_id: '7001',
    billing_event: 'OCPM',
    ...extra,
  });
const whatsapp = {phone_region_code: 'US', phone_region_calling_code: '+1', phone_number: PHONE};

test('each destination builds a paused ad group once and verifies: website form, direct messages, instant messaging, phone call and several destinations', async () => {
  const f = fixture();
  try {
    const cases = {
      website: [website(), /website form lead generation ad group/, ['/v1.3/pixel/list/']],
      'direct messages, click': [dm(), /TikTok direct message lead generation ad group/, []],
      'direct messages, conversation': [
        dm({optimization_goal: 'CONVERSATION', billing_event: 'OCPM'}),
        /TikTok direct message/,
        [],
      ],
      'messaging app, click': [im(), /instant messaging app lead generation/, []],
      'phone call': [phone(), /phone call lead generation/, []],
      several: [multi(), /multiple destination lead generation/, ['/v1.3/pixel/list/']],
    };
    for (const [label, [payload, effect, extraReads]] of Object.entries(cases)) {
      f.adgroupWrites.length = 0;
      const p = await f.prepareGroup(structuredClone(payload));
      assert.equal(p.success, true, label + ': ' + JSON.stringify(p.error ?? p).slice(0, 500));
      assert.match(p.data.creative_impact.effect, effect, label);
      for (const read of extraReads)
        assert.ok(
          p.data.state_reads.some(r => r.path === read),
          label + ' reads ' + read,
        );
      if (!extraReads.length)
        assert.ok(!p.data.state_reads.some(r => r.path === '/v1.3/pixel/list/'), label + ': no pixel read');
      // Q14 (owner, 2026-11-15): a paused create needs no spend acknowledgement.
      assert.equal(p.data.execute_requirements.spend_change_confirmed, false, label);
      assert.equal((await f.execute(p.data.review_id)).success, true, label);
      assert.equal(f.adgroupWrites.length, 1, label);
      const v = await f.verify(p.data.review_id);
      assert.equal(v.data.status, 'verified', label + ': ' + JSON.stringify(v).slice(0, 600));
      assert.equal((await f.execute(p.data.review_id)).data.replayed, true, label);
      assert.equal(f.adgroupWrites.length, 1, label + ' sent once');
    }
  } finally {
    f.store.close();
  }
});

test('a destination refuses the wrong goal, another destination’s fields and a pixel where it has none, before any request', async () => {
  const f = fixture();
  try {
    const cases = {
      'website with the Instant Form goal': [website({optimization_goal: 'LEAD_GENERATION'}), 'optimization_goal'],
      'website with a click goal': [website({optimization_goal: 'CLICK', billing_event: 'CPC'}), 'optimization_goal'],
      'website without a pixel': [website({pixel_id: undefined}), 'pixel_id'],
      'website with another event': [website({optimization_event: 'NOT_AN_EVENT'}), 'optimization_event'],
      'website engagement with an attribution window': [
        website({
          optimization_goal: 'WEBSITE_ENGAGEMENT',
          click_attribution_window: 'SEVEN_DAYS',
          view_attribution_window: 'ONE_DAY',
        }),
        'click_attribution_window',
      ],
      'website with a phone number': [website({phone_info: whatsapp}), 'phone_info'],
      'website with direct message account selection': [
        website({identity_type: 'TT_USER', identity_id: 'tt-1'}),
        'identity_type',
      ],
      'direct messages with a pixel': [dm({pixel_id: '7001'}), 'pixel_id'],
      'direct messages with a lead goal': [dm({optimization_goal: 'LEAD_GENERATION'}), 'optimization_goal'],
      'direct messages with a target type': [dm({promotion_target_type: 'INSTANT_PAGE'}), 'promotion_target_type'],
      'direct messages with a messaging app': [
        dm({messaging_app_type: 'MESSENGER', messaging_app_account_id: '111'}),
        'messaging_app_type',
      ],
      'direct messages billed OCPM on a click goal': [dm({billing_event: 'OCPM'}), 'billing_event'],
      'direct messages with a conversion bid on a click goal': [
        dm({bid_type: 'BID_TYPE_CUSTOM', conversion_bid_price: 5}),
        'conversion_bid_price',
      ],
      'direct messages with a TikTok account that names no identity id': [
        dm({identity_type: 'TT_USER'}),
        'identity_type',
      ],
      'messaging app with a pixel': [im({pixel_id: '7001'}), 'pixel_id'],
      'messaging app with a conversion goal and LINE': [
        im({optimization_goal: 'CONVERSATION', billing_event: 'OCPM', messaging_app_type: 'LINE'}),
        'messaging_app_type',
      ],
      'messaging app with a Zalo phone and a conversion goal': [
        im({
          optimization_goal: 'CONVERSATION',
          billing_event: 'OCPM',
          messaging_app_type: 'ZALO',
          zalo_id_type: 'ZALO_PHONE_ACCOUNT',
          messaging_app_account_id: undefined,
          phone_info: whatsapp,
        }),
        'zalo_id_type',
      ],
      'WhatsApp with an account id too': [
        im({messaging_app_type: 'WHATSAPP', phone_info: whatsapp}),
        'messaging_app_account_id',
      ],
      'WhatsApp without its number': [
        im({messaging_app_type: 'WHATSAPP', messaging_app_account_id: undefined}),
        'phone_info',
      ],
      'Messenger with a number': [im({phone_info: whatsapp}), 'phone_info'],
      'Messenger with a page that is no number string': [
        im({messaging_app_account_id: 'page one'}),
        'messaging_app_account_id',
      ],
      'an IM URL with an account': [im({messaging_app_type: 'IM_URL'}), 'messaging_app_account_id'],
      'a message event set on a click goal': [im({message_event_set_id: '6001'}), 'message_event_set_id'],
      'phone call with a conversion goal': [
        phone({optimization_goal: 'CONVERSATION', billing_event: 'OCPM'}),
        'optimization_goal',
      ],
      'phone call with a number on the ad group': [phone({phone_info: whatsapp}), 'phone_info'],
      'phone call with a pixel': [phone({pixel_id: '7001'}), 'pixel_id'],
      'several destinations with one location': [
        multi({optimization_locations: [multi().optimization_locations[0]]}),
        'optimization_locations',
      ],
      'several destinations with the direct message location': [
        multi({
          optimization_locations: [
            multi().optimization_locations[0],
            {promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE', optimization_event: 'FORM'},
          ],
        }),
        'optimization_locations/1/promotion_type',
      ],
      'several destinations with the click goal': [multi({optimization_goal: 'CLICK'}), 'optimization_goal'],
      'several destinations without a pixel': [multi({pixel_id: undefined}), 'pixel_id'],
      'locations on a phone ad group': [
        phone({optimization_locations: multi().optimization_locations}),
        'optimization_locations',
      ],
    };
    for (const [label, [payload, field]] of Object.entries(cases)) {
      const r = await f.prepareGroup(JSON.parse(JSON.stringify(payload)));
      assert.equal(r.success, false, label + ' was prepared');
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', {writes: () => f.adgroupWrites.length});
      assert.equal(fieldOf(r), field, label + ': ' + r.error.message);
    }
    assert.equal(f.requests.length, 0, 'every one was refused before any request');
  } finally {
    f.store.close();
  }
});

test('a phone number is masked but for its last four digits in the review, and is in no log, audit row, result or error detail', async () => {
  const f = fixture();
  try {
    const p = await f.prepareGroup(
      im({messaging_app_type: 'WHATSAPP', messaging_app_account_id: undefined, phone_info: whatsapp}),
    );
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 400));
    assert.deepEqual(p.data.creative_impact.adgroup.lead_destination.phone, {region: 'US', number: '••••' + LAST4});
    const x = await f.execute(p.data.review_id);
    const v = await f.verify(p.data.review_id);
    for (const [name, text] of Object.entries({
      prepare: JSON.stringify(p),
      execute: JSON.stringify(x),
      verify: JSON.stringify(v),
      audit: f.audit(),
    })) {
      const at = text.indexOf(PHONE);
      assert.equal(at, -1, name + ' holds the number: ' + text.slice(Math.max(0, at - 200), at + 60));
    }
    assert.equal(f.adgroupWrites[0].phone_info.phone_number, PHONE, 'TikTok receives the number');
    // A refusal that names the field names the field only.
    const bad = await f.prepareGroup(
      im({
        messaging_app_type: 'WHATSAPP',
        messaging_app_account_id: undefined,
        phone_info: {...whatsapp, phone_number: PHONE + '-x'},
      }),
    );
    assertRefused(bad, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
    assert.ok(!JSON.stringify(bad).includes(PHONE), 'a refusal does not repeat the number');
  } finally {
    f.store.close();
  }
});

test('a conversion messaging ad group takes a message event set and reads none: that read needs an administrator’s binding, so TikTok decides it', async () => {
  const f = fixture();
  try {
    const conv = (extra = {}) => im({optimization_goal: 'CONVERSATION', billing_event: 'OCPM', ...extra});
    const named = await f.prepareGroup(conv({message_event_set_id: '6003'}));
    assert.equal(named.success, true, JSON.stringify(named.error ?? named).slice(0, 400));
    assert.ok(!f.requests.some(r => r.includes('message_event_set')), 'no message event set read');
    const bad = await f.prepareGroup(conv({message_event_set_id: 'six'}));
    assertRefused(bad, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
    assert.equal(fieldOf(bad), 'message_event_set_id');
  } finally {
    f.store.close();
  }
});

test('a lead ad group needs a lead generation campaign; a Search campaign needs keywords and the multiple destination form has no Search page', async () => {
  const f = fixture();
  try {
    for (const payload of [dm({campaign_id: '80'}), phone({campaign_id: '80'}), website({campaign_id: '80'})]) {
      const r = await f.prepareGroup(payload);
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', {writes: () => f.adgroupWrites.length});
      assert.match(r.error.message, /not a lead generation campaign/);
    }
    // Under a Search campaign: the ad group needs its keywords, manual targeting and the TikTok placement (search2, S2-2); a website form optimizes CONVERT only.
    const searchBase = {
      campaign_id: '90',
      budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
      budget: 50,
      targeting_optimization_mode: 'MANUAL',
      targeting_spec: {location_ids: ['1562822']},
    };
    const noKeywords = await f.prepareGroup(dm(searchBase));
    assertRefused(noKeywords, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
    assert.equal(fieldOf(noKeywords), 'search_keywords');
    const withKeywords = await f.prepareGroup(
      dm({...searchBase, search_keywords: [{keyword: 'repair', match_type: 'PHRASE_WORD'}]}),
    );
    assert.equal(withKeywords.success, true, JSON.stringify(withKeywords.error ?? withKeywords).slice(0, 400));
    assert.match(withKeywords.data.creative_impact.effect, /direct message lead generation Search ad group/);
    const engagement = await f.prepareGroup(
      website({
        ...searchBase,
        optimization_goal: 'WEBSITE_ENGAGEMENT',
        pixel_id: '7001',
        search_keywords: [{keyword: 'repair', match_type: 'PHRASE_WORD'}],
      }),
    );
    assertRefused(engagement, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
    assert.equal(fieldOf(engagement), 'optimization_goal');
    const several = await f.prepareGroup(
      multi({...searchBase, search_keywords: [{keyword: 'repair', match_type: 'PHRASE_WORD'}]}),
    );
    assertRefused(several, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP');
    assert.equal(fieldOf(several), 'promotion_type');
  } finally {
    f.store.close();
  }
});

test('an advertiser without the allowlist gets TikTok’s 40118 on several destinations and on a chosen direct message account: rejected, nothing created, and the answer says what to ask', async () => {
  const f = fixture();
  try {
    f.behaviour.mode = 'denied';
    for (const [payload, feature] of [
      [multi(), /Ask TikTok to allowlist this advertiser for multiple location selection in lead generation/],
      [
        dm({identity_type: 'TT_USER', identity_id: 'tt-1'}),
        /Ask TikTok to allowlist this advertiser for selecting a TikTok account/,
      ],
    ]) {
      const p = await f.prepareGroup(payload);
      assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 400));
      assert.match(p.data.creative_impact.allowlist, /allowlist-only at TikTok/);
      const x = await f.execute(p.data.review_id);
      assertRefused(x, 'PROVIDER_ACCESS_DENIED');
      assert.equal(x.error.details.provider_code, 40118);
      assert.match(x.error.details.allowlist, feature);
      const again = await f.execute(p.data.review_id);
      assert.equal(again.error?.code, 'WRITE_REJECTED');
    }
    assert.equal(f.adgroupWrites.length, 2, 'each was sent once');
  } finally {
    f.store.close();
  }
});

// ---------------------------------------------------------------------------------------------------------------------------
// Ads
// ---------------------------------------------------------------------------------------------------------------------------
const post = (item = '9001') => ({
  creative_info: {ad_format: 'SINGLE_VIDEO', tiktok_item_id: item, identity_type: 'TT_USER', identity_id: 'tt-1'},
});
const config = (extra = {}) => ({
  creative_auto_add_toggle: false,
  creative_auto_enhancement_strategy_list: [],
  ...extra,
});
const ad = (adgroup, extra = {}, cfg = {}) => ({
  advertiser_id: account,
  adgroup_id: adgroup,
  ad_name: 'Lead destination ad',
  operation_status: 'DISABLE',
  creative_list: [post()],
  ad_configuration: config({call_to_action_id: '700', ...cfg}),
  ...extra,
});
const url = [{landing_page_url: 'https://example.test/form'}];
const adCases = {
  'website form': ad('400', {landing_page_url_list: url}),
  'direct message': ad(
    '401',
    {auto_message_list: [{auto_message_id: '9001'}], call_to_action_list: [{call_to_action: 'SEND_MESSAGE'}]},
    {call_to_action_id: undefined},
  ),
  'messaging app (Messenger)': ad('402'),
  'messaging app (IM URL)': ad('403', {landing_page_url_list: url}),
  'phone call': ad(
    '404',
    {call_to_action_list: [{call_to_action: 'CALL_NOW'}]},
    {call_to_action_id: undefined, phone_info: whatsapp},
  ),
  'several destinations': ad('405', {
    multi_dest_list: [
      {dest_type: 'EXTERNAL_WEBSITE', landing_page_url: 'https://example.test/form'},
      {dest_type: 'INSTANT_PAGE', page_id: '7700149'},
    ],
  }),
};

test('each destination’s ad is created paused once and verifies, with its own destination keys and no landing page where the ad group supplies it', async () => {
  const f = fixture();
  try {
    for (const [label, payload] of Object.entries(adCases)) {
      f.adWrites.length = 0;
      const p = await f.prepareAd(JSON.parse(JSON.stringify(payload)));
      assert.equal(p.success, true, label + ': ' + JSON.stringify(p.error ?? p).slice(0, 600));
      assert.ok(p.data.creative_impact.destination, label);
      assert.equal((await f.execute(p.data.review_id)).success, true, label);
      assert.equal(f.adWrites.length, 1, label);
      const v = await f.verify(p.data.review_id);
      assert.equal(v.data.status, 'verified', label + ': ' + JSON.stringify(v).slice(0, 700));
      assert.equal((await f.execute(p.data.review_id)).data.replayed, true, label);
      assert.equal(f.adWrites.length, 1, label + ' sent once');
    }
    // A direct message ad reads its welcome message; a messaging app ad reads none, and a phone ad none.
    assert.ok(f.requests.some(r => r === 'GET /v1.3/creative/auto_message/get/'));
  } finally {
    f.store.close();
  }
});

test('an ad refuses another destination’s keys, a welcome message the advertiser lacks or was rejected, and a destination that does not match its ad group', async () => {
  const f = fixture();
  try {
    const dmCfg = {call_to_action_id: undefined},
      msg = {auto_message_list: [{auto_message_id: '9001'}], call_to_action_list: [{call_to_action: 'SEND_MESSAGE'}]};
    const cases = {
      'direct message ad on a website group': [
        ad('400', {...msg, landing_page_url_list: url}, dmCfg),
        'auto_message_list',
      ],
      'website form ad without its landing page': [ad('400'), 'landing_page_url_list'],
      'website form ad with an Instant Form': [ad('400', {page_list: [{page_id: '7700149'}]}), 'page_list'],
      'direct message ad without its welcome message': [
        ad('401', {call_to_action_list: [{call_to_action: 'SEND_MESSAGE'}]}, dmCfg),
        'auto_message_list',
      ],
      'direct message ad with a landing page': [
        ad('401', {...msg, landing_page_url_list: url}, dmCfg),
        'landing_page_url_list',
      ],
      'direct message ad with the wrong call to action': [
        ad('401', {...msg, call_to_action_list: [{call_to_action: 'CALL_NOW'}]}, dmCfg),
        'call_to_action_list',
      ],
      'direct message ad with a dynamic CTA too': [
        ad('401', msg, {call_to_action_id: '700'}),
        'ad_configuration.call_to_action_id',
      ],
      'direct message ad with a rejected welcome message': [
        ad('401', {...msg, auto_message_list: [{auto_message_id: '9002'}]}, dmCfg),
        'auto_message_list',
      ],
      'messaging app ad with a landing page on a Messenger group': [
        ad('402', {landing_page_url_list: url}),
        'landing_page_url_list',
      ],
      'IM URL ad without its URL': [ad('403'), 'landing_page_url_list'],
      'messaging app ad with a phone number': [ad('402', {}, {phone_info: whatsapp}), 'ad_configuration.phone_info'],
      'phone ad without its number': [
        ad('404', {call_to_action_list: [{call_to_action: 'CALL_NOW'}]}, dmCfg),
        'ad_configuration.phone_info',
      ],
      'phone ad with a landing page': [
        ad(
          '404',
          {landing_page_url_list: url, call_to_action_list: [{call_to_action: 'CALL_NOW'}]},
          {...dmCfg, phone_info: whatsapp},
        ),
        'landing_page_url_list',
      ],
      'phone ad with a malformed number': [
        ad(
          '404',
          {call_to_action_list: [{call_to_action: 'CALL_NOW'}]},
          {...dmCfg, phone_info: {...whatsapp, phone_number: '12 34'}},
        ),
        'ad_configuration.phone_info/phone_number',
      ],
      'several destinations with one': [
        ad('405', {multi_dest_list: [{dest_type: 'EXTERNAL_WEBSITE', landing_page_url: 'https://example.test/form'}]}),
        'multi_dest_list',
      ],
      'several destinations with the direct message type': [
        ad('405', {
          multi_dest_list: [
            {dest_type: 'EXTERNAL_WEBSITE', landing_page_url: 'https://example.test/form'},
            {dest_type: 'TT_DIRECT_MESSAGAE', auto_message_id: '9001'},
          ],
        }),
        'multi_dest_list/1/dest_type',
      ],
      'several destinations next to a landing page': [
        ad('405', {landing_page_url_list: url, multi_dest_list: adCases['several destinations'].multi_dest_list}),
        'landing_page_url_list',
      ],
      'several destinations on a website form group': [
        ad('400', {multi_dest_list: adCases['several destinations'].multi_dest_list}),
        'multi_dest_list',
      ],
      'a message event set on an Instant Form ad group': [
        ad('407', {page_list: [{page_id: '7700149'}]}, {tracking_info: {tracking_message_event_set_id: '6001'}}),
        'ad_configuration.tracking_info.tracking_message_event_set_id',
      ],
      'a message event set on a conversion messaging group': [
        ad('408', {}, {tracking_info: {tracking_message_event_set_id: '6001'}}),
        'ad_configuration.tracking_info.tracking_message_event_set_id',
      ],
      'a website ad with a welcome message': [
        ad('406', {landing_page_url_list: url, auto_message_list: [{auto_message_id: '9001'}]}),
        'auto_message_list',
      ],
      'a website ad with a fixed call to action': [
        ad('406', {landing_page_url_list: url, call_to_action_list: [{call_to_action: 'CALL_NOW'}]}, dmCfg),
        'call_to_action_list',
      ],
      'a website ad with a phone number': [
        ad('406', {landing_page_url_list: url}, {phone_info: whatsapp}),
        'ad_configuration.phone_info',
      ],
      'a website ad without a landing page': [ad('406'), 'landing_page_url_list'],
    };
    for (const [label, [payload, field]] of Object.entries(cases)) {
      const r = await f.prepareAd(JSON.parse(JSON.stringify(payload)));
      assert.equal(r.success, false, label + ' was prepared');
      assertRefused(r, 'INVALID_TIKTOK_SMART_PLUS_AD', {writes: () => f.adWrites.length});
      assert.equal(fieldOf(r), field, label + ': ' + r.error.message);
      assert.ok(!JSON.stringify(r).includes(PHONE), label + ': a refusal never repeats the number');
    }
    // A welcome message TikTok does not return is a mismatch of the state, not a shape fault.
    const missing = await f.prepareAd(ad('401', {...msg, auto_message_list: [{auto_message_id: '9999'}]}, dmCfg));
    assertRefused(missing, 'STATE_TARGET_MISMATCH', {writes: () => f.adWrites.length});
    // A message event set is the click Messenger ad's own measurement.
    const tracked = await f.prepareAd(ad('402', {}, {tracking_info: {tracking_message_event_set_id: '6001'}}));
    assert.equal(tracked.success, true, JSON.stringify(tracked.error ?? tracked).slice(0, 500));
    // Several destinations that match the ad group's locations in either order are accepted.
    const reversed = await f.prepareAd(
      ad('405', {multi_dest_list: [...adCases['several destinations'].multi_dest_list].reverse()}),
    );
    assert.equal(reversed.success, true, JSON.stringify(reversed.error ?? reversed).slice(0, 500));
  } finally {
    f.store.close();
  }
});

test('a phone ad’s number is masked but for its last four digits in the review and is in no result, audit row or error detail; TikTok receives it', async () => {
  const f = fixture();
  try {
    const p = await f.prepareAd(JSON.parse(JSON.stringify(adCases['phone call'])));
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 500));
    assert.deepEqual(p.data.creative_impact.destination, {phone_call: {region: 'US', number: '••••' + LAST4}});
    const x = await f.execute(p.data.review_id);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 500));
    for (const [name, text] of Object.entries({
      prepare: JSON.stringify(p),
      execute: JSON.stringify(x),
      verify: JSON.stringify(v),
      audit: f.audit(),
    })) {
      const at = text.indexOf(PHONE);
      assert.equal(at, -1, name + ' holds the number: ' + text.slice(Math.max(0, at - 250), at + 60));
    }
    assert.equal(f.adWrites[0].ad_configuration.phone_info.phone_number, PHONE);
    // A read-back that differs in its last digits is a mismatch that does not repeat the number.
    const q = await f.prepareAd({...JSON.parse(JSON.stringify(adCases['phone call'])), ad_name: 'Second phone ad'});
    const sent = await f.execute(q.data.review_id);
    assert.equal(sent.success, true);
    const id = Object.keys(f.ads).at(-1);
    f.ads[id].ad_configuration.phone_info.phone_number = '5550149999';
    const bad = await f.verify(q.data.review_id);
    assert.notEqual(bad.data?.status, 'verified');
    assert.ok(!(JSON.stringify(bad) + f.audit()).includes(PHONE), 'a mismatch never repeats the number');
    assert.ok(!(JSON.stringify(bad) + f.audit()).includes('5550149999'));
  } finally {
    f.store.close();
  }
});

test('an advertiser without the allowlist gets TikTok’s 40118 for an ad of several destinations: rejected and nothing created', async () => {
  const f = fixture();
  try {
    const p = await f.prepareAd(JSON.parse(JSON.stringify(adCases['several destinations'])));
    assert.equal(p.success, true, JSON.stringify(p.error ?? p).slice(0, 500));
    f.behaviour.mode = 'denied-ad';
    const x = await f.execute(p.data.review_id);
    assertRefused(x, 'PROVIDER_ACCESS_DENIED');
    assert.equal(x.error.details.provider_code, 40118);
    assert.match(x.error.details.allowlist, /Ask TikTok to allowlist this advertiser for multiple location selection/);
    assert.equal(Object.keys(f.ads).length, 0, 'nothing was created');
    assert.equal((await f.execute(p.data.review_id)).error?.code, 'WRITE_REJECTED');
    assert.equal(f.adWrites.length, 1);
  } finally {
    f.store.close();
  }
});
test('a refusal from TikTok that quotes the phone number is returned and audited with the number hidden', async () => {
  const f = fixture();
  try {
    f.behaviour.mode = 'echo-number';
    const p = await f.prepareAd(JSON.parse(JSON.stringify(adCases['phone call'])));
    const x = await f.execute(p.data.review_id);
    assertRefused(x, 'PLATFORM_ERROR');
    assert.ok(!(JSON.stringify(x) + f.audit()).includes(PHONE), 'the error and the audit never repeat the number');
  } finally {
    f.store.close();
  }
});
