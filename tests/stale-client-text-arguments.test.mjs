// r25-result-projection item 8 (production c2c842a1, 2026-11-30): a client that cached tools/list from before a release sends the
// read-projection and paging arguments it does not know as text, and AMCP refused them with INVALID_ARGUMENT. Text that parses
// to exactly the declared type is now accepted, with a meta.argument_warnings entry; everything else is refused as before, and
// arguments that change what is written are never read from text. Synthetic providers; nothing leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';

const actor = {tenantId: 'stale', userId: 'operator', role: 'operator'};
const rows = Array.from({length: 4}, (_, i) => ({
  campaign: {id: String(1000 + i), name: 'Campaign ' + i, status: 'PAUSED'},
}));
const pixels = Array.from({length: 3}, (_, i) => ({
  pixel_id: 'px' + i,
  pixel_name: 'P' + i,
  pixel_code: 'C' + i,
  events: [],
}));
function setup() {
  const store = new Store(':memory:', Buffer.alloc(32, 7).toString('base64'));
  const admin = {...actor, role: 'admin'};
  store.putConnection(
    admin,
    {
      id: 'g',
      tenantId: actor.tenantId,
      gateway: 'google_ads_native_action',
      accounts: ['123'],
      writeAccounts: [],
      enabled: true,
      label: 'S',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  store.putConnection(
    admin,
    {
      id: 't',
      tenantId: actor.tenantId,
      gateway: 'tiktok_native_action',
      accounts: ['100'],
      scopes: [],
      enabled: true,
      label: 'S',
    },
    {accessToken: 'synthetic'},
  );
  let sent = 0;
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(
      async url => {
        sent++;
        return String(url).includes('tiktok') || String(url).includes('business-api')
          ? Response.json({code: 0, message: 'OK', data: {pixels, page_info: {page: 1, total_number: 3}}})
          : Response.json({results: rows});
      },
      undefined,
      undefined,
      undefined,
      10000,
    ),
    undefined,
    {allowWrites: false, requireBeforeState: true, maxBudgetChange: 0},
  );
  const gaql = 'SELECT campaign.id, campaign.status FROM campaign';
  return {
    store,
    sent: () => sent,
    google: extra =>
      service.call(
        'google_ads_native_action',
        {action: 'SEARCH', account_id: '123', payload: {query: gaql}, ...extra},
        actor,
      ),
    tiktok: extra =>
      service.call('tiktok_native_action', {action: 'tiktok_pixel_list_get', account_id: '100', ...extra}, actor),
  };
}

test('Google search: stringified result_fields and max_items reach the transport, project, and warn', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await x.google({result_fields: '["campaign.id","campaign.status"]', max_items: '2'});
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  assert.equal(x.sent(), 1);
  assert.deepEqual(
    r.data.data.results,
    [0, 1].map(i => ({campaign: {id: String(1000 + i), status: 'PAUSED'}})),
  );
  const warned = r.meta.argument_warnings.map(w => w.field).sort();
  assert.deepEqual(warned, ['max_items', 'result_fields']);
  assert.match(r.meta.argument_warnings[0].message, /stale/);
});

test('TikTok read: stringified result_fields and max_items are read and warned, and the pixels survive', async t => {
  const x = setup();
  t.after(() => x.store.close());
  const r = await x.tiktok({result_fields: '["pixel_id","pixel_name"]', max_items: '2'});
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  assert.deepEqual(
    r.data.data.data.pixels,
    [0, 1].map(i => ({pixel_id: 'px' + i, pixel_name: 'P' + i})),
  );
  assert.deepEqual(r.meta.argument_warnings.map(w => w.field).sort(), ['max_items', 'result_fields']);
});

for (const [name, extra] of [
  ['"[1,2]" (items that are not text)', {result_fields: '[1,2]'}],
  ['"{}" (not a list)', {result_fields: '{}'}],
  ['"abc" (not JSON)', {result_fields: 'abc'}],
  ['"0" (out of range)', {max_items: '0'}],
  ['"1.5" (not an integer)', {max_items: '1.5'}],
  ['"yes" (not a boolean)', {compact: 'yes'}],
]) {
  test('still refused: ' + name, async t => {
    const x = setup();
    t.after(() => x.store.close());
    const r = await x.google(extra);
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'INVALID_ARGUMENT');
    assert.equal(x.sent(), 0);
  });
}

test('arguments that change what is written are never read from text', async t => {
  const x = setup();
  t.after(() => x.store.close());
  for (const extra of [
    {confirmed: 'true'},
    {dry_run: 'false'},
    {confirmed: 'true', result_fields: '["campaign.id"]'},
  ]) {
    const r = await x.google(extra);
    assert.equal(r.success, false, JSON.stringify(extra));
    assert.equal(r.error.code, 'INVALID_ARGUMENT');
  }
  assert.equal(x.sent(), 0);
});
