import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.js';
import {Registry} from '../src/catalog.js';
import {MirrorService} from '../src/service.js';
import {NativeTransport} from '../src/transport.js';
import {saveSpendPolicy} from '../src/spend-policy.js';
import type {Actor, JsonObject} from '../src/types.js';
import {assertRefused} from './helpers/assert-refused.js';

/**
 * The owner's item 5 and decision 1 (2026-09-29): a Google build is all or nothing. One reviewed googleAds:mutate
 * creates the budget, the paused campaign, its targeting, ad groups, keywords and ads; Google applies all of it or
 * none (pinned v25 contract: partialFailure false), and AMCP reads every created resource back.
 */
const google = 'google_ads_native_action',
  actor: Actor = {tenantId: 'atomic', userId: 'operator', role: 'operator'},
  admin: Actor = {...actor, role: 'admin'};
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
// Google reads either JSON spelling; the compiled request uses camelCase.
const snakeKeys = (v: unknown): any =>
  Array.isArray(v)
    ? v.map(snakeKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v).map(([k, x]) => [k.replace(/[A-Z]/g, c => '_' + c.toLowerCase()), snakeKeys(x)]),
        )
      : v;
/**
 * r25-field-gverify (2026-11-19, the field report on Google ads): Google answers every headline and description of an ad it
 * holds with two fields of its own that nothing sent (v25 AdTextAsset: assetPerformanceLabel and policySummaryInfo), here as
 * a text asset still in review looks, in Google's own JSON spelling. The read-back of a created ad was exactly what the build
 * had created, so no test of this file read a text list the way Google returns it (the same helper is in campaign-clone.test.ts).
 */
const googleFindings = {
  assetPerformanceLabel: 'PENDING',
  policySummaryInfo: {reviewStatus: 'REVIEW_IN_PROGRESS', approvalStatus: 'UNKNOWN'},
};
const asGoogleAnswers = (row: JsonObject): JsonObject => {
  const rsa = row.ad?.responsive_search_ad;
  if (!rsa) return row;
  const decorated = (assets: JsonObject[] = []) => assets.map(asset => ({...asset, ...googleFindings}));
  return {
    ...row,
    ad: {
      ...row.ad,
      responsive_search_ad: {...rsa, headlines: decorated(rsa.headlines), descriptions: decorated(rsa.descriptions)},
    },
  };
};
const resultKey: Record<string, string> = {
  campaign_budget_operation: 'campaignBudgetResult',
  campaign_operation: 'campaignResult',
  campaign_criterion_operation: 'campaignCriterionResult',
  ad_group_operation: 'adGroupResult',
  ad_group_criterion_operation: 'adGroupCriterionResult',
  ad_group_ad_operation: 'adGroupAdResult',
};
const collection: Record<string, string> = {
  campaign_budget_operation: 'campaignBudgets',
  campaign_operation: 'campaigns',
  campaign_criterion_operation: 'campaignCriteria',
  ad_group_operation: 'adGroups',
  ad_group_criterion_operation: 'adGroupCriteria',
  ad_group_ad_operation: 'adGroupAds',
};
// `tamper` (package r25-m3-live, F1): what a read-back of a created resource answers differently from what it holds, as Google does it
// (a non-shared budget carries the name of the campaign that uses it); it is given the stored row and its name, and changes nothing by default.
function setup({
  reject = false,
  existing = 'PAUSED',
  tamper,
}: {reject?: boolean; existing?: string; tamper?: (row: JsonObject, name: string) => JsonObject} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 58).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'g',
      tenantId: actor.tenantId,
      gateway: google,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const created = new Map<string, JsonObject>(),
    mutates: JsonObject[] = [],
    adReadBacks: JsonObject[] = [],
    queries: string[] = [];
  let next = 100;
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async (url, init) => {
        const body = snakeKeys(JSON.parse(String(init?.body))),
          path = new URL(String(url)).pathname;
        if (path.endsWith('googleAds:search')) {
          const q = String(body.query);
          queries.push(q);
          if (/ FROM customer /.test(q + ' '))
            return Response.json({results: [{customer: {id: '123', currencyCode: 'USD', timeZone: 'UTC'}}]});
          const from = / FROM ([a-z_]+)/.exec(q)![1]!,
            names = [...q.matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]!);
          // An existing campaign the build can add to.
          if (from === 'campaign' && names[0] === 'customers/123/campaigns/77')
            return Response.json({
              results: [
                {
                  campaign: {
                    resourceName: names[0],
                    status: existing,
                    campaignBudget: 'customers/123/campaignBudgets/7',
                  },
                },
              ],
            });
          // What a build created, read back as Google answers: an ad's text assets carry Google's own findings.
          return Response.json({
            results: names
              .filter(n => created.has(n))
              .map(n => {
                const row = {
                  ...(from === 'ad_group_ad' ? asGoogleAnswers(created.get(n)!) : created.get(n)!),
                  ...(tamper?.(created.get(n)!, n) ?? {}),
                };
                if (from === 'ad_group_ad') adReadBacks.push(row);
                return {[camel(from)]: row};
              }),
          });
        }
        assert.ok(path.endsWith('/googleAds:mutate'), path);
        mutates.push(body);
        if (reject)
          return Response.json(
            {error: {code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.'}},
            {status: 400},
          );
        // Google applies the whole request, resolving temporary names to the IDs it allocates.
        const names = new Map<string, string>(),
          real = (v: unknown): unknown =>
            typeof v === 'string' && names.has(v)
              ? names.get(v)
              : Array.isArray(v)
                ? v.map(real)
                : v && typeof v === 'object'
                  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, real(x)]))
                  : v;
        return Response.json({
          mutateOperationResponses: body.mutate_operations.map((op: JsonObject) => {
            const key = Object.keys(op)[0]!,
              {resource_name: temp, ...record} = op[key].create,
              kind = collection[key]!,
              id = String(next++),
              parent = record.ad_group ?? record.campaign,
              name =
                'customers/123/' +
                kind +
                '/' +
                (/Criteria|Ads$/.test(kind) ? String(real(parent)).split('/').at(-1) + '~' + id : id);
            if (temp) names.set(temp, name);
            created.set(name, {resourceName: name, ...(real(record) as JsonObject)});
            return {[resultKey[key]!]: {resourceName: name}};
          }),
        });
      },
      undefined,
      undefined,
      undefined,
      10000,
    ),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const call = (tool: string, input: JsonObject) => service.call(tool, input, actor) as Promise<JsonObject>;
  const prepare = (operations: JsonObject[], extra: JsonObject = {}) =>
    call('amcp_write', {
      action: 'prepare',
      gateway: google,
      arguments: {
        action: 'google_ads_v23_google_ads_mutate',
        account_id: '123',
        payload: {mutate_operations: operations, ...extra},
      },
    });
  const execute = (review: JsonObject, extra: JsonObject = {spend_change_confirmed: true}) =>
    call('amcp_write', {action: 'execute', review_id: review.data.review_id, confirmed: true, ...extra});
  return {store, created, mutates, adReadBacks, queries, call, prepare, execute};
}
const budget = {
  campaign_budget_operation: {
    create: {
      resource_name: 'customers/123/campaignBudgets/-1',
      name: 'Build budget',
      amount_micros: '40000000',
      delivery_method: 'STANDARD',
      explicitly_shared: false,
    },
  },
};
const campaign = (status = 'PAUSED') => ({
  campaign_operation: {
    create: {
      resource_name: 'customers/123/campaigns/-2',
      name: 'Build',
      status,
      advertising_channel_type: 'SEARCH',
      campaign_budget: 'customers/123/campaignBudgets/-1',
      manual_cpc: {},
      network_settings: {target_google_search: true, target_search_network: false, target_content_network: false},
      contains_eu_political_advertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    },
  },
});
const adGroup = (campaignName = 'customers/123/campaigns/-2', status = 'ENABLED') => ({
  ad_group_operation: {
    create: {
      resource_name: 'customers/123/adGroups/-3',
      name: 'Brand',
      campaign: campaignName,
      status,
      type: 'SEARCH_STANDARD',
      cpc_bid_micros: '1500000',
    },
  },
});
const keyword = (text: string, extra: JsonObject = {status: 'ENABLED'}) => ({
  ad_group_criterion_operation: {
    create: {ad_group: 'customers/123/adGroups/-3', keyword: {text, match_type: 'EXACT'}, ...extra},
  },
});
const build = () => [
  budget,
  campaign(),
  {
    campaign_criterion_operation: {
      create: {
        campaign: 'customers/123/campaigns/-2',
        location: {geo_target_constant: 'geoTargetConstants/2682'},
      },
    },
  },
  {
    campaign_criterion_operation: {
      create: {campaign: 'customers/123/campaigns/-2', language: {language_constant: 'languageConstants/1000'}},
    },
  },
  adGroup(),
  keyword('acme'),
  keyword('acme widgets'),
  keyword('jobs', {negative: true}),
  {
    ad_group_ad_operation: {
      create: {
        ad_group: 'customers/123/adGroups/-3',
        status: 'ENABLED',
        ad: {
          responsive_search_ad: {
            headlines: [{text: 'Acme'}, {text: 'Acme widgets'}, {text: 'Buy Acme'}],
            descriptions: [{text: 'Widgets for all.'}, {text: 'Fast delivery.'}],
          },
          final_urls: ['https://example.test/'],
        },
      },
    },
  },
];

test('a whole Search build is one review, one request and one read-back of every resource', async () => {
  const x = setup();
  try {
    // r25-approval-modes: this test is about the spending gate; the default is never.
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    const review = await x.prepare(build());
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
    assert.equal(x.mutates.length, 0);
    const impact = JSON.stringify(review.data);
    assert.match(impact, /"all_or_nothing":true/);
    assert.match(impact, /"operations":9/);
    // R2.5 M5 (r25-m5-google, row 32; owner 2026-11-19, Q14): the ENABLED children sit under the build's own PAUSED campaign, so nothing serves and the
    // review asks no spend flag (it asks when a child starts ENABLED under an existing parent that serves: tests/google-build-spend-state.test.mjs).
    assert.equal(review.data.execute_requirements.spend_change_confirmed, false);
    const done = await x.execute(review, {});
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
    assert.equal(x.mutates.length, 1, 'one request');
    assert.equal(x.mutates[0]!.mutate_operations.length, 9);
    assert.equal(x.created.size, 9);
    const replay = await x.execute(review);
    assert.equal(replay.data.replayed, true);
    assert.equal(x.mutates.length, 1, 'a replay sends nothing');
    const verified = await x.call('amcp_campaign', {action: 'verify', review_id: review.data.review_id});
    assert.equal(verified.success, true, JSON.stringify(verified).slice(0, 1200));
    assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
    assert.equal(verified.data.checks.length, 9);
    // The ad was read back the way Google answers: every headline and description carries Google's own findings, which the
    // build never sent, and no check found anything different (r25-field-gverify).
    assert.ok(x.adReadBacks.length > 0, 'the ad was read back');
    for (const row of x.adReadBacks) {
      const assets = [...row.ad.responsive_search_ad.headlines, ...row.ad.responsive_search_ad.descriptions];
      assert.ok(assets.length >= 2);
      for (const asset of assets) assert.deepEqual(asset.policySummaryInfo, googleFindings.policySummaryInfo);
    }
    assert.doesNotMatch(
      JSON.stringify(x.mutates[0]),
      /policy_?summary_?info|asset_?performance_?label/i,
      'the build sent none of them',
    );
    assert.ok(verified.data.checks.every((c: JsonObject) => c.status === 'verified' && c.changed_fields.length === 0));
    // The ad group was read back under the campaign Google created, not the temporary name.
    const campaignName = [...x.created.keys()].find(n => n.includes('/campaigns/'))!;
    assert.equal([...x.created.values()].find(r => r.name === 'Brand')!.campaign, campaignName);
    assert.ok(x.queries.some(q => q.includes("ad_group.resource_name IN ('customers/123/adGroups/")));
  } finally {
    x.store.close();
  }
});

test('a build Google refuses leaves nothing, and is never sent again', async () => {
  const x = setup({reject: true});
  try {
    const review = await x.prepare(build());
    const failed = await x.execute(review);
    assert.equal(failed.success, false);
    assert.equal(x.created.size, 0);
    const again = await x.execute(review);
    assert.equal(again.success, false);
    assert.equal(x.mutates.length, 1, 'never resubmitted');
  } finally {
    x.store.close();
  }
});

// Package r25-m3-targeting (R2.5 M3, G8, Q1, owner 2026-11-15) changed this test, 'children under a serving parent start paused; under the
// build's paused campaign they may start enabled': children of an existing campaign that serves may start enabled too, with the spend
// confirmation every build asks for, and a parent the build could not read still refuses.
test('children of an existing serving campaign may start enabled; an existing campaign that cannot be read refuses; a new campaign starts paused', async () => {
  const x = setup({existing: 'ENABLED'});
  try {
    // r25-approval-modes: this test is about the spending gate; the default is never.
    saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
    // An ad group added to an existing serving campaign.
    const serving = await x.prepare([adGroup('customers/123/campaigns/77'), keyword('acme')]);
    assert.equal(serving.success, true, JSON.stringify(serving).slice(0, 800));
    assert.equal(serving.data.execute_requirements.spend_change_confirmed, true);
    assert.ok(x.queries.some(q => q.includes("campaign.resource_name IN ('customers/123/campaigns/77')")));
    // A campaign whose status was not read (a status Google does not name) refuses, naming the operation.
    const unread = setup({existing: 'UNSPECIFIED'});
    try {
      const refused = await unread.prepare([adGroup('customers/123/campaigns/77'), keyword('acme')]);
      assert.equal(refused.error?.code, 'PARENT_SERVING', JSON.stringify(refused).slice(0, 800));
      assert.equal(refused.error.details.operation, 0);
      assert.equal(refused.error.details.parent_unread, true);
    } finally {
      unread.store.close();
    }
    const paused = await x.prepare([adGroup('customers/123/campaigns/77', 'PAUSED'), keyword('acme')]);
    assert.equal(paused.success, true, JSON.stringify(paused).slice(0, 800));
    // r25-active-campaigns (owner 2026-12-02, "every platform"): a new campaign may start ENABLED too, with the spend confirmation every build
    // asks for; this assertion used ENABLED as the refused status. A status that is neither PAUSED nor ENABLED is still refused, naming the operation.
    const live = await x.prepare([budget, campaign('ENABLED')]);
    assert.equal(live.success, true, JSON.stringify(live).slice(0, 800));
    assert.equal(live.data.execute_requirements.spend_change_confirmed, true);
    const removed = await x.prepare([budget, campaign('REMOVED')]);
    assert.equal(removed.error?.code, 'PAUSED_CREATION_REQUIRED', JSON.stringify(removed).slice(0, 800));
    assert.match(removed.error.message, /^mutate_operations\[1\]: /);
    assert.equal(x.mutates.length, 0);
  } finally {
    x.store.close();
  }
});

test('builds outside the contract are refused before any request, naming the operation', async () => {
  const x = setup();
  try {
    const cases: [JsonObject[], JsonObject, RegExp][] = [
      [build(), {partial_failure: true}, /partial_failure must be false/],
      [build(), {validate_only: true}, /validate_only/],
      [
        [{campaign_operation: {update: {resource_name: 'customers/123/campaigns/5', name: 'x'}}}],
        {},
        // R2.5 M5 (r25-m5-google, L2-10): an update of a campaign is an edit now, and this one sends no update_mask.
        /the mask is required/,
      ],
      // CMP-07 made asset_group_operation part of the Performance Max build; another service stays outside the contract.
      [[{campaign_asset_operation: {create: {campaign: 'customers/123/campaigns/77'}}}], {}, /must be exactly one of/],
      [[adGroup()], {}, /no earlier operation of this build creates/],
      [
        [
          budget,
          {
            ...campaign(),
            campaign_operation: {
              create: {...campaign().campaign_operation.create, campaign_budget: 'customers/123/campaignBudgets/-9'},
            },
          },
        ],
        {},
        /no earlier operation/,
      ],
      [[budget, budget], {}, /-1 is used twice/],
      [
        [
          budget,
          {
            ...campaign(),
            campaign_operation: {
              create: {...campaign().campaign_operation.create, campaign_budget: 'customers/999/campaignBudgets/5'},
            },
          },
        ],
        {},
        /this customer/,
      ],
      [
        [
          {
            campaign_criterion_operation: {
              create: {
                resource_name: 'customers/123/campaignCriteria/-5',
                campaign: 'customers/123/campaigns/77',
                location: {geo_target_constant: 'geoTargetConstants/1'},
              },
            },
          },
        ],
        {},
        /only budgets, campaigns, ad groups, assets and asset groups/,
      ],
      // R2.5 M3 (r25-m3-trees, G4c): this case sent budgets, which carry a temporary name, and a chain over the limit is
      // refused as TEMP_ID_CHAIN_TOO_LONG (its own test below); the plain count keeps its message for creates with none.
      [
        Array.from({length: 1001}, () => ({
          campaign_criterion_operation: {
            create: {campaign: 'customers/123/campaigns/77', location: {geo_target_constant: 'geoTargetConstants/1'}},
          },
        })),
        {},
        /1–1000 operations/,
      ],
    ];
    for (const [operations, extra, message] of cases) {
      const r = await x.prepare(operations, extra);
      assert.equal(r.success, false, String(message));
      assert.match(r.error.message, message, JSON.stringify(r.error).slice(0, 600));
      assert.ok(r.error.details.field || r.error.details.operation !== undefined, JSON.stringify(r.error));
    }
    assert.equal(x.queries.length, 0, 'no reads');
    assert.equal(x.mutates.length, 0);
  } finally {
    x.store.close();
  }
});

test('a build whose operations are linked by temporary names, over 1,000, is a chain that is never split (R2.5 M3, G4c)', async () => {
  const x = setup();
  try {
    const r = await x.prepare(Array.from({length: 1001}, () => budget));
    assertRefused(r, 'TEMP_ID_CHAIN_TOO_LONG', {writes: x.mutates.length, message: /at most 1,000/});
    assert.deepEqual(r.error.details, {
      operations: 1001,
      limit: 1000,
      route: 'google_ads_v23_google_ads_mutate',
      field: 'mutate_operations',
    });
    assert.equal(r.data?.group, undefined, 'never turned into parts');
    assert.equal(x.queries.length, 0, 'no reads');
    assert.equal(x.mutates.length, 0);
  } finally {
    x.store.close();
  }
});

test('an owner policy that forbids activation refuses enabled children; a budget cap sees the new budget', async () => {
  for (const [policy, code] of [
    [{enforcement: 'block', allow_activation: false, allow_deletion: false}, /POLICY_ACTIVATION_FORBIDDEN/],
    [{enforcement: 'block', allow_activation: true, allow_deletion: false, max_budget_native: 30}, /BUDGET|CAP|LIMIT/],
  ] as const) {
    const x = setup();
    try {
      saveSpendPolicy(x.store, admin, {confirmed: true, gateway: google, account_id: '123', policy});
      const review = await x.prepare(build());
      // A policy refusal comes at prepare where the review can already tell, and at execute otherwise.
      const refused = review.success ? await x.execute(review) : review;
      assert.equal(refused.success, false, JSON.stringify(policy));
      assert.match(refused.error.code, code, JSON.stringify(refused.error).slice(0, 600));
      // The refusal says how to proceed: keep it paused, or ask the owner (the owner's decision 3).
      if (policy.allow_activation === false)
        assert.match(refused.error.message, /Keep status paused.*ask the workspace owner/);
      assert.equal(x.mutates.length, 0);
    } finally {
      x.store.close();
    }
  }
});

test('a budget finer than the account currency can be charged is refused at prepare (WRT-07)', async () => {
  // The synthetic customer spends USD: Google charges whole cents, so 40.005 USD (40005000 micros) used to be sent and
  // fail with NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT. The refusal shows the amount in currency and in micros.
  const x = setup();
  try {
    const fine = {
      campaign_budget_operation: {create: {...budget.campaign_budget_operation.create, amount_micros: '40005000'}},
    };
    const review = await x.prepare([fine, ...build().slice(1)]);
    assert.equal(review.success, false);
    assert.equal(review.error.code, 'BUDGET_PRECISION_INVALID', JSON.stringify(review.error));
    assert.equal(review.error.details.requested, '40.005 USD (40005000 micros)');
    assert.equal(review.error.details.minimum_unit, '0.01 USD');
    // The build field rule (the lead's review of the M3 merge, S4-2): the operation, and the field as a path of the build's own payload.
    assert.equal(review.error.details.operation, 0);
    assert.equal(review.error.details.field, 'mutate_operations[0].campaign_budget_operation.create.amount_micros');
    assert.equal(x.mutates.length, 0);
    assert.equal((await x.prepare(build())).success, true);
  } finally {
    x.store.close();
  }
});

test('the budget precision refusal names the operation and the field of the budget it is about, wherever that budget stands in the build (S4-2)', async () => {
  const x = setup();
  try {
    const second = {
      campaign_budget_operation: {
        create: {
          resource_name: 'customers/123/campaignBudgets/-9',
          name: 'Second budget',
          amount_micros: '40005000',
          delivery_method: 'STANDARD',
          explicitly_shared: false,
        },
      },
    };
    const operations = [...build(), second],
      last = operations.length - 1;
    const review = await x.prepare(operations);
    assert.equal(review.success, false);
    assert.equal(review.error.code, 'BUDGET_PRECISION_INVALID', JSON.stringify(review.error));
    assert.equal(review.error.details.operation, last);
    assert.equal(
      review.error.details.field,
      'mutate_operations[' + last + '].campaign_budget_operation.create.amount_micros',
    );
    assert.equal(x.mutates.length, 0);
  } finally {
    x.store.close();
  }
});

// Package r25-m3-live, F1 (the lead's live evidence of 2026-11-20): Google names a budget created with explicitly_shared: false after the
// campaign that uses it, so a build's budget reads back under the campaign's name and not the one sent. The build's verification must not
// call that a mismatch; every other field of the budget is still compared, and a shared budget (Google's default) keeps its own name.
const googleNamesTheBudget = (name: string) => (_row: JsonObject, at: string) =>
  at.includes('/campaignBudgets/') ? {name} : {};
/** The checks of a verification that were not verified, by the resource they are about and the fields they differ in. */
const notVerified = (verified: JsonObject) =>
  (verified.data.checks as JsonObject[])
    .filter(c => c.status !== 'verified')
    .map(c => [c.resource_id, c.status, c.changed_fields]);
/**
 * Prepares, executes and verifies a build, and verifies again once when the first answer is "inconclusive": a disagreement that two reads
 * in a row see is a mismatch, and the first of them is told to read again (src/write-verification.ts), which a caller does.
 */
async function verifiedBuild(x: ReturnType<typeof setup>, operations: JsonObject[]) {
  const review = await x.prepare(operations);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  const done = await x.execute(review);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  const verify = () => x.call('amcp_campaign', {action: 'verify', review_id: review.data.review_id});
  const first = await verify();
  return first.data.status === 'inconclusive' ? verify() : first;
}

test('a non-shared budget that Google names after its campaign verifies, with every other field of the budget still compared (F1)', async () => {
  // The campaign of the build is "Build"; its budget was sent as "Build budget".
  const x = setup({tamper: googleNamesTheBudget('Build')});
  try {
    const verified = await verifiedBuild(x, build());
    assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
    assert.deepEqual(notVerified(verified), []);
    const check = verified.data.checks.find((c: JsonObject) => /\/campaignBudgets\//.test(c.resource_id));
    assert.equal(
      [...x.created.values()].find(r => r.amount_micros === '40000000')!.name,
      'Build budget',
      'it was sent so',
    );
    assert.deepEqual(
      [...check.checked_fields].sort(),
      ['amount_micros', 'delivery_method', 'explicitly_shared'],
      'its name is not compared, and nothing else is left out',
    );
    // The campaign's own name is still compared: a campaign read back under another name is a mismatch of the campaign alone.
    const renamed = setup({
      tamper: (_row, at) =>
        at.includes('/campaigns/') ? {name: 'Another'} : googleNamesTheBudget('Another')(_row, at),
    });
    try {
      const other = await verifiedBuild(renamed, build());
      assert.deepEqual(
        notVerified(other).map(([id, status, fields]) => [String(id).includes('/campaigns/'), status, fields]),
        [[true, 'mismatch', ['/name']]],
      );
    } finally {
      renamed.store.close();
    }
    // Another amount is still a mismatch of the budget, on the amount alone.
    const amount = setup({
      tamper: (_row, at) => (at.includes('/campaignBudgets/') ? {name: 'Build', amount_micros: '1'} : {}),
    });
    try {
      const other = await verifiedBuild(amount, build());
      assert.equal(other.data.status, 'mismatch');
      assert.deepEqual(
        notVerified(other).map(([id, status, fields]) => [String(id).includes('/campaignBudgets/'), status, fields]),
        [[true, 'mismatch', ['/amount_micros']]],
      );
    } finally {
      amount.store.close();
    }
  } finally {
    x.store.close();
  }
});

test('a shared budget keeps its own name: renamed in the read-back it is a mismatch, whether it is shared by default or by choice, and so is a non-shared budget no campaign of the build uses (F1)', async () => {
  const create = budget.campaign_budget_operation.create,
    {explicitly_shared: _unshared, ...byDefault} = create;
  for (const [label, operations] of [
    ['explicitly shared', [{campaign_budget_operation: {create: {...create, explicitly_shared: true}}}, campaign()]],
    ['shared by default (the field left out)', [{campaign_budget_operation: {create: byDefault}}, campaign()]],
    // Nothing uses it, so nothing gave it a name: the name it was sent with is the name it has.
    ['non-shared and used by no campaign of the build', [budget]],
  ] as [string, JsonObject[]][]) {
    const x = setup({tamper: googleNamesTheBudget('Build')});
    try {
      const verified = await verifiedBuild(x, operations);
      assert.equal(verified.data.status, 'mismatch', label + ': ' + JSON.stringify(verified.data).slice(0, 1200));
      assert.deepEqual(
        notVerified(verified).map(([id, status, fields]) => [String(id).includes('/campaignBudgets/'), status, fields]),
        [[true, 'mismatch', ['/name']]],
        label,
      );
    } finally {
      x.store.close();
    }
  }
});
