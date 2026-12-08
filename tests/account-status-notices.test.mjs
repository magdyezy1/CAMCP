// r25-live63-fixes item 3 (gate 63's live check of 2026-12-08): an ad account Meta reported as UNSETTLED (`account_status` 3) accepted every create and
// refused every later edit and delete, so what the check created could not be removed; prepare had read the status in before_state and said nothing.
// The review now says it: a notice beside the review's other reasons, through the impact's `notices` (the path Snapchat's create notices take), when the
// account row the review already reads holds a status the provider lists as one that may refuse edits. It is a notice only: nothing is refused, no flag is
// asked, and no request is added. Meta's `account_status` is the one provider status this covers: the others were checked and none documents a status in
// which it refuses edits (the REPORT of the package holds the table), so no other provider declares the hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {withNotices} from '../dist/src/write-impact.js';

const registry = new Registry(),
  gateway = 'meta_native_action',
  effect = 'account_status_may_refuse_edits';
const actor = {tenantId: 'account-status-notices', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
const short = r => String(JSON.stringify(r)).slice(0, 700);
// Meta's AdAccount reference (read 2026-12-08) names every account_status; these are the ones that may refuse edits and deletes (the package brief's list,
// gate 63 having observed 3), and the ones it names that do not: 1 ACTIVE and 9 IN_GRACE_PERIOD (the reference lists them, with 8, as the statuses in which
// an ad can run), 201 and 202, which are filters (ANY_ACTIVE, ANY_CLOSED) and no status an account has.
const warned = [
  [2, 'DISABLED'],
  [3, 'UNSETTLED'],
  [7, 'PENDING_RISK_REVIEW'],
  [8, 'PENDING_SETTLEMENT'],
  [100, 'PENDING_CLOSURE'],
  [101, 'CLOSED'],
];
const quiet = [1, 9, 201, 202, 4, '3', null];

/** One Meta ad account 123 whose account_status is `status`, a campaign 300 in it, every request logged. */
function world(status) {
  const store = new Store(':memory:', Buffer.alloc(32, 63).toString('base64')),
    connection = {
      id: 'login',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['ads_management'],
    };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  saveSpendPolicy(store, owner, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_activation: true},
  });
  store.rememberResource(connection, '123', '300');
  const requests = [],
    sent = [],
    account = {
      id: 'act_123',
      name: 'Account',
      account_status: status,
      currency: 'USD',
      default_dsa_payor: 'Payor',
      default_dsa_beneficiary: 'Payor',
      is_notifications_enabled: true,
    };
  const transport = new NativeTransport(
    async (raw, init = {}) => {
      const url = new URL(String(raw)),
        path = url.pathname,
        method = init.method ?? 'GET';
      requests.push(method + ' ' + path + url.search);
      if (method === 'GET' && path === '/v26.0/act_123') {
        const fields = (url.searchParams.get('fields') ?? 'id').split(',');
        return Response.json(Object.fromEntries(fields.filter(k => k in account).map(k => [k, account[k]])));
      }
      if (method === 'GET' && path === '/v26.0/300')
        return Response.json({id: '300', name: 'Campaign', status: 'PAUSED'});
      if (method === 'GET' && path === '/v26.0/901') return Response.json({...sent.at(-1), id: '901'});
      if (method === 'POST' && path === '/v26.0/act_123/campaigns') {
        sent.push(Object.fromEntries(new URLSearchParams(String(init.body))));
        return Response.json({id: '901'});
      }
      throw new Error('Unexpected Meta request ' + method + ' ' + path);
    },
    undefined,
    undefined,
    undefined,
    10000,
  );
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const ask = (action, args) =>
    service.call('amcp_write', {action, gateway, connection_id: 'login', arguments: args}, actor);
  return {
    store,
    requests,
    sent,
    prepare: args => ask('prepare', args),
    execute: review =>
      service.call(
        'amcp_write',
        {
          action: 'execute',
          review_id: review.data.review_id,
          idempotency_key: review.data.idempotency_key,
          confirmed: true,
        },
        actor,
      ),
  };
}
const campaignCreate = {
  action: 'meta_campaign_create',
  account_id: '123',
  payload: {
    name: 'Notice campaign',
    objective: 'OUTCOME_TRAFFIC',
    status: 'PAUSED',
    special_ad_categories: [],
    is_adset_budget_sharing_enabled: false,
  },
};
const accountRename = {
  action: 'meta_ad_account_id_create',
  account_id: '123',
  params: {ad_account_id: 'act_123'},
  payload: {name: 'Renamed account'},
};
const reasonsOf = review => review.data.execute_requirements.reasons.filter(r => r.effect === effect);
// What the review asks of execute, but for the reasons it lists and the key of each review (which differs for every one).
const flagsOf = review => ({...review.data.execute_requirements, reasons: undefined, idempotency_key: undefined});
const ok = review => {
  assert.equal(review.success, true, short(review));
  return review;
};

test('a create on an ad account Meta reports in a status that may refuse edits carries one notice in Meta’s words, asks no flag and costs no request', async () => {
  const base = world(1);
  const baseline = ok(await base.prepare(campaignCreate));
  assert.deepEqual(reasonsOf(baseline), []);
  assert.equal(
    baseline.data.creative_impact,
    undefined,
    'an ACTIVE account adds no impact to a paused campaign create',
  );
  for (const [status, name] of warned) {
    const w = world(status);
    const review = ok(await w.prepare(campaignCreate));
    const [notice, ...more] = reasonsOf(review);
    assert.equal(more.length, 0, name + ': one notice only, ' + short(review.data.execute_requirements));
    assert.equal(
      notice.reason,
      'Meta reports this ad account as ' +
        name +
        '; Meta may refuse later edits and deletes until that is resolved, so what this creates may not be removable.',
    );
    assert.match(notice.next_action, /administrator or billing owner.*billing or account quality/, name);
    assert.deepEqual(review.data.creative_impact.notices, [notice], name + ': the impact carries the same notice');
    // Not a refusal and no flag: the review asks for what an ACTIVE account's asks for, and reads what it reads.
    assert.deepEqual(flagsOf(review), flagsOf(baseline), name);
    assert.deepEqual(w.requests, base.requests, name + ': no request added');
  }
});

test('the same create is sent: the notice refuses nothing, and the answer carries it again', async () => {
  const w = world(3);
  const review = ok(await w.prepare(campaignCreate));
  const done = ok(await w.execute(review));
  assert.equal(w.sent.length, 1, short(done));
  assert.equal(w.sent[0].name, 'Notice campaign');
  assert.equal(done.data.creative_impact.notices[0].effect, effect, short(done));
});

test('ACTIVE, IN_GRACE_PERIOD, the two filter values, an unlisted number and a status that is no number give no notice', async () => {
  for (const status of quiet) {
    const review = ok(await world(status).prepare(campaignCreate));
    assert.deepEqual(reasonsOf(review), [], JSON.stringify(status));
    assert.equal(review.data.creative_impact, undefined, JSON.stringify(status));
  }
});

test('an edit of the ad account itself says Meta is expected to refuse it, beside the edit’s own impact, with no flag and no request added', async () => {
  const base = world(1);
  const baseline = ok(await base.prepare(accountRename));
  assert.deepEqual(reasonsOf(baseline), []);
  for (const [status, name] of warned) {
    const w = world(status);
    const review = ok(await w.prepare(accountRename));
    const [notice, ...more] = reasonsOf(review);
    assert.equal(more.length, 0, name);
    assert.equal(
      notice.reason,
      'Meta reports this ad account as ' + name + '; Meta is expected to refuse this edit until that is resolved.',
    );
    assert.deepEqual(review.data.creative_impact.notices, [notice], name);
    assert.match(
      review.data.creative_impact.effect,
      /Renames the ad account/,
      'the family’s own impact is kept, not replaced',
    );
    assert.deepEqual(flagsOf(review), flagsOf(baseline), name);
    assert.deepEqual(w.requests, base.requests, name + ': no request added');
  }
});

test('an edit or delete of a campaign reads only the campaign, so the review has no account status to warn about and no read is added', async () => {
  for (const nativeAction of ['meta_campaign_update', 'meta_campaign_delete']) {
    const w = world(3);
    const review = ok(
      await w.prepare({
        action: nativeAction,
        account_id: '123',
        campaign_id: '300',
        ...(nativeAction === 'meta_campaign_update' ? {payload: {name: 'Renamed campaign'}} : {}),
      }),
    );
    assert.deepEqual(reasonsOf(review), [], nativeAction);
    assert.deepEqual(
      w.requests.filter(r => r.includes('act_123')),
      [],
      nativeAction + ': the review reads no ad account',
    );
  }
});

test('the hook words an edit, a delete and a create, and answers nothing without the plan’s own account row', () => {
  const accountNotices = providerHooks(gateway)?.writes?.accountNotices;
  assert.equal(typeof accountNotices, 'function', 'Meta declares the account notices hook');
  const row = {id: 'act_123', account_status: 100, currency: 'USD'};
  const words = (method, path) =>
    accountNotices({gateway, method, path, accountId: '123', action: 'x'}, [{id: '300'}, row])?.map(n => n.reason);
  assert.deepEqual(words('POST', '/v26.0/act_123/adsets'), [
    'Meta reports this ad account as PENDING_CLOSURE; Meta may refuse later edits and deletes until that is resolved, so what this creates may not be removable.',
  ]);
  assert.deepEqual(words('POST', '/v26.0/300'), [
    'Meta reports this ad account as PENDING_CLOSURE; Meta is expected to refuse this edit until that is resolved.',
  ]);
  assert.deepEqual(words('DELETE', '/v26.0/300'), [
    'Meta reports this ad account as PENDING_CLOSURE; Meta is expected to refuse this delete until that is resolved.',
  ]);
  const plan = {gateway, method: 'POST', path: '/v26.0/act_123/adsets', accountId: 'act_123', action: 'x'};
  assert.equal(accountNotices(plan, [{id: '300'}, row])?.length, 1, 'the account ID may carry its act_ prefix');
  assert.equal(accountNotices(plan, [{id: '300'}]), undefined, 'no account row in the state');
  assert.equal(accountNotices(plan, [{...row, id: 'act_456'}]), undefined, 'another ad account’s row');
  assert.equal(accountNotices(plan, [{...row, account_status: '100'}]), undefined, 'a status that is no number');
  assert.equal(accountNotices(plan, [{...row, account_status: 1}]), undefined, 'ACTIVE');
  assert.equal(accountNotices(plan, []), undefined);
});

test('notices join the ones an impact already carries, or make an impact of their own', () => {
  const own = {effect: 'placement_default', reason: 'the impact’s own'},
    added = {effect, reason: 'the account’s'};
  assert.deepEqual(
    withNotices('snapchat', {provider: 'snapchat', may_affect_serving: false, notices: [own]}, [added]),
    {
      provider: 'snapchat',
      may_affect_serving: false,
      notices: [own, added],
    },
  );
  assert.deepEqual(withNotices('meta', undefined, [added]), {provider: 'meta', notices: [added]});
  assert.deepEqual(withNotices('meta', {provider: 'meta', effect: 'Renames the account.'}, [added]), {
    provider: 'meta',
    effect: 'Renames the account.',
    notices: [added],
  });
});
