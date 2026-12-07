import test from 'node:test';
import assert from 'node:assert/strict';
import {assertTiktokSmartPlusCampaign} from '../dist/src/tiktok-smart-plus-campaigns.js';
import {
  assertTiktokSmartPlusAdgroup,
  tiktokSmartPlusAdgroupImpact,
  tiktokSmartPlusAdgroupReads,
  tiktokSmartPlusAdgroupVerification,
  tiktokSmartPlusAdgroupProjection,
} from '../dist/src/tiktok-smart-plus-adgroups.js';
import {
  assertTiktokSmartPlusAd,
  tiktokSmartPlusAdImpact,
  tiktokSmartPlusAdPrerequisites,
  tiktokSmartPlusAdReads,
  tiktokSmartPlusAdVerification,
} from '../dist/src/tiktok-smart-plus-ads.js';
import {catalogAdImpact, catalogAdgroupCheck, catalogFillCampaign} from '../dist/src/tiktok-smart-plus-catalog.js';
import {changedKeyViolations, restateConfiguration} from '../dist/src/tiktok-smart-plus-restate.js';
import {resolveTiktokAttached} from '../dist/src/tiktok-attached.js';
import {attachedFrom} from '../dist/src/attached-candidates.js';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-smartplus-catalog-3a: what discovery found for an ad group with no catalog (F2), a product_source that waits for discovery (F3), edits of the catalog keys of
// a catalog ad, the WEB_AND_APP sales destination, the ads of lead generic Website and Direct Message ad groups, the lead generic catalog creatives and the S3 items.
// Pages read through the JSON endpoint on 2026-12-05: create-upgraded-smart-lead-generic-catalog-ads, update-an-upgraded-smart-ad, create-an-upgraded-smart-ad-group,
// create-an-upgraded-smart-campaign, create-upgraded-smart-catalog-ads-with-website-and-app-optimization. Every ID is synthetic.
const tt = '7000000000000000003';
const plan = {gateway: 'tiktok_native_action', accountId: tt};
const fieldsOf = e =>
  Array.isArray(e.details?.violations) ? e.details.violations.map(v => v.field) : [e.details?.field];
const invalidThrow = (field, message) => {
  throw Object.assign(new Error(field + ': ' + message), {field});
};

// ---------- ad groups, campaigns and their reads ----------
const groupPlan = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  body,
});
const webGroup = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123462',
  campaign_id: '55',
  operation_status: 'DISABLE',
  adgroup_name: 'Synthetic catalog group',
  promotion_type: 'WEBSITE',
  optimization_goal: 'CLICK',
  bid_type: 'BID_TYPE_NO_BID',
  billing_event: 'CPC',
  catalog_id: '7100',
  catalog_authorized_bc_id: '7200',
  targeting_spec: {location_ids: ['6252001']},
  schedule_type: 'SCHEDULE_FROM_NOW',
  schedule_start_time: '2026-12-10 00:00:00',
  ...extra,
});
const noCatalogIds = {catalog_id: undefined, catalog_authorized_bc_id: undefined};
const campaignRow = extra => ({
  campaign_id: '55',
  objective_type: 'WEB_CONVERSIONS',
  sales_destination: 'WEBSITE',
  catalog_enabled: true,
  catalog_type: 'ECOMMERCE',
  budget_optimize_on: true,
  budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET',
  budget: 100,
  ...extra,
});
const catalogState = extra => ({catalog: {present: true, name: 'Synthetic catalog', catalog_type: 'ECOM', ...extra}});
const groupOk = body => assert.doesNotThrow(() => assertTiktokSmartPlusAdgroup(groupPlan(body), body));
const groupNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_ADGROUP') && fieldsOf(e).includes(field),
  );
const reviewGroup = (body, row = campaignRow(), ...rest) =>
  tiktokSmartPlusAdgroupImpact(groupPlan(body), [{data: {list: [row]}}, ...rest]);
const reviewNo = (body, row, rest, code, field) =>
  assert.throws(
    () => reviewGroup(body, row, ...rest),
    e => assertRefused(e, code) && (field === undefined || e.details.field === field),
  );

// ---------- F3: product_source waits for discovery ----------
test('F3: a product_source with no catalog named is no shape error; the review refuses it only for a campaign that is no catalog campaign', () => {
  groupOk(webGroup({...noCatalogIds, product_source: 'CATALOG'}));
  // still impossible values
  groupNo(webGroup({product_source: 'FEED'}), 'product_source');
  // a catalog campaign with discovery's answer in hand: the catalog is then named, and product_source goes with it
  assert.ok(reviewGroup(webGroup({product_source: 'CATALOG'}), campaignRow(), catalogState()));
  // no catalog campaign: nothing to find, so product_source is refused there
  reviewNo(
    webGroup({...noCatalogIds, product_source: 'CATALOG'}),
    campaignRow({catalog_enabled: false, catalog_type: undefined}),
    [],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'product_source',
  );
  // a catalog campaign that discovery could not fill: the catalog is what is missing
  reviewNo(
    webGroup({...noCatalogIds, product_source: 'CATALOG'}),
    campaignRow(),
    [],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'catalog_id',
  );
});

// ---------- F2: what discovery found ----------
const createPlan = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  action: 'tiktok_smart_plus_create',
  method: 'POST',
  path: '/v1.3/smart_plus/adgroup/create/',
  query: {},
  body,
  headers: {},
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const attachedCatalog = (id, container, name) => ({id, container, name, proof: '/v1.3/bc/asset/get/'});
const stageOf = ({
  catalogs = [],
  state = 'read',
  reasons,
  row = campaignRow(),
  types = {},
  fail = [],
  apps,
  seen = [],
  failures,
  where,
  skipped,
  retryable,
}) => ({
  open: () => async read => {
    const path = read.path.replace(/^\/open_api/, '');
    seen.push(path);
    if (path === '/v1.3/catalog/get/' && fail.includes(read.query.catalog_id))
      return {status: 200, headers: {}, data: {code: 40001, message: 'synthetic failure'}};
    const data =
      path === '/v1.3/smart_plus/campaign/get/'
        ? {list: [row]}
        : path === '/v1.3/app/list/'
          ? {apps}
          : path === '/v1.3/catalog/get/'
            ? {
                list: Object.hasOwn(types, read.query.catalog_id)
                  ? [{catalog_id: read.query.catalog_id, catalog_type: types[read.query.catalog_id], catalog_name: 'x'}]
                  : [],
              }
            : {};
    return {status: 200, headers: {}, data: {code: 0, message: 'OK', data}};
  },
  callWith: (field, value) => ({
    field,
    value,
    tool: 'tiktok_native_action',
    arguments: {payload: {[field.replace('payload.', '')]: value}},
  }),
  visible: () => [tt],
  attached: (kind, options) => ({
    candidates:
      kind === 'catalogs'
        ? catalogs.filter(c => options?.container === undefined || c.container === options.container)
        : [],
    state,
    ...(reasons ? {reasons} : {}),
    ...(failures ? {failures} : {}),
    ...(where ? {where} : {}),
    ...(retryable ? {retryable} : {}),
    ...(skipped ? {skipped} : {}),
  }),
  learn: () => {},
});
const discover = (body, options) => resolveTiktokAttached(createPlan(body), stageOf(options));
test('F2: an ad group with no catalog hears what TikTok lists: none (how to create one), none of the kind (what it lists), several (the choice), or a read that failed (why, and the next step)', async () => {
  const group = webGroup(noCatalogIds);
  // none attached, the list was read: say so, and how to create one
  await assert.rejects(
    discover(group, {catalogs: []}),
    e =>
      // One code for every F2 refusal (r25-smartplus-catalog-4, review S3-3 of 3a): the fix is a catalog, a Sync or the typed IDs.
      assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') &&
      e.details.field === 'catalog_id' &&
      /TikTok lists no catalog of that kind for this advertiser/.test(e.message) &&
      /Create a catalog of type ECOM/.test(e.message) &&
      /Sync the login in Connections/.test(e.message),
  );
  // a typed Business Center is named
  await assert.rejects(discover(webGroup({...noCatalogIds, catalog_authorized_bc_id: '7299'}), {catalogs: []}), e =>
    /in Business Center 7299/.test(e.message),
  );
  // none attached and the list not read yet: AMCP says it has not read it
  await assert.rejects(
    discover(group, {catalogs: [], state: 'unread'}),
    e => assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') && /has not read this account’s catalog list yet/.test(e.message),
  );
  // a catalog of another kind: what TikTok lists is named
  await assert.rejects(
    discover(group, {catalogs: [attachedCatalog('7101', '7200', 'Hotels')], types: {7101: 'HOTEL'}}),
    e =>
      assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') &&
      /lists 1 catalog for this advertiser/.test(e.message) &&
      /HOTEL/.test(e.message),
  );
  // several of the kind: the choice, with the catalogs only
  await assert.rejects(
    discover(group, {
      catalogs: [attachedCatalog('7100', '7200', 'Shop'), attachedCatalog('7102', '7201', 'Outlet')],
      types: {7100: 'ECOM', 7102: 'ECOM'},
    }),
    e => assertRefused(e, 'TIKTOK_CATALOG_CHOICE_REQUIRED') && e.details.candidates.length === 2,
  );
  // a catalog whose read failed: why, and what to do (a Business Center that also lists other advertisers' catalogs can do that)
  await assert.rejects(
    discover(group, {catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {7100: 'ECOM'}, fail: ['7100']}),
    e =>
      assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') &&
      /other advertisers’ catalogs/.test(e.message) &&
      /send catalog_id and catalog_authorized_bc_id yourself/.test(e.message),
  );
  // the list could not be read because a Business Center lists more catalogs than one run reads (live finding): why, and a next step that works (no Sync)
  await assert.rejects(
    discover(group, {catalogs: [], state: 'incomplete', reasons: ['ASSET_SYNC_LIMIT']}),
    e =>
      assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') &&
      /longer than one read covers/.test(e.message) &&
      /Send catalog_id and catalog_authorized_bc_id yourself/.test(e.message) &&
      /administrator to bind/.test(e.message) &&
      !/Sync the login/.test(e.message),
  );
  // a failure a Sync can fix (credential or access) suggests a Sync, byte-identical to before, and no Business Center is named unless the caller typed it
  await assert.rejects(
    discover(group, {catalogs: [], state: 'incomplete', reasons: ['AUTH_EXPIRED']}),
    e =>
      /could not be read to the end \(AUTH_EXPIRED\), so AMCP cannot say which catalog belongs to this advertiser\. Sync the login in Connections and try again, or send catalog_id and catalog_authorized_bc_id yourself\.$/.test(
        e.message,
      ) && !/Business Center \d/.test(e.message),
  );
  // r25-tiktok-error-truths F2: any other failure is met again by a Sync, so none is suggested: the message says what TikTok answered (its code; the text is in
  // the details) and offers the IDs. (This case pinned "a Sync is suggested" for ASSET_RESPONSE_INVALID.)
  await assert.rejects(
    discover(group, {
      catalogs: [],
      state: 'incomplete',
      reasons: ['PLATFORM_ERROR'],
      failures: [{container: '7298', code: '40002', message: 'synthetic text'}],
    }),
    e =>
      /could not be read to the end \(PLATFORM_ERROR\) \(TikTok answered 40002; its message is in details\.failed_business_centers\)/.test(
        e.message,
      ) &&
      /send catalog_id and catalog_authorized_bc_id yourself/.test(e.message) &&
      !/Sync the login/.test(e.message) &&
      !/synthetic text/.test(e.message) &&
      e.details.failed_business_centers?.[0]?.message === 'synthetic text',
  );
  // S1-1: a temporary failure keeps the Sync sentence byte-identical: a throttle or an outage is fixed by a later read (reason, or the failure marked retryable)
  for (const input of [
    {reasons: ['PLATFORM_RATE_LIMIT'], failures: [{container: '7298', code: '40100', retryable: true}]},
    {reasons: ['UPSTREAM_UNAVAILABLE']},
    {reasons: ['UPSTREAM_ERROR']},
    {reasons: ['PLATFORM_ERROR'], failures: [{container: '7298', code: '50000', retryable: true}]},
  ])
    await assert.rejects(
      discover(group, {catalogs: [], state: 'incomplete', ...input}),
      e =>
        /, so AMCP cannot say which catalog belongs to this advertiser\. Sync the login in Connections and try again, or send catalog_id and catalog_authorized_bc_id yourself\.$/.test(
          e.message,
        ) && !/would read the same answer/.test(e.message),
      JSON.stringify(input),
    );
  // S2-4: an AMCP code is never said to be TikTok's answer
  await assert.rejects(
    discover(group, {
      catalogs: [],
      state: 'incomplete',
      reasons: ['ASSET_RESPONSE_INVALID'],
      failures: [{container: '7298', code: 'ASSET_RESPONSE_INVALID', message: 'AMCP text'}],
    }),
    e => !/TikTok answered/.test(e.message) && !/Sync the login/.test(e.message),
  );
  // the one catalog found on such a list is named in a choice of one, with the reason, and never filled
  await assert.rejects(
    discover(group, {
      catalogs: [attachedCatalog('7100', '7200', 'Shop')],
      types: {7100: 'ECOM'},
      state: 'incomplete',
      reasons: ['ASSET_SYNC_LIMIT'],
    }),
    e =>
      assertRefused(e, 'TIKTOK_CATALOG_CHOICE_REQUIRED') &&
      e.details.candidates.map(c => c.id).join() === '7100' &&
      /longer than one read covers/.test(e.message),
  );
  // the one catalog of the kind is still filled, and a campaign that is no catalog campaign is left alone
  const plan1 = createPlan(group);
  const said = await resolveTiktokAttached(
    plan1,
    stageOf({catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {7100: 'ECOM'}}),
  );
  assert.equal(plan1.body.catalog_id, '7100');
  assert.match(said.message, /found automatically/);
  assert.equal(
    await discover(group, {catalogs: [], row: campaignRow({catalog_enabled: false, catalog_type: undefined})}),
    undefined,
  );
  assert.equal(catalogFillCampaign(campaignRow(), group), true);
});

// ---------- the S3 notes of the catalog module ----------
test('S3: an undocumented lead destination with no catalog is sent with a warning; a CLICK body is told about CLICK; a Search campaign is not filled', () => {
  const phone = webGroup({
    promotion_type: 'LEAD_GEN_CLICK_TO_CALL',
    ...noCatalogIds,
    optimization_goal: 'CLICK',
  });
  const lead = {campaign_id: '85', objective_type: 'LEAD_GENERATION', catalog_enabled: true, catalog_type: 'GENERIC'};
  const check = catalogAdgroupCheck(phone, lead, [], invalidThrow);
  assert.match(check.catalog_warning, /TikTok decides/);
  // a lead website ad group's CLICK body that sets an attribution window hears about CLICK
  const click = webGroup({
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'EXTERNAL_WEBSITE',
    optimization_goal: 'CLICK',
    click_attribution_window: 'SEVEN_DAYS',
  });
  assert.throws(
    () => assertTiktokSmartPlusAdgroup(groupPlan(click), click),
    e =>
      fieldsOf(e).includes('click_attribution_window') &&
      /The CLICK goal takes no attribution/.test(e.details.violations?.[0]?.message ?? e.message),
  );
  // the guide's placement for these ad groups is PLACEMENT_TIKTOK: another one is a note
  const other = webGroup({
    promotion_type: 'LEAD_GENERATION',
    promotion_target_type: 'INSTANT_PAGE',
    placement_type: 'PLACEMENT_TYPE_NORMAL',
    placements: ['PLACEMENT_TIKTOK', 'PLACEMENT_PANGLE'],
  });
  assert.match(
    catalogAdgroupCheck(other, lead, [catalogState({catalog_type: 'GENERIC'})], invalidThrow).placement_note,
    /PLACEMENT_TIKTOK/,
  );
});
test('S3: the catalog rules report one field once for an objective that takes no catalog (APP_PROMOTION MINIS)', () => {
  const body = {
    advertiser_id: tt,
    request_id: '1234567890123461',
    operation_status: 'DISABLE',
    campaign_name: 'Synthetic',
    budget_optimize_on: false,
    budget_mode: 'BUDGET_MODE_INFINITE',
    objective_type: 'APP_PROMOTION',
    app_promotion_type: 'MINIS',
    catalog_enabled: true,
    catalog_type: 'ECOMMERCE',
    is_search_campaign: true,
  };
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, body),
    e =>
      assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN') &&
      fieldsOf(e).filter(f => f === 'is_search_campaign').length === 1,
  );
});

// ---------- WEB_AND_APP ----------
const campaign = extra => ({
  advertiser_id: tt,
  request_id: '1234567890123461',
  operation_status: 'DISABLE',
  campaign_name: 'Synthetic website and app catalog campaign',
  budget_optimize_on: false,
  budget_mode: 'BUDGET_MODE_INFINITE',
  objective_type: 'WEB_CONVERSIONS',
  sales_destination: 'WEB_AND_APP',
  catalog_enabled: true,
  catalog_type: 'ECOMMERCE',
  ...extra,
});
test('WEB_AND_APP: a website and app catalog campaign takes e-commerce, travel and generic catalogs, and no mini series; without a catalog it is the non-catalog guide’s (r25-smartplus-catalog-4)', () => {
  for (const catalog_type of ['ECOMMERCE', 'TRAVEL_ENTERTAINMENT', 'GENERIC'])
    assert.doesNotThrow(() => assertTiktokSmartPlusCampaign(plan, campaign({catalog_type})), catalog_type);
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, campaign({catalog_type: 'MINI_SERIES'})),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN'),
  );
  // create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization (read 2026-12-06): catalog_enabled false
  assert.doesNotThrow(() =>
    assertTiktokSmartPlusCampaign(plan, campaign({catalog_enabled: false, catalog_type: undefined})),
  );
  // a catalog_type with no catalog is still refused, and an app destination still needs its catalog
  assert.throws(
    () => assertTiktokSmartPlusCampaign(plan, campaign({catalog_enabled: false})),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN'),
  );
  assert.throws(
    () =>
      assertTiktokSmartPlusCampaign(
        plan,
        campaign({sales_destination: 'APP', catalog_enabled: false, catalog_type: undefined}),
      ),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN'),
  );
});
const wapGroup = extra =>
  webGroup({
    optimization_goal: 'CONVERT',
    optimization_event: 'ADD_BILLING',
    pixel_id: '7001',
    bid_type: 'BID_TYPE_NO_BID',
    billing_event: 'OCPM',
    app_config: [{app_id: '777'}, {app_id: '888'}],
    ...extra,
  });
test('WEB_AND_APP: the ad group is a website ad group with app_config (one or two different apps) and a catalog', () => {
  groupOk(wapGroup({}));
  groupOk(wapGroup({app_config: [{app_id: '777'}]}));
  groupNo(wapGroup({app_config: []}), 'app_config');
  groupNo(wapGroup({app_config: [{app_id: '777'}, {app_id: '777'}]}), 'app_config');
  groupNo(wapGroup({app_config: [{app_id: '1'}, {app_id: '2'}, {app_id: '3'}]}), 'app_config');
  groupNo(wapGroup({app_config: [{app_id: 'x y'}]}), 'app_config');
  // no "goes with a catalog" shape rule (S3-10; the non-catalog guide takes app_config without one): the campaign row decides, in the review
  groupOk(wapGroup({...noCatalogIds}));
  groupNo(wapGroup({promotion_type: 'APP_ANDROID'}), 'app_config');
});
test('WEB_AND_APP: the review judges the apps against the advertiser’s app list and the campaign’s destination; the app list is read', () => {
  const row = campaignRow({sales_destination: 'WEB_AND_APP'});
  const apps = {
    data: {
      apps: [
        {app_id: '777', platform: 'ANDROID'},
        {app_id: '888', platform: 'IOS'},
      ],
    },
  };
  // The conversion goal's pixel is read and judged now (integration), so the fixture lists it.
  const pixels = {data: {pixels: [{pixel_id: '7001'}]}};
  const review = reviewGroup(wapGroup({}), row, catalogState(), apps, pixels);
  assert.equal(review.adgroup.catalog.destination, 'WEB_AND_APP');
  assert.deepEqual(review.adgroup.catalog.apps.map(a => a.platform).sort(), ['ANDROID', 'IOS']);
  // an app that is not the advertiser's, two apps of one platform, and an ad group without its apps
  reviewNo(
    wapGroup({}),
    row,
    [catalogState(), {data: {apps: [{app_id: '777', platform: 'ANDROID'}]}}, pixels],
    'STATE_TARGET_MISMATCH',
  );
  reviewNo(
    wapGroup({}),
    row,
    [
      catalogState(),
      {
        data: {
          apps: [
            {app_id: '777', platform: 'ANDROID'},
            {app_id: '888', platform: 'ANDROID'},
          ],
        },
      },
      pixels,
    ],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'app_config',
  );
  reviewNo(webGroup({}), row, [catalogState()], 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', 'app_config');
  // app_config under a website campaign is refused for the destination
  reviewNo(
    wapGroup({}),
    campaignRow(),
    [catalogState(), apps, pixels],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'campaign_id',
  );
  // a website and app campaign without a catalog (the non-catalog guide, r25-smartplus-catalog-4): the ad group names app_config and no catalog
  const plainRow = campaignRow({sales_destination: 'WEB_AND_APP', catalog_enabled: false, catalog_type: undefined});
  const plain = reviewGroup(wapGroup({...noCatalogIds}), plainRow, apps, pixels);
  assert.equal(plain.adgroup.catalog, undefined);
  assert.equal(plain.adgroup.website_and_app.destination, 'WEB_AND_APP');
  assert.deepEqual(plain.adgroup.website_and_app.apps.map(a => a.platform).sort(), ['ANDROID', 'IOS']);
  // without app_config it is refused for the app_config (with the advertiser's own app IDs when the list was read), never for the campaign
  reviewNo(
    wapGroup({...noCatalogIds, app_config: undefined}),
    plainRow,
    [apps, pixels],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'app_config',
  );
  assert.throws(
    () => reviewGroup(wapGroup({...noCatalogIds, app_config: undefined}), plainRow, apps, pixels),
    e => /This advertiser lists: 777 \(ANDROID\), 888 \(IOS\)/.test(e.message),
  );
  // an app that is not the advertiser's, and app_config under a website campaign that is no website and app one
  reviewNo(
    wapGroup({...noCatalogIds}),
    plainRow,
    [{data: {apps: [{app_id: '777', platform: 'ANDROID'}]}}, pixels],
    'STATE_TARGET_MISMATCH',
  );
  reviewNo(
    wapGroup({...noCatalogIds}),
    campaignRow({catalog_enabled: false, catalog_type: undefined}),
    [apps, pixels],
    'INVALID_TIKTOK_SMART_PLUS_ADGROUP',
    'app_config',
  );
  // a catalog on an ad group of a campaign with none is still refused
  reviewNo(wapGroup({}), plainRow, [catalogState(), apps, pixels], 'INVALID_TIKTOK_SMART_PLUS_ADGROUP', 'catalog_id');
  const reads = tiktokSmartPlusAdgroupReads({...groupPlan(wapGroup({})), accountId: tt});
  assert.ok(reads.some(r => r.path === '/v1.3/app/list/'));
  // the apps are a set in the read-back
  const [v] = tiktokSmartPlusAdgroupVerification(groupPlan(wapGroup({})), {data: {data: {adgroup_id: '91'}}});
  assert.deepEqual(v.expected.app_config, ['777', '888']);
  assert.deepEqual(tiktokSmartPlusAdgroupProjection({app_config: [{app_id: '888'}, {app_id: '777'}]}).app_config, [
    '777',
    '888',
  ]);
});

// ---------- edits of a catalog ad ----------
test('edits of a catalog ad: its catalog keys change by the update page’s limits, a stale key of the old type, the toggle and a missing key are never guessed', () => {
  const held = {
    product_specific_type: 'PRODUCT_SET',
    product_set_id: '81',
    product_info_enabled: 'CATALOG',
    call_to_action_id: '700',
  };
  assert.deepEqual(changedKeyViolations(held, {...held}), []);
  // another product set; a malformed one is fixable
  assert.deepEqual(changedKeyViolations(held, {...held, product_set_id: '82'}), []);
  assert.equal(
    changedKeyViolations(held, {...held, product_set_id: 'a b'})[0].field,
    'ad_configuration.product_set_id',
  );
  // PRODUCT_SET to ALL: the old type's key is not restated, so the edit is whole (the page: with ALL "you don't need to input product_set_id")
  const toAll = restateConfiguration(held, {product_specific_type: 'ALL'}, {ad: '1', push: false});
  assert.equal(toAll.config.product_set_id, undefined);
  assert.deepEqual(changedKeyViolations(held, toAll.config), []);
  // CUSTOMIZED_PRODUCTS to PRODUCT_SET with the new key: product_ids is left behind in the read only
  const custom = {product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1'], call_to_action_id: '700'};
  const toSet = restateConfiguration(
    custom,
    {product_specific_type: 'PRODUCT_SET', product_set_id: '82'},
    {ad: '1', push: false},
  );
  assert.equal(toSet.config.product_ids, undefined);
  assert.deepEqual(changedKeyViolations(custom, toSet.config), []);
  // the new type's own key is the page's requirement
  assert.ok(
    changedKeyViolations(
      custom,
      restateConfiguration(custom, {product_specific_type: 'PRODUCT_SET'}, {ad: '1', push: false}).config,
    ).length,
  );
  // ALL to CUSTOMIZED_PRODUCTS with its products is a clean change; one list only, at most 20
  const all = {product_specific_type: 'ALL', call_to_action_id: '700'};
  assert.deepEqual(
    changedKeyViolations(all, {...all, product_specific_type: 'CUSTOMIZED_PRODUCTS', product_ids: ['p1', 'p2']}),
    [],
  );
  assert.ok(
    changedKeyViolations(all, {
      ...all,
      product_specific_type: 'CUSTOMIZED_PRODUCTS',
      product_ids: ['p1'],
      sku_ids: ['s1'],
    }).length,
  );
  assert.ok(
    changedKeyViolations(all, {
      ...all,
      product_specific_type: 'CUSTOMIZED_PRODUCTS',
      product_ids: Array.from({length: 21}, (_, i) => 'p' + i),
    }).length,
  );
  // catalog creatives (review S2-3): the page's "cannot turn off" limit is an api_limit only for an ad that holds catalog_media_settings, quoted with its
  // condition; any other change of the toggle or of catalog_creative_info is not qualified here (never a rule broader than the page)
  const creatives = {
    ...all,
    catalog_creative_toggle: true,
    catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['IMAGE_CAROUSEL']},
  };
  const off = changedKeyViolations(creatives, {...creatives, catalog_creative_toggle: false});
  assert.equal(off[0].kind, 'impossible');
  assert.equal(off[0].alternatives[0].kind, 'api_limit');
  assert.match(off[0].message, /If catalog_media_settings is specified during ad creation/);
  const bare = {...all, catalog_creative_toggle: true};
  const bareOff = changedKeyViolations(bare, {...bare, catalog_creative_toggle: false});
  assert.equal(bareOff[0].alternatives[0].kind, 'not_qualified', 'no media settings held: no API limit is claimed');
  assert.equal(
    changedKeyViolations(all, {...all, catalog_creative_toggle: true})[0].alternatives[0].kind,
    'not_qualified',
  );
  // r25-smartplus-catalog-4 (review S2-3c): the sub-keys a caller leaves out are the read's, so a partial catalog_creative_info is judged whole and is a clean change
  const merged = restateConfiguration(
    creatives,
    {catalog_creative_info: {catalog_carousel_settings: ['COLLAGE_CAROUSEL']}},
    {ad: '1', push: false},
  ).config;
  assert.deepEqual(merged.catalog_creative_info, {
    catalog_media_settings: ['IMAGE'],
    catalog_carousel_settings: ['COLLAGE_CAROUSEL'],
  });
  assert.deepEqual(changedKeyViolations(creatives, merged), []);
  // r25-smartplus-catalog-4 (review S2-4/S2-5): the carousel limits ("specified during ad creation") are TikTok's to answer; an empty media list is the page's limit
  const emptiedMedia = changedKeyViolations(creatives, {
    ...creatives,
    catalog_creative_info: {catalog_media_settings: []},
  });
  assert.equal(emptiedMedia[0].alternatives[0].kind, 'api_limit');
  assert.equal(emptiedMedia[0].field, 'ad_configuration.catalog_creative_info');
  // review S1-3: a read's unset sub-keys are not restated and a caller who drops TEMPLATE_VIDEO or IMAGE keeps no template or carousel
  const withUnset = {
    catalog_media_settings: ['VIDEO', 'TEMPLATE_VIDEO'],
    catalog_template_video_id: '123',
    catalog_carousel_settings: [],
  };
  const dropTemplate = restateConfiguration(
    {...creatives, catalog_creative_info: withUnset},
    {catalog_creative_info: {catalog_media_settings: ['VIDEO']}},
    {ad: '1', push: false},
  ).config;
  assert.deepEqual(dropTemplate.catalog_creative_info, {catalog_media_settings: ['VIDEO']});
  assert.deepEqual(changedKeyViolations({...creatives, catalog_creative_info: withUnset}, dropTemplate), []);
  const noImage = {
    ...creatives,
    catalog_creative_info: {catalog_media_settings: ['VIDEO'], catalog_carousel_settings: ['IMAGE_CAROUSEL']},
  };
  assert.ok(changedKeyViolations(creatives, noImage).length, 'carousel settings are not valid without IMAGE');
  const mediaOnly = {
    ...all,
    catalog_creative_toggle: true,
    catalog_creative_info: {catalog_media_settings: ['IMAGE', 'VIDEO']},
  };
  assert.deepEqual(
    changedKeyViolations(mediaOnly, {...mediaOnly, catalog_creative_info: {catalog_media_settings: ['VIDEO']}}),
    [],
    'no carousel settings held: removing IMAGE is no API limit',
  );
  const heldCarousel = {
    ...creatives,
    catalog_creative_info: {catalog_media_settings: ['IMAGE', 'VIDEO'], catalog_carousel_settings: ['IMAGE_CAROUSEL']},
  };
  // dropping IMAGE with a carousel held: the carousel is not restated (S1-3), TikTok answers the page's limit
  const dropped = restateConfiguration(
    heldCarousel,
    {catalog_creative_info: {catalog_media_settings: ['VIDEO']}},
    {ad: '1', push: false},
  ).config;
  assert.deepEqual(dropped.catalog_creative_info, {catalog_media_settings: ['VIDEO']});
  // S2-4: the page's two carousel limits are TikTok's to answer, so neither is an AMCP refusal
  assert.deepEqual(changedKeyViolations(heldCarousel, dropped), []);
  const otherCarousel = {
    ...heldCarousel,
    catalog_creative_info: {...heldCarousel.catalog_creative_info, catalog_carousel_settings: ['SINGLE_IMAGE']},
  };
  assert.ok(changedKeyViolations(heldCarousel, otherCarousel).every(v => v.alternatives?.[0]?.kind !== 'api_limit'));
  // a restated template that is a number, and a carousel value AMCP does not know, are the read's: a media-only edit keeps judging pairings only
  const odd = {
    ...heldCarousel,
    catalog_creative_info: {
      catalog_media_settings: ['IMAGE', 'TEMPLATE_VIDEO'],
      catalog_template_video_id: 123,
      catalog_carousel_settings: ['NEW_KIND'],
    },
  };
  const widened = restateConfiguration(
    odd,
    {catalog_creative_info: {catalog_media_settings: ['IMAGE', 'TEMPLATE_VIDEO', 'VIDEO']}},
    {ad: '1', push: false},
  ).config;
  assert.deepEqual(changedKeyViolations(odd, widened), []);
  // an ad whose read holds no catalog creatives is not given any: a switch of kind, refused with the fix (a new ad)
  const switchOn = changedKeyViolations(all, {...all, catalog_creative_info: {catalog_media_settings: ['IMAGE']}});
  assert.match(switchOn[0].alternatives[0].text, /Create a new ad/);
  // restated unchanged, the creative settings are no change
  assert.deepEqual(changedKeyViolations(creatives, {...creatives}), []);
  // an ad whose read shows no catalog keeps the earlier refusals
  const plain = {product_specific_type: 'UNSET', call_to_action_id: '700'};
  assert.ok(changedKeyViolations(plain, {...plain, product_specific_type: 'ALL'}).length);
  assert.ok(changedKeyViolations(plain, {...plain, product_set_id: '82'}).length);
  // an ad whose read does not return product_specific_type is not known to hold a catalog: fail closed
  assert.ok(changedKeyViolations({call_to_action_id: '700'}, {call_to_action_id: '700', product_set_id: '82'}).length);
});

// ---------- the ads of lead generic ad groups ----------
const leadCarousel = extra => ({
  creative_info: {
    ad_format: 'CATALOG_CAROUSEL',
    identity_type: 'BC_AUTH_TT',
    identity_id: 'idn-1',
    identity_authorized_bc_id: '7000',
    image_info: [{web_uri: 'img-1'}],
    music_info: {music_id: 'music-1'},
    ...extra,
  },
});
const leadAd = (ac = {}, extra = {}) => ({
  advertiser_id: tt,
  adgroup_id: '88',
  ad_name: 'Synthetic lead catalog ad',
  operation_status: 'DISABLE',
  creative_list: [leadCarousel()],
  landing_page_url_list: [{landing_page_url: 'https://shop.example.test/lead'}],
  ad_configuration: {
    call_to_action_id: '700',
    creative_auto_add_toggle: false,
    creative_auto_enhancement_strategy_list: [],
    catalog_creative_toggle: true,
    product_specific_type: 'ALL',
    product_info_enabled: 'CATALOG',
    product_info: {catalog_tag_list: ['GENERIC_RATING', 'GENERIC_PRICE']},
    product_display_field_list: ['DESCRIPTION', 'ADDRESS_CITY'],
    ...ac,
  },
  ...extra,
});
const adCall = body => ({
  gateway: 'tiktok_native_action',
  accountId: tt,
  method: 'POST',
  path: '/v1.3/smart_plus/ad/create/',
  body,
});
const adOk = body =>
  assert.doesNotThrow(() => assertTiktokSmartPlusAd(adCall(body), body), JSON.stringify(body).slice(0, 200));
const adNo = (body, field) =>
  assert.throws(
    () => assertTiktokSmartPlusAd(adCall(body), body),
    e => assertRefused(e, 'INVALID_TIKTOK_SMART_PLUS_AD') && fieldsOf(e).includes(field),
    JSON.stringify(body).slice(0, 200),
  );
test('lead generic catalog creatives: the carousel names its identity, end card image and music; the display fields and GENERIC_* tags are the guide’s', () => {
  adOk(leadAd());
  // the identity is the carousel's, not ad_configuration's
  adNo(leadAd({identity_type: 'TT_USER', identity_id: 'idn-1'}), 'ad_configuration.identity_type');
  adNo(leadAd({}, {creative_list: [leadCarousel({identity_type: 'CUSTOMIZED_USER'})]}), 'creative_list/identity_type');
  adNo(
    leadAd({}, {creative_list: [leadCarousel({identity_authorized_bc_id: undefined})]}),
    'creative_list/identity_authorized_bc_id',
  );
  // the end card image is optional in the shape (the website and app guide's carousel has none) and the lead group's state requires it
  adOk(leadAd({}, {creative_list: [leadCarousel({image_info: undefined})]}));
  adNo(leadAd({}, {creative_list: [leadCarousel({music_info: undefined})]}), 'creative_list');
  adNo(leadAd({}, {creative_list: [leadCarousel(), leadCarousel()]}), 'creative_list');
  // r25-smartplus-catalog-4: a single video beside the carousel is built; an uploaded one needs ad_text_list
  const withVideo = extra => ({
    creative_list: [
      {
        creative_info: {
          ad_format: 'SINGLE_VIDEO',
          identity_type: 'TT_USER',
          identity_id: 'tt-1',
          video_info: {video_id: 'v1'},
          image_info: [{web_uri: 'c1'}],
        },
      },
      leadCarousel(),
    ],
    ...extra,
  });
  adNo(leadAd({}, withVideo({})), 'ad_text_list');
  adOk(leadAd({}, withVideo({ad_text_list: [{ad_text: 'Buy now'}]})));
  adOk(leadAd({}, {creative_list: [leadCarousel({identity_type: 'AUTH_CODE', identity_authorized_bc_id: undefined})]}));
  // product information: at most two display fields and two GENERIC tags (three with both prices)
  adNo(
    leadAd({product_display_field_list: ['RATING', 'PRICE', 'DESCRIPTION']}),
    'ad_configuration.product_display_field_list',
  );
  adNo(leadAd({product_display_field_list: ['STARS']}), 'ad_configuration.product_display_field_list');
  // the e-commerce tags are the shape's too (the state judges them by the campaign's catalog_type: r25-smartplus-catalog-4); an unknown tag is refused
  adOk(leadAd({product_info: {catalog_tag_list: ['PRICE']}}));
  adNo(leadAd({product_info: {catalog_tag_list: ['BOGUS']}}), 'ad_configuration.product_info.catalog_tag_list');
  adNo(
    leadAd({product_info: {catalog_tag_list: ['GENERIC_RATING', 'GENERIC_PRICE', 'GENERIC_DESCRIPTION']}}),
    'ad_configuration.product_info.catalog_tag_list',
  );
  adOk(leadAd({product_info: {catalog_tag_list: ['GENERIC_PRICE', 'GENERIC_SALE_PRICE', 'GENERIC_RATING']}}));
  adNo(
    leadAd({
      product_info: {
        catalog_tag_list: ['GENERIC_PRICE', 'GENERIC_SALE_PRICE', 'GENERIC_RATING', 'GENERIC_DESCRIPTION'],
      },
    }),
    'ad_configuration.product_info.catalog_tag_list',
  );
  // product_display_field_list goes with lead generic creatives only
  adNo(
    leadAd(
      {catalog_creative_toggle: false, product_info_enabled: undefined, product_info: undefined},
      {
        creative_list: [
          {
            creative_info: {
              ad_format: 'SINGLE_VIDEO',
              tiktok_item_id: '9001',
              identity_type: 'TT_USER',
              identity_id: 'tt-1',
            },
          },
        ],
      },
    ),
    'ad_configuration.product_display_field_list',
  );
});

// state of a lead generic ad
const leadGroupRow = extra => ({
  adgroup_id: '88',
  campaign_id: '85',
  promotion_type: 'LEAD_GENERATION',
  promotion_target_type: 'EXTERNAL_WEBSITE',
  optimization_goal: 'CONVERT',
  catalog_id: '7100',
  catalog_authorized_bc_id: '7200',
  placement_type: 'PLACEMENT_TYPE_AUTOMATIC',
  operation_status: 'DISABLE',
  ...extra,
});
const leadCampaignRow = extra => ({
  campaign_id: '85',
  objective_type: 'LEAD_GENERATION',
  catalog_enabled: true,
  catalog_type: 'GENERIC',
  ...extra,
});
const cta = {
  data: {
    creative_portfolio_id: '700',
    creative_portfolio_type: 'CTA',
    portfolio_content: [{asset_content: 'Learn more', asset_ids: ['1']}],
  },
};
const identity = extra => ({
  data: {
    identity_info: {
      identity_id: 'idn-1',
      identity_type: 'BC_AUTH_TT',
      identity_authorized_bc_id: '7000',
      available_status: 'AVAILABLE',
      ...extra,
    },
  },
});
const leadState = ({
  group = leadGroupRow(),
  row = leadCampaignRow(),
  who = identity(),
  images = true,
  welcome,
} = {}) => [
  {data: {list: [group]}},
  {data: {list: [row]}},
  catalogState({catalog_type: 'GENERIC'}),
  ...(who ? [who] : []),
  ...(images === undefined ? [] : [{data: {images: [{id: 'img-1', is_carousel_usable: images}]}}]),
  ...(welcome ? [welcome] : []),
  cta,
  {data: {adgroup_ads: {adgroup_id: '88', at_limit: false}}},
];
const prereqOk = (body, state) => assert.doesNotThrow(() => tiktokSmartPlusAdPrerequisites(adCall(body), state));
const prereqNo = (body, state, code, field) =>
  assert.throws(
    () => tiktokSmartPlusAdPrerequisites(adCall(body), state),
    e => assertRefused(e, code) && (field === undefined || e.details.field === field),
  );
test('the ads of a lead generic Website ad group with a catalog: posts bound to it, and catalog creatives with the identity read and the end card image checked', () => {
  const postAd = leadAd(
    {
      catalog_creative_toggle: false,
      product_info_enabled: undefined,
      product_info: undefined,
      product_display_field_list: undefined,
    },
    {
      creative_list: [
        {
          creative_info: {
            ad_format: 'SINGLE_VIDEO',
            tiktok_item_id: '9001',
            identity_type: 'TT_USER',
            identity_id: 'tt-1',
          },
        },
      ],
    },
  );
  const post = {
    data: {
      identity_info: {
        identity_id: 'tt-1',
        identity_type: 'TT_USER',
        available_status: 'AVAILABLE',
        can_pull_video: true,
      },
    },
  };
  const posts = {
    data: {identity_id: 'tt-1', identity_type: 'TT_USER', video_details: [{item_id: '9001', item_type: 'VIDEO'}]},
  };
  prereqOk(postAd, [...leadState({who: post, images: undefined}), posts]);
  // catalog creatives: the identity of the carousel, and the end card image
  prereqOk(leadAd(), leadState());
  prereqNo(
    leadAd(),
    leadState({who: identity({available_status: 'UNAVAILABLE'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'creative_list/identity_id',
  );
  prereqNo(
    leadAd(),
    leadState({who: identity({is_gpppa: true})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'creative_list/identity_id',
  );
  prereqNo(leadAd(), leadState({who: null}), 'STATE_TARGET_MISMATCH');
  prereqNo(leadAd(), leadState({images: false}), 'INVALID_TIKTOK_SMART_PLUS_AD', 'creative_list/image_info');
  // a sales-shaped carousel (identity in ad_configuration) is not a lead one
  prereqNo(
    leadAd(
      {
        identity_type: 'BC_AUTH_TT',
        identity_id: 'idn-1',
        identity_authorized_bc_id: '7000',
        product_display_field_list: undefined,
        product_info_enabled: undefined,
        product_info: undefined,
      },
      {creative_list: [{creative_info: {ad_format: 'CATALOG_CAROUSEL', music_info: {music_id: 'music-1'}}}]},
    ),
    leadState(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'creative_list',
  );
  // the lead group needs the end card image and CATALOG product information (judged at the state: the shape leaves them to the group's kind)
  const noImage = leadAd({}, {creative_list: [leadCarousel({image_info: undefined})]});
  prereqNo(noImage, leadState({images: undefined}), 'INVALID_TIKTOK_SMART_PLUS_AD', 'creative_list/image_info');
  prereqNo(
    leadAd({product_info_enabled: undefined, product_info: undefined}),
    leadState(),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'ad_configuration.product_info_enabled',
  );
  // a website and app campaign's carousel may name its Spark identity itself, with generic product information, and needs no end card image (S2-4)
  const wapRow = leadCampaignRow({objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEB_AND_APP'});
  const wapGroup = leadGroupRow({promotion_type: 'WEBSITE', promotion_target_type: undefined});
  prereqOk(noImage, leadState({row: wapRow, group: wapGroup, images: undefined}));
  // ... which a plain website campaign's carousel may not: its identity is in ad_configuration
  prereqNo(
    noImage,
    leadState({
      row: leadCampaignRow({
        objective_type: 'WEB_CONVERSIONS',
        sales_destination: 'WEBSITE',
        catalog_type: 'ECOMMERCE',
      }),
      group: wapGroup,
      images: undefined,
    }),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'creative_list',
  );
  // the campaign must be a lead generic one
  prereqNo(
    leadAd(),
    leadState({row: leadCampaignRow({catalog_type: 'ECOMMERCE'})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'adgroup_id',
  );
  // the review shows the identity where it is, the end card image and the display fields
  const impact = tiktokSmartPlusAdImpact(adCall(leadAd()), leadState());
  assert.equal(impact.catalog_ad.creatives.identity.identity_id, 'idn-1');
  assert.equal(impact.catalog_ad.creatives.end_card_image, 'img-1');
  assert.deepEqual(impact.catalog_ad.creatives.product_display_field_list, ['DESCRIPTION', 'ADDRESS_CITY']);
  // the identity and the image library are read, the identity of the carousel and not ad_configuration's
  const reads = tiktokSmartPlusAdReads({...adCall(leadAd()), accountId: tt});
  assert.ok(reads.some(r => r.path === '/v1.3/identity/info/' && r.query.identity_id === 'idn-1'));
  assert.ok(reads.some(r => r.path === '/v1.3/file/image/ad/search/'));
});
test('the ads of a lead generic Direct Message ad group with a catalog: the welcome message and the SEND_MESSAGE call to action, no landing page; the identity may not manage messages only when TikTok says false', () => {
  const dmGroup = leadGroupRow({
    promotion_type: 'LEAD_GEN_CLICK_TO_TT_DIRECT_MESSAGE',
    promotion_target_type: undefined,
    optimization_goal: 'CLICK',
  });
  const dmAd = (ac = {}, extra = {}) =>
    leadAd(
      {call_to_action_id: undefined, ...ac},
      {
        landing_page_url_list: undefined,
        auto_message_list: [{auto_message_id: '55'}],
        call_to_action_list: [{call_to_action: 'SEND_MESSAGE'}],
        ...extra,
      },
    );
  const welcome = {data: {auto_messages: [{auto_message_id: '55', rejected: false}]}};
  prereqOk(dmAd(), leadState({group: dmGroup, welcome}));
  prereqNo(
    dmAd(),
    leadState({group: dmGroup, welcome, who: identity({can_manage_message: false})}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'creative_list/identity_id',
  );
  // a known TikTok answer only: no can_manage_message in the read refuses nothing
  prereqOk(dmAd(), leadState({group: dmGroup, welcome, who: identity({can_manage_message: true})}));
  // the Direct Message ad's own rules apply: no landing page
  prereqNo(
    dmAd({}, {landing_page_url_list: [{landing_page_url: 'https://shop.example.test/lead'}]}),
    leadState({group: dmGroup, welcome}),
    'INVALID_TIKTOK_SMART_PLUS_AD',
    'landing_page_url_list',
  );
  // it is the write of the ad that is verified: the carousel reads back with its own identity
  const [v] = tiktokSmartPlusAdVerification(adCall(dmAd()), {data: {data: {smart_plus_ad_id: '99'}}});
  assert.equal(v.expected.creative_list[0].identity_id, 'idn-1');
  assert.deepEqual(v.expected.creative_list[0].image_ids, ['img-1']);
});
test('S3 notes of the ad: the COLLAGE count is judged after the catalog’s type rules, and SINGLE_IMAGE with ALL notes a count other than one', () => {
  const group = {
    adgroup_id: '88',
    promotion_type: 'WEBSITE',
    optimization_goal: 'CLICK',
    catalog_id: '7100',
    catalog_authorized_bc_id: '7200',
  };
  const body = ac => ({adgroup_id: '88', ad_configuration: ac});
  const impact = catalogAdImpact(
    body({
      product_specific_type: 'ALL',
      catalog_creative_toggle: true,
      catalog_creative_info: {catalog_media_settings: ['IMAGE'], catalog_carousel_settings: ['SINGLE_IMAGE']},
    }),
    group,
    [catalogState(), {catalog_counts_read_now: {known: true, approved: 5, rejected: 0, processing: 0}}],
  );
  assert.match(impact.catalog_single_image, /exactly one approved product with ALL/);
});

// ---------- r25-smartplus-catalog-4 ----------
const wapRow = campaignRow({sales_destination: 'WEB_AND_APP'});
const appsOf = (...list) => list.map(([app_id, platform]) => ({app_id, platform}));
const discoverWap = (extra, options) =>
  resolveTiktokAttached(createPlan(wapGroup(extra)), stageOf({row: wapRow, ...options}));
test('app_config discovery: one app is filled, several are a choice with every Android x iOS pair, none is refused with the reason, a typed app_config is never read', async () => {
  const seen = [];
  const filled = createPlan(wapGroup({app_config: undefined}));
  const said = await resolveTiktokAttached(filled, stageOf({row: wapRow, apps: appsOf(['777', 'ANDROID']), seen}));
  assert.deepEqual(filled.body.app_config, [{app_id: '777'}]);
  assert.match(said.message, /found automatically/);
  // each platform once: 777, 888 and "both"; the count is of apps
  await assert.rejects(
    discoverWap({app_config: undefined}, {apps: appsOf(['777', 'ANDROID'], ['888', 'IOS'])}),
    e =>
      e.code === 'TIKTOK_APP_CHOICE_REQUIRED' &&
      e.details.field === 'app_config' &&
      /This account has 2 /.test(e.message) &&
      e.details.candidates.map(c => c.id).join() === '777,888,777+888' &&
      JSON.stringify(e.details.candidates[2].next_call).includes('"888"'),
  );
  // two Android apps and one iOS: each alone and the two pairs
  await assert.rejects(
    discoverWap({app_config: undefined}, {apps: appsOf(['777', 'ANDROID'], ['778', 'ANDROID'], ['888', 'IOS'])}),
    e => e.details.candidates.map(c => c.id).join() === '777,778,888,777+888,778+888',
  );
  // none
  await assert.rejects(
    discoverWap({app_config: undefined}, {apps: []}),
    e =>
      assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') &&
      e.details.field === 'app_config' &&
      /TikTok lists no app/.test(e.message),
  );
  // a row without a usable app_id: never a fill from a list that was not read whole
  await assert.rejects(
    discoverWap(
      {app_config: undefined},
      {
        apps: [
          {app_id: '777', platform: 'ANDROID'},
          {app_id: 'x y', platform: 'IOS'},
        ],
      },
    ),
    e => e.code === 'TIKTOK_APP_CHOICE_REQUIRED' && /no usable app ID/.test(e.message),
  );
  // typed: nothing is read for apps
  const typedSeen = [];
  await discoverWap({}, {apps: appsOf(['777', 'ANDROID']), seen: typedSeen});
  assert.ok(!typedSeen.includes('/v1.3/app/list/'));
  // a website campaign that is no WEB_AND_APP one: no app read
  const plainSeen = [];
  await resolveTiktokAttached(
    createPlan(wapGroup({app_config: undefined})),
    stageOf({
      row: campaignRow(),
      apps: appsOf(['777', 'ANDROID']),
      seen: plainSeen,
      catalogs: [attachedCatalog('7100', '7200', 'Shop')],
      types: {7100: 'ECOM'},
    }),
  );
  assert.ok(!plainSeen.includes('/v1.3/app/list/'));
});
test('a typed catalog_id with a goal other than CONVERT or VALUE adds no campaign read for app_config', async () => {
  const seen = [];
  await resolveTiktokAttached(createPlan(webGroup({})), stageOf({row: wapRow, apps: appsOf(['777', 'ANDROID']), seen}));
  assert.ok(!seen.includes('/v1.3/smart_plus/campaign/get/'), seen.join());
});
test('one resolve reads the campaign once for discovery and the app_config fill', async () => {
  const seen = [];
  await discoverWap({app_config: undefined}, {apps: appsOf(['777', 'ANDROID']), seen});
  assert.equal(seen.filter(p => p === '/v1.3/smart_plus/campaign/get/').length, 1);
});
test('a Business Center the login has no access to is skipped; any other failed one is named with TikTok’s own code and message', async () => {
  const asset = {
    id: '7100',
    providerId: '7100',
    name: 'Shop',
    parentId: tt,
    containerId: '7200',
    proof: '/v1.3/bc/asset/get/',
  };
  const doc = diagnostics => ({groups: [{kind: 'catalogs', complete: false, assets: [asset], diagnostics}]});
  const q = {kind: 'catalogs', account_id: tt};
  const denied = {
    code: 'PROVIDER_ACCESS_DENIED',
    container_denied: true,
    parent_id: '7299',
    provider: {code: '40001', message: 'No permission'},
  };
  assert.equal(attachedFrom(doc([denied]), 'tiktok_native_action', q).state, 'read');
  // a denial that is not of the Business Center's own catalog list (a catalog's assignment read, or another provider's diagnostic) leaves the list incomplete,
  // also when its parent_id is the container of a kept asset: never an automatic fill from it
  const partly = {
    code: 'PROVIDER_ACCESS_DENIED',
    parent_id: '7200',
    provider: {code: '40001', message: 'No permission'},
  };
  assert.equal(attachedFrom(doc([partly]), 'tiktok_native_action', q).state, 'incomplete');
  assert.equal(attachedFrom(doc([{...partly, parent_id: '7299'}]), 'tiktok_native_action', q).state, 'incomplete');
  const broken = {code: 'PLATFORM_ERROR', parent_id: '7298', provider: {code: '50000', message: 'synthetic failure'}};
  const mixed = attachedFrom(doc([denied, broken]), 'tiktok_native_action', q);
  assert.equal(mixed.state, 'incomplete');
  assert.deepEqual(mixed.where, ['7298']);
  assert.deepEqual(mixed.failures, [{container: '7298', code: '50000', message: 'synthetic failure'}]);
  // the refusal carries the details
  await assert.rejects(
    discover(webGroup(noCatalogIds), {
      catalogs: [],
      state: 'incomplete',
      reasons: ['PLATFORM_ERROR'],
      failures: mixed.failures,
      where: mixed.where,
    }),
    e => /Business Center 7298/.test(e.message) && e.details.failed_business_centers?.[0]?.code === '50000',
  );
});
test('r25-tiktok-error-truths F2: a Business Center that cannot hold catalogs is skipped and reported, not a failed read; a real failure still is', async () => {
  const asset = {
    id: '7100',
    providerId: '7100',
    name: 'Shop',
    parentId: tt,
    containerId: '7200',
    proof: '/v1.3/bc/asset/get/',
  };
  const refusal =
    'asset_type: value is not one of the allowed values, value is CATALOG ,correct is MANAGED_BUSINESS_ACCOUNT, TT_ACCOUNT';
  const skip = {container: '7299', code: '40002', message: refusal};
  const q = {kind: 'catalogs', account_id: tt};
  const group = extra => ({groups: [{kind: 'catalogs', complete: true, assets: [asset], skipped: [skip], ...extra}]});
  // a complete group with a skipped container is read, names the skip, and has no failures
  const read = attachedFrom(group(), 'tiktok_native_action', q);
  assert.equal(read.state, 'read');
  assert.deepEqual(read.skipped, [skip]);
  assert.equal(read.failures, undefined);
  // a real failure beside it is still incomplete, with the failure and the skip both named
  const broken = {
    code: 'PLATFORM_ERROR',
    retryable: true,
    parent_id: '7298',
    provider: {code: '50000', message: 'synthetic failure'},
  };
  const mixed = attachedFrom(group({complete: false, diagnostics: [broken]}), 'tiktok_native_action', q);
  assert.equal(mixed.state, 'incomplete');
  assert.deepEqual(mixed.failures, [{container: '7298', code: '50000', message: 'synthetic failure', retryable: true}]);
  assert.deepEqual(mixed.skipped, [skip]);
  // the skip alone: the one catalog is filled, and the skip is no refusal
  const filledPlan = createPlan(webGroup(noCatalogIds));
  await resolveTiktokAttached(
    filledPlan,
    stageOf({catalogs: [attachedCatalog('7100', '7200', 'Shop')], types: {7100: 'ECOM'}, skipped: [skip]}),
  );
  assert.equal(filledPlan.body.catalog_id, '7100');
  // nothing held and one Business Center skipped: the answer is "none of that kind, how to create one", with the skip in the details, not the incomplete-list refusal
  await assert.rejects(
    discover(webGroup(noCatalogIds), {catalogs: [], skipped: [skip]}),
    e =>
      assertRefused(e, 'RESOURCE_SCOPE_REQUIRED') &&
      /TikTok lists no catalog of that kind for this advertiser/.test(e.message) &&
      /Create a catalog of type ECOM/.test(e.message) &&
      !/could not be read/.test(e.message) &&
      e.details.skipped_business_centers?.[0]?.code === '40002' &&
      e.details.skipped_business_centers[0].container === '7299' &&
      e.details.failed_business_centers === undefined,
  );
  // a real failure (TikTok's 50000) still gives the incomplete-list refusal with TikTok's code and message, and the skip beside it
  await assert.rejects(
    discover(webGroup(noCatalogIds), {
      catalogs: [],
      state: 'incomplete',
      reasons: ['PLATFORM_ERROR'],
      where: mixed.where,
      failures: mixed.failures,
      skipped: [skip],
    }),
    e =>
      /Business Center 7298/.test(e.message) &&
      /could not be read to the end \(Business Center 7298\) \(PLATFORM_ERROR\)/.test(e.message) &&
      // 50000 is TikTok's own outage: a later Sync can fix it, so the Sync sentence stays
      /Sync the login in Connections and try again/.test(e.message) &&
      e.details.failed_business_centers?.[0]?.code === '50000' &&
      e.details.failed_business_centers[0].message === 'synthetic failure' &&
      e.details.skipped_business_centers?.length === 1,
  );
});
test('S3-G (r25-error-leftovers): a retryable failure in row 6, past the five rows `failures` keeps, still says a Sync can help', async () => {
  const row = (n, extra = {}) => ({
    code: 'PLATFORM_ERROR',
    parent_id: String(7300 + n),
    provider: {code: '40002', message: 'synthetic'},
    ...extra,
  });
  const only = [1, 2, 3, 4, 5]
    .map(n => row(n))
    .concat(row(6, {retryable: true, provider: {code: '50000', message: 's'}}));
  const q = {kind: 'catalogs', account_id: tt};
  const look = diagnostics =>
    attachedFrom({groups: [{kind: 'catalogs', complete: false, assets: [], diagnostics}]}, 'tiktok_native_action', q);
  const late = look(only);
  assert.equal(late.failures.length, 5);
  assert.ok(!late.failures.some(f => f.retryable), 'the cap hides the retryable row');
  assert.equal(late.retryable, true);
  assert.equal(look(only.slice(0, 5)).retryable, undefined);
  const group = webGroup(noCatalogIds);
  await assert.rejects(
    discover(group, {
      catalogs: [],
      state: 'incomplete',
      reasons: late.reasons,
      failures: late.failures,
      where: late.where,
      retryable: late.retryable,
    }),
    e => /Sync the login in Connections and try again/.test(e.message) && !/would read the same answer/.test(e.message),
  );
  // the same five rows without the sixth: a Sync reads the same answer again
  const none = look(only.slice(0, 5));
  await assert.rejects(
    discover(group, {
      catalogs: [],
      state: 'incomplete',
      reasons: none.reasons,
      failures: none.failures,
      where: none.where,
    }),
    e => /would read the same answer/.test(e.message) && !/Sync the login/.test(e.message),
  );
});
test('catalog_creative_info edit: only the read’s set sub-keys are restated and only what the caller sent is judged', () => {
  const read = {
    product_specific_type: 'ALL',
    call_to_action_id: '700',
    catalog_creative_toggle: true,
    catalog_creative_info: {
      catalog_media_settings: ['VIDEO', 'IMAGE'],
      catalog_template_video_id: '',
      catalog_carousel_settings: [],
    },
  };
  const merged = restateConfiguration(
    read,
    {catalog_creative_info: {catalog_media_settings: ['VIDEO']}},
    {ad: '1', push: false},
  ).config;
  assert.deepEqual(merged.catalog_creative_info, {catalog_media_settings: ['VIDEO']});
  assert.deepEqual(changedKeyViolations(read, merged), []);
  // a value the read returned and AMCP does not know is no reason to refuse an edit of another sub-key
  const multi = {...read, catalog_creative_info: {catalog_media_settings: ['MULTI_SHOW']}};
  const same = restateConfiguration(
    multi,
    {catalog_creative_info: {catalog_template_video_id: '55'}},
    {ad: '1', push: false},
  ).config;
  assert.ok(changedKeyViolations(multi, same).every(v => !/catalog_media_settings lists/.test(v.message)));
  // MULTI_SHOW is in the update page's enum: an edit that keeps it among up to four values is no body error
  const four = {...multi, catalog_creative_info: {catalog_media_settings: ['MULTI_SHOW', 'VIDEO']}};
  assert.deepEqual(changedKeyViolations(multi, four), []);
  // an empty media list is the page's limit
  assert.equal(
    changedKeyViolations(multi, {...multi, catalog_creative_info: {catalog_media_settings: []}})[0].alternatives[0]
      .kind,
    'api_limit',
  );
});
