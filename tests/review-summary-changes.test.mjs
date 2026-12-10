import test from 'node:test';
import assert from 'node:assert/strict';
import {googleReconcileFixture} from './helpers/google-reconcile-fixture.mjs';
import {applyExecutionRisk} from '../dist/src/execution-risk.js';
import {normalizeAccount} from '../dist/src/scope.js';
import {ratioField, readableAmount} from '../dist/src/budget-units.js';
import {reviewSummary} from '../dist/src/review-summary.js';

/**
 * R2.5 package r25-approval-fields (the owner's friction report of 2026-11-25, B6): a single write's review read "Update 1 456 in account 111;
 * daily_budget 456050" (the id for the object, raw cents, no dates), and its "Before" data listed ids without names. The line names the object, the
 * field and the value it is given, with the value the review read for it (old → new), money in the account's currency; the objects whose names the
 * review read are listed with their ids. The exact native request below the line stays the authority. Everything is synthetic and local.
 */
let tenants = 0;
function compiler(t) {
  const f = googleReconcileFixture({tenant: 'review-changes-' + ++tenants});
  t.after(() => f.store.close());
  const svc = f.service;
  return (gateway, args, account = '123') => {
    const delegated = svc.registry.tools.get(gateway)?.mode === 'delegated',
      input = structuredClone(args);
    if (svc.registry.acceptsArgument(gateway, 'account_id', delegated ? input.operation : undefined)) {
      const id = normalizeAccount(gateway, account);
      if (delegated) input.arguments = {...input.arguments, account_id: id};
      else input.account_id = id;
    }
    svc.registry.validate(gateway, input, svc.options);
    return applyExecutionRisk(
      delegated ? svc.delegatedCompiler.compile(gateway, input) : svc.compiler.compile(gateway, input, svc.options),
    );
  };
}
const adSet = (compile, payload) =>
  compile('meta_native_action', {action: 'meta_ad_set_id_update', path_params: {ad_set_id: '456'}, payload}, 'act_111');

test('a Meta ad set update names the ad set, its field, and old → new, with the budget in the account currency', t => {
  const compile = compiler(t),
    plan = adSet(compile, {daily_budget: '456050', end_time: '2026-12-06T23:59:00+0300'}),
    state = [
      {id: 'act_111', name: 'Acme', currency: 'USD'},
      {
        id: '456',
        name: 'Spring promo',
        daily_budget: '400000',
        end_time: '2026-11-30T23:59:00+0300',
        status: 'ACTIVE',
      },
    ],
    s = reviewSummary(plan, state);
  assert.equal(
    s.text,
    'Update 1 ad set in account Acme (111): ad set "Spring promo" (456): daily_budget 4000.00 → 4560.50 USD (456050 1/100 USD), end_time 2026-11-30T23:59:00+0300 → 2026-12-06T23:59:00+0300.',
  );
  assert.deepEqual(s.changes, [
    {
      object: 'ad set "Spring promo"',
      id: '456',
      field: 'daily_budget',
      old: '400000',
      new: '456050',
      shown: '4000.00 → 4560.50 USD',
    },
    {
      object: 'ad set "Spring promo"',
      id: '456',
      field: 'end_time',
      old: '2026-11-30T23:59:00+0300',
      new: '2026-12-06T23:59:00+0300',
    },
  ]);
  assert.deepEqual(s.objects, [{id: '456', name: 'Spring promo'}]);
  // The fields the line always had are as they were, and the authority sentence is kept.
  assert.deepEqual(s.money, [
    {field: '/daily_budget', native: '456050', native_unit: '1/100 USD', amount: '4560.50', currency: 'USD'},
  ]);
  assert.match(s.authority, /exact native request below is what is sent/);
});

test('an account the review did not read is known by what AMCP stored of it: its currency, never a guess', t => {
  const compile = compiler(t),
    plan = adSet(compile, {daily_budget: '456050', end_time: '2026-12-06T23:59:00+0300'}),
    stored = reviewSummary(plan, [], {name: 'Acme', currency: 'USD'}),
    none = reviewSummary(plan, []);
  assert.equal(
    stored.text,
    'Update 1 ad set in account Acme (111): ad set (456): daily_budget 4560.50 USD (456050 1/100 USD), end_time 2026-12-06T23:59:00+0300.',
  );
  // Without a currency Meta's cents are not converted: the value stays what it was sent as, and no old value or name is invented.
  assert.equal(
    none.text,
    'Update 1 ad set in account 111: ad set (456): daily_budget 456050, end_time 2026-12-06T23:59:00+0300.',
  );
  assert.equal(none.objects, undefined);
  assert.equal(none.money[0].amount, undefined);
  assert.ok(
    none.changes.every(r => r.old === undefined),
    'a value the review did not read is omitted, never "unknown"',
  );
  // What the review read of the account wins over what was stored.
  const read = reviewSummary(plan, [{id: 'act_111', currency: 'EUR'}], {currency: 'USD'});
  assert.match(read.text, /daily_budget 4560\.50 EUR/);
});

test('a Google budget is in the account currency the account is stored with, where the review read no customer', t => {
  const compile = compiler(t),
    plan = compile('google_ads_native_action', {
      action: 'UPDATE_CAMPAIGN_BUDGET',
      payload: {
        operations: [
          {
            update: {resource_name: 'customers/123/campaignBudgets/9', amount_micros: '203040000'},
            update_mask: 'amount_micros',
          },
        ],
      },
    });
  assert.equal(
    reviewSummary(plan, []).text,
    'Update 1 campaign budget in account 123: campaign budget (9): amount_micros 203.04 in account currency (203040000 micros).',
  );
  assert.equal(
    reviewSummary(
      plan,
      [{resourceName: 'customers/123/campaignBudgets/9', name: 'Main budget', amountMicros: '150000000'}],
      {currency: 'USD'},
    ).text,
    'Update 1 campaign budget in account 123: campaign budget "Main budget" (9): amount_micros 150.00 → 203.04 USD (203040000 micros).',
  );
});

test('a value that stays what it is says so, and a request that changes many objects names the first three and counts the rest', t => {
  const compile = compiler(t),
    same = reviewSummary(
      adSet(compile, {daily_budget: '400000'}),
      [{id: '456', name: 'Spring promo', daily_budget: '400000'}],
      {
        currency: 'USD',
      },
    );
  assert.equal(
    same.text,
    'Update 1 ad set in account 111: ad set "Spring promo" (456): daily_budget 4000.00 USD (400000 1/100 USD) (unchanged).',
  );
  const pause = compile('tiktok_native_action', {
    action: 'tiktok_adgroup_status_update',
    payload: {advertiser_id: '123', adgroup_ids: ['1', '2', '3', '4', '5'], operation_status: 'DISABLE'},
  });
  assert.equal(
    reviewSummary(pause, []).text,
    'Update 5 ad groups in account 123: ad group (1, 2, 3 and 2 more): operation_status DISABLE.',
  );
  const records = compile('microsoft_ads_native_action', {
    action: 'UpdateCampaigns',
    payload: {Campaigns: Array.from({length: 12}, (_, i) => ({Id: String(100 + i), Status: 'Paused'}))},
  });
  const s = reviewSummary(records, []);
  assert.equal(s.text, 'Update 12 campaigns in account 123: campaign (100, 101, 102 and 9 more): Status Paused.');
  assert.ok(Buffer.byteLength(JSON.stringify(s)) < 1024, 'a summary stays small beside the request it summarizes');
});

// The review of 2026-11-26 (S4): a request that deletes one object and changes another said nothing of the deletion.
test('a request that changes one object and deletes another says deleted of the second; one that only deletes is its head and the ids it names', t => {
  const compile = compiler(t),
    mixed = compile('google_ads_native_action', {
      action: 'UPDATE_CAMPAIGN',
      payload: {
        operations: [
          {update: {resource_name: 'customers/123/campaigns/1', status: 'PAUSED'}, update_mask: 'status'},
          {remove: 'customers/123/campaigns/2'},
        ],
      },
    }),
    only = compile('google_ads_native_action', {
      action: 'REMOVE_CAMPAIGN',
      payload: {operations: [{remove: 'customers/123/campaigns/2'}, {remove: 'customers/123/campaigns/3'}]},
    });
  assert.equal(
    reviewSummary(mixed, []).text,
    'Change 2 campaigns in account 123: campaign (1): status PAUSED; campaign (2): deleted.',
  );
  assert.equal(reviewSummary(only, []).text, 'Remove 2 campaigns in account 123: campaign (2, 3).');
});

// The review of 2026-11-26 (S3-4): the line dropped the native unit of an amount it could not convert (Reddit's goal_value is microcurrency, and the field is
// not named for it), and read a decimal number (Microsoft's DailyBudget: 12.5) as no amount at all.
test('an amount in a documented unit that the line cannot convert keeps the unit, and a decimal number is converted', t => {
  const compile = compiler(t),
    reddit = reviewSummary(
      {
        gateway: 'reddit_native_action',
        action: 'reddit_campaign_update',
        method: 'PATCH',
        path: '/api/v3/ad_accounts/123/campaigns/456',
        query: {},
        body: {data: {goal_value: 5000000, configured_status: 'PAUSED'}},
        headers: {},
        readOnly: false,
        destructive: false,
        requiresConfirmation: true,
        accountId: '123',
        evidence: '',
        warnings: [],
      },
      [{id: '456', goal_value: 3000000}],
    ),
    decimal = reviewSummary(
      compile('microsoft_ads_native_action', {
        action: 'UpdateCampaigns',
        payload: {Campaigns: [{Id: '1', DailyBudget: 12.5}]},
      }),
      [],
    );
  assert.equal(
    reddit.text,
    'Update 1 campaign in account 123: campaign (456): goal_value 3000000 → 5000000 microcurrency, configured_status PAUSED.',
  );
  assert.equal(
    decimal.text,
    'Update 1 campaign in account 123: campaign (1): DailyBudget 12.50 in account currency (12.5 account currency).',
  );
  assert.deepEqual(decimal.changes, [
    {object: 'campaign', id: '1', field: 'DailyBudget', new: 12.5, shown: '12.50 in account currency'},
  ]);
  assert.deepEqual(decimal.money, [
    {field: '/Campaigns/0/DailyBudget', native: 12.5, native_unit: 'account currency', amount: '12.50'},
  ]);
});

// The review of 2026-11-26 (S2-2, B6 too): the review line reads an update under its mask, as the rows do.
test('a DV360 update under its updateMask names the masked fields only, a clear as set to nothing', t => {
  const compile = compiler(t),
    plan = compile('dv360_native_action', {
      action: 'DV360_ADVERTISERS_CAMPAIGNS_PATCH',
      params: {advertiserId: '123', campaignId: '1', updateMask: 'displayName,campaignFlight.plannedDates.endDate'},
      body: {displayName: 'N', entityStatus: 'ENTITY_STATUS_PAUSED'},
    });
  assert.equal(
    reviewSummary(plan, []).text,
    'Update 1 campaign in account 123: campaign (1): campaignFlight.plannedDates.endDate null, displayName N.',
  );
});

test('a patch-shaped and a mask-shaped update read the values the review read', t => {
  const compile = compiler(t),
    patch = reviewSummary(
      compile('snapchat_native_action', {
        action: 'snapchat_campaign_update',
        params: {ad_account_id: '123', campaign_id: 'c1'},
        body: [
          {op: 'replace', path: '/status', value: 'PAUSED'},
          {op: 'replace', path: '/daily_budget_micro', value: 62500000},
        ],
      }),
      [{id: 'c1', name: 'Brand', status: 'ACTIVE', daily_budget_micro: 50000000}],
      {currency: 'EUR'},
    ),
    mask = reviewSummary(
      compile('google_ads_native_action', {
        action: 'UPDATE_CAMPAIGN',
        payload: {
          operations: [{update: {resource_name: 'customers/123/campaigns/5', status: 'PAUSED'}, update_mask: 'status'}],
        },
      }),
      [{results: [{campaign: {resourceName: 'customers/123/campaigns/5', status: 'ENABLED', name: 'Brand'}}]}],
    );
  assert.equal(
    patch.text,
    'Update 1 campaign in account 123: campaign "Brand" (c1): daily_budget_micro 50.00 → 62.50 EUR (62500000 micros), status ACTIVE → PAUSED.',
  );
  assert.equal(mask.text, 'Update 1 campaign in account 123: campaign "Brand" (5): status ENABLED → PAUSED.');
  assert.deepEqual(mask.status, [{field: '/operations/0/update/status', from: 'ENABLED', to: 'PAUSED'}]);
});

// r25-google-rmf-fixes-3 (2026-12-10, the owner's live run): the line for a portfolio strategy update said "target_roas.target_roas 3 micros". A ROAS target is a
// ratio (3 means 300%), a bid modifier is a multiplier: the platform's money unit (micros) is no unit of either, and a value that is neither money nor in that
// unit is never said in it. The amount beside them, which is micros, keeps its unit.
test('a ratio field (a ROAS target, a bid modifier) is not said in the money unit of its platform', t => {
  const compile = compiler(t),
    google = (action, update, update_mask) =>
      compile('google_ads_native_action', {action, payload: {operations: [{update, update_mask}]}}),
    strategy = google(
      'UPDATE_BIDDING_STRATEGY',
      {resource_name: 'customers/123/biddingStrategies/9', target_roas: {target_roas: 3}},
      'target_roas.target_roas',
    ),
    campaign = google(
      'UPDATE_CAMPAIGN',
      {resource_name: 'customers/123/campaigns/5', maximize_conversion_value: {target_roas: 2.5}},
      'maximize_conversion_value.target_roas',
    ),
    modifier = google(
      'UPDATE_AD_GROUP_BID_MODIFIER',
      {resource_name: 'customers/123/adGroupBidModifiers/5~6', bid_modifier: 1.2},
      'bid_modifier',
    ),
    both = google(
      'UPDATE_BIDDING_STRATEGY',
      {
        resource_name: 'customers/123/biddingStrategies/9',
        target_roas: {target_roas: 3, cpc_bid_ceiling_micros: '5000000'},
      },
      'target_roas.target_roas,target_roas.cpc_bid_ceiling_micros',
    );
  assert.equal(
    reviewSummary(strategy, []).text,
    'Update 1 biddingStrategies in account 123: biddingStrategies (9): target_roas.target_roas 3.',
  );
  assert.equal(
    reviewSummary(campaign, []).text,
    'Update 1 campaign in account 123: campaign (5): maximize_conversion_value.target_roas 2.5.',
  );
  assert.equal(
    reviewSummary(modifier, []).text,
    'Update 1 adGroupBidModifiers in account 123: adGroupBidModifiers (5~6): bid_modifier 1.2.',
  );
  for (const plan of [strategy, campaign, modifier]) {
    const s = reviewSummary(plan, []);
    assert.ok(!/micros|account currency/.test(JSON.stringify(s)), 'a ratio has no money unit: ' + JSON.stringify(s));
    assert.ok(
      (s.money ?? []).every(m => m.native_unit === undefined && m.amount === undefined),
      JSON.stringify(s.money),
    );
  }
  // The amount of the same request keeps its unit and its conversion; the ratio beside it does not take them.
  const mixed = reviewSummary(both, []);
  assert.match(mixed.text, /target_roas\.cpc_bid_ceiling_micros 5\.00 in account currency \(5000000 micros\)/);
  assert.match(mixed.text, /target_roas\.target_roas 3(?!\.| micros| in account)/);
  assert.deepEqual(
    mixed.money.map(m => [m.field.split('/').at(-1), m.native_unit]),
    [['cpc_bid_ceiling_micros', 'micros']],
  );
});

// The same guard sits in readableAmount, which the approval card calls too (src/plan-approval.ts): a platform that counts the account currency, and Meta with its currency
// offset, never turn a ratio into an amount of money either, while an amount through the same call still converts.
test('readableAmount gives no amount for a ratio field on any platform, and an amount still converts', () => {
  for (const gateway of [
    'google_ads_native_action',
    'microsoft_ads_native_action',
    'linkedin_native_action',
    'apple_ads_native_action',
    'meta_native_action',
  ])
    for (const [field, native] of [
      ['target_roas', '3000000'],
      ['bidModifier', '3'],
      ['roas_average_floor', '10000'],
    ])
      assert.equal(readableAmount(gateway, field, native, 'USD'), undefined, gateway + ' ' + field);
  assert.deepEqual(readableAmount('microsoft_ads_native_action', 'DailyBudget', '12.5', 'USD'), {
    amount: '12.50',
    unit: 'account currency',
    currency: 'USD',
  });
  assert.equal(readableAmount('meta_native_action', 'daily_budget', '10000', 'USD')?.amount, '100.00');
  assert.deepEqual(
    [ratioField('daily_budget'), ratioField('TargetRoas'), ratioField('target_roas')],
    [false, true, true],
  );
});

test('no secret and no person is in the line or its rows: a token, an email field and a customer list', t => {
  const compile = compiler(t),
    token = 'abcdefghijklmnopqrstuvwxyz0123456789',
    leaky = reviewSummary(adSet(compile, {name: 'Bearer ' + token, email: 'owner@example.com'}), []),
    list = reviewSummary(
      compile(
        'meta_native_action',
        {
          action: 'meta_custom_audience_id_users_create',
          path_params: {custom_audience_id: '77'},
          payload: {schema: ['EMAIL'], data: [['someone@example.com']]},
        },
        'act_111',
      ),
      [],
    );
  for (const s of [leaky, list]) {
    const all = JSON.stringify(s);
    assert.ok(!all.includes(token) && !all.includes('example.com'), all);
  }
  assert.match(leaky.text, /name Bearer \[REDACTED\], email \[personal data\]/);
  assert.deepEqual(list.changes, [{object: 'users', field: 'people', new: 'withheld: personal data'}]);
  // A name and a value the review read are shown as the review shows its before-state: a credential shape or a person in them is hidden too, and a
  // long one is clipped (Ruling 16: the default view of a step never held the hidden value).
  const read = reviewSummary(adSet(compile, {name: 'Renamed'}), [
    {id: '456', name: 'Win now &password=hunter2 b c', owner: 'a@b.co'},
  ]);
  assert.ok(!JSON.stringify(read).includes('hunter2'), read.text);
  assert.match(
    read.text,
    /ad set "Win now &password=\[REDACTED\] b c" \(456\): name Win now &password=\[REDACTED\] b c → Renamed/,
  );
  // The shapes no word around them names, and a phone number under a phone-named field (S3-3 of the review of 2026-11-26), are hidden in the line too.
  const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    shapes = reviewSummary(adSet(compile, {name: 'AKIAIOSFODNN7EXAMPLE', description: jwt, phone: '0501234567'}), [
      {id: '456', name: 'Was 1//0gAbCdEfGhIjKlMnOpQrStUvWxYz-0123456789', phone: '050 123 4567'},
    ]);
  for (const secret of [jwt, 'AKIAIOSFODNN7EXAMPLE', '1//0gAbCdEf', '0501234567', '050 123 4567'])
    assert.ok(!JSON.stringify(shapes).includes(secret), secret + ': ' + shapes.text);
  assert.match(
    shapes.text,
    /ad set "Was \[REDACTED\]" \(456\): name Was \[REDACTED\] → \[REDACTED\], description \[REDACTED\]/,
  );
  const long = reviewSummary(adSet(compile, {name: 'Renamed'}), [{id: '456', name: 'N'.repeat(300)}]);
  assert.ok(long.objects[0].name.length <= 60, String(long.objects[0].name.length));
  assert.ok(long.changes[0].old.length <= 80);
});

test('a request whose entity the summary cannot name says what it always said: the head, the money and the statuses', () => {
  // A Google service named like a member of every object (the ledger's `constructor`) is no entity of the summary's: it has no rows, no throw, and
  // the line is the head with its money and status as it was before the rows.
  const plan = {
    gateway: 'google_ads_native_action',
    action: 'x',
    method: 'POST',
    path: '/v25/customers/1/constructor:mutate',
    query: {},
    body: {daily_budget: 500, status: 'PAUSED'},
    headers: {},
    readOnly: false,
    destructive: false,
    requiresConfirmation: false,
    accountId: '123',
    evidence: '',
    warnings: [],
  };
  const s = reviewSummary(plan, []);
  assert.match(s.text, /^Change 1 .+ in account 123; daily_budget 500 micros; status PAUSED\.$/s);
  assert.equal(s.changes, undefined);
  assert.deepEqual(s.status, [{field: '/status', to: 'PAUSED'}]);
});
