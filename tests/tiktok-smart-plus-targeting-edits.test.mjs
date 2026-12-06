import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {
  assertTiktokSmartPlusAdgroupUpdate,
  tiktokSmartPlusAdgroupUpdateFamily,
  tiktokSmartPlusAdgroupUpdateImpact,
  tiktokSmartPlusAdgroupUpdatePath,
  tiktokSmartPlusAdgroupUpdatePrerequisites,
  tiktokSmartPlusAdgroupUpdateVerification,
} from '../dist/src/tiktok-smart-plus-adgroup-updates.js';

/**
 * r25-m4b-smartsettings, E5 and E9. "Update an Upgraded Smart+ Ad Group" (content_slug update-an-upgraded-smart-ad-group, v1.3, read 2026-12-06) still does
 * not say whether a targeting_spec replaces or merges, so a targeting edit is a full restatement; it widens or narrows who is reached, so it is a spend edit.
 * Synthetic IDs only.
 */
const TIKTOK = '31313131-3131-4313-8313-313131313131',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-smart-plus-targeting-edits', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 91).toString('base64');
const group = (extra = {}) => ({
  adgroup_id: '300',
  campaign_id: '80',
  adgroup_name: 'Group 300',
  operation_status: 'DISABLE',
  promotion_type: 'WEBSITE',
  placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
  targeting_optimization_mode: 'AUTOMATIC',
  suggestion_audience_enabled: false,
  targeting_spec: {location_ids: ['6252001'], languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN'},
  ...extra,
});
const campaignRow = (extra = {}) => ({
  campaign_id: '80',
  objective_type: 'WEB_CONVERSIONS',
  sales_destination: 'WEBSITE',
  smart_plus_adgroup_mode: 'MULTIPLE',
  ...extra,
});
const audience = (id, extra = {}) => ({
  audience_details: {audience_id: id, is_creator: true, is_valid: true, ...extra},
});

// ---------- the family, through the service: spend gate, one write, read-back ----------
function fixture() {
  const store = new Store(':memory:', key),
    connection = {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  const groups = {300: group()},
    writes = [];
  let n = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const u = new URL(String(raw)),
      path = u.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    if (method === 'GET' && path === '/v1.3/smart_plus/adgroup/get/') {
      const f = JSON.parse(u.searchParams.get('filtering')),
        rows = Object.values(groups).filter(g => f.adgroup_ids?.includes(g.adgroup_id));
      return ok({
        list: structuredClone(rows),
        page_info: {page: 1, page_size: 100, total_number: rows.length, total_page: 1},
      });
    }
    if (method === 'GET' && path === '/v1.3/smart_plus/campaign/get/')
      return ok({list: [campaignRow()], page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1}});
    if (method === 'GET' && path === '/v1.3/dmp/custom_audience/get/') {
      const ids = JSON.parse(u.searchParams.get('custom_audience_ids'));
      return ok({list: ids.map(id => audience(id))});
    }
    if (method === 'POST' && path === '/v1.3/smart_plus/adgroup/update/') {
      const b = JSON.parse(init.body);
      writes.push(b);
      const {advertiser_id, adgroup_id, ...changes} = b;
      // The restated targeting replaces the stored one here; TikTok's page does not say, which is why AMCP only ever sends the whole.
      Object.assign(groups[adgroup_id], changes);
      return ok(structuredClone(groups[adgroup_id]));
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  return {
    store,
    groups,
    writes,
    prepare: payload =>
      call('amcp_write', {
        action: 'prepare',
        gateway,
        connection_id: TIKTOK,
        arguments: {action: 'tiktok_smart_plus_adgroup_update', account_id: account, payload},
      }),
    execute: (id, extra = {}) =>
      call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra}),
    verify: id => call('amcp_campaign', {action: 'verify', review_id: id}),
  };
}

test('a full targeting edit needs spend_change_confirmed, shows each field before and after, executes once and verifies', async () => {
  const f = fixture();
  try {
    const p = await f.prepare({
      adgroup_id: '300',
      targeting_optimization_mode: 'AUTOMATIC',
      targeting_spec: {location_ids: ['102358', '6252001'], languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN'},
    });
    assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 500));
    const t = p.data.creative_impact.changes.targeting;
    // A targeting-only edit says whom the ad group reaches, not when or at what price it spends (gate 47's live check).
    assert.equal(
      p.data.creative_impact.effect,
      'Changes whom the ad group reaches; each targeting setting is listed before and after.',
    );
    assert.deepEqual(t.fields.location_ids, {before: ['6252001'], after: ['102358', '6252001']});
    assert.deepEqual(t.unchanged, ['languages', 'spc_audience_age']);
    assert.equal(p.data.execute_requirements.spend_change_confirmed, true);
    assert.equal((await f.execute(p.data.review_id)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes.length, 0);
    assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].targeting_spec.location_ids, ['102358', '6252001']);
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 500));
  } finally {
    f.store.close();
  }
});

test('a partial targeting is refused with the complete targeting as details.fix, and nothing is sent', async () => {
  const f = fixture();
  try {
    // The ad group has languages and an age: a targeting_spec that names only the locations might be read by TikTok as the whole targeting.
    const r = await f.prepare({adgroup_id: '300', targeting_spec: {location_ids: ['102358']}});
    assert.equal(r.error?.code, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE', JSON.stringify(r).slice(0, 400));
    assert.equal(r.error.details.fix_base, 'payload');
    assert.deepEqual(r.error.details.fix, [
      {
        path: '/targeting_spec',
        value: {location_ids: ['102358'], languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN'},
      },
    ]);
    assert.equal(r.error.details.next_call.tool, 'amcp_write');
    assert.deepEqual(
      r.error.details.next_call.arguments.arguments.payload.targeting_spec,
      r.error.details.fix[0].value,
    );
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

// ---------- the rules, on the family's own functions ----------
const plan = body => ({
  gateway,
  accountId: account,
  action: 'tiktok_smart_plus_adgroup_update',
  method: 'POST',
  path: tiktokSmartPlusAdgroupUpdatePath,
  query: {},
  body: {adgroup_id: '300', ...body},
});
const reads = [{path: '/v1.3/smart_plus/adgroup/get/'}, {path: '/v1.3/smart_plus/campaign/get/'}];
const state = (g, campaign = campaignRow(), ...more) => [{data: {list: [g]}}, {data: {list: [campaign]}}, ...more];
const prerequisites = (body, g = group(), campaign = campaignRow(), ...more) =>
  tiktokSmartPlusAdgroupUpdatePrerequisites(plan(body), state(g, campaign, ...more), reads);
const refused = (fn, text) =>
  assert.throws(fn, e => {
    const said = JSON.stringify([e.code, e.message, e.details]);
    return e.code === 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE' && said.includes(text);
  });

test('a field of another mode is refused, in the shape when the request names the mode and in the review when the ad group does', () => {
  const body = {
    targeting_optimization_mode: 'AUTOMATIC',
    targeting_spec: {location_ids: ['1'], age_groups: ['AGE_25_34']},
  };
  refused(() => assertTiktokSmartPlusAdgroupUpdate(plan(body), plan(body).body), 'targeting_spec/age_groups');
  // No mode in the request: the ad group's own (AUTOMATIC) decides, at the review.
  refused(
    () =>
      prerequisites({
        targeting_spec: {
          location_ids: ['6252001'],
          languages: ['en'],
          spc_audience_age: 'OVER_EIGHTEEN',
          gender: 'GENDER_MALE',
        },
      }),
    'targeting_spec/gender',
  );
  // The same field is fine in MANUAL.
  const manual = {
    targeting_optimization_mode: 'MANUAL',
    targeting_spec: {location_ids: ['1'], age_groups: ['AGE_25_34']},
  };
  assert.doesNotThrow(() => assertTiktokSmartPlusAdgroupUpdate(plan(manual), plan(manual).body));
  // Audience suggestions belong to AUTOMATIC targeting.
  refused(
    () =>
      assertTiktokSmartPlusAdgroupUpdate(
        plan({
          targeting_optimization_mode: 'MANUAL',
          suggestion_audience_enabled: true,
          targeting_spec: {location_ids: ['1']},
        }),
        {
          adgroup_id: '300',
          targeting_optimization_mode: 'MANUAL',
          suggestion_audience_enabled: true,
          targeting_spec: {location_ids: ['1']},
        },
      ),
    'suggestion_audience_enabled',
  );
});

test('a change between MANUAL and AUTOMATIC restates the whole targeting', () => {
  const manualGroup = group({
    targeting_optimization_mode: 'MANUAL',
    targeting_spec: {location_ids: ['6252001'], age_groups: ['AGE_25_34'], languages: ['en']},
  });
  // The mode alone: the settings the new mode keeps (locations, languages) must be restated, handed back whole.
  assert.throws(
    () => prerequisites({targeting_optimization_mode: 'AUTOMATIC'}, manualGroup),
    e =>
      e.code === 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE' &&
      e.details.fix[0].path === '/targeting_spec' &&
      !('age_groups' in e.details.fix[0].value) &&
      e.details.fix[0].value.location_ids[0] === '6252001' &&
      e.details.next_call.arguments.arguments.payload.targeting_optimization_mode === 'AUTOMATIC',
  );
  // Restated for the new mode, it passes (the manual-only age group is the old mode's and is not carried).
  assert.doesNotThrow(() =>
    prerequisites(
      {targeting_optimization_mode: 'AUTOMATIC', targeting_spec: {location_ids: ['6252001'], languages: ['en']}},
      manualGroup,
    ),
  );
  // And the other way: AUTOMATIC to MANUAL.
  assert.doesNotThrow(() =>
    prerequisites(
      {
        targeting_optimization_mode: 'MANUAL',
        targeting_spec: {location_ids: ['6252001'], languages: ['en'], age_groups: ['AGE_18_24']},
      },
      group(),
    ),
  );
  // The update page's MANUAL list carries no spc_audience_age: it is AUTOMATIC's, and TikTok would ignore it.
  refused(
    () =>
      prerequisites(
        {
          targeting_optimization_mode: 'MANUAL',
          targeting_spec: {location_ids: ['6252001'], languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN'},
        },
        group(),
      ),
    'targeting_spec/spc_audience_age',
  );
});

test('an audience the edit adds must be an owned one, as at the create; one the ad group already names is not asked again', () => {
  const body = {
    targeting_spec: {
      location_ids: ['6252001'],
      languages: ['en'],
      spc_audience_age: 'OVER_EIGHTEEN',
      excluded_audience_ids: ['501'],
    },
  };
  assert.doesNotThrow(() => prerequisites(body, group(), campaignRow(), {data: {list: [audience('501')]}}));
  refused(
    () => prerequisites(body, group(), campaignRow(), {data: {list: [audience('501', {is_creator: false})]}}),
    'shared with this advertiser',
  );
  assert.throws(
    () => prerequisites(body, group(), campaignRow(), {data: {list: []}}),
    e => e.code === 'STATE_TARGET_MISMATCH',
  );
  // Already the ad group's own (shared with it): restated without a new check.
  const held = group({
    targeting_spec: {
      location_ids: ['6252001'],
      languages: ['en'],
      spc_audience_age: 'OVER_EIGHTEEN',
      excluded_audience_ids: ['501'],
    },
  });
  assert.doesNotThrow(() =>
    prerequisites(body, held, campaignRow(), {data: {list: [audience('501', {is_creator: false})]}}),
  );
});

test('the campaign judges the targeting: RTA takes no audiences or suggestions, special ad categories take no ZIP codes, all ages needs MULTIPLE', () => {
  const spec = extra => ({location_ids: ['6252001'], languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN', ...extra});
  refused(
    () =>
      prerequisites({targeting_spec: spec({excluded_audience_ids: ['501']})}, group(), campaignRow({rta_id: '9'}), {
        data: {list: [audience('501')]},
      }),
    'uses RTA',
  );
  refused(
    () =>
      prerequisites(
        {targeting_spec: spec({zipcode_ids: ['90210']})},
        group(),
        campaignRow({special_industries: ['CREDIT']}),
      ),
    'targeting_spec/zipcode_ids',
  );
  // ZIP codes are a catalog ad group's setting ("zipcode_ids is not supported" for other Smart+ campaigns): refused for a plain one.
  refused(
    () => prerequisites({targeting_spec: spec({zipcode_ids: ['90210']})}, group(), campaignRow()),
    'targeting_spec/zipcode_ids',
  );
  assert.doesNotThrow(() =>
    prerequisites({targeting_spec: spec({zipcode_ids: ['90210']})}, group({catalog_id: '9'}), campaignRow()),
  );
  // ALL ages (allowlist-only, gated): TikTok's 40118 answers an advertiser without it; only a single-ad-group campaign is refused here.
  refused(
    () =>
      prerequisites(
        {targeting_spec: spec({spc_audience_age: 'ALL'})},
        group(),
        campaignRow({smart_plus_adgroup_mode: 'SINGLE'}),
      ),
    'smart_plus_adgroup_mode',
  );
  assert.doesNotThrow(() => prerequisites({targeting_spec: spec({spc_audience_age: 'ALL'})}));
  // No campaign read, no review.
  assert.throws(
    () =>
      tiktokSmartPlusAdgroupUpdatePrerequisites(
        plan({targeting_spec: spec()}),
        [{data: {list: [group()]}}],
        [reads[0]],
      ),
    e => e.code === 'STATE_READ_FAILED',
  );
});

test('a setting the ad group has that no table lists is not lost: the edit is refused, and a read of one not set is no obstacle', () => {
  const odd = group({targeting_spec: {location_ids: ['6252001'], mystery_setting: ['1']}});
  assert.throws(
    () => prerequisites({targeting_spec: {location_ids: ['6252001']}}, odd),
    e => e.code === 'CAPABILITY_UNAVAILABLE' && e.message.includes('mystery_setting'),
  );
  // TikTok's own echo (brand_safety_type) is kept by TikTok, not part of an update: left out, never a reason to refuse; sending it is refused.
  const echoed = group({targeting_spec: {location_ids: ['6252001'], brand_safety_type: 'STANDARD_INVENTORY'}});
  assert.doesNotThrow(() => prerequisites({targeting_spec: {location_ids: ['6252001']}}, echoed));
  refused(
    () => prerequisites({targeting_spec: {location_ids: ['6252001'], brand_safety_type: 'STANDARD_INVENTORY'}}, echoed),
    'brand_safety_type',
  );
});

test('the gate is kept: a targeting edit is a spend edit, the three flags are not, and the review reads field by field', () => {
  const needs = body => tiktokSmartPlusAdgroupUpdateFamily.spendConfirmation.needed(plan(body));
  assert.equal(needs({targeting_spec: {location_ids: ['1']}}), true);
  assert.equal(needs({targeting_optimization_mode: 'MANUAL'}), true);
  assert.equal(needs({suggestion_audience_enabled: false}), true);
  for (const flag of ['organic_comment_disabled', 'is_hfss', 'is_lhf_compliance'])
    assert.equal(needs({[flag]: true}), false, flag);
  assert.equal(needs({adgroup_name: 'x'}), false);
  const g = group();
  const impact = tiktokSmartPlusAdgroupUpdateImpact(
    plan({targeting_spec: {location_ids: ['6252001'], spc_audience_age: 'OVER_TWENTY_FIVE'}}),
    [{data: {list: [g]}}],
  );
  // Removing languages and changing the age are both shown; the location is unchanged.
  assert.deepEqual(impact.changes.targeting.fields.languages, {before: ['en'], after: null});
  assert.deepEqual(impact.changes.targeting.fields.spc_audience_age, {
    before: 'OVER_EIGHTEEN',
    after: 'OVER_TWENTY_FIVE',
  });
  assert.deepEqual(impact.changes.targeting.unchanged, ['location_ids']);
  assert.match(impact.targeting_effect, /spend_change_confirmed/);
  assert.equal('targeting_spec' in impact.changes, false);
});

test('the read-back compares the restated targeting as sets, as the create does', () => {
  const [v] = tiktokSmartPlusAdgroupUpdateVerification(
    plan({targeting_optimization_mode: 'AUTOMATIC', targeting_spec: {location_ids: ['2', '1'], languages: ['en']}}),
  );
  assert.deepEqual(v.expected.targeting_spec, {location_ids: ['1', '2'], languages: ['en']});
  assert.equal(v.expected.targeting_optimization_mode, 'AUTOMATIC');
});

test('the flags: shapes, and the page’s own conditions against the ad group', () => {
  const shape = body => assertTiktokSmartPlusAdgroupUpdate(plan(body), plan(body).body);
  for (const flag of ['organic_comment_disabled', 'is_hfss', 'is_lhf_compliance'])
    refused(() => shape({[flag]: 'yes'}), flag);
  assert.doesNotThrow(() => shape({organic_comment_disabled: true}));
  // organic_comment_disabled: automatic placement, or selected placements that include TikTok.
  assert.doesNotThrow(() => prerequisites({organic_comment_disabled: true}));
  refused(
    () =>
      prerequisites(
        {organic_comment_disabled: true},
        group({placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_PANGLE']}),
      ),
    'organic_comment_disabled',
  );
  assert.doesNotThrow(() =>
    prerequisites(
      {organic_comment_disabled: true},
      group({placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK']}),
    ),
  );
  // is_hfss: MANUAL targeting only (the ad group's, or the one this edit sets).
  refused(() => prerequisites({is_hfss: true}), 'is_hfss');
  assert.doesNotThrow(() => prerequisites({is_hfss: true}, group({targeting_optimization_mode: 'MANUAL'})));
});

test('the Pangle block list survives an AUTOMATIC restatement, and a spec without locations is handed back with the ad group’s own (T9, T10)', () => {
  const held = group({
    targeting_spec: {
      location_ids: ['6252001'],
      languages: ['en'],
      spc_audience_age: 'OVER_EIGHTEEN',
      blocked_pangle_app_ids: ['a'],
    },
  });
  assert.throws(
    () =>
      prerequisites(
        {targeting_spec: {location_ids: ['6252001'], languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN'}},
        held,
      ),
    e => JSON.stringify(e.details.fix[0].value.blocked_pangle_app_ids) === '["a"]',
  );
  assert.doesNotThrow(() =>
    prerequisites(
      {
        targeting_spec: {
          location_ids: ['6252001'],
          languages: ['en'],
          spc_audience_age: 'OVER_EIGHTEEN',
          blocked_pangle_app_ids: ['a'],
        },
      },
      held,
    ),
  );
  assert.throws(
    () => prerequisites({targeting_spec: {languages: ['fr']}}),
    e => e.details.fix[0].value.location_ids[0] === '6252001' && e.details.next_call.tool === 'amcp_write',
  );
  refused(
    () => prerequisites({targeting_spec: {languages: ['fr']}}, group({targeting_spec: {languages: ['en']}})),
    'targeting_spec/location_ids',
  );
});

test('while the mode stays, every setting the read holds that AMCP knows is kept and admitted: a Mini’s gender and ZIP codes (S1-R2)', () => {
  const mini = group({
    targeting_spec: {location_ids: ['6252001'], languages: ['en'], gender: 'GENDER_FEMALE', zipcode_ids: ['90210']},
  });
  assert.throws(
    () => prerequisites({targeting_spec: {location_ids: ['6252001'], languages: ['en']}}, mini),
    e => e.details.fix[0].value.gender === 'GENDER_FEMALE' && e.details.fix[0].value.zipcode_ids[0] === '90210',
  );
  assert.doesNotThrow(() =>
    prerequisites(
      {targeting_spec: {location_ids: ['6252001'], languages: ['en'], gender: 'GENDER_FEMALE', zipcode_ids: ['90210']}},
      mini,
    ),
  );
  // A key the ad group does not hold is still another mode's and refused; a change of mode restates by the new mode's list.
  refused(
    () =>
      prerequisites({targeting_spec: {location_ids: ['6252001'], languages: ['en'], gender: 'GENDER_MALE'}}, group()),
    'targeting_spec/gender',
  );
});

test('the rules the ad group edit already had still hold beside the new ones', () => {
  // Nothing to change, an unknown key, a bad name and a bad bid are still refused (the older suites pin each; this one pins that they still sit together).
  refused(() => assertTiktokSmartPlusAdgroupUpdate(plan({}), plan({}).body), 'Send at least one of');
  refused(() => assertTiktokSmartPlusAdgroupUpdate(plan({pixel_id: '1'}), plan({pixel_id: '1'}).body), 'pixel_id');
  refused(
    () => assertTiktokSmartPlusAdgroupUpdate(plan({targeting_spec: {}}), plan({targeting_spec: {}}).body),
    'targeting_spec',
  );
  refused(
    () =>
      assertTiktokSmartPlusAdgroupUpdate(
        plan({targeting_spec: {location_ids: ['x']}}),
        plan({targeting_spec: {location_ids: ['x']}}).body,
      ),
    'location_ids',
  );
});

// The live read of a Smart+ ad group AMCP created: TikTok adds brand_safety_type and vertical_sensitivity_id "0" to targeting_spec, which the update's REQUEST does not take
// (update-an-upgraded-smart-ad-group v1.3, read 2026-12-06): kept by TikTok, never sent, never a refusal. A setting no table lists still refuses, but as AMCP's own limit (CAPABILITY_UNAVAILABLE, nothing sent, Ads Manager), not as a caller's mistake.
const liveSpec = {
  brand_safety_type: 'NO_BRAND_SAFETY',
  gender: 'GENDER_UNLIMITED',
  location_ids: ['102358'],
  spending_power: 'ALL',
  vertical_sensitivity_id: '0',
};
const heldOnly = {brand_safety_type: 'NO_BRAND_SAFETY', vertical_sensitivity_id: '0'},
  updatable = {gender: 'GENDER_UNLIMITED', location_ids: ['102358'], spending_power: 'ALL'};
test('the live read: an age edit sends neither read-only setting, the review names them as kept, and no refusal comes from them', async () => {
  const f = fixture();
  try {
    f.groups[300] = group({targeting_optimization_mode: 'MANUAL', targeting_spec: structuredClone(liveSpec)});
    const partial = await f.prepare({adgroup_id: '300', targeting_spec: {age_groups: ['AGE_25_34', 'AGE_35_44']}});
    assert.equal(
      partial.error?.code,
      'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE',
      JSON.stringify(partial).slice(0, 400),
    );
    assert.doesNotMatch(partial.error.message, /does not know|vertical_sensitivity_id|brand_safety_type/);
    // The hand-back is the complete update targeting: the settings the update takes, and none that it does not.
    assert.deepEqual(partial.error.details.fix[0].value, {...updatable, age_groups: ['AGE_25_34', 'AGE_35_44']});
    const p = await f.prepare({
      adgroup_id: '300',
      targeting_spec: {...updatable, age_groups: ['AGE_25_34', 'AGE_35_44']},
    });
    assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 500));
    const kept = p.data.creative_impact.changes.targeting.kept_by_tiktok;
    assert.deepEqual(kept.settings, heldOnly);
    assert.match(kept.meaning, /Kept by TikTok, not part of an update/);
    assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
    for (const k of Object.keys(heldOnly)) assert.equal(k in f.writes[0].targeting_spec, false, k);
    assert.deepEqual(f.writes[0].targeting_spec.age_groups, ['AGE_25_34', 'AGE_35_44']);
    // TikTok keeps its own settings: the read-back finds them unchanged, and says so.
    f.groups[300].targeting_spec = {...f.groups[300].targeting_spec, ...heldOnly};
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 600));
    assert.match(JSON.stringify(v.data), /Settings TikTok keeps itself were read back unchanged/);
  } finally {
    f.store.close();
  }
});

test('a read-only setting TikTok changed is reported at the read-back as evidence, and the write still verifies', async () => {
  const f = fixture();
  try {
    f.groups[300] = group({targeting_optimization_mode: 'MANUAL', targeting_spec: structuredClone(liveSpec)});
    const p = await f.prepare({adgroup_id: '300', targeting_spec: {...updatable, age_groups: ['AGE_25_34']}});
    assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 500));
    assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
    f.groups[300].targeting_spec = {...f.groups[300].targeting_spec, ...heldOnly, vertical_sensitivity_id: '5'};
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 600));
    const text = JSON.stringify(v.data);
    assert.match(text, /TikTok changed settings it keeps itself/);
    assert.match(text, /"vertical_sensitivity_id":\{"before":"0","after":"5"\}/);
  } finally {
    f.store.close();
  }
});

test('a caller who sends a read-only setting is refused locally: TikTok’s update does not accept it, and it is set at create', async () => {
  const f = fixture();
  try {
    f.groups[300] = group({targeting_optimization_mode: 'MANUAL', targeting_spec: structuredClone(liveSpec)});
    for (const k of ['brand_safety_type', 'vertical_sensitivity_id', 'category_exclusion_ids', 'is_hfss']) {
      const r = await f.prepare({
        adgroup_id: '300',
        targeting_spec: {...updatable, [k]: k === 'category_exclusion_ids' ? ['1'] : k === 'is_hfss' ? true : 'x'},
      });
      assert.equal(r.error?.code, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE', k + JSON.stringify(r).slice(0, 300));
      assert.match(r.error.message, /does not accept it/, k);
      assert.match(r.error.message, /set when the ad group or its campaign is created/, k);
      assert.equal(r.error.details.field, 'targeting_spec/' + k);
    }
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('a setting no table lists refuses as AMCP’s own limit: it cannot restate it, nothing was sent, edit it in TikTok Ads Manager', async () => {
  const f = fixture();
  try {
    f.groups[300] = group({
      targeting_optimization_mode: 'MANUAL',
      targeting_spec: {...structuredClone(liveSpec), mystery_setting: ['1']},
    });
    const r = await f.prepare({adgroup_id: '300', targeting_spec: {...updatable, age_groups: ['AGE_25_34']}});
    assert.equal(r.error?.code, 'CAPABILITY_UNAVAILABLE', JSON.stringify(r).slice(0, 500));
    assert.match(r.error.message, /mystery_setting/);
    assert.match(r.error.message, /cannot restate/);
    assert.match(r.error.message, /Nothing was sent/);
    assert.match(r.error.message, /Ads Manager/);
    assert.equal(r.error.remedy.category, 'contract', JSON.stringify(r.error).slice(0, 500));
    assert.equal(r.error.remedy.owner, 'amcp');
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

// r25-targeting-clear: an explicit empty list clears a list setting ("no limit"), an omission is still refused, location_ids is cleared only for a TRAVEL_ENTERTAINMENT campaign that keeps zipcode_ids.
const aged = () =>
  group({
    targeting_optimization_mode: 'MANUAL',
    targeting_spec: {...structuredClone(liveSpec), age_groups: ['AGE_25_34', 'AGE_35_44'], languages: ['en']},
  });
test('age_groups: [] clears the age limit: the review shows before and "cleared (no limit)", it needs confirmation, and the empty list is sent as given', async () => {
  const f = fixture();
  try {
    f.groups[300] = aged();
    const p = await f.prepare({
      adgroup_id: '300',
      targeting_spec: {...updatable, languages: ['en'], age_groups: []},
    });
    assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 500));
    const t = p.data.creative_impact.changes.targeting;
    assert.deepEqual(t.fields.age_groups, {before: ['AGE_25_34', 'AGE_35_44'], after: 'cleared (no limit)'});
    assert.deepEqual(t.cleared, ['age_groups']);
    assert.equal(p.data.execute_requirements.spend_change_confirmed, true);
    assert.equal((await f.execute(p.data.review_id)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes.length, 0);
    assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
    assert.deepEqual(f.writes[0].targeting_spec.age_groups, []);
    // TikTok replaced the targeting: the read holds age_groups as [], and the read-back finds it cleared.
    const v = await f.verify(p.data.review_id);
    assert.equal(v.data.status, 'verified', JSON.stringify(v.data).slice(0, 600));
    assert.match(JSON.stringify(v.data), /Each cleared setting reads back as no value/);
  } finally {
    f.store.close();
  }
});

test('a cleared setting the read leaves out or returns as null is cleared too: the live get has no key for a list with no value', async () => {
  for (const read of [undefined, null]) {
    const f = fixture();
    try {
      f.groups[300] = aged();
      const p = await f.prepare({
        adgroup_id: '300',
        targeting_spec: {...updatable, languages: ['en'], age_groups: []},
      });
      assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
      const {age_groups: _gone, ...rest} = f.groups[300].targeting_spec;
      f.groups[300].targeting_spec = read === null ? {...rest, age_groups: null} : rest;
      const v = await f.verify(p.data.review_id);
      assert.equal(v.data.status, 'verified', String(read) + JSON.stringify(v.data).slice(0, 600));
      assert.match(JSON.stringify(v.data), /Each cleared setting reads back as no value/);
    } finally {
      f.store.close();
    }
  }
});

test('an empty location_ids: refused unless the campaign is TRAVEL_ENTERTAINMENT and the restated spec keeps zipcode_ids; clearing zipcode_ids is fine while location_ids stays', () => {
  const held = group({catalog_id: '9'}),
    base = {languages: ['en'], spc_audience_age: 'OVER_EIGHTEEN'},
    travel = campaignRow({catalog_type: 'TRAVEL_ENTERTAINMENT'});
  // Not a travel campaign: location_ids is required, citing the page.
  refused(
    () => prerequisites({targeting_spec: {...base, location_ids: [], zipcode_ids: ['90210']}}, held, campaignRow()),
    'update-an-upgraded-smart-ad-group v1.3',
  );
  // A travel campaign without a ZIP code to keep.
  refused(
    () => prerequisites({targeting_spec: {...base, location_ids: [], zipcode_ids: []}}, held, travel),
    'location_ids cannot be cleared',
  );
  refused(
    () => prerequisites({targeting_spec: {...base, location_ids: []}}, held, travel),
    'targeting_spec/location_ids',
  );
  // A travel campaign that keeps a nonempty zipcode_ids.
  assert.doesNotThrow(() =>
    prerequisites({targeting_spec: {...base, location_ids: [], zipcode_ids: ['90210']}}, held, travel),
  );
  // zipcode_ids cleared while location_ids stays.
  const zipped = group({catalog_id: '9', targeting_spec: {...group().targeting_spec, zipcode_ids: ['90210']}});
  assert.doesNotThrow(() =>
    prerequisites({targeting_spec: {...base, location_ids: ['6252001'], zipcode_ids: []}}, zipped, campaignRow()),
  );
});

test('a clear TikTok does not apply is never verified: the value it still holds is reported', async () => {
  const f = fixture();
  try {
    f.groups[300] = aged();
    const p = await f.prepare({
      adgroup_id: '300',
      targeting_spec: {...updatable, languages: ['en'], age_groups: []},
    });
    assert.equal((await f.execute(p.data.review_id, {spend_change_confirmed: true})).success, true);
    // A TikTok that merges keeps the old value.
    f.groups[300].targeting_spec = {...f.groups[300].targeting_spec, age_groups: ['AGE_25_34', 'AGE_35_44']};
    const v = await f.verify(p.data.review_id);
    assert.notEqual(v.data.status, 'verified', JSON.stringify(v.data).slice(0, 500));
    const text = JSON.stringify(v.data);
    assert.match(text, /the clear was not applied/);
    assert.match(text, /"age_groups":\{"read":\["AGE_25_34","AGE_35_44"\]\}/);
  } finally {
    f.store.close();
  }
});

test('other list settings clear the same way; an omission and an empty location_ids are still refused', async () => {
  const f = fixture();
  try {
    f.groups[300] = aged();
    for (const body of [
      {languages: []},
      {audience_ids: []},
      {interest_category_ids: []},
      {actions: []},
      {network_types: []},
      {operating_systems: []},
      {household_income: []},
    ]) {
      const r = await f.prepare({
        adgroup_id: '300',
        targeting_spec: {...updatable, languages: ['en'], age_groups: ['AGE_25_34'], ...body},
      });
      assert.equal(r.success, true, Object.keys(body)[0] + JSON.stringify(r.error ?? r.data).slice(0, 300));
    }
    // Leaving the setting out is not a clear: the guard hands back the complete targeting.
    const omitted = await f.prepare({adgroup_id: '300', targeting_spec: {...updatable, languages: ['en']}});
    assert.equal(
      omitted.error?.code,
      'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE',
      JSON.stringify(omitted).slice(0, 300),
    );
    assert.match(omitted.error.message, /age_groups/);
    assert.match(omitted.error.message, /leaves out/);
    assert.match(omitted.error.message, /send that setting as an empty list \(no limit\); location_ids stays required/);
    // location_ids is required by TikTok's update outside a TRAVEL_ENTERTAINMENT campaign: an empty one is refused, citing the page.
    const none = await f.prepare({adgroup_id: '300', targeting_spec: {...updatable, location_ids: []}});
    assert.equal(none.error?.code, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE', JSON.stringify(none).slice(0, 300));
    assert.match(none.error.message, /location_ids cannot be cleared/);
    assert.match(none.error.message, /update-an-upgraded-smart-ad-group v1\.3/);
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});
