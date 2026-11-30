import test from 'node:test';
import assert from 'node:assert/strict';
import {at, googleReconcileFixture} from './helpers/google-reconcile-fixture.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-askmode-parity, the paths beyond a single amcp_write review (lead's follow-up, 2026-11-30): a plan's execute_next and run, an
 * amcp_media execute, the owner's shape (a Google asset group asset REMOVE) and a googleAds:mutate build, each under ask_mode never.
 * A floor that appears after prepare is a stale review (REVIEW_CHANGED naming the flag, nothing sent), and the step goes back to pending.
 * Synthetic data only.
 */
const gateway = 'google_ads_native_action',
  adGroupAction = 'google_ads_v23_ad_group_mutate_ad_groups',
  linkAction = 'google_ads_v23_asset_group_asset_mutate_asset_group_assets',
  buildAction = 'google_ads_v23_google_ads_mutate',
  campaign = at('campaigns', '100'),
  group = at('adGroups', '21');
let tenants = 0;
const strict = {allow_deletion: true, max_budget_native: 40000000};
const policyOf = (f, p) =>
  saveSpendPolicy(f.store, f.owner, {gateway, account_id: '123', confirmed: true, policy: {...strict, ...p}});

function world(policy) {
  const f = googleReconcileFixture({tenant: 'askmode-paths-' + ++tenants});
  f.owner = {...f.actor, userId: 'owner', role: 'admin'};
  f.row('campaign', {
    resource_name: campaign,
    name: 'PMax campaign',
    status: 'PAUSED',
    advertising_channel_type: 'PERFORMANCE_MAX',
    campaign_budget: at('campaignBudgets', '10'),
  });
  f.row('ad_group', {resource_name: group, name: 'Group', status: 'PAUSED', campaign});
  f.row('asset_group', {
    resource_name: at('assetGroups', '102'),
    name: 'Asset group',
    status: 'PAUSED',
    campaign,
  });
  for (const [type, asset] of [
    ['HEADLINE', '310'],
    ['HEADLINE', '311'],
    ['HEADLINE', '312'],
    ['HEADLINE', '320'],
    ['LONG_HEADLINE', '313'],
    ['DESCRIPTION', '314'],
    ['DESCRIPTION', '315'],
    ['BUSINESS_NAME', '316'],
    ['MARKETING_IMAGE', '317'],
    ['SQUARE_MARKETING_IMAGE', '318'],
    ['LOGO', '319'],
  ]) {
    f.row('asset', {
      resource_name: at('assets', asset),
      type: 'TEXT',
      source: 'ADVERTISER',
      text_asset: {text: 'Text ' + asset},
    });
    f.row('asset_group_asset', {
      resource_name: at('assetGroupAssets', '102~' + asset + '~' + type),
      asset_group: at('assetGroups', '102'),
      asset: at('assets', asset),
      field_type: type,
      status: 'ENABLED',
      source: 'ADVERTISER',
    });
  }
  policyOf(f, policy);
  const prepare = (action, payload) =>
    f.call(
      'amcp_write',
      {action: 'prepare', gateway, connection_id: 'g', arguments: {action, account_id: '123', payload}},
      f.owner,
    );
  const execute = (id, flags = {}) =>
    f.call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, ...flags}, f.owner);
  return {...f, prepare, execute, policy: p => policyOf(f, p)};
}
const removeLink = {operations: [{remove: at('assetGroupAssets', '102~320~HEADLINE')}]};
const stale = (r, flag) => {
  assertRefused(r, 'REVIEW_CHANGED');
  assert.equal(r.error.details.flag, flag);
  assert.equal(r.error.details.reason, 'approval_rules_changed');
  assert.equal(r.error.details.submission, 'not_sent');
};

test('d. an asset group asset REMOVE under never: switch off lists nothing and needs nothing', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    const r = await f.prepare(linkAction, removeLink);
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 700));
    const need = r.data.execute_requirements;
    assert.equal(need.destructive_confirmed, undefined);
    assert.notEqual(need.spend_change_confirmed, true);
    assert.equal(need.confirmed, false);
    const done = await f.execute(r.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 700));
    assert.equal(f.writes.length, 1);
  } finally {
    f.close();
  }
});
test('d. an asset group asset REMOVE under never: switch on lists destructive_confirmed and execute demands exactly that', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: true});
  try {
    const r = await f.prepare(linkAction, removeLink);
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 700));
    const need = r.data.execute_requirements;
    assert.equal(need.destructive_confirmed, true);
    assert.equal(need.confirmed, false);
    assert.notEqual(need.spend_change_confirmed, true);
    assert.equal(need.cap_override_confirmed, false);
    assertRefused(await f.execute(r.data.review_id), 'DESTRUCTIVE_CONFIRMATION_REQUIRED', {
      writes: () => f.writes.length,
    });
    // Exactly that flag, and nothing else, is enough.
    assert.equal((await f.execute(r.data.review_id, {destructive_confirmed: true})).success, true);
  } finally {
    f.close();
  }
});
test('d. an asset group asset REMOVE under never: the switch turned on after prepare is REVIEW_CHANGED naming destructive_confirmed', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    const r = await f.prepare(linkAction, removeLink);
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 700));
    f.policy({ask_mode: 'never', require_destructive_confirmation: true});
    stale(await f.execute(r.data.review_id), 'destructive_confirmed');
    assert.equal(f.writes.length, 0);
    const again = await f.prepare(linkAction, removeLink);
    assert.equal(again.data.execute_requirements.destructive_confirmed, true);
  } finally {
    f.close();
  }
});

const budgetOp = {
  campaign_budget_operation: {
    create: {
      resource_name: at('campaignBudgets', '-1'),
      name: 'Build budget',
      amount_micros: '30000000',
      delivery_method: 'STANDARD',
    },
  },
};
const campaignOp = {
  campaign_operation: {
    create: {
      resource_name: at('campaigns', '-2'),
      name: 'Build campaign',
      status: 'PAUSED',
      advertising_channel_type: 'SEARCH',
      campaign_budget: at('campaignBudgets', '-1'),
      manual_cpc: {},
      network_settings: {target_google_search: true, target_search_network: false, target_content_network: false},
      contains_eu_political_advertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    },
  },
};
const build = {mutate_operations: [budgetOp, campaignOp]};

test('e. a googleAds:mutate build under never: nothing listed and nothing needed with the switch off or on (it deletes nothing)', async () => {
  for (const on of [false, true]) {
    const f = world({ask_mode: 'never', require_destructive_confirmation: on});
    try {
      const r = await f.prepare(buildAction, build);
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 700));
      const need = r.data.execute_requirements;
      assert.equal(need.destructive_confirmed, undefined, 'switch ' + on);
      assert.notEqual(need.spend_change_confirmed, true);
      assert.equal(need.confirmed, false);
      const done = await f.execute(r.data.review_id);
      assert.equal(done.success, true, JSON.stringify(done).slice(0, 700));
    } finally {
      f.close();
    }
  }
});
test('e. a googleAds:mutate build: the switch turned on after prepare asks nothing (no deletion); a stricter ask_mode makes it a stale review naming what it needs', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    const r = await f.prepare(buildAction, build);
    f.policy({ask_mode: 'never', require_destructive_confirmation: true});
    const same = await f.execute(r.data.review_id);
    assert.equal(same.success, true, JSON.stringify(same).slice(0, 700));
  } finally {
    f.close();
  }
  const g = world({ask_mode: 'never'});
  try {
    const r = await g.prepare(buildAction, build);
    g.policy({ask_mode: 'every_change'});
    stale(await g.execute(r.data.review_id), 'confirmed');
    assert.equal(g.writes.length, 0);
  } finally {
    g.close();
  }
});

// ----- S1-2 (lead review): a review that was already sent is never answered "nothing was sent, prepare again" -----
const enable = n => ({
  action: adGroupAction,
  payload: {
    operations: Array.from({length: n}, (_, i) => ({
      update: {resource_name: at('adGroups', String(21 + i)), status: 'ENABLED'},
      update_mask: 'status',
    })),
  },
});
const addGroups = (f, n) => {
  for (let i = 1; i < n; i++)
    f.row('ad_group', {resource_name: at('adGroups', String(21 + i)), name: 'Group', status: 'PAUSED', campaign});
};
const notStale = (r, writes, f) => {
  assert.notEqual(r.error?.code, 'REVIEW_CHANGED', JSON.stringify(r).slice(0, 500));
  assert.equal(f.writes.length, writes, 'no second write');
};
test('S1-2 single review: executed under never, then spending is saved, then the same execute is retried: not a not_sent answer, no second write, the flag replays', async () => {
  const f = world({ask_mode: 'never'});
  try {
    const r = await f.prepare(enable(1).action, enable(1).payload);
    assert.equal((await f.execute(r.data.review_id)).success, true);
    assert.equal(f.writes.length, 1);
    f.policy({ask_mode: 'spending'});
    notStale(await f.execute(r.data.review_id), 1, f);
    const replay = await f.execute(r.data.review_id, {confirmed: true, spend_change_confirmed: true});
    assert.equal(replay.data?.replayed, true, JSON.stringify(replay).slice(0, 400));
    assert.equal(f.writes.length, 1);
  } finally {
    f.close();
  }
});
test('S1-2 group: executed under never, then every_change is saved, then the same execute is retried: not a not_sent answer, no second write', async () => {
  const f = world({ask_mode: 'never'});
  try {
    addGroups(f, 30);
    const r = await f.prepare(enable(30).action, enable(30).payload);
    assert.equal((await f.execute(r.data.review_id)).success, true);
    const sent = f.writes.length;
    f.policy({ask_mode: 'every_change'});
    notStale(await f.execute(r.data.review_id), sent, f);
    assert.equal(
      (await f.execute(r.data.review_id, {confirmed: true, spend_change_confirmed: true})).data?.replayed,
      true,
    );
    assert.equal(f.writes.length, sent);
  } finally {
    f.close();
  }
});

test('S3-2 a group part found stale when it is sent (the owner turns the destructive switch on after admit) names the group’s prepare, not the part’s', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    addGroups(f, 30);
    const removeAll = {
      action: adGroupAction,
      payload: {operations: Array.from({length: 30}, (_, i) => ({remove: at('adGroups', String(21 + i))}))},
    };
    const r = await f.prepare(removeAll.action, removeAll.payload);
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    // The group's admit passed under the old rules; the first part's own execute then reads its review, and that read saves the switch.
    const part = f.store.document('askmode-paths-' + tenants, 'write_review_group', r.data.review_id).parts[0];
    const read = f.store.document.bind(f.store);
    let armed = true;
    f.store.document = (tenant, kind, id) => {
      if (armed && kind === 'write_review' && id === part && new Error().stack.includes('executeReview')) {
        armed = false;
        f.policy({ask_mode: 'never', require_destructive_confirmation: true});
      }
      return read(tenant, kind, id);
    };
    const refused = await f.execute(r.data.review_id);
    stale(refused, 'destructive_confirmed');
    assert.equal(f.writes.length, 0);
    const call = refused.error.details.next_call;
    assert.equal(call.arguments.action, 'prepare');
    assert.equal(call.arguments.arguments.payload.operations.length, 30, 'the whole group, not the part’s 25 records');
  } finally {
    f.close();
  }
});
test('S2-1 the stale-review remedy says to prepare again with next_call, and never to send this review again', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    const r = await f.prepare(linkAction, removeLink);
    f.policy({ask_mode: 'never', require_destructive_confirmation: true});
    const refused = await f.execute(r.data.review_id);
    stale(refused, 'destructive_confirmed');
    assert.match(refused.error.remedy.action, /Prepare the same request again/);
    assert.match(refused.error.remedy.action, /details\.next_call/);
    assert.match(refused.error.remedy.action, /Do not send this review again/);
    assert.doesNotMatch(refused.error.remedy.action, /Inspect state hashes/);
    assert.equal(refused.error.remedy.mutation_retry_safe, false);
    // The message names what changed without claiming the rules did.
    assert.doesNotMatch(refused.error.message, /approval rules changed/);
  } finally {
    f.close();
  }
});

// ----- a plan: execute_next and run -----
const step = (id, args) => ({
  id,
  kind: 'write',
  gateway,
  connection_id: 'g',
  account_id: '123',
  description: id,
  arguments: args,
});
async function plan(f, actor = f.actor) {
  const call = input => f.call('amcp_campaign', input, actor);
  const made = await call({
    action: 'create',
    name: 'Cleanup',
    brief: 'Synthetic.',
    steps: [step('remove_link', {action: linkAction, payload: removeLink})],
  });
  assert.equal(made.success, true, JSON.stringify(made).slice(0, 700));
  return {id: made.data.id, call};
}
const stepStatus = async (p, id) => {
  const read = await p.call({action: 'get', id: p.id, detail: 'full'});
  const steps = read.data?.steps ?? read.steps;
  assert.ok(Array.isArray(steps), JSON.stringify(read).slice(0, 500));
  return steps.find(s => s.id === id)?.status;
};

test('a. execute_next with the switch turned on after prepare_next: REVIEW_CHANGED, nothing sent, the step returns to pending', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    const p = await plan(f);
    const prepared = await p.call({action: 'prepare_next', id: p.id});
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
    assert.equal(prepared.data.execute_requirements.destructive_confirmed, undefined);
    f.policy({ask_mode: 'never', require_destructive_confirmation: true});
    const call = prepared.data.next_call;
    const out = await p.call({...call.arguments});
    assert.equal(f.writes.length, 0, 'nothing sent');
    const error = out.error ?? out.data?.current?.error ?? out.data?.steps?.find(s => s.id === 'remove_link')?.error;
    assert.equal(error?.code ?? error, 'REVIEW_CHANGED', JSON.stringify(out).slice(0, 1200));
    assert.equal(await stepStatus(p, 'remove_link'), 'pending');
  } finally {
    f.close();
  }
});
test('S2-2 execute_next: a stricter ask_mode saved after prepare_next is REVIEW_CHANGED naming confirmed, nothing sent; a step prepared under every_change keeps its plain refusal', async () => {
  const f = world({ask_mode: 'never'});
  try {
    const p = await plan(f);
    const prepared = await p.call({action: 'prepare_next', id: p.id});
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
    f.policy({ask_mode: 'every_change'});
    const out = await p.call({...prepared.data.next_call.arguments});
    assert.equal(out.success, false, JSON.stringify(out).slice(0, 600));
    assert.equal(out.error?.code, 'REVIEW_CHANGED', JSON.stringify(out).slice(0, 900));
    assert.equal(out.error.details.flag, 'confirmed');
    assert.equal(out.error.details.next_call?.arguments?.action, 'prepare_next');
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
  const g = world({ask_mode: 'every_change'});
  try {
    const p = await plan(g);
    const prepared = await p.call({action: 'prepare_next', id: p.id});
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
    const {confirmed: _asked, ...bare} = prepared.data.next_call.arguments;
    const out = await p.call(bare);
    assert.equal(out.success, false);
    assert.notEqual(out.error?.code, 'REVIEW_CHANGED', 'a flag the review listed is not a stale review');
    assert.equal(g.writes.length, 0);
  } finally {
    g.close();
  }
});
test('b. run over a review that was ready before the switch was turned on: nothing sent, the step is prepared again and stops for destructive_confirmed', async () => {
  const f = world({ask_mode: 'never', require_destructive_confirmation: false});
  try {
    const p = await plan(f);
    const prepared = await p.call({action: 'prepare_next', id: p.id});
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
    f.policy({ask_mode: 'never', require_destructive_confirmation: true});
    const stopped = [];
    let firstReason = '';
    for (let i = 0; i < 4; i++) {
      const ran = await p.call({action: 'run', id: p.id});
      assert.equal(ran.success, true, JSON.stringify(ran).slice(0, 900));
      stopped.push(ran.data.run.stopped);
      if (i === 0) firstReason = String(ran.data.run.reason);
      if (ran.data.run.stopped === 'needs_destructive_confirmed') break;
    }
    assert.equal(f.writes.length, 0, 'nothing sent without destructive_confirmed: ' + stopped.join(','));
    assert.ok(stopped.includes('needs_destructive_confirmed'), stopped.join(','));
    // S1-1 (b): the stale review is not prepared again and handled in the same call: the first run stops at it (as for a changed state).
    assert.equal(stopped[0], 'state_changed', stopped.join(','));
    // The stop is runApproved's own (it names the flag and prepares nothing), not the worker hold's stop at a step it prepared again in the same call.
    assert.match(firstReason, /did not list \(destructive_confirmed\)/, firstReason);
  } finally {
    f.close();
  }
});

// ----- amcp_media -----
const owner = {tenantId: 'askmode-media', userId: 'owner', role: 'admin'},
  png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
function media() {
  const store = new Store(':memory:', Buffer.alloc(32, 85).toString('base64'));
  store.putConnection(
    owner,
    {
      id: 'm',
      tenantId: owner.tenantId,
      gateway: 'meta_native_action',
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management'],
    },
    {accessToken: 'synthetic'},
  );
  const uploads = [];
  const transport = new NativeTransport(async (raw, init = {}) => {
    const path = new URL(String(raw)).pathname,
      method = init.method ?? 'GET';
    if (method === 'GET') {
      if (path.endsWith('/adimages')) return Response.json({data: [{hash: 'hash456'}]});
      return Response.json({id: 'act_123', account_status: 1, currency: 'USD', name: 'Account'});
    }
    if (method === 'POST' && path === '/v26.0/act_123/adimages') {
      uploads.push(path);
      return Response.json({images: {image: {hash: 'hash456'}}});
    }
    throw new Error('Unexpected synthetic Meta request: ' + method + ' ' + path);
  });
  const service = new MirrorService(
    new Registry(),
    store,
    transport,
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
    async () => new Response(new Uint8Array(png), {headers: {'Content-Type': 'application/octet-stream'}}),
  );
  const call = input => service.call('amcp_media', input, owner);
  const prepare = () =>
    call({
      action: 'prepare',
      platform: 'meta',
      account_id: '123',
      drive_url: 'https://drive.google.com/file/d/abcdefghijklmno/view?usp=sharing',
      name: 'Reviewed media',
    });
  const execute = (id, extra = {}) => call({action: 'execute', review_id: id, idempotency_key: id, ...extra});
  const mode = ask_mode => saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
  const plan = input => service.call('amcp_campaign', input, owner);
  return {store, uploads, prepare, execute, mode, plan};
}
test('S3 a media step in execute_next: a stricter ask_mode saved after prepare_next is REVIEW_CHANGED naming confirmed, nothing uploaded', async () => {
  const f = media();
  try {
    const made = await f.plan({
      action: 'create',
      name: 'Media plan',
      brief: 'Synthetic.',
      steps: [
        {
          id: 'up',
          kind: 'media',
          connection_id: 'm',
          account_id: '123',
          depends_on: [],
          arguments: {
            platform: 'meta',
            account_id: '123',
            connection_id: 'm',
            name: 'Plan',
            drive_url: 'https://drive.google.com/file/d/abcdefghijklmno/view?usp=sharing',
          },
        },
      ],
    });
    assert.equal(made.success, true, JSON.stringify(made).slice(0, 700));
    const id = made.data.id;
    const prepared = await f.plan({action: 'prepare_next', id});
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 900));
    f.mode('every_change');
    // A client that follows the hint under never sends no `confirmed`.
    const {confirmed: _hint, ...bare} = prepared.data.next_call.arguments;
    const out = await f.plan(bare);
    assert.equal(out.error?.code, 'REVIEW_CHANGED', JSON.stringify(out).slice(0, 900));
    assert.equal(out.error.details.flag, 'confirmed');
    assert.equal(f.uploads.length, 0);
  } finally {
    f.store.close();
  }
});
test('c. amcp_media execute: a stricter ask_mode saved after prepare is REVIEW_CHANGED naming confirmed, nothing uploaded', async () => {
  const f = media();
  try {
    const r = await f.prepare();
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 700));
    assert.equal(r.data.confirmation_required, false);
    f.mode('every_change');
    stale(await f.execute(r.data.review_id), 'confirmed');
    assert.equal(f.uploads.length, 0);
    // Sending the flag anyway is let through, as before.
    assert.equal((await f.execute(r.data.review_id, {confirmed: true})).success, true);
  } finally {
    f.store.close();
  }
});
test('S1-2 media: an upload executed under never, then every_change is saved, then retried: not a not_sent answer and no second upload; and the stale answer carries a next_call', async () => {
  const f = media();
  try {
    const r = await f.prepare();
    assert.equal((await f.execute(r.data.review_id)).success, true);
    assert.equal(f.uploads.length, 1);
    f.mode('every_change');
    const retry = await f.execute(r.data.review_id);
    assert.notEqual(retry.error?.code, 'REVIEW_CHANGED', JSON.stringify(retry).slice(0, 500));
    assert.equal(f.uploads.length, 1);
    assert.equal((await f.execute(r.data.review_id, {confirmed: true})).data?.replayed, true);
    assert.equal(f.uploads.length, 1);
  } finally {
    f.store.close();
  }
  const g = media();
  try {
    const r = await g.prepare();
    g.mode('every_change');
    const refused = await g.execute(r.data.review_id);
    stale(refused, 'confirmed');
    assert.equal(refused.error.details.next_call?.arguments?.action, 'prepare');
    assert.equal(g.uploads.length, 0);
  } finally {
    g.store.close();
  }
});
test('c. amcp_media execute: a review prepared under every_change still refuses a missing confirmed with CONFIRMATION_REQUIRED', async () => {
  const f = media();
  try {
    f.mode('every_change');
    const r = await f.prepare();
    assert.equal(r.data.confirmation_required, true);
    assertRefused(await f.execute(r.data.review_id), 'CONFIRMATION_REQUIRED');
    assert.equal(f.uploads.length, 0);
  } finally {
    f.store.close();
  }
});
