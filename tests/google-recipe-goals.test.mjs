import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {googleConversionBrief, googleRecipeGoalsData} from './fixtures/google-recipe-goals-data.mjs';

function fixture(t, options = {}) {
  const data = googleRecipeGoalsData(options),
    store = new Store(':memory:', Buffer.alloc(32, 112).toString('base64')),
    identity = {tenantId: 'recipe-goals', userId: 'operator', role: options.role ?? 'operator'},
    key = store.createKey(identity),
    actor = store.authenticate(key),
    admin = {...actor, role: 'admin'},
    connection = {
      id: googleConversionBrief.connection_id,
      tenantId: actor.tenantId,
      gateway: 'google_ads_native_action',
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic conversion account',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    };
  store.putConnection(admin, connection, {accessToken: 'synthetic', developerToken: 'synthetic'});
  t.after(() => store.close());
  let attempts = 0;
  const transport = new NativeTransport(
    async (url, init) => {
      attempts++;
      if (options.beforeResponse) await options.beforeResponse({store, actor, admin, connection, key, attempts});
      if (options.transportResponse) {
        const response = options.transportResponse({url, init, attempts});
        if (response) return response;
      }
      if (options.retry && attempts === 2) return Response.json({error: 'Synthetic transient'}, {status: 503});
      return Response.json(data.response(url, init));
    },
    async () => {},
    30000,
    8 * 1024 * 1024,
    1000,
  );
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: options.allowWrites !== false,
    requireBeforeState: true,
  });
  if (options.uncoordinated) transport.coordination = undefined;
  return {
    store,
    key,
    actor,
    admin,
    connection,
    service,
    data,
    attempts: () => attempts,
    call: (input = {}, as = actor) =>
      service.call(
        'amcp_campaign',
        {
          action: 'recipe_eligibility',
          recipe: 'google_search_target_cpa',
          business: googleConversionBrief,
          live: true,
          ...input,
        },
        as,
      ),
  };
}
const dependency = (out, id) => out.data.dependencies.find(row => row.id === id);
const proof = out => out.data.conversion_goal_inspection;

test('local conversion prerequisite inspection stays local and declares a separate primary-action gap', async t => {
  const f = fixture(t),
    out = await f.call({live: false});
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(dependency(out, 'primary_conversion_actions')?.status, 'unknown');
  assert.equal(proof(out), undefined);
  assert.equal(f.attempts(), 0);
});

test('both conversion recipes inspect complete paginated account goals and exact enabled primary matches without events or writes', async t => {
  for (const recipe of ['google_search_conversions', 'google_search_target_cpa']) {
    const f = fixture(t, {pageSize: 1}),
      business = {...googleConversionBrief};
    if (recipe === 'google_search_conversions') delete business.target_cpa;
    const out = await f.call({recipe, business});
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
    assert.equal(dependency(out, 'conversion_event_delivery').status, 'unknown');
    assert.equal(dependency(out, 'provider_objective_acceptance').status, 'unknown');
    assert.equal(out.data.status, 'unknown', 'configuration cannot grant objective or event acceptance');
    const p = proof(out);
    assert.equal(p.complete, true);
    assert.equal(p.summary.goals, 2);
    assert.equal(p.summary.biddable_goals, 1);
    assert.equal(p.summary.actions, 4);
    assert.equal(p.summary.matching_primary_actions, 1);
    assert.equal(p.primary_actions[0].resource_name, 'customers/123/conversionActions/1');
    assert.equal(p.network_requests, 14);
    assert.equal(f.attempts(), 15, 'one currency read plus complete consistency reads');
    assert.equal(p.provider_mutations, 0);
    assert.match(p.state_hash, /^[a-f0-9]{64}$/);
    assert.equal(p.source_references.length, 6);
    assert.ok(
      p.source_references.every(
        s =>
          /^[a-f0-9]{64}$/.test(s.collection_hash) && s.pages.every(page => /^[a-f0-9]{64}$/.test(page.response_hash)),
      ),
    );
    assert.equal(f.store.documents(f.actor.tenantId, 'campaign_run').length, 0);
    assert.equal(f.store.documents(f.actor.tenantId, 'write_review').length, 0);
  }
});

test('complete absence of biddable defaults is a concrete configuration blocker, including an omitted implicit false', async t => {
  const d = googleRecipeGoalsData(),
    row = d.goal('PURCHASE', false);
  delete row.biddable;
  const f = fixture(t, {goals: [row]}),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, true);
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'blocked');
  assert.equal(out.data.status, 'blocked');
  assert.ok(out.data.blockers.some(b => b.code === 'GOOGLE_BIDDABLE_GOALS_UNAVAILABLE'));
  const saved = await f.call({action: 'create_from_recipe'});
  assert.equal(saved.success, true, JSON.stringify(saved));
  assert.equal(saved.data.state, 'draft', 'inspection does not forbid a paused local draft');
});

test('hidden, secondary and mismatched-category actions cannot prove a matching enabled primary action', async t => {
  const d = googleRecipeGoalsData(),
    f = fixture(t, {
      actions: [
        d.action('1', 'PURCHASE', false),
        d.action('2', 'PURCHASE', true, 'HIDDEN'),
        d.action('3', 'SUBMIT_LEAD_FORM', true),
      ],
    }),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'blocked');
  assert.ok(out.data.blockers.some(b => b.code === 'GOOGLE_PRIMARY_ACTIONS_UNAVAILABLE'));
});

test('an omitted optional primary flag stays unknown instead of borrowing the create-time default', async t => {
  const d = googleRecipeGoalsData(),
    row = d.action('1', 'PURCHASE', true);
  delete row.primaryForGoal;
  const f = fixture(t, {actions: [row]}),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
  assert.equal(proof(out).summary.unknown_primary_flags, 1);
  assert.equal(out.data.status, 'unknown');
});

test('manager or shared/missing conversion customers remain unknown without reading another customer', async t => {
  for (const customer of [
    {manager: true},
    {conversionTrackingSetting: {googleAdsConversionCustomer: 'customers/999'}},
    {conversionTrackingSetting: {}},
  ]) {
    const f = fixture(t, {customer}),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false);
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'unknown');
    assert.equal(f.attempts(), 2);
    assert.ok(f.data.requests.every(r => r.resource === 'customer' && r.path.includes('/customers/123/')));
  }
});

test('changing native goals or primary flags across consistency reads yields no partial eligibility proof', async t => {
  for (const resource of ['customer_conversion_goal', 'conversion_action', 'customer']) {
    const f = fixture(t, {
        transform: args => {
          if (args.resource === resource && args.pass === 2 && args.page === 0) {
            const row = Object.values(args.envelope.results[0])[0];
            if (resource === 'customer_conversion_goal') row.biddable = false;
            else if (resource === 'conversion_action') row.primaryForGoal = false;
            else row.conversionTrackingSetting.googleAdsConversionCustomer = 'customers/999';
          }
        },
      }),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'unknown');
    assert.equal(proof(out)?.complete, false);
    assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_CHANGED');
    assert.equal(proof(out)?.primary_actions, undefined);
  }
});

test('reader and read-only deployments can inspect goal configuration while write blockers stay in force', async t => {
  for (const options of [{role: 'reader'}, {allowWrites: false}]) {
    const f = fixture(t, options),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(out.data.status, 'blocked');
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
    assert.equal(dependency(out, 'account_currency').status, 'ready');
    assert.equal(dependency(out, 'conversion_event_delivery').status, 'unknown');
    assert.ok(out.data.blockers.some(b => b.source === 'current_workspace_prerequisite'));
    assert.equal(f.attempts(), 8);
    assert.equal(f.store.documents(f.actor.tenantId, 'write_review').length, 0);
  }
});

test('native collection order can change without changing exact configuration or its primary matches', async t => {
  const f = fixture(t, {
      pageSize: 100,
      transform: ({resource, pass, envelope}) => {
        if (resource !== 'customer' && pass === 2) envelope.results.reverse();
      },
    }),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, true);
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
});

test('unrecognized, duplicate, out-of-scope or malformed conversion state never yields partial ready rows', async t => {
  const d = googleRecipeGoalsData();
  for (const options of [
    {goals: [d.goal('PURCHASE', true), d.goal('PURCHASE', true)]},
    {goals: [{...d.goal('PURCHASE', true), resourceName: 'customers/999/customerConversionGoals/PURCHASE~WEBSITE'}]},
    {goals: [{...d.goal('PURCHASE', true), origin: 'UNKNOWN'}]},
    {goals: [{...d.goal('PURCHASE', true), biddable: null}]},
    {goals: [{...d.goal('PURCHASE', true), biddable: 'true'}]},
    {actions: [d.action('1', 'PURCHASE', true), d.action('1', 'PURCHASE', true)]},
    {actions: [{...d.action('1', 'PURCHASE', true), ownerCustomer: 'customers/999'}]},
    {actions: [{...d.action('1', 'PURCHASE', true), primaryForGoal: 'true'}]},
    {actions: [{...d.action('1', 'PURCHASE', true), status: 'UNKNOWN'}]},
    {
      transform: ({resource, envelope}) =>
        resource === 'customer_conversion_goal'
          ? {...envelope, partialFailureError: {message: 'synthetic-private-diagnostic'}}
          : envelope,
    },
    {
      transform: ({resource, envelope}) =>
        resource === 'conversion_action' ? {...envelope, results: [{conversionAction: []}]} : envelope,
    },
  ]) {
    const f = fixture(t, options),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false);
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'unknown');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
    assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID');
    assert.equal(proof(out)?.goals, undefined);
    assert.equal(proof(out)?.source_references, undefined);
    assert.doesNotMatch(JSON.stringify(proof(out)), /synthetic-private-diagnostic/);
  }
});

// r25-mf-goals (S2, 2026-11-25): a live read answered the customer query with `resourceName` beside the five selected fields,
// and the inspection refused it. Google returns the resource name of the FROM resource whether or not the query selects it.
test('a live-shaped answer is accepted: each FROM resource returns its resource name, selected or not', async t => {
  const served = {},
    f = fixture(t, {
      transform: ({resource, envelope}) => {
        served[resource] = Object.keys(Object.values(envelope.results[0])[0]);
      },
    }),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, true, JSON.stringify(proof(out)?.error));
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
  const customerReads = f.data.requests.filter(
    r => r.resource === 'customer' && /conversion_tracking_setting/.test(r.body.query),
  );
  assert.equal(customerReads.length, 2, 'both passes read the customer');
  assert.ok(
    customerReads.every(r => !/customer\.resource_name/.test(r.body.query)),
    'its query does not select the name',
  );
  for (const resource of ['customer', 'customer_conversion_goal', 'conversion_action'])
    assert.ok(served[resource].includes('resourceName'), resource + ' rows carry their resource name');
});

test('the customer row stays exact beside its resource name: another customer, a malformed name, an unselected field or a nested name never reads as ready', async t => {
  const own = 'customers/123';
  // The control: the same fixture without a fault is accepted, so each refusal below is the fault's own.
  assert.equal(proof(await fixture(t).call())?.complete, true);
  for (const customer of [
    {resourceName: 'customers/999'},
    {resourceName: ''},
    {resourceName: 123},
    {resourceName: null},
    {descriptiveName: 'Synthetic'},
    {status: 'ENABLED'},
    {conversionTrackingSetting: {googleAdsConversionCustomer: own, resourceName: own}},
    {
      conversionTrackingSetting: {
        googleAdsConversionCustomer: own,
        conversionTrackingStatus: 'CONVERSION_TRACKING_MANAGED_BY_SELF',
      },
    },
  ]) {
    const f = fixture(t, {customer}),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false, JSON.stringify(customer));
    assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID', JSON.stringify(customer));
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'unknown');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
    assert.equal(proof(out)?.goals, undefined);
    assert.equal(f.attempts(), 2, 'the currency read and the customer read, and nothing after the refusal');
  }
  // A second resource in the same row is not the selected customer's row, whatever the customer holds.
  const f = fixture(t, {
      transform: ({resource, envelope}) => {
        if (resource === 'customer') envelope.results[0].campaign = {id: '1'};
      },
    }),
    out = await f.call();
  assert.equal(proof(out)?.complete, false);
  assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID');
  assert.equal(f.attempts(), 2);
});

test('goal and action rows stay exact beside their resource name: an unselected field is refused by the collection that returned it', async t => {
  const d = googleRecipeGoalsData();
  assert.equal(proof(await fixture(t).call())?.complete, true, 'the control: the same fixture without a fault');
  for (const [options, collection] of [
    [{goals: [{...d.goal('PURCHASE', true), descriptiveName: 'unselected'}]}, 'customer_conversion_goal'],
    [{actions: [{...d.action('1', 'PURCHASE', true), type: 'WEBPAGE'}]}, 'conversion_action'],
  ]) {
    const f = fixture(t, options),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false);
    assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
    assert.equal(f.data.requests.at(-1).resource, collection, 'the customer read passed; this collection was refused');
  }
});

test('repeated, malformed, empty or count-incomplete pages cannot establish conversion readiness', async t => {
  for (const transform of [
    args => {
      if (args.resource === 'conversion_action') args.envelope.nextPageToken = 'repeated';
    },
    args => {
      if (args.resource === 'conversion_action') args.envelope.nextPageToken = {opaque: 'bad'};
    },
    args => {
      if (args.resource === 'conversion_action') args.envelope = {...args.envelope, results: [], nextPageToken: 'next'};
      return args.envelope;
    },
    args => {
      if (args.resource === 'conversion_action') args.envelope.totalResultsCount = '100';
    },
    args => {
      if (args.resource === 'conversion_action' && args.page === 1) args.envelope.totalResultsCount = '5';
    },
  ]) {
    const f = fixture(t, {transform}),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false);
    assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
  }
});

test('compact displayed action rows preserve complete collection counts and state evidence', async t => {
  const d = googleRecipeGoalsData(),
    actions = Array.from({length: 25}, (_, i) => d.action(String(i + 1), 'PURCHASE', true)),
    f = fixture(t, {actions, pageSize: 100}),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, true);
  assert.equal(proof(out)?.summary.matching_primary_actions, 25);
  assert.equal(proof(out)?.primary_actions.length, 20);
  assert.equal(proof(out)?.display_omissions.primary_actions, 5);
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
  assert.equal(f.store.documents(f.actor.tenantId, 'campaign_run').length, 0);
});

test('ten-page configuration ceiling refuses before requesting an eleventh page and discards partial proof', async t => {
  const d = googleRecipeGoalsData(),
    f = fixture(t, {
      actions: Array.from({length: 11}, (_, i) => d.action(String(i + 1), 'PURCHASE', true)),
      pageSize: 1,
      allowWrites: false,
    }),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, false);
  assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID');
  assert.equal(proof(out)?.network_requests, 13);
  assert.equal(f.attempts(), 13);
  assert.equal(f.data.requests.filter(r => r.resource === 'conversion_action').length, 10);
  assert.equal(proof(out)?.source_references, undefined);
  assert.equal(proof(out)?.primary_actions, undefined);
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
});

test('read-only goal inspection refuses a login without the existing adwords scope before native egress', async t => {
  const f = fixture(t, {role: 'reader', allowWrites: false});
  f.store.putConnection(
    f.admin,
    {...f.connection, scopes: []},
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const out = await f.call();
  assert.equal(out.success, false, JSON.stringify(out));
  assert.equal(out.error.code, 'INSUFFICIENT_SCOPE');
  assert.equal(f.attempts(), 0);
  assert.equal(f.store.documents(f.actor.tenantId, 'campaign_run').length, 0);
});

test('collection row and byte limits leave no partial configuration proof', async t => {
  const d = googleRecipeGoalsData();
  for (const options of [
    {actions: Array.from({length: 1001}, (_, i) => d.action(String(i + 1), 'PURCHASE', true)), pageSize: 2000},
    {
      transform: ({resource, envelope}) =>
        resource === 'customer_conversion_goal' ? {...envelope, padding: 'x'.repeat(2 * 1024 * 1024)} : envelope,
    },
  ]) {
    const f = fixture(t, options),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false);
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
    if (options.transform) {
      assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_LIMIT');
      assert.equal(proof(out)?.error?.dimension, 'bytes');
    } else assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID');
  }
});

test('transient retry is charged to the whole inspection allowance', async t => {
  const f = fixture(t, {retry: true}),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, true);
  assert.equal(proof(out)?.network_requests, 9);
  assert.equal(proof(out)?.collection_usage.requests, 9);
  assert.equal(f.attempts(), 10);
});

test('all retries stop at the exact 64-request allowance without an extra provider request', async t => {
  const d = googleRecipeGoalsData(),
    goals = [
      'PURCHASE',
      'SIGNUP',
      'DOWNLOAD',
      'ADD_TO_CART',
      'BEGIN_CHECKOUT',
      'SUBSCRIBE_PAID',
      'PHONE_CALL_LEAD',
      'IMPORTED_LEAD',
      'SUBMIT_LEAD_FORM',
      'CONTACT',
    ].map(c => d.goal(c, true)),
    counts = new Map(),
    f = fixture(t, {
      goals,
      pageSize: 1,
      allowWrites: false,
      uncoordinated: true,
      transportResponse: ({init}) => {
        const count = (counts.get(init.body) ?? 0) + 1;
        counts.set(init.body, count);
        if (count % 3 !== 0) return Response.json({error: 'Synthetic retry pressure'}, {status: 503});
      },
    }),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, false);
  assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_LIMIT');
  assert.equal(proof(out)?.error?.dimension, 'requests');
  assert.equal(proof(out)?.network_requests, 64);
  assert.equal(f.attempts(), 64);
  assert.equal(proof(out)?.goals, undefined);
});

test('actor, login, account, scope and approved-profile changes refuse the response and stop the next read', async t => {
  for (const change of [
    ctx => ctx.store.revokeKey(ctx.key),
    ctx =>
      ctx.store.putConnection(
        ctx.admin,
        {...ctx.connection, accounts: ['999'], writeAccounts: []},
        {accessToken: 'synthetic', developerToken: 'synthetic'},
      ),
    ctx =>
      ctx.store.putConnection(ctx.admin, ctx.connection, {
        accessToken: 'synthetic-changed',
        developerToken: 'synthetic',
      }),
    ctx =>
      ctx.store.putConnection(
        ctx.admin,
        {...ctx.connection, scopes: []},
        {accessToken: 'synthetic', developerToken: 'synthetic'},
      ),
    ctx =>
      ctx.store.putDocument(ctx.actor.tenantId, 'client_profile', 'profile', {
        name: 'Changed',
        approved_by: 'admin',
        defaults: {},
      }),
  ]) {
    const f = fixture(t, {
      beforeResponse: ctx => {
        if (ctx.attempts === 2) change(ctx);
      },
    });
    f.store.putDocument(f.actor.tenantId, 'client_profile', 'profile', {
      name: 'Original',
      approved_by: 'admin',
      defaults: {},
    });
    const out = await f.call({profile_id: 'profile'});
    assert.equal(out.success, false, JSON.stringify(out));
    assert.equal(out.data?.conversion_goal_inspection, undefined);
    assert.equal(f.attempts(), 2);
  }
});

test('a failed provider diagnostic remains unknown without returning its raw body', async t => {
  const f = fixture(t, {
      transportResponse: ({init}) => {
        if (JSON.parse(init.body).query.includes('conversion_tracking_setting'))
          return Response.json({error: {code: 400, message: 'synthetic-private-diagnostic'}}, {status: 400});
      },
    }),
    out = await f.call();
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(proof(out)?.complete, false);
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'unknown');
  assert.doesNotMatch(JSON.stringify(proof(out)), /synthetic-private-diagnostic/);
  assert.equal(f.attempts(), 2);
});

// ---------------------------------------------------------------------------------------------------------------------
// Package r25-google-rmf-fixes-2 (2026-12-10). A live account listed the goal UNKNOWN~GOOGLE_HOSTED (field report RMF C.65, which r25-google-rmf-fixes
// answered in the conversion goal and action reviews), and this read-only inspection refused the whole account for it. The pinned v25 document says of
// a category "UNKNOWN: Used for return value only. Represents value unknown in this version." and of an origin "UNKNOWN: The conversion origin is not
// known in this version."; proto3 JSON leaves a default (UNSPECIFIED) out of a row. Such a row is Google's data: it is listed as Google returned it and
// marked, it is never joined to another row by equality (an UNKNOWN is not known to be another UNKNOWN), and every other row is inspected as before.
// Every ID is synthetic.
const account = googleConversionBrief.account_id,
  goalOf = (category, origin, biddable) => ({
    resourceName: `customers/${account}/customerConversionGoals/${category ?? 'UNSPECIFIED'}~${origin ?? 'UNSPECIFIED'}`,
    ...(category === undefined ? {} : {category}),
    ...(origin === undefined ? {} : {origin}),
    biddable,
  }),
  unknownGoal = goalOf('UNKNOWN', 'GOOGLE_HOSTED', true),
  d = googleRecipeGoalsData(),
  /** An action Google lists with a category or origin this API version cannot name. */
  unnamedAction = (id, primary = true, category = 'UNKNOWN', origin = 'GOOGLE_HOSTED') => ({
    ...d.action(id, category, primary),
    origin,
  }),
  purchaseGoal = `customers/${account}/customerConversionGoals/PURCHASE~WEBSITE`;

test('a goal Google returns as UNKNOWN~GOOGLE_HOSTED is listed as returned and marked, and every other row is inspected as before', async t => {
  const f = fixture(t, {goals: [d.goal('PURCHASE', true), d.goal('SUBMIT_LEAD_FORM', false), unknownGoal]}),
    out = await f.call(),
    p = proof(out);
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(p.complete, true, JSON.stringify(p.error));
  assert.equal(p.error, undefined);
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
  assert.deepEqual(
    [p.summary.goals, p.summary.biddable_goals, p.summary.matching_primary_actions, p.summary.unknown_primary_flags],
    [3, 2, 1, 0],
  );
  assert.deepEqual(
    [p.summary.unrecognized_goals, p.summary.unrecognized_actions, p.summary.unverified_primary_links],
    [1, 0, 0],
  );
  const rows = Object.fromEntries(p.goals.map(g => [g.resource_name, g]));
  assert.deepEqual(rows[unknownGoal.resourceName], {
    resource_name: unknownGoal.resourceName,
    category: 'UNKNOWN',
    origin: 'GOOGLE_HOSTED',
    biddable: true,
    unrecognized: true,
    matching_primary_actions: null,
  });
  assert.equal(rows[purchaseGoal].matching_primary_actions, 1);
  assert.equal(Object.hasOwn(rows[purchaseGoal], 'unrecognized'), false, 'a row AMCP can name is unmarked, as before');
  assert.match(p.meaning, /UNVERIFIED/);
  // r25-google-rmf-fixes-3 (2026-12-10): a row this API version cannot name is said in words to have its link to bidding or reporting UNVERIFIED, with no
  // action involved at all: here the only such row is a biddable goal and no primary link is unverified (the count above is 0).
  const bidding = /link of each such row to bidding or reporting is UNVERIFIED/;
  assert.match(p.meaning, bidding);
  for (const id of [
    'account_default_conversion_goals',
    'primary_conversion_actions',
    'conversion_value_configuration',
    'reported_conversion_activity',
  ])
    if (dependency(out, id)) assert.match(dependency(out, id).meaning, bidding, id);
  assert.equal(p.provider_mutations, 0);
  assert.equal(p.source_references.length, 6);
});

test('a goal or action whose category or origin Google leaves out is listed the same way, as UNSPECIFIED, the default proto3 JSON leaves out', async t => {
  const noCategory = goalOf(undefined, 'WEBSITE', true),
    action = d.action('9', 'PURCHASE', true),
    f = fixture(t, {
      goals: [d.goal('PURCHASE', true), noCategory],
      actions: [d.action('1', 'PURCHASE', true), (delete action.category, action)],
    }),
    out = await f.call(),
    p = proof(out);
  assert.equal(p.complete, true, JSON.stringify(p.error));
  assert.deepEqual(
    p.goals.find(g => g.resource_name === noCategory.resourceName),
    {
      resource_name: noCategory.resourceName,
      category: 'UNSPECIFIED',
      origin: 'WEBSITE',
      biddable: true,
      unrecognized: true,
      matching_primary_actions: null,
    },
  );
  assert.deepEqual(
    p.unrecognized_actions.map(a => [
      a.resource_name,
      a.category,
      a.origin,
      a.status,
      a.primary_for_goal,
      a.unrecognized,
    ]),
    [[action.resourceName, 'UNSPECIFIED', 'WEBSITE', 'ENABLED', true, true]],
  );
  // The one action AMCP can name is the only primary action: the other cannot be joined to a goal by a category it does not have.
  assert.deepEqual(
    p.primary_actions.map(a => a.resource_name),
    ['customers/123/conversionActions/1'],
  );
  assert.equal(dependency(out, 'primary_conversion_actions').status, 'ready');
});

test('a goal and an action that are both UNKNOWN are never joined by equality: the link is UNVERIFIED, neither ready nor blocked', async t => {
  const cases = [
    // [name, goals, actions, primary_conversion_actions, unverified links, matching primary actions]
    ['both UNKNOWN~GOOGLE_HOSTED', [unknownGoal], [unnamedAction('7')], 'unknown', 1, 0],
    [
      'a primary flag Google leaves out',
      [unknownGoal],
      [{...unnamedAction('7'), primaryForGoal: undefined}],
      'unknown',
      1,
      0,
    ],
    [
      'only the origin is UNKNOWN on both',
      [goalOf('PURCHASE', 'UNKNOWN', true)],
      [unnamedAction('7', true, 'PURCHASE', 'UNKNOWN')],
      'unknown',
      1,
      0,
    ],
    // A named goal beside it changes nothing about the unnamed pair; an enabled primary action AMCP can name beside it is the verified match.
    ['a named goal beside it', [d.goal('PURCHASE', true), unknownGoal], [unnamedAction('7')], 'unknown', 1, 0],
    [
      'a verified primary action beside it',
      [d.goal('PURCHASE', true), unknownGoal],
      [d.action('1', 'PURCHASE', true), unnamedAction('7')],
      'ready',
      1,
      1,
    ],
    // What cannot be the same value is not a link: a name this version knows is never an UNKNOWN, and a secondary action serves no goal.
    ['a named goal only', [d.goal('PURCHASE', true)], [unnamedAction('7')], 'blocked', 0, 0],
    ['a goal that is not biddable', [goalOf('UNKNOWN', 'GOOGLE_HOSTED', false)], [unnamedAction('7')], 'blocked', 0, 0],
    ['a secondary action', [unknownGoal], [unnamedAction('7', false)], 'blocked', 0, 0],
    ['a hidden action', [unknownGoal], [{...unnamedAction('7'), status: 'HIDDEN'}], 'blocked', 0, 0],
    [
      'an origin that is named on one side',
      [goalOf('PURCHASE', 'UNKNOWN', true)],
      [unnamedAction('7', true, 'PURCHASE', 'WEBSITE')],
      'blocked',
      0,
      0,
    ],
  ];
  for (const [name, goals, actions, primary, links, matching] of cases) {
    const f = fixture(t, {goals, actions}),
      out = await f.call(),
      p = proof(out);
    assert.equal(p.complete, true, name + ': ' + JSON.stringify(p.error));
    assert.equal(dependency(out, 'primary_conversion_actions').status, primary, name);
    assert.equal(p.summary.unverified_primary_links, links, name);
    assert.equal(p.summary.matching_primary_actions, matching, name);
    assert.ok(
      p.primary_actions.every(a => !a.unrecognized),
      name + ': an unnamed action is never listed as a primary action that matches',
    );
    assert.match(p.meaning, /UNVERIFIED/, name);
    if (primary === 'blocked')
      assert.ok(
        out.data.blockers.some(b => b.code === 'GOOGLE_PRIMARY_ACTIONS_UNAVAILABLE'),
        name,
      );
    else assert.ok(!out.data.blockers.some(b => b.code === 'GOOGLE_PRIMARY_ACTIONS_UNAVAILABLE'), name);
  }
});

test('the review says in words that a link through a row this API version cannot name is UNVERIFIED, and invents no blocker for it', async t => {
  const f = fixture(t, {goals: [unknownGoal], actions: [unnamedAction('7')]}),
    out = await f.call(),
    primary = dependency(out, 'primary_conversion_actions');
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(primary.status, 'unknown');
  assert.match(primary.meaning, /cannot name/);
  assert.match(primary.meaning, /UNVERIFIED/);
  assert.equal(primary.evidence.summary.unverified_primary_links, 1);
  assert.equal(dependency(out, 'account_default_conversion_goals').status, 'ready');
  assert.ok(!out.data.blockers.some(b => /^GOOGLE_(BIDDABLE_GOALS|PRIMARY_ACTIONS)_UNAVAILABLE$/.test(b.code)));
  // An account with no such row reads as it always did: no new key, no new sentence.
  const plain = await fixture(t).call();
  assert.doesNotMatch(dependency(plain, 'primary_conversion_actions').meaning, /UNVERIFIED/);
  for (const key of ['unrecognized_goals', 'unrecognized_actions', 'unverified_primary_links'])
    assert.equal(Object.hasOwn(proof(plain).summary, key), false, key);
  assert.equal(Object.hasOwn(proof(plain), 'unrecognized_actions'), false);
});

test('a row AMCP cannot name is still refused when it is malformed, duplicated, out of scope or not what its own name says', async t => {
  const own = `customers/${account}/customerConversionGoals/`;
  assert.equal(
    proof(await fixture(t, {goals: [unknownGoal], actions: [unnamedAction('7')]}).call())?.complete,
    true,
    'the control',
  );
  for (const options of [
    {goals: [{...unknownGoal, resourceName: own + 'UNKNOWN~WEBSITE'}]},
    {goals: [{...unknownGoal, resourceName: own + 'GOOGLE_HOSTED~UNKNOWN'}]},
    {goals: [{...unknownGoal, resourceName: 'customers/999/customerConversionGoals/UNKNOWN~GOOGLE_HOSTED'}]},
    {goals: [{...unknownGoal, resourceName: own + 'UNKNOWN~GOOGLE_HOSTED/1'}]},
    {goals: [unknownGoal, unknownGoal]},
    {goals: [{...unknownGoal, biddable: 'true'}]},
    {goals: [{...unknownGoal, biddable: null}]},
    {goals: [{...unknownGoal, category: 5}]},
    {goals: [{...unknownGoal, descriptiveName: 'unselected'}]},
    // A word outside the pinned contract is no value Google can return for this version.
    {goals: [goalOf('NOT_A_CATEGORY', 'WEBSITE', true)]},
    {goals: [goalOf('PURCHASE', 'NOT_AN_ORIGIN', true)]},
    {actions: [{...unnamedAction('7'), category: 'NOT_A_CATEGORY'}]},
    {actions: [{...unnamedAction('7'), origin: 5}]},
    {actions: [{...unnamedAction('7'), status: 'UNKNOWN'}]},
    {actions: [{...unnamedAction('7'), ownerCustomer: 'customers/999'}]},
    {actions: [{...unnamedAction('7'), primaryForGoal: 'true'}]},
    {actions: [{...unnamedAction('7'), name: ' '}]},
    {actions: [{...unnamedAction('7'), resourceName: `customers/${account}/conversionActions/0`}]},
    {actions: [unnamedAction('7'), unnamedAction('7')]},
    {actions: [{...unnamedAction('7'), type: 'WEBPAGE'}]},
  ]) {
    const f = fixture(t, options),
      out = await f.call(),
      p = proof(out);
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(p?.complete, false, JSON.stringify(options));
    assert.equal(p?.error?.code, 'GOOGLE_GOAL_INSPECTION_INVALID', JSON.stringify(options));
    assert.equal(p?.goals, undefined);
    assert.equal(dependency(out, 'account_default_conversion_goals').status, 'unknown');
    assert.equal(dependency(out, 'primary_conversion_actions').status, 'unknown');
  }
});

test('a row AMCP cannot name that changes between the two reads is a change of the configuration, not an invalid row', async t => {
  for (const [resource, key, change] of [
    [
      'customer_conversion_goal',
      'customerConversionGoal',
      row => (row.category === 'UNKNOWN' ? {...row, biddable: false} : row),
    ],
    [
      'conversion_action',
      'conversionAction',
      row => (row.category === 'UNKNOWN' ? {...row, primaryForGoal: false} : row),
    ],
  ]) {
    const f = fixture(t, {
        goals: [d.goal('PURCHASE', true), unknownGoal],
        actions: [d.action('1', 'PURCHASE', true), unnamedAction('7')],
        transform: args => {
          if (args.resource === resource && args.pass === 2 && args.page === 0)
            args.envelope.results = args.envelope.results.map(r => ({[key]: change(r[key])}));
        },
      }),
      out = await f.call();
    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(proof(out)?.complete, false);
    assert.equal(proof(out)?.error?.code, 'GOOGLE_GOAL_INSPECTION_CHANGED', resource);
    assert.equal(proof(out)?.goals, undefined);
  }
  // The state the two reads agree on carries the row: its hash moves when the row does.
  const hash = async biddable =>
    proof(await fixture(t, {goals: [d.goal('PURCHASE', true), {...unknownGoal, biddable}]}).call()).state_hash;
  assert.notEqual(await hash(true), await hash(false));
});
