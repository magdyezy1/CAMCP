import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {familyOf} from '../dist/src/reviewed-families.js';
import {tiktokSmartPlusStatusKind} from '../dist/src/tiktok-smart-plus-status.js';

/**
 * Upgraded Smart+ operation statuses (API for Business v1.3, checked 2026-09-26): campaign and ad group calls
 * report per-ID successes and errors; ad calls return the updated IDs and one status; FROZEN ads cannot be enabled.
 * A DELETE is not this family's: it belongs to tiktok_smart_plus_deletions (r25-m4-smartdelete, owner O3 2026-11-20),
 * whose tests are tests/tiktok-smart-plus-deletions.test.mjs.
 */
const TIKTOK = '17171717-1717-4171-8171-171717171717',
  gateway = 'tiktok_native_action',
  account = '123';
const actor = {tenantId: 'tiktok-smart-plus-status', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 74).toString('base64');
const kinds = {
  campaign: ['campaign_ids', 'campaign_id', 'campaign_name'],
  adgroup: ['adgroup_ids', 'adgroup_id', 'adgroup_name'],
  ad: ['smart_plus_ad_ids', 'smart_plus_ad_id', 'ad_name'],
};
function fixture({readDrift} = {}) {
  const store = new Store(':memory:', key),
    connection = {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    };
  store.putConnection(owner, connection, {accessToken: 'synthetic'});
  // r25-approval-modes: this test is about the every_change gate; the default is never.
  saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
  const rows = {
    campaign: new Map([
      [
        '100',
        {
          campaign_id: '100',
          campaign_name: 'Smart+ web',
          operation_status: 'ENABLE',
          secondary_status: 'CAMPAIGN_STATUS_ENABLE',
          budget: 500,
        },
      ],
      [
        '101',
        {
          campaign_id: '101',
          campaign_name: 'Smart+ app',
          operation_status: 'ENABLE',
          secondary_status: 'CAMPAIGN_STATUS_ENABLE',
          budget: 300,
        },
      ],
    ]),
    adgroup: new Map([
      ['200', {adgroup_id: '200', adgroup_name: 'Group A', campaign_id: '100', operation_status: 'DISABLE'}],
      ['201', {adgroup_id: '201', adgroup_name: 'Group B', campaign_id: '100', operation_status: 'DISABLE'}],
    ]),
    ad: new Map([
      ['300', {smart_plus_ad_id: '300', ad_name: 'Ad A', adgroup_id: '200', operation_status: 'ENABLE'}],
      ['301', {smart_plus_ad_id: '301', ad_name: 'Ad B', adgroup_id: '200', operation_status: 'FROZEN'}],
    ]),
  };
  // R2.5 field3, package r25-field3-livefix, item 8: TikTok's gets leave a deleted row out unless they are asked for STATUS_ALL (the default is
  // STATUS_NOT_DELETE); with it a deleted row reads its own *_STATUS_DELETE and a row under a deleted parent reads ADGROUP_STATUS_CAMPAIGN_DELETE,
  // AD_STATUS_CAMPAIGN_DELETE or AD_STATUS_ADGROUP_DELETE (the Smart+ get pages and the Enumerations appendix, read 2026-11-21; seen live by the
  // M4 check LV-29: the default read listed neither a deleted campaign nor its children). A test deletes through `gone`.
  const gone = {campaign: new Set(), adgroup: new Set(), ad: new Set()};
  const lockedStatus = (k, row) => {
    if (k === 'campaign') return gone.campaign.has(row.campaign_id) ? 'CAMPAIGN_STATUS_DELETE' : undefined;
    if (k === 'adgroup')
      return gone.adgroup.has(row.adgroup_id)
        ? 'ADGROUP_STATUS_DELETE'
        : gone.campaign.has(row.campaign_id)
          ? 'ADGROUP_STATUS_CAMPAIGN_DELETE'
          : undefined;
    return gone.ad.has(row.smart_plus_ad_id)
      ? 'AD_STATUS_DELETE'
      : gone.campaign.has(rows.adgroup.get(row.adgroup_id)?.campaign_id)
        ? 'AD_STATUS_CAMPAIGN_DELETE'
        : gone.adgroup.has(row.adgroup_id)
          ? 'AD_STATUS_ADGROUP_DELETE'
          : undefined;
  };
  const requests = [],
    reads = [],
    writes = [];
  let n = 0,
    mode = '';
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(method + ' ' + path);
    const get = /^\/v1\.3\/smart_plus\/(campaign|adgroup|ad)\/get\/$/.exec(path),
      set = /^\/v1\.3\/smart_plus\/(campaign|adgroup|ad)\/status\/update\/$/.exec(path);
    if (method === 'GET' && get) {
      const k = get[1],
        filtering = JSON.parse(url.searchParams.get('filtering')),
        all = filtering.primary_status === 'STATUS_ALL';
      reads.push({kind: k, filtering});
      const list = filtering[kinds[k][0]]
        .filter(id => rows[k].has(id))
        .map(id => (readDrift ? readDrift(structuredClone(rows[k].get(id))) : structuredClone(rows[k].get(id))))
        .filter(row => all || !lockedStatus(k, row))
        .map(row => (lockedStatus(k, row) ? {...row, secondary_status: lockedStatus(k, row)} : row));
      return ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    }
    if (method === 'POST' && set) {
      const k = set[1],
        b = JSON.parse(init.body),
        list = b[kinds[k][0]];
      writes.push({kind: k, body: b});
      const failed = mode === 'partial' ? list.slice(-1) : [];
      for (const id of list)
        if (!failed.includes(id)) rows[k].set(id, {...rows[k].get(id), operation_status: b.operation_status});
      if (mode === 'lost') throw new Error('Synthetic accepted response lost');
      if (mode === 'error')
        return Response.json({code: 40002, message: 'Synthetic failure', request_id: 'r' + ++n, data: {}});
      if (k === 'ad')
        return ok({smart_plus_ad_ids: list.filter(id => !failed.includes(id)), status: b.operation_status});
      return ok({
        [k + '_list']: list
          .filter(id => !failed.includes(id))
          .map(id => ({[kinds[k][1]]: id, status: b.operation_status})),
        error_list: failed.map(id => ({[kinds[k][1]]: id, error_message: 'Synthetic error'})),
      });
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const start = () =>
    new MirrorService(new Registry(), store, transport, undefined, {
      allowWrites: true,
      requireBeforeState: true,
      maxBudgetChange: 0,
    });
  let service = start();
  const call = (tool, input) => service.call(tool, input, actor);
  const args = (kind, list, status) => ({
    action: 'tiktok_smart_plus_' + kind + '_status_update',
    account_id: account,
    payload: {[kinds[kind][0]]: list, operation_status: status},
  });
  const prepare = (kind, list, status, payload) =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: TIKTOK,
      arguments: payload ? {...args(kind, list, status), payload} : args(kind, list, status),
    });
  const execute = (id, extra = {}) =>
    call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra});
  const verify = id => call('amcp_campaign', {action: 'verify', review_id: id});
  return {
    store,
    rows,
    deleted: gone,
    requests,
    reads,
    writes,
    call,
    args,
    prepare,
    execute,
    verify,
    mode: v => {
      mode = v;
    },
    restart: () => {
      service = start();
    },
  };
}

test('Smart+ pause and enable are a reviewed TikTok family for campaigns, ad groups and ads', async () => {
  const f = fixture();
  try {
    for (const [kind, list] of [
      ['campaign', ['100']],
      ['adgroup', ['200']],
      ['ad', ['300']],
    ]) {
      const r = await f.call('amcp_write', {
        action: 'inspect',
        gateway,
        connection_id: TIKTOK,
        arguments: f.args(kind, list, 'DISABLE'),
      });
      assert.equal(r.data.review_contract_supported, true, kind + ' ' + JSON.stringify(r));
    }
    assert.equal(f.requests.length, 0);
  } finally {
    f.store.close();
  }
});

test('only 1–20 unique IDs with ENABLE or DISABLE are accepted, before any request', async () => {
  const f = fixture();
  try {
    const cases = [
      ['no IDs', 'campaign', [], 'DISABLE'],
      ['21 IDs', 'campaign', Array.from({length: 21}, (_, i) => String(1000 + i)), 'DISABLE'],
      ['duplicate', 'adgroup', ['200', '200'], 'DISABLE'],
      ['non-numeric', 'ad', ['ad-1'], 'DISABLE'],
      // r25-m4-smartdelete: the DELETE case moved to tests/tiktok-smart-plus-deletions.test.mjs; this family no longer
      // claims a DELETE body (the test below).
      ['unknown status', 'campaign', ['100'], 'PAUSE'],
    ];
    for (const [name, kind, list, status] of cases) {
      const r = await f.prepare(kind, list, status);
      assert.equal(r.error?.code, 'INVALID_TIKTOK_SMART_PLUS_STATUS', name + ' ' + JSON.stringify(r).slice(0, 300));
    }
    for (const [name, payload] of [
      [
        'postback window',
        {campaign_ids: ['100'], operation_status: 'DISABLE', postback_window_mode: 'POSTBACK_WINDOW_MODE1'},
      ],
      ['wrong ID field', {adgroup_ids: ['200'], operation_status: 'DISABLE'}],
    ]) {
      const r = await f.prepare('campaign', [], '', payload);
      assert.equal(r.error?.code, 'INVALID_TIKTOK_SMART_PLUS_STATUS', name + ' ' + JSON.stringify(r).slice(0, 300));
    }
    assert.equal(f.requests.length, 0);
  } finally {
    f.store.close();
  }
});

test('a DELETE body is not claimed by the status family; ENABLE and DISABLE bodies still are', () => {
  // r25-m4-smartdelete (QUESTIONS L11): the deletion of an Upgraded Smart+ entity is its own reviewed destructive family,
  // so the pause and enable contract keeps no DELETE branch, and one request is never claimed by two families.
  const plan = (kind, status) => ({
    gateway,
    accountId: account,
    action: 'tiktok_smart_plus_' + kind + '_status_update',
    method: 'POST',
    path: '/v1.3/smart_plus/' + kind + '/status/update/',
    headers: {},
    query: {},
    body: {advertiser_id: account, [kinds[kind][0]]: ['100'], operation_status: status},
    readOnly: false,
    destructive: false,
    requiresConfirmation: true,
    evidence: 'synthetic',
    warnings: [],
  });
  for (const kind of Object.keys(kinds)) {
    assert.equal(tiktokSmartPlusStatusKind(plan(kind, 'DELETE')), undefined, kind);
    assert.notEqual(familyOf(plan(kind, 'DELETE'))?.name, 'tiktok_smart_plus_status', kind);
    for (const status of ['ENABLE', 'DISABLE'])
      assert.equal(familyOf(plan(kind, status))?.name, 'tiktok_smart_plus_status', kind + ' ' + status);
  }
});

test('pausing campaigns needs no spending confirmation, sends one request and verifies each campaign', async () => {
  const f = fixture();
  try {
    const p = await f.prepare('campaign', ['100', '101'], 'DISABLE');
    assert.equal(p.success, true, JSON.stringify(p));
    assert.deepEqual(
      p.data.state_reads.map(r => r.path),
      ['/v1.3/smart_plus/campaign/get/'],
    );
    assert.deepEqual(
      p.data.creative_impact.changes.map(c => [c.campaign_id, c.before, c.after]),
      [
        ['100', 'ENABLE', 'DISABLE'],
        ['101', 'ENABLE', 'DISABLE'],
      ],
    );
    const done = await f.execute(p.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done));
    assert.equal(f.writes.length, 1);
    const verified = await f.verify(p.data.review_id);
    assert.equal(verified.data.status, 'verified', JSON.stringify(verified));
    assert.equal(verified.data.checks.length, 2);
    assert.equal((await f.execute(p.data.review_id)).data.replayed, true);
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('enabling needs spending confirmation and obeys an owner policy that forbids activation', async () => {
  const f = fixture();
  try {
    const p = await f.prepare('adgroup', ['200', '201'], 'ENABLE');
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal((await f.execute(p.data.review_id)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes.length, 0);
    const done = await f.execute(p.data.review_id, {spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done));
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
  } finally {
    f.store.close();
  }
  const g = fixture();
  try {
    saveSpendPolicy(g.store, owner, {scope: 'workspace', confirmed: true, policy: {allow_activation: false}});
    const p = await g.prepare('ad', ['300'], 'ENABLE');
    const r = p.success ? await g.execute(p.data.review_id, {spend_change_confirmed: true}) : p;
    assert.equal(r.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(r).slice(0, 300));
    assert.equal(g.writes.length, 0);
    const q = await g.prepare('ad', ['300'], 'DISABLE');
    assert.equal(q.success, true, 'pausing is allowed under the same policy');
  } finally {
    g.store.close();
  }
});

test('frozen ads are never enabled, missing entities are refused, and ad receipts verify', async () => {
  const f = fixture();
  try {
    const frozen = await f.prepare('ad', ['300', '301'], 'ENABLE');
    assert.equal(frozen.error?.code, 'INVALID_TIKTOK_SMART_PLUS_STATUS', JSON.stringify(frozen));
    assert.match(frozen.error.message, /FROZEN/);
    const missing = await f.prepare('campaign', ['199'], 'DISABLE');
    assert.equal(missing.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(missing));
    const p = await f.prepare('ad', ['300'], 'DISABLE');
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

/**
 * R2.5 field3, package r25-field3-livefix, item 8 (the live check LV-29 of 2026-11-21): the children of a deleted Smart+ campaign are not deleted, they
 * can no longer change status and read *_STATUS_CAMPAIGN_DELETE; TikTok's default read leaves them out, so a DISABLE prepare of such an ad was refused
 * STATE_TARGET_MISMATCH with the remedy "The provider returned a different object", which says nothing of a deleted campaign. The review now reads with
 * every status (primary_status STATUS_ALL), and a row that reads deleted, or under a deleted parent, is refused by what it is, before anything is sent.
 */
const lockedCases = [
  [
    'ad',
    ['300'],
    {campaign: ['100']},
    'Smart+ ad 300 belongs to a deleted campaign',
    'deleted_campaign',
    'AD_STATUS_CAMPAIGN_DELETE',
  ],
  [
    'ad',
    ['300'],
    {adgroup: ['200']},
    'Smart+ ad 300 belongs to a deleted ad group',
    'deleted_ad_group',
    'AD_STATUS_ADGROUP_DELETE',
  ],
  ['ad', ['300'], {ad: ['300']}, 'Smart+ ad 300 is deleted', 'deleted_target', 'AD_STATUS_DELETE'],
  [
    'adgroup',
    ['200'],
    {campaign: ['100']},
    'Smart+ ad group 200 belongs to a deleted campaign',
    'deleted_campaign',
    'ADGROUP_STATUS_CAMPAIGN_DELETE',
  ],
  ['adgroup', ['200'], {adgroup: ['200']}, 'Smart+ ad group 200 is deleted', 'deleted_target', 'ADGROUP_STATUS_DELETE'],
  [
    'campaign',
    ['100'],
    {campaign: ['100']},
    'Smart+ campaign 100 is deleted',
    'deleted_target',
    'CAMPAIGN_STATUS_DELETE',
  ],
];

test('an object that is deleted, or under a deleted campaign or ad group, is refused by what it is: nothing is sent and the remedy is not "a different object"', async () => {
  for (const [kind, list, deleted, start, blockedBy, secondary] of lockedCases)
    for (const status of ['DISABLE', 'ENABLE']) {
      const name = kind + ' ' + JSON.stringify(deleted) + ' ' + status,
        f = fixture();
      try {
        for (const [level, ids] of Object.entries(deleted)) for (const id of ids) f.deleted[level].add(id);
        const p = await f.prepare(kind, list, status);
        assert.equal(p.error?.code, 'STATE_TARGET_MISMATCH', name + ' ' + JSON.stringify(p).slice(0, 300));
        assert.equal(p.error.message, start + ' and can no longer change status. Nothing was sent.', name);
        assert.deepEqual(
          [p.error.details.blocked_by, p.error.details.secondary_status, p.error.details[kinds[kind][1]]],
          [blockedBy, secondary, list[0]],
          name,
        );
        assert.deepEqual(p.error.details[kinds[kind][0]], list, name);
        assert.deepEqual(p.error.message_localization?.values, {id: list[0]}, name);
        assert.doesNotMatch(p.error.remedy.action, /different object/, name);
        assert.match(p.error.remedy.action, /no longer lets a deleted object/, name);
        assert.equal(p.error.next_action, p.error.remedy.action, name);
        assert.deepEqual([p.error.remedy.category, p.error.remedy.mutation_retry_safe], ['state', false], name);
        // The review reads every status, which is what shows the row at all; nothing but reads reached TikTok.
        assert.ok(f.reads.length > 0 && f.reads.every(r => r.filtering.primary_status === 'STATUS_ALL'), name);
        assert.equal(f.writes.length, 0, name);
        assert.ok(
          f.requests.every(r => r.startsWith('GET ')),
          name,
        );
      } finally {
        f.store.close();
      }
    }
});

test('a live object beside a deleted one is reviewed and changed as before, a list that holds a deleted one is refused whole, and a missing ID keeps its refusal', async () => {
  const f = fixture();
  try {
    f.deleted.campaign.add('101');
    // One live and one deleted campaign: nothing is changed, and only the deleted one is named.
    const mixed = await f.prepare('campaign', ['100', '101'], 'DISABLE');
    assert.equal(mixed.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(mixed).slice(0, 300));
    assert.equal(
      mixed.error.message,
      'Smart+ campaign 101 is deleted and can no longer change status. Nothing was sent.',
    );
    assert.deepEqual(mixed.error.details.campaign_ids, ['101']);
    assert.equal(f.writes.length, 0);
    // The live one alone goes through the whole lifecycle.
    const p = await f.prepare('campaign', ['100'], 'DISABLE');
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 300));
    assert.deepEqual(
      p.data.creative_impact.changes.map(c => [c.campaign_id, c.before, c.after]),
      [['100', 'ENABLE', 'DISABLE']],
    );
    assert.equal((await f.execute(p.data.review_id)).success, true);
    assert.equal(f.writes.length, 1);
    assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
    // An ID that no read lists, even with every status, is not a deleted object: it keeps the refusal it had, and its remedy.
    const missing = await f.prepare('campaign', ['199'], 'DISABLE');
    assert.equal(missing.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(missing).slice(0, 300));
    assert.equal(missing.error.message, 'State read did not return every exact requested target.');
    assert.equal(missing.error.details?.blocked_by, undefined);
    assert.match(missing.error.remedy.action, /different object/);
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('a campaign deleted after the review is refused again at execute, and no write is sent', async () => {
  const f = fixture();
  try {
    const p = await f.prepare('ad', ['300'], 'DISABLE');
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 300));
    f.deleted.campaign.add('100');
    const r = await f.execute(p.data.review_id);
    assert.equal(r.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 400));
    assert.equal(
      r.error.message,
      'Smart+ ad 300 belongs to a deleted campaign and can no longer change status. Nothing was sent.',
    );
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('partial receipts are not successes, drifted read-backs are inconclusive, and nothing is resubmitted', async () => {
  for (const kind of ['campaign', 'ad']) {
    const f = fixture();
    try {
      const list = kind === 'campaign' ? ['100', '101'] : ['300'];
      f.mode('partial');
      const p = await f.prepare(kind, kind === 'ad' ? ['300'] : list, 'DISABLE');
      if (kind === 'ad') {
        f.rows.ad.set('302', {smart_plus_ad_id: '302', ad_name: 'Ad C', adgroup_id: '200', operation_status: 'ENABLE'});
      }
      const q = kind === 'ad' ? await f.prepare('ad', ['300', '302'], 'DISABLE') : p;
      const r = await f.execute(q.data.review_id);
      assert.notEqual(r.data?.success, true, kind + ' ' + JSON.stringify(r).slice(0, 300));
      f.mode('');
      assert.equal((await f.execute(q.data.review_id)).data?.success === true, false);
      assert.equal(f.writes.length, 1, kind);
    } finally {
      f.store.close();
    }
  }
  const d = fixture({readDrift: r => ({...r, operation_status: 'ENABLE'})});
  try {
    const p = await d.prepare('campaign', ['100'], 'DISABLE');
    await d.execute(p.data.review_id);
    const v = await d.verify(p.data.review_id);
    assert.equal(v.data.status, 'inconclusive', JSON.stringify(v));
    assert.deepEqual(v.data.checks[0].changed_fields, ['/operation_status']);
  } finally {
    d.store.close();
  }
});

test('rejected or lost updates are never resubmitted, and claims survive restart and concurrency', async () => {
  for (const [mode, first, again] of [
    // r25-m2-refusal (Q16): TikTok’s refusal here is code 40002 with no data in an HTTP 200 answer, which its return-code table defines as a refusal of the request: the review is rejected and its key retired (WRITE_REJECTED), not uncertain. A lost response stays uncertain.
    ['error', 'PLATFORM_ERROR', 'WRITE_REJECTED'],
    ['lost', 'WRITE_OUTCOME_UNCERTAIN', 'WRITE_OUTCOME_UNCERTAIN'],
  ]) {
    const f = fixture();
    try {
      const p = await f.prepare('campaign', ['100'], 'DISABLE');
      f.mode(mode);
      assert.equal((await f.execute(p.data.review_id)).error?.code, first, mode);
      f.mode('');
      f.restart();
      assert.equal((await f.execute(p.data.review_id)).error?.code, again, mode);
      assert.equal(f.writes.length, 1, mode);
    } finally {
      f.store.close();
    }
  }
  const g = fixture();
  try {
    const p = await g.prepare('campaign', ['100'], 'DISABLE');
    const results = await Promise.all([g.execute(p.data.review_id), g.execute(p.data.review_id)]);
    assert.ok(results.some(r => r.success));
    assert.equal(g.writes.length, 1);
    g.restart();
    assert.equal((await g.execute(p.data.review_id)).data.replayed, true);
  } finally {
    g.store.close();
  }
});
