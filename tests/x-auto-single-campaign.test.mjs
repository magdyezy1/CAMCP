// r25-auto-finish (item 6): the one create of a campaign (POST /12/accounts/{account_id}/campaigns) takes the funding instrument rule of a campaign batch. The
// instrument it leaves out is the one the ad account lists that can fund (one fills and is said; several are a choice of only those; none says what X lacks), a value
// the request gives is never touched, and the review proves the instrument, a typed one too, by X's own read of it at prepare and again at execute: the account's,
// present and able to fund. `able_to_fund` decides, never the status, because X keeps an ended instrument listed as ACTIVE. A funding instrument is billing data:
// the card text, the limit and the amounts of the fixtures are sentinels that appear nowhere. Synthetic IDs only: another ad account's are long.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {attachedGroup, attachedRow, storeAttachments} from './helpers/xrg-attachments.mjs';

const gateway = 'x_ads_native_action',
  tenant = 'x-single',
  mine = 'acct1',
  other = 'acct2',
  action = 'x_accounts_account_id_campaigns_post',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  registry = new Registry(),
  secret = {accessToken: 'synthetic-token', consumerKey: 'k', consumerSecret: 's', tokenSecret: 't'},
  // What belongs to the other ad account of the login: it must be in no answer, refusal or review of a request for the first.
  foreignInstrument = 'foreignfunding000000000777',
  leaks = /foreign|000000000777/,
  // Billing data of an instrument that no sentence, choice, attachment or audit row may hold.
  sentinelCard = 'SENTINEL-CARD Visa ending in 0650',
  sentinelDebt = 564738291,
  sentinelLimit = 918273645;
const proof = 'GET /12/accounts/{account_id}/funding_instruments';
const fundingRow = (id, parent, able = 'true') =>
  attachedRow('funding_instruments', id, parent, proof, {
    name: 'CREDIT_CARD USD',
    facts: {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: able},
  });
const campaign = (extra = {}) => ({
  name: 'Spring',
  entity_status: 'PAUSED',
  daily_budget_amount_local_micro: 5000000,
  ...extra,
});
const instrument = (id, extra = {}) => ({
  id,
  account_id: mine,
  entity_status: 'ACTIVE',
  able_to_fund: true,
  reasons_not_able_to_fund: [],
  currency: 'USD',
  type: 'CREDIT_CARD',
  description: sentinelCard,
  credit_limit_local_micro: sentinelLimit,
  funded_amount_local_micro: sentinelDebt,
  deleted: false,
  ...extra,
});

/**
 * A synthetic X Ads API behind the real service: the account, its funding instruments and the one route that creates a campaign. `groups` is what the login's
 * automatic run stored; `limited` makes the operator a member limited to `mine` by a client access set. `state.funding.fi3` is what X really lists: an ended
 * instrument that is ACTIVE and cannot fund.
 */
function fixture({groups = [], accounts = [mine], limited = false} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 93).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'x',
      tenantId: tenant,
      gateway,
      accounts,
      writeAccounts: accounts,
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    secret,
  );
  if (groups.length) storeAttachments(store, tenant, 'x', groups);
  const set = limited
      ? saveAccessSet(store, admin, {name: 'Client', bindings: [{gateway, connection_id: 'x', account_id: mine}]})
      : undefined,
    who = {...actor, ...(set ? {accessSetId: set.id} : {})},
    state = {
      funding: {
        fi1: instrument('fi1'),
        fi2: instrument('fi2'),
        fi3: instrument('fi3', {able_to_fund: false, reasons_not_able_to_fund: ['EXPIRED']}),
        fiother: instrument('fiother', {account_id: other}),
      },
      created: null,
    },
    calls = [],
    sent = [];
  let writes = 0;
  const transport = new NativeTransport(async (url, init) => {
    const u = new URL(String(url)),
      method = init?.method ?? 'GET',
      path = u.pathname;
    calls.push(method + ' ' + path);
    const reply = data => Response.json({data: structuredClone(data), request: {params: {}}});
    const missing = () =>
      Response.json({errors: [{code: 'NOT_FOUND', message: 'Not found'}], request: {params: {}}}, {status: 404});
    if (method === 'GET') {
      if (path === '/12/accounts/' + mine)
        return reply({
          id: mine,
          name: 'Account',
          approval_status: 'ACCEPTED',
          timezone: 'America/New_York',
          deleted: false,
        });
      const m = /^\/12\/accounts\/acct1\/funding_instruments\/(\w+)$/.exec(path);
      if (m) return state.funding[m[1]] ? reply(state.funding[m[1]]) : missing();
      if (path === '/12/accounts/acct1/campaigns/camp1' && state.created) return reply(state.created);
      return missing();
    }
    writes++;
    if (method !== 'POST' || path !== '/12/accounts/acct1/campaigns')
      throw Error('Unexpected write ' + method + ' ' + path);
    // X reads a POST's parameters from its form body: that is where the instrument must be.
    const form = Object.fromEntries(new URLSearchParams(String(init.body)));
    sent.push(form);
    state.created = {
      id: 'camp1',
      ...form,
      daily_budget_amount_local_micro: Number(form.daily_budget_amount_local_micro),
      deleted: false,
    };
    return reply(state.created);
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const call = (tool, input) => service.call(tool, input, who),
    prepare = (payload, account = mine, tool = 'prepare') =>
      call('amcp_write', {action: tool, gateway, arguments: {action, account_id: account, payload}}),
    execute = p =>
      call('amcp_write', {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        spend_change_confirmed: true,
      });
  return {store, state, calls, sent, call, prepare, execute, writes: () => writes, close: () => store.close()};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};
const read = (f, path) => f.calls.filter(c => c === 'GET ' + path);
const instrumentPath = id => '/12/accounts/acct1/funding_instruments/' + id;

test('a single campaign create that leaves its funding instrument out takes the one instrument that can fund, proved by the review’s own read at prepare and at execute, and says no billing detail', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('funding_instruments', [
        fundingRow('fi1', mine),
        // X lists it ACTIVE and it cannot fund: its status never makes it a candidate.
        fundingRow('fi3', mine, 'false'),
        fundingRow(foreignInstrument, other),
      ]),
    ],
  });
  try {
    const p = ok(await f.prepare(campaign()));
    assert.equal(
      p.data.found_automatically.message,
      'X funding instrument fi1, found automatically: the platform lists it for this account (read GET /12/accounts/{account_id}/funding_instruments).',
    );
    assert.deepEqual(p.data.found_automatically.funding_instrument, {id: 'fi1', name: 'CREDIT_CARD USD'});
    assert.deepEqual(
      p.data.execute_requirements.reasons.filter(r => r.effect === 'found_automatically'),
      [{effect: 'found_automatically', reason: p.data.found_automatically.message}],
    );
    // In the body, where the one create carries its fields; the caller's own fields stay.
    assert.deepEqual(p.data.request.body, campaign({funding_instrument_id: 'fi1'}));
    // The review read the instrument: it is the account's and it can fund (`able_to_fund`), the proof that stays. Only this one, never the ended one.
    assert.equal(read(f, instrumentPath('fi1')).length, 1, f.calls.join(', '));
    assert.equal(read(f, instrumentPath('fi3')).length, 0);
    for (const text of [p, f.store.documents(tenant, 'website_assets'), f.store.audit(tenant, 1000)].map(x =>
      JSON.stringify(x),
    ))
      for (const secretValue of [sentinelCard, String(sentinelLimit), String(sentinelDebt)])
        assert.ok(!text.includes(secretValue), secretValue + ' reached ' + text.slice(0, 80));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(f.writes(), 0, 'prepare sends nothing');
    ok(await f.execute(p));
    // Again at execute, before anything was sent, and what X was sent is the instrument, in the form body.
    assert.equal(read(f, instrumentPath('fi1')).length, 2, f.calls.join(', '));
    assert.equal(f.writes(), 1);
    assert.equal(f.sent[0].funding_instrument_id, 'fi1');
    assert.equal(f.sent[0].name, 'Spring');
  } finally {
    f.close();
  }
});

test('several instruments that can fund are a choice of only the account’s own, each with the call that sends it; an ACTIVE one that cannot fund is not one of them', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [
      attachedGroup('funding_instruments', [
        fundingRow('fi1', mine),
        fundingRow('fi2', mine),
        fundingRow('fi3', mine, 'false'),
        fundingRow(foreignInstrument, other),
      ]),
    ],
  });
  try {
    const r = await f.prepare(campaign());
    assertRefused(r, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => [c.id, c.name]),
      [
        ['fi1', 'CREDIT_CARD USD'],
        ['fi2', 'CREDIT_CARD USD'],
      ],
    );
    assert.equal(r.error.details.field, 'funding_instrument_id');
    assert.deepEqual(r.meta.untrusted_paths, ['error.details.candidates']);
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.doesNotMatch(JSON.stringify(r), new RegExp(sentinelCard + '|' + sentinelLimit + '|' + sentinelDebt));
    assert.equal(f.calls.length, 0, 'nothing was read before the choice');
    for (const c of r.error.details.candidates) {
      // Each call prepares the same create, whole, with the choice made.
      assert.deepEqual(c.next_call.arguments.arguments.payload, campaign({funding_instrument_id: c.id}));
      const chosen = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.request.body.funding_instrument_id, c.id);
      assert.equal(chosen.data.found_automatically, undefined, 'an instrument the person chose is not "found"');
    }
  } finally {
    f.close();
  }
});

test('no instrument that can fund, a list never read and a list that did not finish say what X or AMCP lacks; nothing is read or sent', async () => {
  const cases = [
    [
      'none (the one X lists is ACTIVE and cannot fund)',
      [attachedGroup('funding_instruments', [fundingRow('fi3', mine, 'false'), fundingRow(foreignInstrument, other)])],
      /X lists no funding instrument that can fund a campaign for this ad account \(its funding instrument list/,
    ],
    [
      'never read',
      [],
      /AMCP has not read this account’s X funding instrument list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    ],
    [
      'unfinished',
      [
        attachedGroup('funding_instruments', [fundingRow('fi1', mine)], {
          complete: false,
          diagnostics: [{code: 'UPSTREAM_ERROR', account_id: mine}],
        }),
      ],
      /The last read of this account’s X funding instrument list did not finish/,
    ],
  ];
  for (const [label, groups, message] of cases) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const r = await f.prepare(campaign());
      assertRefused(r, 'FUNDING_INSTRUMENT_REQUIRED', {writes: f.writes, message});
      assert.equal(r.error.details.field, 'funding_instrument_id', label);
      assert.doesNotMatch(r.error.message, /must bind|administrator|provision/, label);
      assert.equal(f.calls.length, 0, label);
      assert.doesNotMatch(JSON.stringify(r), leaks, label);
    } finally {
      f.close();
    }
  }
});

test('an instrument the request names is never changed, listed or not, and the review still proves it: the account’s, present, and able to fund', async () => {
  const f = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    const typed = ok(await f.prepare(campaign({funding_instrument_id: 'fi2'})));
    assert.equal(typed.data.request.body.funding_instrument_id, 'fi2');
    assert.equal(typed.data.found_automatically, undefined);
    // X's own read of it is the proof, the same one a stored attachment gets.
    assert.equal(read(f, instrumentPath('fi2')).length, 1);
    assert.equal(read(f, instrumentPath('fi1')).length, 0, 'the attachment was not asked about a value that was given');
    // Not an instrument X lists for this account: refused as a batch's is.
    assertRefused(await f.prepare(campaign({funding_instrument_id: 'nope'})), 'STATE_NOT_FOUND', {writes: f.writes});
    // Listed ACTIVE, and unable to fund (ended): refused whatever its status says.
    assertRefused(await f.prepare(campaign({funding_instrument_id: 'fi3'})), 'INVALID_X_ENTITY_BATCH', {
      writes: f.writes,
      message: /Funding instrument fi3 cannot fund campaigns \(EXPIRED\)/,
    });
    // Another ad account's instrument, which X's read of this account answers all the same.
    assertRefused(await f.prepare(campaign({funding_instrument_id: 'fiother'})), 'RESOURCE_SCOPE_REQUIRED', {
      writes: f.writes,
    });
  } finally {
    f.close();
  }
});

test('an instrument that was attached and that X no longer lets fund is refused when the review reads it, and again at execute; nothing is sent', async () => {
  // An X ID is letters and digits: `figone` passes the format check, so the review's own read of it is what refuses.
  const gone = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('figone', mine)])]});
  try {
    assertRefused(await gone.prepare(campaign()), 'STATE_NOT_FOUND', {writes: gone.writes});
  } finally {
    gone.close();
  }
  // It could fund when it was attached; X now says it cannot, and still lists it ACTIVE.
  const spent = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi3', mine)])]});
  try {
    assertRefused(await spent.prepare(campaign()), 'INVALID_X_ENTITY_BATCH', {
      writes: spent.writes,
      message: /Funding instrument fi3 cannot fund campaigns \(EXPIRED\)/,
    });
  } finally {
    spent.close();
  }
  const later = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    const p = ok(await later.prepare(campaign()));
    later.state.funding.fi1.able_to_fund = false;
    assertRefused(await later.execute(p), ['INVALID_X_ENTITY_BATCH', 'STATE_CHANGED'], {writes: later.writes});
    assert.equal(later.writes(), 0);
  } finally {
    later.close();
  }
});

test('a member limited to one ad account fills from that account’s own attachments, and learns nothing of the other’s in any answer', async () => {
  const f = fixture({
    accounts: [mine, other],
    limited: true,
    groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine), fundingRow(foreignInstrument, other)])],
  });
  try {
    const p = ok(await f.prepare(campaign()));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(p.data.request.body.funding_instrument_id, 'fi1');
    // The other ad account is outside the set: its create with the instrument left out is refused with no candidate, count or ID of it.
    const foreign = await f.prepare(campaign(), other);
    assertRefused(foreign, 'FUNDING_INSTRUMENT_REQUIRED', {writes: f.writes});
    assert.doesNotMatch(JSON.stringify(foreign), leaks);
    assert.doesNotMatch(JSON.stringify(foreign), /fi1/);
    // Two for this account and one for the other: only this account's are listed.
    storeAttachments(f.store, tenant, 'x', [
      attachedGroup('funding_instruments', [
        fundingRow('fi1', mine),
        fundingRow('fi2', mine),
        fundingRow(foreignInstrument, other),
      ]),
    ]);
    const several = await f.prepare(campaign());
    assertRefused(several, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      several.error.details.candidates.map(c => c.id),
      ['fi1', 'fi2'],
    );
    assert.doesNotMatch(JSON.stringify(several), leaks);
  } finally {
    f.close();
  }
});

test('a funding instrument that is present and is no X ID is refused as a batch’s is, before anything is read or sent: null, an empty string, a number, uppercase', async () => {
  const f = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    for (const bad of [null, '', 123, 'FI-2']) {
      const r = await f.prepare(campaign({funding_instrument_id: bad}));
      assertRefused(r, 'INVALID_X_ENTITY_BATCH', {
        writes: f.writes,
        message: /funding_instrument_id is an X ID such as 8yn7m/,
      });
      assert.equal(r.data?.found_automatically, undefined, String(bad));
    }
    // Refused at the shape check: no read of the account or of an instrument, and the attachment was not asked about a value that was given.
    assert.equal(f.calls.length, 0, f.calls.join(', '));
    // An inspect shows the same shape refusal.
    const inspected = await f.prepare(campaign({funding_instrument_id: 'FI-2'}), mine, 'inspect');
    assert.equal(
      (inspected.data?.error ?? inspected.error)?.code,
      'INVALID_X_ENTITY_BATCH',
      JSON.stringify(inspected).slice(0, 600),
    );
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});

test('an inspect looks nothing up: a campaign with no instrument is what it was, and nothing is read', async () => {
  const f = fixture({groups: [attachedGroup('funding_instruments', [fundingRow('fi1', mine)])]});
  try {
    const r = await f.prepare(campaign(), mine, 'inspect');
    assert.equal(r.data?.found_automatically, undefined, JSON.stringify(r).slice(0, 600));
    assert.equal(f.calls.length, 0);
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});
