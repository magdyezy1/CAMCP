// r25-auto-finish (item 8): the Merchant Center ID of a Shopping campaign. Where users really type one is the campaign's shopping setting, so a campaign create that
// leaves it out takes the one accepted Merchant Center link the customer lists (several are a choice of only those, none says what Google lacks, an ID the request
// gives is never touched), after Google's own `product_link` list, read again just now through the review's reader, still names it. A Shopping create with no shopping
// setting at all is filled; a Performance Max create is filled only when the caller wrote a shopping setting without an ID, and one that wrote none is left a Performance
// Max (a shopping setting would make it a retail campaign nobody asked for). The same create inside an atomic googleAds:mutate reaches the same hook. The feed asset set
// path of tests/xrg-google.test.mjs is unchanged. Synthetic IDs only: another customer's are long.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {attachedGroup, attachedRow, storeAttachments} from './helpers/xrg-attachments.mjs';

const gateway = 'google_ads_native_action',
  tenant = 'google-shopping',
  mine = '123',
  other = '456',
  campaignsAction = 'google_ads_v23_campaign_mutate_campaigns',
  buildAction = 'google_ads_v23_google_ads_mutate',
  budget = 'customers/123/campaignBudgets/1',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  registry = new Registry(),
  // The Merchant Center IDs of this customer, and of another customer of the same login, which must be in no answer or refusal of a request for the first.
  centerA = '5551234567',
  centerB = '5559876543',
  foreignCenter = '99900000000000777',
  leaks = /99900000000000777/,
  proof =
    "POST /v25/customers/{customer}/googleAds:search FROM product_link WHERE product_link.type = 'MERCHANT_CENTER'";
const linkRow = (center, parent) =>
  attachedRow('merchant_center_links', parent + '~' + center, parent, proof, {
    providerId: center,
    name: 'Merchant Center ' + center,
  });
const shopping = (extra = {}) => ({
  create: {
    name: 'Shopping DNU',
    status: 'PAUSED',
    advertisingChannelType: 'SHOPPING',
    campaignBudget: budget,
    manualCpc: {},
    ...extra,
  },
});
const pmax = (extra = {}) => ({
  create: {
    name: 'PMax DNU',
    status: 'PAUSED',
    advertisingChannelType: 'PERFORMANCE_MAX',
    campaignBudget: budget,
    maximizeConversionValue: {},
    ...extra,
  },
});

/**
 * A synthetic Google Ads API behind the real service: the customer's row, one campaign budget, `state.links` (the Merchant Center IDs its accepted links name),
 * and an empty answer to every other search. `groups` is what the login's automatic run stored; `limited` makes the operator a member limited to `mine`.
 */
function fixture({groups = [], accounts = [mine], limited = false, links = [centerA]} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 85).toString('base64')),
    connection = {
      id: 'google',
      tenantId: tenant,
      gateway,
      accounts,
      writeAccounts: accounts,
      enabled: true,
      label: 'Synthetic',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    };
  store.putConnection(admin, connection, {accessToken: 'synthetic', developerToken: 'synthetic'});
  if (groups.length) storeAttachments(store, tenant, 'google', groups);
  const set = limited
      ? saveAccessSet(store, admin, {name: 'Client', bindings: [{gateway, connection_id: 'google', account_id: mine}]})
      : undefined,
    who = {...actor, ...(set ? {accessSetId: set.id} : {})},
    state = {links, more: false},
    queries = [];
  let writes = 0;
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(
      async (url, init) => {
        const path = new URL(String(url)).pathname,
          body = JSON.parse(String(init?.body ?? '{}'));
        if (!path.endsWith('googleAds:search')) {
          writes++;
          throw Error('Unexpected Google write ' + path);
        }
        queries.push({path, query: body.query});
        const match = /^SELECT (.+) FROM ([a-z_]+)/.exec(body.query);
        assert.ok(match, 'The request must be an exact GAQL query.');
        const results =
          match[2] === 'customer'
            ? [{customer: {id: mine, currencyCode: 'USD', timeZone: 'UTC'}}]
            : match[2] === 'product_link'
              ? state.links.map(id => ({
                  productLink: {type: 'MERCHANT_CENTER', merchantCenter: {merchantCenterId: id}},
                }))
              : match[2] === 'campaign_budget'
                ? [{campaignBudget: {resourceName: budget, amountMicros: '40000000'}}]
                : match[2] === 'campaign' && body.query.includes('customers/123/campaigns/9')
                  ? [
                      {
                        campaign: {
                          resourceName: 'customers/123/campaigns/9',
                          name: 'Existing shopping',
                          status: 'PAUSED',
                          advertisingChannelType: 'SHOPPING',
                          shoppingSetting: {feedLabel: 'DE'},
                        },
                      },
                    ]
                  : [];
        return Response.json({
          ...(results.length ? {results} : {}),
          fieldMask: match[1],
          queryResourceConsumption: String(100 + queries.length),
          ...(state.more ? {nextPageToken: 'more'} : {}),
        });
      },
      async () => {},
      30000,
      8 * 1024 * 1024,
      10000,
    ),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const call = (tool, input) => service.call(tool, input, who),
    prepare = (operations, account = mine, tool = 'prepare', action = campaignsAction, key = 'operations') =>
      call('amcp_write', {
        action: tool,
        gateway,
        arguments: {action, account_id: account, payload: {[key]: operations}},
      });
  return {
    store,
    state,
    queries,
    call,
    prepare,
    writes: () => writes,
    links: () => queries.filter(q => q.query.includes('FROM product_link')),
    close: () => store.close(),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};
const links = (...ids) => [
  attachedGroup(
    'merchant_center_links',
    ids.map(([center, parent]) => linkRow(center, parent)),
  ),
];

test('a Shopping campaign with no shopping setting, or one without a Merchant Center ID, takes the one accepted link the customer lists, after Google’s list names it again', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: links([centerA, mine], [foreignCenter, other]),
  });
  try {
    const bare = ok(await f.prepare([shopping()]));
    assert.match(
      bare.data.found_automatically.message,
      /^Merchant Center link 5551234567, found automatically: the platform lists it for this account \(read POST \/v25\/customers\/\{customer\}\/googleAds:search FROM product_link/,
    );
    assert.deepEqual(bare.data.found_automatically.merchant_center, {id: centerA});
    assert.deepEqual(
      bare.data.execute_requirements.reasons.filter(r => r.effect === 'found_automatically'),
      [{effect: 'found_automatically', reason: bare.data.found_automatically.message}],
    );
    // A shopping setting is made for it, and the request is otherwise as it was.
    assert.deepEqual(bare.data.request.body.operations[0].create.shoppingSetting, {merchantId: centerA});
    assert.equal(bare.data.request.body.operations[0].create.advertisingChannelType, 'SHOPPING');
    assert.equal(f.links().length, 1, 'Google’s own list was read again before anything was checked');
    assert.doesNotMatch(JSON.stringify(bare), leaks);
    // One that has a setting without an ID keeps what it gave.
    const partial = ok(await f.prepare([shopping({shoppingSetting: {feedLabel: 'SA', campaignPriority: 0}})]));
    assert.deepEqual(partial.data.request.body.operations[0].create.shoppingSetting, {
      feedLabel: 'SA',
      campaignPriority: 0,
      merchantId: centerA,
    });
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('the spelling the caller used is kept: snake_case keys get merchant_id, in the setting that exists or in a new one', async () => {
  const f = fixture({groups: links([centerA, mine])});
  try {
    const made = ok(
      await f.prepare([
        {
          create: {
            name: 'Shopping DNU',
            status: 'PAUSED',
            advertising_channel_type: 'SHOPPING',
            campaign_budget: budget,
            manual_cpc: {},
          },
        },
      ]),
    );
    assert.deepEqual(made.data.request.body.operations[0].create.shopping_setting, {merchant_id: centerA});
    assert.equal(made.data.request.body.operations[0].create.shoppingSetting, undefined, 'never both spellings');
    const kept = ok(
      await f.prepare([
        {
          create: {
            name: 'Shopping DNU',
            status: 'PAUSED',
            advertising_channel_type: 'SHOPPING',
            campaign_budget: budget,
            manual_cpc: {},
            shopping_setting: {feed_label: 'SA'},
          },
        },
      ]),
    );
    assert.deepEqual(kept.data.request.body.operations[0].create.shopping_setting, {
      feed_label: 'SA',
      merchant_id: centerA,
    });
  } finally {
    f.close();
  }
});

test('an ID the request names is never changed, listed or not, and Google’s links are not asked about it', async () => {
  const f = fixture({groups: links([centerA, mine])});
  try {
    const p = ok(await f.prepare([shopping({shoppingSetting: {merchantId: '99', feedLabel: 'SA'}})]));
    assert.deepEqual(p.data.request.body.operations[0].create.shoppingSetting, {merchantId: '99', feedLabel: 'SA'});
    assert.equal(p.data.found_automatically, undefined);
    const snake = ok(
      await f.prepare([
        {
          create: {
            name: 'Shopping DNU',
            status: 'PAUSED',
            advertising_channel_type: 'SHOPPING',
            campaign_budget: budget,
            manual_cpc: {},
            shopping_setting: {merchant_id: '99'},
          },
        },
      ]),
    );
    assert.deepEqual(snake.data.request.body.operations[0].create.shopping_setting, {merchant_id: '99'});
    assert.equal(snake.data.found_automatically, undefined);
    assert.equal(f.links().length, 0);
  } finally {
    f.close();
  }
});

test('a Performance Max campaign that wrote no shopping setting is left as it is; one that wrote an empty setting, or one without an ID, is filled', async () => {
  const f = fixture({groups: links([centerA, mine])});
  try {
    const plain = ok(await f.prepare([pmax()]));
    assert.equal(plain.data.found_automatically, undefined);
    assert.equal(
      Object.hasOwn(plain.data.request.body.operations[0].create, 'shoppingSetting'),
      false,
      'a shopping setting would make it a retail campaign nobody asked for',
    );
    assert.equal(f.links().length, 0, 'Google’s links are not asked about it');
    const empty = ok(await f.prepare([pmax({shoppingSetting: {}})]));
    assert.deepEqual(empty.data.request.body.operations[0].create.shoppingSetting, {merchantId: centerA});
    assert.deepEqual(empty.data.found_automatically.merchant_center, {id: centerA});
    const labelled = ok(await f.prepare([pmax({shoppingSetting: {feedLabel: 'SA'}})]));
    assert.deepEqual(labelled.data.request.body.operations[0].create.shoppingSetting, {
      feedLabel: 'SA',
      merchantId: centerA,
    });
    // A Performance Max that names its own ID is untouched.
    const named = ok(await f.prepare([pmax({shoppingSetting: {merchantId: '99'}})]));
    assert.deepEqual(named.data.request.body.operations[0].create.shoppingSetting, {merchantId: '99'});
    assert.equal(named.data.found_automatically, undefined);
  } finally {
    f.close();
  }
});

test('only the creates that need an ID are filled: a Search campaign, an update of a Shopping campaign and a Shopping create that names one stay as they are', async () => {
  const f = fixture({groups: links([centerA, mine])});
  try {
    const search = {
      create: {
        name: 'Search DNU',
        status: 'PAUSED',
        advertisingChannelType: 'SEARCH',
        campaignBudget: budget,
        manualCpc: {},
      },
    };
    const own = shopping({name: 'Shopping own', shoppingSetting: {merchantId: '77'}});
    const p = ok(await f.prepare([search, shopping(), own]));
    const ops = p.data.request.body.operations;
    assert.equal(Object.hasOwn(ops[0].create, 'shoppingSetting'), false);
    assert.deepEqual(ops[1].create.shoppingSetting, {merchantId: centerA});
    assert.deepEqual(ops[2].create.shoppingSetting, {merchantId: '77'});
    const update = ok(
      await f.prepare([
        {
          update: {resourceName: 'customers/123/campaigns/9', shoppingSetting: {feedLabel: 'SA'}},
          updateMask: 'shopping_setting.feed_label',
        },
      ]),
    );
    assert.equal(update.data.found_automatically, undefined);
  } finally {
    f.close();
  }
});

test('several accepted links are a choice of only the customer’s own, each with the call that sends it into every create that left it out', async () => {
  const f = fixture({
    accounts: [mine, other],
    links: [centerA, centerB],
    groups: links([centerA, mine], [centerB, mine], [foreignCenter, other]),
  });
  try {
    const r = await f.prepare([
      shopping({name: 'Shopping A'}),
      pmax({shoppingSetting: {}}),
      shopping({name: 'Own', shoppingSetting: {merchantId: '77'}}),
    ]);
    assertRefused(r, 'GOOGLE_MERCHANT_CENTER_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => c.id),
      [centerA, centerB],
    );
    assert.equal(r.error.details.field, 'shoppingSetting.merchantId');
    assert.match(r.error.message, /This account has 2 Merchant Center links, so AMCP cannot choose one/);
    assert.deepEqual(r.meta.untrusted_paths, ['error.details.candidates']);
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.equal(f.queries.length, 0, 'nothing was read before the choice');
    for (const c of r.error.details.candidates) {
      const sent = c.next_call.arguments.arguments.payload.operations;
      assert.deepEqual(
        sent.map(o => o.create.shoppingSetting?.merchantId),
        [c.id, c.id, '77'],
      );
      const chosen = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.found_automatically, undefined, 'a link the person chose is not "found"');
      assert.equal(chosen.data.request.body.operations[1].create.shoppingSetting.merchantId, c.id);
    }
  } finally {
    f.close();
  }
});

test('no accepted link and a list never read refuse a Shopping campaign with what Google or AMCP lacks; nothing is read or sent', async () => {
  const cases = [
    [
      'none',
      links([foreignCenter, other]),
      /Google lists no accepted Merchant Center link for this account \(its product links of type MERCHANT_CENTER; an invitation that has not been accepted is not one\)\. Accept the Merchant Center link in Google Ads, then Sync the login in Connections; or send shoppingSetting\.merchantId yourself\.$/,
    ],
    [
      'never read',
      [],
      /AMCP has not read this account’s Merchant Center link list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    ],
  ];
  for (const [label, groups, message] of cases) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const r = await f.prepare([shopping()]);
      assertRefused(r, 'INVALID_MUTATION', {writes: f.writes, message});
      assert.equal(r.error.details.field, 'shoppingSetting.merchantId', label);
      assert.doesNotMatch(r.error.message, /must bind|administrator|provision/, label);
      assert.equal(f.queries.length, 0, label);
      assert.doesNotMatch(JSON.stringify(r), leaks, label);
      // A Performance Max that wrote no setting is no Shopping campaign: it is not refused for it.
      ok(await f.prepare([pmax()]));
    } finally {
      f.close();
    }
  }
});

test('a link that was attached and that Google no longer lists is refused, so is a list Google answers in pages; nothing is sent', async () => {
  const f = fixture({links: [centerB], groups: links([centerA, mine])});
  try {
    assertRefused(await f.prepare([shopping()]), 'INVALID_MUTATION', {
      writes: f.writes,
      message: /Google did not confirm Merchant Center link 5551234567 for this account just now/,
    });
    f.state.links = [centerA];
    f.state.more = true;
    assertRefused(await f.prepare([shopping()]), 'INVALID_MUTATION', {writes: f.writes});
    f.state.more = false;
    ok(await f.prepare([shopping()]));
  } finally {
    f.close();
  }
});

test('a member limited to one customer fills from that customer’s own attachments, and learns nothing of the other’s in any answer', async () => {
  const f = fixture({
    accounts: [mine, other],
    limited: true,
    links: [centerA, centerB],
    groups: links([centerA, mine], [foreignCenter, other]),
  });
  try {
    const p = ok(await f.prepare([shopping()]));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(p.data.request.body.operations[0].create.shoppingSetting.merchantId, centerA);
    const foreign = await f.prepare([shopping()], other);
    assertRefused(foreign, 'INVALID_MUTATION', {writes: f.writes});
    assert.doesNotMatch(JSON.stringify(foreign), leaks);
    assert.doesNotMatch(JSON.stringify(foreign), new RegExp(centerA));
  } finally {
    f.close();
  }
});

test('the same create inside an atomic googleAds:mutate reaches the same hook, whichever spelling the build uses', async () => {
  const f = fixture({groups: links([centerA, mine])});
  try {
    const camel = ok(
      await f.prepare(
        [{campaignOperation: {create: shopping().create}}],
        mine,
        'prepare',
        buildAction,
        'mutateOperations',
      ),
    );
    assert.deepEqual(camel.data.request.body.mutateOperations[0].campaignOperation.create.shoppingSetting, {
      merchantId: centerA,
    });
    assert.deepEqual(camel.data.found_automatically.merchant_center, {id: centerA});
    const snake = ok(
      await f.prepare(
        [
          {
            campaign_operation: {
              create: {
                name: 'Shopping DNU',
                status: 'PAUSED',
                advertising_channel_type: 'SHOPPING',
                campaign_budget: budget,
                manual_cpc: {},
              },
            },
          },
        ],
        mine,
        'prepare',
        buildAction,
        'mutate_operations',
      ),
    );
    assert.deepEqual(snake.data.request.body.mutate_operations[0].campaign_operation.create.shopping_setting, {
      merchant_id: centerA,
    });
  } finally {
    f.close();
  }
});

test('an inspect looks nothing up: a Shopping campaign with no Merchant Center is what it was', async () => {
  const f = fixture({groups: links([centerA, mine])});
  try {
    const r = await f.prepare([shopping()], mine, 'inspect');
    assert.equal(r.data?.found_automatically, undefined, JSON.stringify(r).slice(0, 600));
    assert.equal(f.queries.length, 0);
  } finally {
    f.close();
  }
});
