import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {metaSplitTestStateChecks} from '../dist/src/meta-split-tests.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {wholeId} from './helpers/whole-id.mjs';

/**
 * Meta split tests (Marketing API v25.0 "Ad Study" reference and "Split Testing" guide, checked 2026-09-28).
 */
const gateway = 'meta_native_action',
  registry = new Registry(),
  actions = {create: 'meta_business_id_ad_studies_create', update: 'meta_ad_study_id_update'};
const actor = {tenantId: 'meta-split-tests', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const start = 1893456000,
  end = 1894665600,
  iso = s => new Date(s * 1000).toISOString().replace('.000Z', '+0000');
const study = (o = {}) => ({
  name: 'Placement test',
  description: 'Feed against stories',
  type: 'SPLIT_TEST',
  start_time: start,
  end_time: end,
  cells: [
    {name: 'Feed', treatment_percentage: 50, adsets: ['601']},
    {name: 'Stories', treatment_percentage: 50, adsets: ['602']},
  ],
  ...o,
});
function fixture(o = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 107).toString('base64')),
    calls = [];
  // `lose`: Meta received a write and its answer was lost on the way (the write may have been applied).
  let writes = 0,
    next = 9500,
    lose = false;
  store.putConnection(
    owner,
    {
      id: 'm',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: o.scopes ?? ['ads_management'],
    },
    {accessToken: 'synthetic'},
  );
  // r25-approval-modes: this test is about the every_change gate; the default is never.
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
  const adsets = new Map([
    ['601', {account_id: '123', name: 'Feed placements', status: 'ACTIVE'}],
    ['602', {account_id: '123', name: 'Stories placements', status: 'ACTIVE'}],
    ['603', {account_id: '123', name: 'Busy ad set', status: 'ACTIVE'}],
    ['604', {account_id: '123', name: 'Old ad set', status: 'ARCHIVED'}],
  ]);
  const campaigns = new Map([
    ['701', {account_id: '123', name: 'Prospecting', status: 'ACTIVE'}],
    ['702', {account_id: '123', name: 'Retargeting', status: 'PAUSED'}],
  ]);
  const studies = new Map([
    [
      '9100',
      {
        name: 'Running test',
        type: 'SPLIT_TEST',
        start_time: 1767225600,
        end_time: 4102444800,
        business: '555',
        cells: [{name: 'Only', treatment_percentage: 50, adsets: ['603'], campaigns: []}],
      },
    ],
    [
      '9200',
      {name: 'Lift of another business', type: 'LIFT', start_time: start, end_time: end, business: '777', cells: []},
    ],
    [
      '9300',
      {name: 'Old test', type: 'SPLIT_TEST', start_time: 1577836800, end_time: 1580515200, business: '555', cells: []},
    ],
  ]);
  const pick = (obj, f) =>
    Object.fromEntries(
      String(f)
        .split(',')
        .filter(k => obj[k] !== undefined)
        .map(k => [k, obj[k]]),
    );
  const missing = () =>
    Response.json(
      {
        error: {
          message: 'Unsupported get request. Object with ID does not exist',
          type: 'GraphMethodException',
          code: 100,
          error_subcode: 33,
        },
      },
      {status: 400},
    );
  const transport = new NativeTransport(
    async (url, init) => {
      const u = new URL(String(url)),
        path = u.pathname,
        method = init.method,
        f = u.searchParams.get('fields');
      calls.push({path, method});
      if (method === 'GET') {
        // r25-auto-meta-snap: `noBusiness` is an ad account that belongs to no Meta business.
        if (path === '/v26.0/act_123')
          return Response.json({
            id: 'act_123',
            ...(f.includes('business') && !o.noBusiness ? {business: {id: '555', name: 'Synthetic business'}} : {}),
          });
        if (path === '/v26.0/act_123/adsets')
          return Response.json({
            data: [...adsets].map(([id, a]) => ({id, ...pick(a, f ?? 'name')})),
            paging: {cursors: {before: 'b', after: 'a'}},
          });
        if (path === '/v26.0/act_123/campaigns')
          return Response.json({
            data: [...campaigns].map(([id, c]) => ({id, ...pick(c, f ?? 'name')})),
            paging: {cursors: {before: 'b', after: 'a'}},
          });
        let m = /^\/v26\.0\/(\d+)\/ad_studies$/.exec(path);
        if (m)
          return Response.json({
            data: [...studies]
              .filter(([, s]) => s.cells.some(c => [...c.adsets, ...c.campaigns].includes(m[1])))
              .map(([id, s]) => ({id, type: s.type, start_time: iso(s.start_time), end_time: iso(s.end_time)})),
          });
        m = /^\/v26\.0\/(\d+)\/cells$/.exec(path);
        if (m && studies.has(m[1])) {
          assert.equal(f, 'name,treatment_percentage,adsets.limit(100){id},campaigns.limit(100){id}');
          return Response.json({
            data: studies.get(m[1]).cells.map((c, i) => ({
              id: m[1] + i,
              name: c.name,
              treatment_percentage: c.treatment_percentage,
              ...(c.adsets.length ? {adsets: {data: c.adsets.map(id => ({id}))}} : {}),
              ...(c.campaigns.length ? {campaigns: {data: c.campaigns.map(id => ({id}))}} : {}),
            })),
          });
        }
        m = /^\/v26\.0\/(\d+)$/.exec(path);
        if (m && adsets.has(m[1])) return Response.json({id: m[1], ...pick(adsets.get(m[1]), f)});
        if (m && campaigns.has(m[1])) return Response.json({id: m[1], ...pick(campaigns.get(m[1]), f)});
        if (m && studies.has(m[1])) {
          const s = studies.get(m[1]);
          return Response.json({
            id: m[1],
            name: s.name,
            ...(s.description ? {description: s.description} : {}),
            type: s.type,
            start_time: iso(s.start_time),
            end_time: iso(s.end_time),
            business: {id: s.business, name: 'Business ' + s.business},
            created_by: {id: '42', name: 'Someone'},
          });
        }
        return missing();
      }
      writes++;
      if (lose) throw new TypeError('synthetic lost response');
      const b = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
      if (o.mode === 'error') return Response.json({error: {message: 'Invalid parameter', code: 100}}, {status: 400});
      if (path === '/v26.0/555/ad_studies') {
        const id = String(next++),
          cells = JSON.parse(b.cells);
        if (o.mode !== 'ignore')
          studies.set(id, {
            name: b.name,
            description: b.description,
            type: b.type,
            start_time: Number(b.start_time),
            end_time: Number(b.end_time),
            business: '555',
            cells: cells.map(c => ({
              name: c.name,
              treatment_percentage: Number(c.treatment_percentage),
              adsets: (c.adsets ?? []).map(String),
              campaigns: (c.campaigns ?? []).map(String),
            })),
          });
        return Response.json({id});
      }
      const m = /^\/v26\.0\/(\d+)$/.exec(path);
      if (m && studies.has(m[1])) {
        const s = studies.get(m[1]);
        if (o.mode !== 'ignore') {
          if (b.name !== undefined) s.name = b.name;
          if (b.description !== undefined) s.description = b.description;
          if (b.end_time !== undefined) s.end_time = Number(b.end_time);
        }
        return Response.json({success: true});
      }
      throw Error('Unexpected ' + method + ' ' + path);
    },
    async () => {},
    30000,
    8 * 1024 * 1024,
    100,
  );
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const discover = async () => {
    ok(
      await service.call(
        gateway,
        {action: 'meta_ad_account_id_adsets_get', account_id: '123', params: {fields: 'id,name,account_id'}},
        actor,
      ),
    );
    ok(
      await service.call(
        gateway,
        {action: 'meta_ad_account_id_campaigns_get', account_id: '123', params: {fields: 'id,name,account_id'}},
        actor,
      ),
    );
  };
  // r25-auto-meta-snap: a `null` business is a study that names none, which takes the ad account's own.
  const create = (payload, business = '555') =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        arguments: {
          action: actions.create,
          account_id: '123',
          params: business === null ? {} : {business_id: business},
          payload,
        },
      },
      actor,
    );
  const update = (id, payload) =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        arguments: {action: actions.update, account_id: '123', params: {ad_study_id: id}, payload},
      },
      actor,
    );
  const execute = (p, extra = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        ...extra,
      },
      actor,
    );
  const verify = p => service.call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}, actor);
  return {
    store,
    calls,
    studies,
    discover,
    create,
    update,
    execute,
    verify,
    writes: () => writes,
    setLose: value => {
      lose = value;
    },
    last: () => String(next - 1),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};

test("ad set and campaign split tests are created on the account's business after spending confirmation and verify; a study is renamed and extended; a replay sends nothing", async () => {
  const f = fixture();
  try {
    await f.discover();
    const p = ok(await f.create(study()));
    assert.equal(p.data.creative_impact.operation, 'create');
    assert.equal(p.data.creative_impact.may_affect_serving, true);
    assert.equal(p.data.creative_impact.business, '555');
    assert.equal((await f.execute(p)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes(), 0);
    ok(await f.execute(p, {spend_change_confirmed: true}));
    const id = f.last();
    assert.equal(f.studies.get(id).cells.length, 2);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    assert.equal((await f.execute(p, {spend_change_confirmed: true})).data.replayed, true);
    const {description: _, ...campaignTest} = study({
      name: 'Campaign test',
      cells: [
        {name: 'Prospecting', treatment_percentage: 40, campaigns: ['701']},
        {name: 'Retargeting', treatment_percentage: 40, campaigns: ['702']},
      ],
    });
    const c = ok(await f.create(campaignTest));
    ok(await f.execute(c, {spend_change_confirmed: true}));
    assert.equal(ok(await f.verify(c)).data.status, 'verified');
    const u = ok(await f.update(id, {name: 'Placement test v2', end_time: end + 86400}));
    assert.equal(u.data.creative_impact.may_affect_serving, true);
    assert.equal((await f.execute(u)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    ok(await f.execute(u, {spend_change_confirmed: true}));
    assert.equal(ok(await f.verify(u)).data.status, 'verified');
    const d = ok(await f.update(id, {description: 'Feed against stories, extended'}));
    assert.equal(d.data.creative_impact.may_affect_serving, false);
    ok(await f.execute(d));
    assert.equal(ok(await f.verify(d)).data.status, 'verified');
    assert.equal(f.writes(), 4);
  } finally {
    f.store.close();
  }
});

test('malformed studies are refused before any request; other businesses, busy, archived and unlisted objects and unfit updates after reading', async () => {
  const cells2 = (a, b) => [
    {name: 'A', treatment_percentage: 50, ...a},
    {name: 'B', treatment_percentage: 50, ...b},
  ];
  const cases = [
    ['a lift study', study({type: 'LIFT'})],
    ['a creative test', study({type: 'SPLIT_TEST_V2'})],
    ['a test budget', study({creative_test_config: {daily_budget: 15000}})],
    ['viewers', study({viewers: [42]})],
    ['one cell', study({cells: [{name: 'A', treatment_percentage: 50, adsets: ['601']}]})],
    [
      'eleven cells',
      study({
        cells: Array.from({length: 11}, (_, i) => ({
          name: 'C' + i,
          treatment_percentage: 10,
          adsets: [String(600 + i)],
        })),
      }),
    ],
    [
      'a 5% cell',
      study({
        cells: [
          {name: 'A', treatment_percentage: 5, adsets: ['601']},
          {name: 'B', treatment_percentage: 50, adsets: ['602']},
        ],
      }),
    ],
    [
      '110%',
      study({
        cells: [
          {name: 'A', treatment_percentage: 60, adsets: ['601']},
          {name: 'B', treatment_percentage: 50, adsets: ['602']},
        ],
      }),
    ],
    ['mixed levels', study({cells: cells2({adsets: ['601']}, {campaigns: ['701']})})],
    ['both levels in a cell', study({cells: cells2({adsets: ['601'], campaigns: ['701']}, {adsets: ['602']})})],
    ['an empty cell', study({cells: cells2({adsets: []}, {adsets: ['602']})})],
    ['an ad set in two cells', study({cells: cells2({adsets: ['601']}, {adsets: ['601']})})],
    [
      'repeated cell names',
      study({
        cells: [
          {name: 'A', treatment_percentage: 50, adsets: ['601']},
          {name: 'A', treatment_percentage: 50, adsets: ['602']},
        ],
      }),
    ],
    ['a whole ad account', study({cells: cells2({adaccounts: ['123']}, {adsets: ['602']})})],
    ['an end before the start', study({end_time: start - 1})],
    ['a padded name', study({name: ' Placement test'})],
  ];
  for (const [label, payload] of cases) {
    const f = fixture();
    try {
      const r = await f.create(payload);
      assert.equal(r.error?.code, 'INVALID_META_SPLIT_TEST', label + ': ' + JSON.stringify(r).slice(0, 300));
      assert.equal(f.calls.length, 0, label);
    } finally {
      f.store.close();
    }
  }
  for (const [label, payload] of [
    ['cells in an update', {cells: []}],
    ['start_time in an update', {start_time: start}],
    ['an empty update', {}],
  ]) {
    const f = fixture();
    try {
      assert.equal((await f.update('9100', payload)).error?.code, 'INVALID_META_SPLIT_TEST', label);
      assert.equal(f.calls.length, 0, label);
    } finally {
      f.store.close();
    }
  }
  const f = fixture();
  try {
    await f.discover();
    assert.equal((await f.create(study(), '777')).error?.code, 'RESOURCE_SCOPE_REQUIRED');
    assert.match(
      (await f.create(study({cells: cells2({adsets: ['603']}, {adsets: ['602']})}))).error?.message ?? '',
      /already in split test 9100/,
    );
    assert.match(
      (await f.create(study({cells: cells2({adsets: ['604']}, {adsets: ['602']})}))).error?.message ?? '',
      /ARCHIVED/,
    );
    assert.equal(
      (await f.create(study({cells: cells2({adsets: ['699']}, {adsets: ['602']})}))).error?.code,
      'RESOURCE_SCOPE_REQUIRED',
      'an ad set the account never listed',
    );
    assert.equal((await f.update('9200', {name: 'Mine'})).error?.code, 'RESOURCE_SCOPE_REQUIRED');
    assert.match((await f.update('9300', {end_time: end})).error?.message ?? '', /has ended/);
    assert.match((await f.update('9100', {name: 'Running test'})).error?.message ?? '', /already has these values/);
    assert.equal((await f.update('9999', {name: 'Missing'})).error?.code, 'STATE_NOT_FOUND');
    assert.equal(f.writes(), 0);
  } finally {
    f.store.close();
  }
  const g = fixture({scopes: ['ads_read']});
  try {
    await g.discover();
    assert.equal((await g.create(study())).error?.code, 'INSUFFICIENT_SCOPE');
  } finally {
    g.store.close();
  }
});

test('an error reply is never resubmitted, ignored writes are not verified, and the ledger lists both rows', async () => {
  const e = fixture({mode: 'error'});
  try {
    await e.discover();
    const p = ok(await e.create(study()));
    assert.equal((await e.execute(p, {spend_change_confirmed: true})).success, false);
    assert.equal((await e.execute(p, {spend_change_confirmed: true})).success, false);
    assert.equal(e.writes(), 1);
  } finally {
    e.store.close();
  }
  const g = fixture({mode: 'ignore'});
  try {
    await g.discover();
    const p = ok(await g.create(study()));
    ok(await g.execute(p, {spend_change_confirmed: true}));
    assert.notEqual(ok(await g.verify(p)).data.status, 'verified', 'the study was never created');
    const u = ok(await g.update('9100', {name: 'Renamed'}));
    ok(await g.execute(u));
    assert.notEqual(ok(await g.verify(u)).data.status, 'verified');
  } finally {
    g.store.close();
  }
  for (const [kind, action] of Object.entries(actions)) {
    const row = actionContracts(registry).find(r => r.gateway === gateway && r.action === action);
    assert.equal(row?.status, 'reviewed_write_family', kind);
    assert.equal(row.family, 'meta_split_tests', kind);
  }
});

// r25-auto-meta-snap (owner, 2026-12-01: "i shouldn't ask my users to input every single ID"): the business of a study is the ad account's
// own, which Meta's read of the account already proves, so a study that names none is created on it, and the review says so.
test('a study that names no business is created on the ad account’s own business, which the review states and execute proves again', async () => {
  const f = fixture();
  try {
    await f.discover();
    const p = ok(await f.create(study(), null));
    assert.equal(p.data.creative_impact.business, '555');
    assert.match(
      p.data.creative_impact.business_found_automatically,
      /^Business 555, found automatically: the ad account’s own business/,
    );
    // The reviewed request holds the business, never the name the compile gave the path.
    assert.equal(f.store.documents(actor.tenantId, 'write_review').at(-1).plan.path, '/v26.0/555/ad_studies');
    // A study that names the account's own business is the same review, without the statement (prepared before the first is executed:
    // an executed study holds its ad sets in a running test).
    const typed = ok(await f.create(study({name: 'Typed business'}), '555'));
    assert.equal(typed.data.creative_impact.business, '555');
    assert.equal(typed.data.creative_impact.business_found_automatically, undefined);
    assert.equal((await f.execute(p)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes(), 0);
    ok(await f.execute(p, {spend_change_confirmed: true}));
    assert.equal(f.studies.get(f.last()).business, '555');
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    assert.ok(f.calls.some(c => c.method === 'POST' && c.path === '/v26.0/555/ad_studies'));
    assert.ok(!f.calls.some(c => c.path.includes('account-business')), 'the name is never sent');
  } finally {
    f.store.close();
  }
});

test('a business the request names that is not the ad account’s is refused as before, and the refusal never names the account’s own', async () => {
  const f = fixture();
  try {
    await f.discover();
    const refused = await f.create(study(), '777');
    assertRefused(refused, 'RESOURCE_SCOPE_REQUIRED', {writes: () => f.writes()});
    assert.match(refused.error.message, /Leave business_id out/);
    // The answer holds a request ID and hashes: 555 is checked as a whole token (tests/helpers/whole-id.mjs), not inside one of them.
    assert.doesNotMatch(
      JSON.stringify(refused),
      wholeId('555'),
      'the account’s own business is an agency’s when the account is a client’s',
    );
  } finally {
    f.store.close();
  }
  // An ad account that belongs to no business says so, and nothing is sent: a study belongs to a business.
  const none = fixture({noBusiness: true});
  try {
    await none.discover();
    for (const business of [null, '555']) {
      const refused = await none.create(study(), business);
      assertRefused(refused, 'RESOURCE_SCOPE_REQUIRED', {writes: () => none.writes()});
      assert.match(refused.error.message, /belongs to no Meta business/);
    }
  } finally {
    none.store.close();
  }
});

// The lead's D2 (2026-12-01, the owner's floor of no duplicate writes): a business left out and the same business typed are one create to the guard
// against creating twice, whichever is prepared first. The business is filled from Meta's own read of the ad account, after the request was first
// identified, so the guard compares the identity of the filled request too. (A study that completed holds its ad sets in a running test, so the
// guard is tried with a first create whose answer was lost.)
test('a study that leaves its business out and the same study that names it are one create to the guard, in either order', async () => {
  for (const [first, second] of [
    ['omitted', 'typed'],
    ['typed', 'omitted'],
  ]) {
    const label = first + ' then ' + second,
      f = fixture(),
      make = kind => f.create(study(), kind === 'omitted' ? null : '555');
    try {
      await f.discover();
      const a = ok(await make(first)),
        identity = r => f.store.document(actor.tenantId, 'write_review', r.data.review_id).request_identity;
      // Prepared, neither sent: the same request has the same identity, typed or found.
      assert.equal(identity(ok(await make(second))), identity(a), label + ': one request, one identity');
      f.setLose(true);
      assertRefused(await f.execute(a, {spend_change_confirmed: true}), 'WRITE_OUTCOME_UNCERTAIN');
      f.setLose(false);
      const sent = f.writes(),
        b = await make(second);
      assertRefused(b, 'DUPLICATE_OF_UNCERTAIN_WRITE');
      assert.equal(b.error.details.earlier_match, 'identical', label);
      assert.equal(b.error.details.earlier_review_id, a.data.review_id, label);
      assert.equal(f.writes(), sent, label + ': nothing more was sent');
    } finally {
      f.store.close();
    }
  }
});

test('a review that still holds the name the compile gave the business is completed at prepare and never executed', () => {
  const plan = () => ({
    gateway,
    accountId: '123',
    action: actions.create,
    method: 'POST',
    path: '/v26.0/account-business/ad_studies',
    query: {},
    headers: {},
    body: study(),
    readOnly: false,
    destructive: false,
    requiresConfirmation: true,
    evidence: 'synthetic',
    warnings: [],
  });
  const state = [{business: '555', objects: {}}];
  const prepared = plan();
  metaSplitTestStateChecks(prepared, state, true);
  assert.equal(prepared.path, '/v26.0/555/ad_studies');
  // At execute the name is a refusal, and so is a state with no business to complete it from.
  assert.throws(
    () => metaSplitTestStateChecks(plan(), state, false),
    e => assertRefused(e, 'INCOMPLETE_STATE'),
  );
  assert.throws(
    () => metaSplitTestStateChecks(plan(), [{business: null}], true),
    e => assertRefused(e, 'INCOMPLETE_STATE'),
  );
  // A path that names its business is left as it is, at prepare and at execute.
  const typed = {...plan(), path: '/v26.0/555/ad_studies'};
  metaSplitTestStateChecks(typed, state, true);
  metaSplitTestStateChecks(typed, state, false);
  assert.equal(typed.path, '/v26.0/555/ad_studies');
});
