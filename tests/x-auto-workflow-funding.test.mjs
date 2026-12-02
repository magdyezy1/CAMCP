// r25-auto-finish (item 3): the generic create_campaign workflow of amcp_native_action refuses an X campaign that names no funding_instrument_id
// (FUNDING_INSTRUMENT_REQUIRED). It compiles from the call alone and reads nothing from X, so no read of an instrument proves one chosen for the caller: nothing
// is filled, not even the only one. The refusal lists the funding instruments the login attached to the ad account that can fund (ID, type and currency only), one call
// each that repeats the workflow with that instrument; none says what X lacks; a value the call names is never touched; a member limited to one ad account sees only
// that account's. Synthetic IDs only: the other ad account's are long, and the billing sentinels of the rows appear nowhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {attachedGroup, attachedRow, storeAttachments} from './helpers/xrg-attachments.mjs';

const gateway = 'x_ads_native_action',
  tenant = 'x-auto-workflow-funding',
  mine = 'xacct18ce54d4a',
  other = 'xacct18ce54d4b',
  operator = {tenantId: tenant, userId: 'operator', role: 'operator'},
  admin = {...operator, role: 'admin'},
  secret = {accessToken: 'synthetic-token', consumerKey: 'k', consumerSecret: 's', tokenSecret: 't'},
  proof = 'GET /12/accounts/{account_id}/funding_instruments',
  // What belongs to the other ad account of the login: it must be in no answer for the first.
  foreignInstrument = 'foreignfunding000000000777',
  // Billing data a row must never carry into an answer.
  sentinelCard = 'SENTINEL-CARD Visa ending in 0650',
  sentinelLimit = 918273645;

const fundingRow = (id, parent, able = 'true', extra = {}) =>
  attachedRow('funding_instruments', id, parent, proof, {
    name: 'CREDIT_CARD USD',
    facts: {type: 'CREDIT_CARD', currency: 'USD', able_to_fund: able},
    ...extra,
  });
const group = (...rows) => attachedGroup('funding_instruments', rows);

function world(groups, {limited = false} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 95).toString('base64'));
  store.ensureTenant(tenant);
  store.putConnection(
    admin,
    {
      id: 'x',
      tenantId: tenant,
      gateway,
      accounts: [mine, other],
      writeAccounts: [mine, other],
      enabled: true,
      label: 'Synthetic X',
      scopes: [],
    },
    secret,
  );
  if (groups) storeAttachments(store, tenant, 'x', groups);
  const set = limited
      ? saveAccessSet(store, admin, {name: 'Client', bindings: [{gateway, connection_id: 'x', account_id: mine}]})
      : undefined,
    who = {...operator, ...(set ? {accessSetId: set.id} : {})},
    calls = [];
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async url => {
        calls.push(String(url));
        throw new Error('No provider call while the workflow is compiled or previewed');
      },
      undefined,
      undefined,
      undefined,
      10000,
    ),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  return {
    store,
    calls,
    create: (extra = {}, account = mine, actor = who) =>
      service.call(
        'amcp_native_action',
        {
          operation: 'create_campaign',
          arguments: {platform: 'x', account_id: account, name: 'Spring', objective: 'REACH', ...extra},
        },
        actor,
      ),
    again: next => service.call(next.tool, next.arguments, who),
  };
}

test('one funding instrument that can fund is listed, never filled: the refusal has one call that repeats the workflow with it', async () => {
  const w = world([
    group(
      fundingRow('fi1', mine, 'true', {description: sentinelCard, credit_limit: sentinelLimit}),
      fundingRow('fi2', mine, 'false'),
      fundingRow(foreignInstrument, other),
    ),
  ]);
  try {
    const r = await w.create();
    assertRefused(r, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED');
    assert.match(
      r.error.message,
      /^This ad account lists 1 funding instrument that can fund a campaign\. This workflow reads nothing from X that would prove one, so AMCP chooses none for you, even when there is only one\./,
    );
    // ID, type and currency only: the candidate is its ID and the name its type and currency make.
    assert.deepEqual(
      r.error.details.candidates.map(c => [c.id, c.name]),
      [['fi1', 'CREDIT_CARD USD']],
    );
    assert.deepEqual(r.meta.untrusted_paths, ['error.details.candidates']);
    assert.equal(r.error.details.next_call, undefined);
    const next = r.error.details.candidates[0].next_call;
    assert.equal(next.tool, 'amcp_native_action');
    assert.deepEqual(next.arguments, {
      operation: 'create_campaign',
      arguments: {
        platform: 'x',
        account_id: mine,
        name: 'Spring',
        objective: 'REACH',
        platform_form_data: {funding_instrument_id: 'fi1'},
      },
    });
    // Another ad account's instrument, one that cannot fund, and the billing detail of the row are in no part of the answer.
    const text = JSON.stringify(r);
    assert.ok(!text.includes(foreignInstrument) && !text.includes('fi2'));
    assert.ok(!text.includes(sentinelCard) && !text.includes(String(sentinelLimit)));
    // The person's choice, sent, runs: the workflow compiles it and previews it, sending nothing to X.
    const chosen = await w.again(next);
    assert.equal(chosen.success, true, JSON.stringify(chosen).slice(0, 600));
    assert.equal(chosen.data.dry_run, true);
    assert.ok(JSON.stringify(chosen.data).includes('fi1'));
    assert.equal(w.calls.length, 0, 'nothing was read from X or sent to it');
  } finally {
    w.store.close();
  }
});

test('several instruments that can fund are a choice of only those, each with its call; the ones that cannot fund are not listed', async () => {
  const w = world([
    group(
      fundingRow('fi1', mine),
      fundingRow('fi2', mine),
      fundingRow('fi3', mine, 'false'),
      fundingRow(foreignInstrument, other),
    ),
  ]);
  try {
    const r = await w.create({platform_form_data: {name: 'kept', budget_optimization: 'LINE_ITEM'}});
    assertRefused(r, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED');
    assert.match(r.error.message, /^This ad account lists 2 funding instruments that can fund a campaign\./);
    assert.deepEqual(
      r.error.details.candidates.map(c => c.id),
      ['fi1', 'fi2'],
    );
    for (const c of r.error.details.candidates)
      // The rest of what the call said is carried unchanged, and only the instrument is added.
      assert.deepEqual(c.next_call.arguments.arguments.platform_form_data, {
        name: 'kept',
        budget_optimization: 'LINE_ITEM',
        funding_instrument_id: c.id,
      });
    assert.ok(!JSON.stringify(r).includes(foreignInstrument) && !JSON.stringify(r).includes('fi3'));
  } finally {
    w.store.close();
  }
});

test('with no instrument that can fund, the refusal is the one it always was and says what X lacks; an unread or unfinished list says so', async () => {
  const none = world([group(fundingRow('fi3', mine, 'false'), fundingRow(foreignInstrument, other))]);
  try {
    const r = await none.create();
    assertRefused(r, 'FUNDING_INSTRUMENT_REQUIRED');
    assert.match(
      r.error.message,
      /^Provide funding_instrument_id in platform_form_data\. X lists no funding instrument that can fund a campaign for this ad account/,
    );
    // The refusal has no details of its own, so the envelope carries none: nothing is listed.
    assert.equal(r.error.details?.candidates, undefined);
    assert.doesNotMatch(r.error.message, /bind|administrator/i);
    assert.ok(!JSON.stringify(r).includes(foreignInstrument));
  } finally {
    none.store.close();
  }
  const unread = world(undefined);
  try {
    const r = await unread.create();
    assertRefused(r, 'FUNDING_INSTRUMENT_REQUIRED');
    assert.match(
      r.error.message,
      /^Provide funding_instrument_id in platform_form_data\. AMCP has not read this account’s X funding instrument list yet\./,
    );
  } finally {
    unread.store.close();
  }
  // A list whose last read did not finish names no instrument: its count would be a guess.
  const unfinished = world([
    attachedGroup('funding_instruments', [fundingRow('fi1', mine)], {
      complete: false,
      error: 'Some accounts could not be read.',
      diagnostics: [{account_id: mine, code: 'PROVIDER_ACCESS_DENIED', message: 'Synthetic refusal'}],
    }),
  ]);
  try {
    const r = await unfinished.create();
    assertRefused(r, 'FUNDING_INSTRUMENT_REQUIRED');
    assert.match(r.error.message, /did not finish.*Sync the login in Connections/);
    assert.ok(!JSON.stringify(r).includes('fi1'));
  } finally {
    unfinished.store.close();
  }
});

test('an instrument the call names is untouched and refuses nothing; every other refusal of the workflow is as it was', async () => {
  const w = world([group(fundingRow('fi1', mine), fundingRow('fi2', mine))]);
  try {
    const typed = await w.create({platform_form_data: {funding_instrument_id: 'typedbyhand1'}});
    assert.equal(typed.success, true, JSON.stringify(typed).slice(0, 600));
    assert.equal(typed.data.dry_run, true);
    assert.ok(JSON.stringify(typed.data).includes('typedbyhand1'));
    assert.ok(!JSON.stringify(typed.data).includes('fi1'));
    // A refusal that is not about the funding instrument is raised as it was, with nothing added to it.
    const budgets = await w.create({daily_budget: 10, lifetime_budget: 20});
    assertRefused(budgets, 'INVALID_BUDGET');
    assert.equal(budgets.error.details?.candidates, undefined);
    assert.equal(w.calls.length, 0);
  } finally {
    w.store.close();
  }
});

test('a member limited to one ad account is offered only that account’s instruments, and another account gets the refusal it always had', async () => {
  const w = world([group(fundingRow('fi1', mine), fundingRow(foreignInstrument, other))], {limited: true});
  try {
    const mineRefused = await w.create();
    assertRefused(mineRefused, 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED');
    assert.deepEqual(
      mineRefused.error.details.candidates.map(c => c.id),
      ['fi1'],
    );
    assert.ok(!JSON.stringify(mineRefused).includes(foreignInstrument));
    // The ad account outside their set: nothing of it is listed, and the refusal is the original sentence, word for word.
    const outside = await w.create({}, other);
    assertRefused(outside, 'FUNDING_INSTRUMENT_REQUIRED');
    assert.equal(outside.error.message, 'Provide funding_instrument_id in platform_form_data.');
    assert.ok(!JSON.stringify(outside).includes(foreignInstrument));
  } finally {
    w.store.close();
  }
});
