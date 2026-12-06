import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {DelegatedNativeCompiler} from '../dist/src/delegated-native.js';

/**
 * r25-m4b-smartinsight, last look S2-A: a live native read answers with the warnings its own request checks added (an unlisted report name
 * TikTok judges itself), never with the fixed route notes every compiled plan carries ("Request routing compiled locally...", the delegated
 * "must be checked before execution" notes). A plain read of any provider has no `warnings` key.
 */
const actor = {tenantId: 'read-check-warnings', userId: 'reader', role: 'reader'},
  providers = {
    tiktok: {id: '41414141-4141-4441-8441-414141414141', gateway: 'tiktok_native_action', account: '123'},
    meta: {id: '42424242-4242-4442-8442-424242424242', gateway: 'meta_native_action', account: 'act_111111111111111'},
  };
function fixture(t) {
  const store = new Store(':memory:', Buffer.alloc(32, 98).toString('base64'));
  t.after(() => store.close());
  for (const p of Object.values(providers))
    store.putConnection(
      {...actor, role: 'admin'},
      {
        id: p.id,
        tenantId: actor.tenantId,
        gateway: p.gateway,
        accounts: [p.account],
        writeAccounts: [],
        enabled: true,
        label: 'Synthetic',
        scopes: [],
      },
      {accessToken: 'synthetic'},
    );
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async () =>
      Response.json({
        code: 0,
        message: 'OK',
        request_id: 'r',
        data: {list: [], page_info: {page: 1, page_size: 10, total_number: 0, total_page: 0}},
      }),
    ),
  );
  return (name, args) =>
    service.call(
      providers[name].gateway,
      {account_id: providers[name].account, connection_id: providers[name].id, dry_run: false, ...args},
      actor,
    );
}
const window = {start_date: '2026-11-01', end_date: '2026-11-30'};

test('a plain read of two providers has no warnings key', async t => {
  const call = fixture(t);
  for (const [name, action] of [
    ['tiktok', 'tiktok_campaign_get'],
    ['meta', 'meta_ad_account_id_campaigns_get'],
  ]) {
    const r = await call(name, {action});
    assert.equal(r.success, true, name + ' ' + JSON.stringify(r).slice(0, 400));
    assert.equal('warnings' in r.data, false, name + ': ' + JSON.stringify(r.data.warnings));
  }
});

test('a creative report read carries exactly the warnings its checks added, also compact and paged', async t => {
  const call = fixture(t),
    query = {dimensions: ['campaign_id', 'smart_plus_creative_id'], ...window},
    sentence = /^smart_plus_creative_id is not a dimension the overview report page lists/;
  for (const extra of [{}, {compact: true}, {aggregate_pages: true}]) {
    const r = await call('tiktok', {action: 'tiktok_smart_plus_material_report_overview_run', query, ...extra});
    assert.equal(r.success, true, JSON.stringify(extra) + ' ' + JSON.stringify(r).slice(0, 400));
    assert.equal(r.data.warnings.length, 1, JSON.stringify(r.data.warnings));
    assert.match(r.data.warnings[0], sentence);
  }
  // Only listed names: the same report read has no warnings key at all.
  const listed = await call('tiktok', {
    action: 'tiktok_smart_plus_material_report_overview_run',
    query: {dimensions: ['campaign_id', 'main_material_id'], ...window},
  });
  assert.equal(listed.success, true, JSON.stringify(listed).slice(0, 400));
  assert.equal('warnings' in listed.data, false);
});

test('a Tag Manager read is not told its bindings must be checked before execution', async t => {
  const store = new Store(':memory:', Buffer.alloc(32, 99).toString('base64'));
  t.after(() => store.close());
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: '43434343-4343-4443-8443-434343434343',
      tenantId: actor.tenantId,
      gateway: 'gtm_native_action',
      accounts: ['111'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async () =>
      Response.json({accountId: '111', containerId: '5', name: 'Synthetic', path: 'accounts/111/containers/5'}),
    ),
  );
  // Proof that the read reaches the delegated compiler: its plan carries the note a live read must not repeat.
  const plan = new DelegatedNativeCompiler().compile('gtm_native_action', {
    operation: 'gtm_ops',
    arguments: {action: 'LOOKUP_CONTAINER', tagId: 'GTM-ABC1234', account_id: '111'},
  });
  assert.ok(plan.readOnly && plan.warnings.some(w => /must be checked before execution/.test(w)));
  const call = (extra = {}) =>
      service.call(
        'gtm_native_action',
        {
          operation: 'gtm_ops',
          arguments: {action: 'LOOKUP_CONTAINER', params: {tagId: 'GTM-ABC1234'}, account_id: '111', ...extra},
        },
        actor,
      ),
    r = await call();
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 400));
  assert.equal('warnings' in r.data, false);
  assert.doesNotMatch(JSON.stringify(r), /must be checked before execution/);
  assert.doesNotMatch(JSON.stringify(r), /Request routing compiled locally/);
});
