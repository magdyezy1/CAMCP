import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {setDeprecationClock} from '../dist/src/provider-deprecations.js';
import {Compiler} from '../dist/src/compiler.js';
import {applyExecutionRisk} from '../dist/src/execution-risk.js';
import {assertActivationAllowedByRequest} from '../dist/src/spend-policy.js';
import {
  tiktokCopyCreatedAs,
  tiktokCopyPolicyAmounts,
  tiktokCopyRequestIdRoutes,
  tiktokCopyTaskProblems,
} from '../dist/src/tiktok-copy-tasks.js';
import {pinBeforeTiktokCutoff, restoreClockAfter} from './helpers/tiktok-cutoff-clock.mjs';

/**
 * TikTok's asynchronous campaign copy tasks, manual and Upgraded Smart+ (package r25-m4b-smartcopy; API for Business v1.3, the four pages named
 * in src/tiktok-copy-tasks.ts, read 2026-12-05). Fixtures follow the pages: the create answers data.task_id (empty with adgroup_error_list), the
 * check answers task_status RUNNING, SUCCESS or FAILURE and a task_result with the new campaign_id.
 */
const TIKTOK = '29292929-2929-4292-8292-292929292929',
  gateway = 'tiktok_native_action',
  account = '123',
  source = '1800000000000001',
  copied = '1800000000000099';
const actor = {tenantId: 'tiktok-copy-tasks', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  key = Buffer.alloc(32, 77).toString('base64');
const kinds = {
  smart: {
    action: 'tiktok_smart_plus_campaign_copy_task_create',
    create: '/v1.3/smart_plus/campaign/copy/task/create/',
    check: '/v1.3/smart_plus/campaign/copy/task/check/',
    get: '/v1.3/smart_plus/campaign/get/',
    type: 'UPGRADED_SMART_PLUS',
    adId: 'smart_plus_ad_id',
    objective: 'WEB_CONVERSIONS',
    other: 'tiktok_campaign_copy_task_create',
  },
  manual: {
    action: 'tiktok_campaign_copy_task_create',
    create: '/v1.3/campaign/copy/task/create/',
    check: '/v1.3/campaign/copy/task/check/',
    get: '/v1.3/campaign/get/',
    type: 'MANUAL',
    adId: 'ad_id',
    objective: 'TRAFFIC',
    other: 'tiktok_smart_plus_campaign_copy_task_create',
  },
};
const payload = (extra = {}) => ({
  request_id: '700100200301',
  campaign_id: source,
  operation_status: 'DISABLE',
  campaign_name: 'AR launch',
  ...extra,
});
function fixture(kind, {type = kind.type, objective = kind.objective, group = {}} = {}) {
  const groups = [
    {
      adgroup_id: '1900000000000001',
      campaign_id: source,
      adgroup_name: 'EN group',
      budget_mode: 'BUDGET_MODE_DAY',
      budget: 50,
      conversion_bid_price: 5,
      ...group,
    },
  ];
  const ads = [{[kind.adId]: '2000000000000001', adgroup_id: '1900000000000001', ad_name: 'EN ad'}];
  const store = new Store(':memory:', key);
  store.putConnection(
    owner,
    {
      id: TIKTOK,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const campaigns = new Map([
      [
        source,
        {
          advertiser_id: account,
          campaign_id: source,
          campaign_name: 'EN launch',
          campaign_automation_type: type,
          objective_type: objective,
          operation_status: 'DISABLE',
          budget: 100,
          budget_mode: 'BUDGET_MODE_DAY',
          budget_optimize_on: true,
        },
      ],
    ]),
    requests = [],
    writes = [];
  let n = 0,
    mode = '',
    checks = 0;
  const ok = data => Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data});
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      path = url.pathname.replace(/^\/open_api/, ''),
      method = init.method ?? 'GET';
    requests.push(method + ' ' + path);
    if (method === 'GET' && path === '/v1.3/advertiser/info/')
      return ok({
        list: [
          {
            advertiser_id: account,
            name: 'Synthetic',
            currency: 'SAR',
            timezone: 'Asia/Riyadh',
            status: 'STATUS_ENABLE',
          },
        ],
      });
    if (method === 'GET' && path === kind.get) {
      // The reconciliation lists the advertiser's campaigns in a creation window; a read by ID asks for campaign_ids.
      const ids = JSON.parse(url.searchParams.get('filtering')).campaign_ids ?? [...campaigns.keys()];
      const list = ids
        .filter(id => campaigns.has(id))
        .map(id => structuredClone(campaigns.get(id)))
        .filter(r => path !== '/v1.3/smart_plus/campaign/get/' || r.campaign_automation_type === 'UPGRADED_SMART_PLUS');
      return ok({list, page_info: {page: 1, page_size: 10, total_number: list.length, total_page: 1}});
    }
    // The source's ad groups and ads (the review's tree), each by the filter the review sends.
    if (method === 'GET' && path === kind.get.replace('campaign', 'adgroup')) {
      const ids = JSON.parse(url.searchParams.get('filtering')).campaign_ids;
      const list = ids.includes(source) ? structuredClone(groups) : [];
      return ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    }
    if (method === 'GET' && path === kind.get.replace('campaign', 'ad')) {
      const ids = JSON.parse(url.searchParams.get('filtering')).adgroup_ids;
      const list = ads.filter(a => ids.includes(a.adgroup_id)).map(a => structuredClone(a));
      return ok({list, page_info: {page: 1, page_size: 100, total_number: list.length, total_page: 1}});
    }
    if (method === 'GET' && (path === '/v1.3/dmp/custom_audience/get/' || path === '/v1.3/identity/info/'))
      return ok(
        path === '/v1.3/identity/info/'
          ? {
              identity_info: {
                identity_id: url.searchParams.get('identity_id'),
                identity_type: url.searchParams.get('identity_type'),
              },
            }
          : {
              list: JSON.parse(url.searchParams.get('custom_audience_ids')).map(id => ({
                audience_details: {audience_id: id},
              })),
            },
      );
    if (method === 'POST' && path === kind.create) {
      const b = JSON.parse(init.body);
      writes.push(b);
      // 'late': TikTok accepted the copy but has not built the campaign yet when its answer is lost.
      if (mode !== 'late')
        campaigns.set(copied, {
          ...campaigns.get(source),
          campaign_id: copied,
          campaign_name: b.campaign_name ?? 'COPIED_EN launch',
          operation_status: b.operation_status ?? 'DISABLE',
          create_time: new Date().toISOString().slice(0, 19).replace('T', ' '),
        });
      if (mode === 'lost' || mode === 'late') throw new Error('Synthetic accepted response lost');
      if (mode === 'errors')
        return ok({
          task_id: '',
          adgroup_error_list: [{adgroup_id: '1900000000000001', error_message: 'start time is earlier than now'}],
        });
      if (mode === 'allowlist')
        return Response.json({code: 40118, message: 'not allowlisted', request_id: 'r' + ++n, data: {}});
      // r25-tiktok-error-truths F3: TikTok's live answer for an advertiser outside the copy allowlist (production, HTTP 200)
      if (mode === 'allowlist-only')
        return Response.json({
          code: 40002,
          message:
            'Copy API is an allowlist-only feature. Please contact your TikTok representative if you want to access it.',
          request_id: 'r' + ++n,
          data: {},
        });
      return ok({task_id: 'task-1'});
    }
    if (method === 'GET' && path === kind.check) {
      assert.equal(url.searchParams.get('task_id'), 'task-1');
      if (mode === 'running' && ++checks === 1) return ok({task_status: 'RUNNING'});
      if (mode === 'failure')
        return ok({task_status: 'FAILURE', task_result: {campaign_error_infos: ['system error']}});
      const fail = mode === 'partial';
      return ok({
        task_status: 'SUCCESS',
        task_info: {total_ad_count: 2, success_ad_count: fail ? 1 : 2},
        task_result: {
          campaign_id: copied,
          campaign_name: 'AR launch',
          campaign_error_infos: [],
          adgroup_result_list: [
            {
              adgroup_id: '1900000000000002',
              adgroup_name: 'group',
              total_ad_count: 2,
              success_ad_count: fail ? 1 : 2,
              adgroup_error_list: [],
              ad_status: fail ? 'PARTIAL_SUCCESS' : 'ALL_SUCCESS',
              ad_result_list: [
                {is_success: true, ad_error_list: []},
                {is_success: !fail, ad_error_list: fail ? ['image not accessible'] : []},
              ],
            },
          ],
        },
      });
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  const args = (body, action = kind.action) => ({action, account_id: account, payload: body});
  return {
    store,
    requests,
    writes,
    campaigns,
    call,
    // A change beyond a cap the owner set is executed by the workspace owner only (CAP_OVERRIDE_OWNER_REQUIRED).
    executeAsOwner: (id, extra = {}) =>
      service.call(
        'amcp_write',
        {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra},
        owner,
      ),
    mode: v => {
      mode = v;
    },
    inspect: body => call('amcp_write', {action: 'inspect', gateway, connection_id: TIKTOK, arguments: args(body)}),
    prepare: body => call('amcp_write', {action: 'prepare', gateway, connection_id: TIKTOK, arguments: args(body)}),
    execute: (id, extra = {}) =>
      call('amcp_write', {action: 'execute', review_id: id, idempotency_key: id, confirmed: true, ...extra}),
    verify: id => call('amcp_campaign', {action: 'verify', review_id: id}),
    reconcile: id => call('amcp_write', {action: 'reconcile', review_id: id}),
  };
}
// The reconciliation reads at once in these tests (as tests/tiktok-smart-plus-reconcile.test.mjs does).
before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});
const policyOf = (f, extra) =>
  saveSpendPolicy(f.store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending', ...extra}});

for (const [label, kind] of Object.entries(kinds)) {
  test(
    label + ': a copy is a reviewed write, created DISABLE, sent once, and verified from the task and the new campaign',
    async () => {
      const f = fixture(kind);
      try {
        assert.equal((await f.inspect(payload())).data.review_contract_supported, true);
        const p = await f.prepare(payload());
        assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
        assert.deepEqual(
          p.data.state_reads.map(r => r.path),
          ['/v1.3/advertiser/info/', kind.get, kind.get.replace('campaign', 'adgroup')],
        );
        assert.equal(p.data.creative_impact.may_affect_serving, false);
        assert.equal(p.data.creative_impact.copy.operation_status, 'DISABLE');
        assert.match(p.data.creative_impact.allowlist, /allowlist/);
        // Q14 (owner 2026-11-15): a copy created DISABLE names no spend.
        assert.equal(p.data.execute_requirements.spend_change_confirmed, false);
        const done = await f.execute(p.data.review_id);
        assert.equal(done.success, true, JSON.stringify(done).slice(0, 400));
        assert.equal(f.writes.length, 1);
        assert.equal(f.writes[0].operation_status, 'DISABLE');
        assert.equal(f.writes[0].request_id, '700100200301');
        const v = await f.verify(p.data.review_id);
        assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 600));
        assert.equal((await f.execute(p.data.review_id)).data.replayed, true);
        assert.equal(f.writes.length, 1, 'never sent twice');
      } finally {
        f.store.close();
      }
    },
  );

  test(
    label + ': a task still RUNNING is pending, then verified; a partial copy is failed and names the new campaign',
    async () => {
      const f = fixture(kind);
      try {
        f.mode('running');
        const p = await f.prepare(payload());
        assert.equal((await f.execute(p.data.review_id)).success, true);
        assert.equal((await f.verify(p.data.review_id)).data.status, 'pending');
        assert.equal((await f.verify(p.data.review_id)).data.status, 'verified');
        assert.equal(f.writes.length, 1);
      } finally {
        f.store.close();
      }
      const g = fixture(kind);
      try {
        g.mode('partial');
        const p = await g.prepare(payload());
        assert.equal((await g.execute(p.data.review_id)).success, true);
        const v = await g.verify(p.data.review_id);
        assert.equal(v.data.status, 'failed', JSON.stringify(v).slice(0, 600));
        assert.match(JSON.stringify(v.data.checks), new RegExp(copied));
      } finally {
        g.store.close();
      }
    },
  );

  test(label + ': every broken rule is refused at once before any request', async () => {
    const f = fixture(kind);
    try {
      const drop = k => {
        const v = payload();
        delete v[k];
        return v;
      };
      const cases = {
        // A missing request_id is filled by AMCP (r25-request-id-fill's mechanism), so only a caller's bad one is refused.
        'text request_id': payload({request_id: 'abc'}),
        'zero request_id': payload({request_id: '0'}),
        'no campaign': drop('campaign_id'),
        // The lead's review S2-3: the status is always named, never left to TikTok's default.
        'no operation_status': drop('operation_status'),
        'bad status': payload({operation_status: 'PAUSED'}),
        'extra key': payload({is_search_campaign: true}),
        'three decimals': payload({budget: 10.005}),
        'schedule without a start': payload({schedule_type: 'SCHEDULE_FROM_NOW'}),
        'from now with an end': payload({
          schedule_type: 'SCHEDULE_FROM_NOW',
          schedule_start_time: '2026-12-10 10:00:00',
          schedule_end_time: '2026-12-11 10:00:00',
        }),
        'list under DEFAULT': payload({adgroup_list: [{adgroup_id: '1900000000000001'}]}),
        'CUSTOM without a list': payload({deep_copy_mode: 'CUSTOM'}),
        'duplicate ad group': payload({
          deep_copy_mode: 'CUSTOM',
          adgroup_list: [
            {adgroup_id: '1900000000000001', ad_list: []},
            {adgroup_id: '1900000000000001', ad_list: []},
          ],
        }),
        'bad override budget': payload({
          deep_copy_mode: 'CUSTOM',
          adgroup_list: [{adgroup_id: '1900000000000001', budget: -5, ad_list: []}],
        }),
        'unknown override': payload({
          deep_copy_mode: 'CUSTOM',
          adgroup_list: [{adgroup_id: '1900000000000001', bid_price: 1, ad_list: []}],
        }),
      };
      for (const [name, body] of Object.entries(cases)) {
        const r = await f.prepare(body);
        assert.equal(
          r.error?.code,
          'INVALID_TIKTOK_CAMPAIGN_COPY',
          name + ': ' + JSON.stringify(r.error ?? r.data).slice(0, 300),
        );
      }
      const both = await f.prepare({...payload({request_id: 'abc', budget: 10.005})});
      assert.ok(
        JSON.stringify(both.error).includes('request_id') && JSON.stringify(both.error).includes('budget'),
        'all at once',
      );
      assert.equal(f.requests.length, 0);
    } finally {
      f.store.close();
    }
  });

  // Each size and pairing rule of the pages, one refusal each (a mutant that drops the rule must fail here).
  test(label + ': the size, pairing and list rules each refuse on their own', async () => {
    const f = fixture(kind);
    try {
      const smart = kind.type !== 'MANUAL',
        adKey = kind.adId,
        group = (extra = {}) => ({adgroup_id: '1900000000000001', ad_list: [], ...extra}),
        custom = (groups, extra = {}) => payload({deep_copy_mode: 'CUSTOM', adgroup_list: groups, ...extra}),
        ad = id => ({[adKey]: id}),
        cases = {
          'too many ad groups': custom(
            Array.from({length: 31}, (_, i) => group({adgroup_id: String(1900000000000100 + i)})),
          ),
          'too many ads': custom([
            group({ad_list: Array.from({length: 51}, (_, i) => ad(String(2000000000000100 + i)))}),
          ]),
          'duplicate ad': custom([group({ad_list: [ad('2000000000000001'), ad('2000000000000001')]})]),
          'ad without its ID': custom([group({ad_list: [{ad_name: 'x'}]})]),
          ...(smart
            ? {
                'no ad_list under CUSTOM': custom([{adgroup_id: '1900000000000001'}]),
                'empty creative_list': custom([group({ad_list: [{...ad('2000000000000001'), creative_list: []}]})]),
              }
            : {'virtual type without a destination': payload({virtual_objective_type: 'SALES'})}),
        };
      for (const [name, body] of Object.entries(cases)) {
        const r = await f.prepare(body);
        assert.equal(
          r.error?.code,
          'INVALID_TIKTOK_CAMPAIGN_COPY',
          name + ': ' + JSON.stringify(r.error ?? r.data).slice(0, 300),
        );
      }
      assert.equal(f.requests.length, 0);
    } finally {
      f.store.close();
    }
  });

  // r25-m4b-smartcopy, violationSet(code, [], true): the account scope stands alone and first, and a rule that reads another field waits for it.
  test(
    label + ': another advertiser is refused alone with the scope code, and a rule waits for the field it reads',
    async () => {
      const f = fixture(kind);
      try {
        const scope = await f.prepare(payload({advertiser_id: '999', budget: 10.005, operation_status: 'PAUSED'}));
        assert.equal(
          scope.error?.code,
          'ACCOUNT_SCOPE_MISMATCH',
          JSON.stringify(scope.error ?? scope.data).slice(0, 300),
        );
        assert.equal(scope.error?.details?.violations, undefined, 'the scope is never collected with other rules');
        // A mode TikTok does not know is named once; the ad group list is not also called "ignored because the mode is not CUSTOM".
        const mode = await f.prepare(
          payload({deep_copy_mode: 'custom', adgroup_list: [{adgroup_id: '1900000000000001'}]}),
        );
        assert.equal(
          mode.error?.code,
          'INVALID_TIKTOK_CAMPAIGN_COPY',
          JSON.stringify(mode.error ?? mode.data).slice(0, 300),
        );
        assert.equal(mode.error?.details?.field, 'deep_copy_mode');
        assert.equal(mode.error?.details?.violations, undefined, JSON.stringify(mode.error?.details?.violations));
        // Independent rules are still answered together.
        const two = await f.prepare(payload({deep_copy_mode: 'custom', budget: 10.005}));
        assert.equal(two.error?.details?.violations_count, 2, JSON.stringify(two.error?.details).slice(0, 400));
        assert.equal(f.requests.length, 0);
      } finally {
        f.store.close();
      }
    },
  );

  // r25-m4b-smartcopy, the request_id of both copy task creates (both pages require it): the mechanism of r25-request-id-fill, src/tiktok-attached.ts.
  const positive64 = v => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
  const keyless = (extra = {}) => {
    const {request_id: _key, ...rest} = payload(extra);
    return rest;
  };
  test(
    label + ': a caller’s request_id is kept, and a missing one is filled from the review, shown, and sent exactly',
    async () => {
      const f = fixture(kind);
      try {
        const own = await f.prepare(payload());
        assert.equal(own.success, true, JSON.stringify(own.error ?? own.data).slice(0, 400));
        assert.equal(own.data.request.body.request_id, '700100200301');
        assert.doesNotMatch(JSON.stringify(own.data), /filled by AMCP/);
        const p = await f.prepare(keyless());
        assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
        const shown = p.data.request.body.request_id;
        assert.ok(positive64(shown), String(shown));
        assert.notEqual(shown, '700100200301');
        assert.match(JSON.stringify(p.data), /filled by AMCP/);
        assert.equal((await f.execute(p.data.review_id)).success, true);
        assert.equal(f.writes.length, 1);
        assert.equal(f.writes[0].request_id, shown, 'execute sends exactly the key the review showed');
      } finally {
        f.store.close();
      }
    },
  );

  test(
    label + ': two reviews, and a changed request, get fresh keys; an inspect says that a prepare fills one',
    async () => {
      const f = fixture(kind);
      try {
        const a = await f.prepare(keyless()),
          b = await f.prepare(keyless()),
          changed = await f.prepare(keyless({campaign_name: 'AR launch two'}));
        const keys = [a, b, changed].map(r => r.data?.request?.body?.request_id);
        assert.ok(keys.every(positive64), JSON.stringify(keys));
        assert.equal(new Set(keys).size, 3, 'a key per review');
        const inspected = await f.inspect(keyless());
        assert.equal(inspected.success, true, JSON.stringify(inspected).slice(0, 500));
        assert.equal(inspected.data.review_contract_supported, true, JSON.stringify(inspected.data).slice(0, 500));
        assert.match(inspected.data.found_at_prepare, /AMCP fills one when this is prepared/);
        assert.equal(f.writes.length, 0);
      } finally {
        f.store.close();
      }
    },
  );

  // A copy is never judged "not applied" (the lead's review S1-1), so no replacement of an uncertain copy exists: the key of the first send is never
  // reused for a second copy, and never replaced by another. The reuse of a replaced review's key is the shared code of src/write-review.ts, pinned
  // for the Smart+ creates in tests/tiktok-request-id.test.mjs.
  test(
    label + ': after a lost send no replacement is possible, so the sent key never goes with a second copy',
    async () => {
      const f = fixture(kind);
      try {
        f.mode('lost');
        const p = await f.prepare(keyless());
        await f.execute(p.data.review_id);
        const sent = f.writes[0].request_id;
        assert.ok(positive64(sent), String(sent));
        f.mode('');
        const r = await f.reconcile(p.data.review_id);
        assert.equal(r.data.next_call?.arguments?.supersedes_review_id, undefined);
        const replacement = await f.call('amcp_write', {
          action: 'prepare',
          gateway,
          connection_id: TIKTOK,
          supersedes_review_id: p.data.review_id,
          arguments: {action: kind.action, account_id: account, payload: keyless()},
        });
        assert.notEqual(replacement.success, true, JSON.stringify(replacement).slice(0, 400));
        assert.equal(f.writes.length, 1);
      } finally {
        f.store.close();
      }
    },
  );

  test(label + ': an override of ad groups and ads under CUSTOM is accepted and sent as given', async () => {
    const f = fixture(kind);
    try {
      const ad =
        kind.type === 'MANUAL'
          ? {ad_id: '2000000000000001', ad_name: 'AR ad'}
          : {smart_plus_ad_id: '2000000000000001', ad_name: 'AR ad'};
      const body = payload({
        deep_copy_mode: 'CUSTOM',
        adgroup_list: [{adgroup_id: '1900000000000001', adgroup_name: 'AR group', budget: 50, ad_list: [ad]}],
      });
      const p = await f.prepare(body);
      assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
      assert.equal(p.data.creative_impact.copy.ad_groups, 1);
      assert.equal((await f.execute(p.data.review_id)).success, true);
      assert.deepEqual(f.writes[0].adgroup_list, body.adgroup_list);
    } finally {
      f.store.close();
    }
  });

  test(label + ': a copy created ENABLE asks for the spend flag and the owner’s activation switch', async () => {
    const off = fixture(kind);
    try {
      policyOf(off, {allow_activation: false});
      const r = await off.prepare(payload({operation_status: 'ENABLE'}));
      assert.equal(r.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(r.error ?? r.data).slice(0, 400));
      assert.equal(off.writes.length, 0);
    } finally {
      off.store.close();
    }
    const f = fixture(kind);
    try {
      policyOf(f, {allow_activation: true});
      const r = await f.prepare(payload({operation_status: 'ENABLE'}));
      assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 400));
      assert.equal(r.data.execute_requirements.spend_change_confirmed, true);
      assert.equal(r.data.creative_impact.may_affect_serving, true);
      assert.equal((await f.execute(r.data.review_id)).error?.code, 'SPEND_CONFIRMATION_REQUIRED');
      assert.equal(f.writes.length, 0);
      assert.equal((await f.execute(r.data.review_id, {spend_change_confirmed: true})).success, true);
      assert.equal(f.writes[0].operation_status, 'ENABLE');
    } finally {
      f.store.close();
    }
  });

  test(label + ': the owner’s cap sees the budget the copy will have', async () => {
    const f = fixture(kind);
    try {
      policyOf(f, {allow_activation: true, enforcement: 'block', max_budget_native: 50});
      const r = await f.prepare(payload({budget: 400}));
      assert.equal(r.error?.code, 'POLICY_BUDGET_LIMIT', JSON.stringify(r.error ?? r.data).slice(0, 400));
      assert.equal(f.writes.length, 0);
    } finally {
      f.store.close();
    }
  });

  test(
    label +
      ': an answer with adgroup_error_list creates nothing, and a missing allowlist (40118) is a definitive refusal; neither is sent twice',
    async () => {
      const f = fixture(kind);
      try {
        f.mode('errors');
        const p = await f.prepare(payload());
        const r = await f.execute(p.data.review_id);
        assert.notEqual(r.success, true, JSON.stringify(r).slice(0, 400));
        assert.equal(f.writes.length, 1);
        await f.execute(p.data.review_id);
        assert.equal(f.writes.length, 1, 'a settled review is not sent again');
      } finally {
        f.store.close();
      }
      const g = fixture(kind);
      try {
        g.mode('allowlist');
        const p = await g.prepare(payload());
        const r = await g.execute(p.data.review_id);
        assert.notEqual(r.success, true);
        assert.match(JSON.stringify(r), /allowlist/);
        assert.equal(g.writes.length, 1);
      } finally {
        g.store.close();
      }
    },
  );

  test(
    label +
      ': 40002 "allowlist-only feature" is a definitive access refusal: nothing recorded as created, rejected, the allowlist advice and not "correct the request"',
    async () => {
      const g = fixture(kind);
      try {
        g.mode('allowlist-only');
        const p = await g.prepare(payload());
        const r = await g.execute(p.data.review_id);
        assert.notEqual(r.success, true);
        const text = JSON.stringify(r);
        assert.equal(r.error.details.submission, 'rejected', text.slice(0, 600));
        assert.equal(r.error.details.layer, 'app_eligibility');
        assert.match(r.error.details.allowlist, /40118 or 40002/);
        assert.match(text, /not on its allowlist/);
        assert.match(text, /TikTok representative/);
        assert.doesNotMatch(text, /Correct the request and prepare it again/);
        assert.equal(g.writes.length, 1);
        await g.execute(p.data.review_id);
        assert.equal(g.writes.length, 1, 'a settled review is not sent again');
      } finally {
        g.store.close();
      }
    },
  );

  // Delta check S1-C: a campaign another create's receipt holds is neither found nor a doubt, but a copy still never shows absence.
  test(
    label + ': a second lost copy, after the first was accepted, is never absent and has no replacement',
    async () => {
      const f = fixture(kind);
      try {
        f.mode('lost');
        const p = await f.prepare(payload());
        await f.execute(p.data.review_id);
        const r = await f.reconcile(p.data.review_id);
        assert.equal(r.data.classification, 'appears_applied', JSON.stringify(r.data).slice(0, 400));
        const accepted = await f.call('amcp_write', {
          action: 'reconcile',
          review_id: p.data.review_id,
          accept_applied: true,
          reconciliation_id: r.data.reconciliation_id,
        });
        assert.equal(accepted.success, true, JSON.stringify(accepted).slice(0, 400));
        f.mode('late');
        const q = await f.prepare(payload());
        assert.equal(q.success, true, JSON.stringify(q.error ?? q.data).slice(0, 400));
        await f.execute(q.data.review_id);
        f.mode('');
        const r2 = await f.reconcile(q.data.review_id);
        assert.notEqual(r2.data.classification, 'appears_not_applied', JSON.stringify(r2.data).slice(0, 600));
        assert.equal(r2.data.next_call?.arguments?.supersedes_review_id, undefined);
        assert.equal(f.writes.length, 2);
      } finally {
        f.store.close();
      }
    },
  );

  test(label + ': an identical copy is refused while the first is uncertain', async () => {
    const f = fixture(kind);
    try {
      f.mode('lost');
      const p = await f.prepare(payload());
      await f.execute(p.data.review_id);
      f.mode('');
      const again = await f.prepare(payload());
      assert.equal(
        again.error?.code,
        'DUPLICATE_OF_UNCERTAIN_WRITE',
        JSON.stringify(again.error ?? again.data).slice(0, 400),
      );
      assert.equal(f.writes.length, 1);
    } finally {
      f.store.close();
    }
  });

  // The lead's review S1-1 and the lead's decision S2-4 (2026-12-06): a lost copy is never judged absent, so nothing offers a replacement;
  // a campaign of the copy's new name made after the send is shown as found, so the person may accept it.
  for (const lostMode of ['late', 'lost'])
    test(
      label + ': a lost copy (' + lostMode + ') is never absent, has no replacement and is never sent twice',
      async () => {
        const f = fixture(kind);
        try {
          f.mode(lostMode);
          const p = await f.prepare(payload());
          await f.execute(p.data.review_id);
          f.mode('');
          const r = await f.reconcile(p.data.review_id);
          assert.equal(
            r.data.classification,
            lostMode === 'lost' ? 'appears_applied' : 'indeterminate',
            JSON.stringify(r.data).slice(0, 600),
          );
          assert.equal(r.data.next_call?.arguments?.supersedes_review_id, undefined);
          const again = await f.execute(p.data.review_id);
          assert.notEqual(again.success, true);
          assert.equal(f.writes.length, 1);
        } finally {
          f.store.close();
        }
      },
    );

  test(
    label +
      ': a task that FAILED, or answers a state the pages do not name, is failed or pending and never copied again',
    async () => {
      const f = fixture(kind);
      try {
        f.mode('failure');
        const p = await f.prepare(payload());
        assert.equal((await f.execute(p.data.review_id)).success, true);
        assert.equal((await f.verify(p.data.review_id)).data.status, 'failed');
        assert.equal(f.writes.length, 1);
      } finally {
        f.store.close();
      }
    },
  );

  test(
    label +
      ': ad groups and ads the request names must be the source campaign’s own, and its audiences are read for the advertiser',
    async () => {
      const f = fixture(kind);
      try {
        const ad = {[kind.adId]: '2000000000000001'};
        const named = (g, extra = {}) =>
          payload({
            deep_copy_mode: 'CUSTOM',
            adgroup_list: [{adgroup_id: '1900000000000001', ad_list: [ad], ...g}],
            ...extra,
          });
        const other = await f.prepare(named({adgroup_id: '1900000000000009'}));
        assert.equal(
          other.error?.code,
          'STATE_TARGET_MISMATCH',
          JSON.stringify(other.error ?? other.data).slice(0, 300),
        );
        const foreign = await f.prepare(named({ad_list: [{[kind.adId]: '2000000000000009'}]}));
        assert.equal(
          foreign.error?.code,
          'STATE_TARGET_MISMATCH',
          JSON.stringify(foreign.error ?? foreign.data).slice(0, 300),
        );
        assert.equal(f.writes.length, 0);
        const audience =
          kind.type === 'MANUAL'
            ? {audience_ids: ['3000000000000001']}
            : {targeting_spec: {audience_ids: ['3000000000000001']}};
        const ok = await f.prepare(named(audience));
        assert.equal(ok.success, true, JSON.stringify(ok.error ?? ok.data).slice(0, 300));
        assert.ok(ok.data.state_reads.some(r => r.path === '/v1.3/dmp/custom_audience/get/'));
      } finally {
        f.store.close();
      }
    },
  );

  // Last look S1-A: Q14 removes the spend flag for an ENABLE child under a DISABLE copy, never the owner's activation switch.
  test(
    label +
      ': an ad group or ad ENABLE under a DISABLE copy asks no spend flag, but the owner’s activation switch holds',
    async () => {
      const body = payload({
        deep_copy_mode: 'CUSTOM',
        adgroup_list: [
          {
            adgroup_id: '1900000000000001',
            operation_status: 'ENABLE',
            ad_list: [{[kind.adId]: '2000000000000001', operation_status: 'ENABLE'}],
          },
        ],
      });
      const off = fixture(kind);
      try {
        policyOf(off, {allow_activation: false});
        const p = await off.prepare(body);
        assert.equal(p.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', JSON.stringify(p.error ?? p.data).slice(0, 400));
        assert.equal(off.writes.length, 0);
      } finally {
        off.store.close();
      }
      const f = fixture(kind);
      try {
        policyOf(f, {allow_activation: true});
        const p = await f.prepare(body);
        assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
        assert.equal(p.data.execute_requirements.spend_change_confirmed, false);
        assert.equal((await f.execute(p.data.review_id)).success, true);
      } finally {
        f.store.close();
      }
    },
  );

  // Last look S1-A, the plan's preflight: a copy that names ENABLE, as the campaign or as a child, is stopped before an earlier step runs.
  test(label + ': a plan’s preflight stops a copy that names ENABLE when the owner forbids activation', () => {
    const store = new Store(':memory:', key);
    try {
      saveSpendPolicy(store, owner, {
        scope: 'workspace',
        confirmed: true,
        policy: {ask_mode: 'spending', allow_activation: false},
      });
      const compile = extra =>
        applyExecutionRisk(
          new Compiler(new Registry()).compile(
            gateway,
            {action: kind.action, account_id: account, payload: payload(extra), dry_run: true},
            {mode: 'strict', flags: {}},
          ),
        );
      assert.throws(
        () => assertActivationAllowedByRequest(store, actor, compile({operation_status: 'ENABLE'})),
        /activat/i,
      );
      assert.throws(
        () =>
          assertActivationAllowedByRequest(
            store,
            actor,
            compile({
              deep_copy_mode: 'CUSTOM',
              adgroup_list: [{adgroup_id: '1900000000000001', operation_status: 'ENABLE', ad_list: []}],
            }),
          ),
        /activat/i,
      );
      assert.doesNotThrow(() => assertActivationAllowedByRequest(store, actor, compile({})));
    } finally {
      store.close();
    }
  });

  // Last look S1-B: deep_cpa_bid is a bid the engine caps on any create, so a copied manual ad group's is measured too; bid_price as well.
  test(label + ': every bid field the copy keeps is measured against the bid cap', async () => {
    for (const field of ['bid_price', 'conversion_bid_price', 'deep_cpa_bid']) {
      const f = fixture(kind, {group: {conversion_bid_price: undefined, [field]: 50}});
      try {
        policyOf(f, {allow_activation: true, enforcement: 'block', max_bid_native: 1});
        const r = await f.prepare(payload({operation_status: 'ENABLE'}));
        assert.equal(
          r.error?.code,
          'POLICY_AMOUNT_UNSUPPORTED',
          field + ': ' + JSON.stringify(r.error ?? r.data).slice(0, 300),
        );
        assert.match(JSON.stringify(r.error), new RegExp(field));
        assert.equal(f.writes.length, 0);
      } finally {
        f.store.close();
      }
    }
  });

  // Last look S2-5: a lifetime ad group budget goes against the total cap, never the daily one.
  test(label + ': a lifetime ad group budget is measured against the total cap and not the daily cap', async () => {
    const f = fixture(kind, {group: {budget_mode: 'BUDGET_MODE_TOTAL', budget: 80}});
    try {
      policyOf(f, {allow_activation: true, enforcement: 'block', max_budget_native: 60, max_total_budget_native: 500});
      const r = await f.prepare(payload({budget: 10}));
      assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 400));
    } finally {
      f.store.close();
    }
    const over = fixture(kind, {group: {budget_mode: 'BUDGET_MODE_TOTAL', budget: 80}});
    try {
      policyOf(over, {
        allow_activation: true,
        enforcement: 'block',
        max_budget_native: 60,
        max_total_budget_native: 50,
      });
      const r = await over.prepare(payload({budget: 10}));
      assert.match(String(r.error?.code), /^POLICY_/, JSON.stringify(r.error ?? r.data).slice(0, 300));
    } finally {
      over.store.close();
    }
  });

  // Last look S2-5: an identity the request names is read for the advertiser, at prepare.
  test(label + ': an ad identity the request names is read for the advertiser', async () => {
    const f = fixture(kind);
    try {
      const who = {identity_id: '4000000000000001', identity_type: 'CUSTOMIZED_USER'};
      const ad =
        kind.type === 'MANUAL'
          ? {[kind.adId]: '2000000000000001', ...who}
          : {[kind.adId]: '2000000000000001', creative_list: [{creative_info: who}]};
      const p = await f.prepare(
        payload({deep_copy_mode: 'CUSTOM', adgroup_list: [{adgroup_id: '1900000000000001', ad_list: [ad]}]}),
      );
      assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
      assert.ok(
        p.data.state_reads.some(r => r.path === '/v1.3/identity/info/'),
        JSON.stringify(p.data.state_reads),
      );
    } finally {
      f.store.close();
    }
  });

  // Last look S2-5: an ad group the source list shows under another campaign is not this campaign's tree.
  test(label + ': an ad group listed under another campaign is an unread tree, never copied', async () => {
    const f = fixture(kind, {group: {campaign_id: '1800000000000777'}});
    try {
      const r = await f.prepare(payload());
      assert.equal(r.error?.code, 'INCOMPLETE_STATE', JSON.stringify(r.error ?? r.data).slice(0, 300));
      assert.equal(f.writes.length, 0);
    } finally {
      f.store.close();
    }
  });

  // Last look S2-5 and S3-1: no task ID with adgroup_error_list is proof of nothing created only where the page says so (the manual one).
  test(
    label + ': an answer with no task and an ad group error list is a rejection only on the manual route',
    async () => {
      const {tiktokCopyRejectionIsNonApplied} = await import('../dist/src/tiktok-copy-tasks.js');
      const f = fixture(kind);
      try {
        const plan = {gateway: 'tiktok_native_action', method: 'POST', path: kind.create};
        const answer = {
          code: 0,
          data: {task_id: '', adgroup_error_list: [{adgroup_id: '1900000000000001', error_message: 'x'}]},
        };
        // The manual page says this answer means nothing was created; Smart+ is unverified (LV-46), so it is never taken as that proof.
        assert.equal(tiktokCopyRejectionIsNonApplied(plan, 200, answer), kind.type === 'MANUAL');
        assert.equal(tiktokCopyRejectionIsNonApplied(plan, 200, {code: 0, data: {task_id: 'task-1'}}), false);
      } finally {
        f.store.close();
      }
    },
  );

  // Last look S3-8: rta_id is a string on the page; the verified answer says what it did not read back.
  test(label + ': rta_id is typed as text and a verified copy names what is not read back', async () => {
    const f = fixture(kind);
    try {
      const bad = await f.prepare(payload({rta_id: 5}));
      assert.equal(
        bad.error?.code,
        'INVALID_TIKTOK_CAMPAIGN_COPY',
        JSON.stringify(bad.error ?? bad.data).slice(0, 200),
      );
      const p = await f.prepare(payload(kind.type === 'MANUAL' ? {rta_id: '12345'} : {}));
      assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 200));
      assert.equal((await f.execute(p.data.review_id)).success, true);
      const v = await f.verify(p.data.review_id);
      assert.match(JSON.stringify(v.data), /not read back/);
    } finally {
      f.store.close();
    }
  });

  // Last look S2-5: a copy whose campaign is not the name or status that was reviewed fails the read-back.
  test(label + ': a copied campaign of another name or status fails the verification', async () => {
    for (const [field, value] of [
      ['campaign_name', 'Something else'],
      ['operation_status', 'ENABLE'],
    ]) {
      const f = fixture(kind);
      try {
        const p = await f.prepare(payload());
        assert.equal((await f.execute(p.data.review_id)).success, true);
        f.campaigns.set(copied, {...f.campaigns.get(copied), [field]: value});
        const v = await f.verify(p.data.review_id);
        assert.equal(v.data.status, 'failed', field + ': ' + JSON.stringify(v).slice(0, 400));
        assert.match(JSON.stringify(v.data.checks), new RegExp(field));
      } finally {
        f.store.close();
      }
    }
  });

  // Last look S3-9: the review says which children are ENABLE and what the others take.
  test(label + ': the review names the children that are ENABLE and what the rest take', async () => {
    const f = fixture(kind);
    try {
      const p = await f.prepare(
        payload({
          deep_copy_mode: 'CUSTOM',
          adgroup_list: [
            {
              adgroup_id: '1900000000000001',
              operation_status: 'ENABLE',
              ad_list: [{[kind.adId]: '2000000000000001'}],
            },
          ],
        }),
      );
      assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
      const children = p.data.creative_impact.children;
      assert.deepEqual(children.named_enable, {ad_groups: 1, ads: 0});
      assert.match(children.status_of_the_rest, /take the source’s status/);
    } finally {
      f.store.close();
    }
  });

  // Last look S3-2: the filled key's sentence says what the copy pages say of it.
  test(label + ': the filled request_id is described as TikTok describes it for a copy', async () => {
    const f = fixture(kind);
    try {
      const {request_id: _key, ...keyless} = payload();
      const p = await f.prepare(keyless);
      assert.match(JSON.stringify(p.data), /holds it for 10 seconds only/);
    } finally {
      f.store.close();
    }
  });

  // Last look S2-4: the refusal of an identical copy names the exit that works.
  test(label + ': the refusal of an identical copy while the first is uncertain names a changed request', async () => {
    const f = fixture(kind);
    try {
      f.mode('lost');
      const p = await f.prepare(payload());
      await f.execute(p.data.review_id);
      f.mode('');
      const again = await f.prepare(payload());
      assert.equal(again.error?.code, 'DUPLICATE_OF_UNCERTAIN_WRITE');
      assert.match(JSON.stringify(again.error), /change the request/);
    } finally {
      f.store.close();
    }
  });

  // The lead's review S1-2 and S2-1: the budgets and bids the copied ad groups keep from the source are read and judged by the owner's caps.
  test(
    label + ': the source ad groups’ own budgets and bids are measured against the owner’s caps (block and confirm)',
    async () => {
      const budget = fixture(kind, {group: {budget: 80}});
      try {
        policyOf(budget, {allow_activation: true, enforcement: 'block', max_budget_native: 60});
        const r = await budget.prepare(payload({budget: 10, operation_status: 'ENABLE'}));
        assert.equal(r.error?.code, 'POLICY_BUDGET_LIMIT', JSON.stringify(r.error ?? r.data).slice(0, 400));
        assert.equal(budget.writes.length, 0);
      } finally {
        budget.store.close();
      }
      const fits = fixture(kind);
      try {
        policyOf(fits, {allow_activation: true, enforcement: 'block', max_budget_native: 60});
        const r = await fits.prepare(payload({budget: 10, operation_status: 'ENABLE'}));
        assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 400));
        assert.equal(r.data.creative_impact.copied_ad_groups[0].budget, 50);
      } finally {
        fits.store.close();
      }
      const bid = fixture(kind);
      try {
        policyOf(bid, {allow_activation: true, enforcement: 'block', max_bid_native: 1});
        const r = await bid.prepare(payload({operation_status: 'ENABLE'}));
        assert.equal(r.error?.code, 'POLICY_AMOUNT_UNSUPPORTED', JSON.stringify(r.error ?? r.data).slice(0, 400));
        assert.match(JSON.stringify(r.error), /conversion_bid_price/);
        assert.equal(bid.writes.length, 0);
      } finally {
        bid.store.close();
      }
      const confirm = fixture(kind);
      try {
        policyOf(confirm, {allow_activation: true, enforcement: 'confirm', max_bid_native: 1});
        const p = await confirm.prepare(payload({operation_status: 'ENABLE'}));
        assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 400));
        const refused = await confirm.execute(p.data.review_id, {spend_change_confirmed: true});
        assert.notEqual(refused.success, true, JSON.stringify(refused).slice(0, 300));
        assert.equal(confirm.writes.length, 0);
        const sent = await confirm.executeAsOwner(p.data.review_id, {
          spend_change_confirmed: true,
          cap_override_confirmed: true,
        });
        assert.equal(sent.success, true, JSON.stringify(sent).slice(0, 400));
      } finally {
        confirm.store.close();
      }
      // A budget the review cannot read as a number is unmeasured, never passed (block refuses it).
      const unread = fixture(kind, {group: {budget: 'many'}});
      try {
        policyOf(unread, {allow_activation: true, enforcement: 'block', max_budget_native: 500});
        const r = await unread.prepare(payload({operation_status: 'ENABLE'}));
        assert.equal(r.error?.code, 'POLICY_AMOUNT_UNSUPPORTED', JSON.stringify(r.error ?? r.data).slice(0, 400));
      } finally {
        unread.store.close();
      }
    },
  );
}

test('the manual cut-off is asked again at execute', async t => {
  restoreClockAfter(t);
  pinBeforeTiktokCutoff();
  const f = fixture(kinds.manual, {objective: 'WEB_CONVERSIONS'});
  try {
    const p = await f.prepare(payload());
    assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 300));
    setDeprecationClock(() => Date.parse('2027-01-01T00:00:00Z'));
    const r = await f.execute(p.data.review_id);
    assert.equal(r.error?.code, 'PROVIDER_DEPRECATED', JSON.stringify(r.error ?? r.data).slice(0, 300));
    assert.equal(f.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('a source of the other kind is refused with the route that copies it, before anything is sent', async () => {
  const smart = fixture(kinds.smart, {type: 'MANUAL'});
  try {
    const r = await smart.prepare(payload());
    assert.equal(r.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r.error ?? r.data).slice(0, 400));
    // TikTok's Smart+ read returns no row for a manual campaign, so the generic exact-target check refuses first and names no route.
    assert.equal(smart.writes.length, 0);
  } finally {
    smart.store.close();
  }
  const manual = fixture(kinds.manual, {type: 'UPGRADED_SMART_PLUS'});
  try {
    const r = await manual.prepare(payload());
    assert.equal(r.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r.error ?? r.data).slice(0, 400));
    assert.ok(JSON.stringify(r.error).includes(kinds.manual.other), JSON.stringify(r.error).slice(0, 400));
    assert.equal(manual.writes.length, 0);
  } finally {
    manual.store.close();
  }
});

test('from 2027-01-01 a manual Sales source is refused, a Traffic one still copies, and before the day both do; the Smart+ copy is untouched', async t => {
  restoreClockAfter(t);
  pinBeforeTiktokCutoff();
  const before = fixture(kinds.manual, {objective: 'WEB_CONVERSIONS'});
  try {
    assert.equal((await before.prepare(payload())).success, true);
  } finally {
    before.store.close();
  }
  setDeprecationClock(() => Date.parse('2027-01-01T00:00:00Z'));
  const sales = fixture(kinds.manual, {objective: 'WEB_CONVERSIONS'});
  try {
    const r = await sales.prepare(payload());
    assert.equal(r.error?.code, 'PROVIDER_DEPRECATED', JSON.stringify(r.error ?? r.data).slice(0, 400));
    assert.equal(sales.writes.length, 0);
  } finally {
    sales.store.close();
  }
  for (const [kind, objective] of [
    [kinds.manual, 'TRAFFIC'],
    [kinds.smart, 'WEB_CONVERSIONS'],
  ]) {
    const f = fixture(kind, {objective});
    try {
      const r = await f.prepare(payload());
      assert.equal(r.success, true, JSON.stringify(r.error ?? r.data).slice(0, 400));
    } finally {
      f.store.close();
    }
  }
});

test('a lost copy is looked up as the campaign it made: by the caller’s name, or COPIED_ and the source’s', () => {
  const state = [{data: {list: [{campaign_id: source, campaign_name: 'EN launch'}]}}];
  const plan = (path, body) => ({gateway, method: 'POST', path, accountId: account, body});
  assert.deepEqual(
    tiktokCopyCreatedAs(plan(kinds.smart.create, {campaign_id: source, campaign_name: 'AR launch'}), state),
    {
      path: '/v1.3/smart_plus/campaign/create/',
      body: {campaign_name: 'AR launch'},
    },
  );
  assert.deepEqual(tiktokCopyCreatedAs(plan(kinds.manual.create, {campaign_id: source}), state), {
    path: '/v1.3/campaign/create/',
    body: {campaign_name: 'COPIED_EN launch'},
  });
  assert.equal(tiktokCopyCreatedAs(plan(kinds.manual.create, {campaign_id: source}), []), undefined);
  assert.equal(tiktokCopyCreatedAs(plan('/v1.3/campaign/create/', {campaign_name: 'x'}), state), undefined);
});

// Last look S2-1: a plan's preflight reads no tree, so unread ad groups are a finding only where a cap they feed is set.
test('unread ad groups are unmeasured only under a policy with a cap the tree feeds', () => {
  const plan = {gateway, method: 'POST', path: kinds.manual.create, accountId: account, body: payload()};
  assert.equal(tiktokCopyPolicyAmounts(plan, [], {}).unsupported, undefined);
  assert.equal(
    tiktokCopyPolicyAmounts(plan, [], {enforcement: 'block', allow_activation: true}).unsupported,
    undefined,
  );
  for (const cap of ['max_budget_native', 'max_total_budget_native', 'max_daily_increase_native', 'max_bid_native'])
    assert.deepEqual(
      tiktokCopyPolicyAmounts(plan, [], {[cap]: 100}).unsupported,
      [{field: 'adgroup_list', reason: 'unmapped'}],
      cap,
    );
});

// Last look S2-5 and S3-4: what a finished task must show, against the ad groups asked for or the source's.
test('a task that copied fewer ad groups than asked for, or than the source has, is a problem', () => {
  const done = n => ({
    task_result: {
      campaign_id: copied,
      adgroup_result_list: Array.from({length: n}, (_, i) => ({adgroup_id: '19000000000001' + i})),
    },
  });
  assert.match(
    tiktokCopyTaskProblems(done(1), {deep_copy_mode: 'CUSTOM', adgroup_list: [{}, {}]}).join(' '),
    /copied 1 of the 2 ad groups asked for/,
  );
  assert.match(
    tiktokCopyTaskProblems(done(1), {}, {adgroups: [{}, {}], ads: []}).join(' '),
    /copied 1 of the 2 ad groups of the source/,
  );
  assert.deepEqual(tiktokCopyTaskProblems(done(2), {}, {adgroups: [{}, {}], ads: []}), []);
});

test('both copy routes, and only they, are in the request_id fill’s route set', () => {
  assert.deepEqual([...tiktokCopyRequestIdRoutes], [kinds.manual.create, kinds.smart.create]);
});
