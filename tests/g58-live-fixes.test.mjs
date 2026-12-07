// r25-g58-live-fixes (live findings of gate 58, 2026-12-07). Synthetic IDs only; fixtures follow the pinned Reddit v3 schemas
// (.mirror/VENDOR/reddit-v3.json: Ad Account and Business carry the fields used here), Google's google.rpc.BadRequest and
// Microsoft's operation errors, never the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {Introspection} from '../dist/src/introspection.js';
import {MirrorError, errorRemedy, errorResult} from '../dist/src/errors.js';
import {providerHooks} from '../dist/src/provider-hooks.js';
import {providerRefusal} from '../dist/src/provider-error-taxonomy.js';
import {redditReadPage} from '../dist/src/reddit-extensions.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'reddit_native_action',
  connection = '11111111-1111-4111-8111-11111111111d',
  business = '1e200a0b-4e98-32cc-dd47-3006e4c85bb3',
  otherBusiness = '2f300b1c-5fa9-43dd-ee58-4117f5d96cc3',
  at = '2026-11-06T00:00:00+00:00',
  none = {next_url: null, previous_url: null};
const record = (extra = {}) => ({
  id: 't2_allowed',
  name: 'Synthetic account',
  business_id: business,
  currency: 'USD',
  type: 'SELF_SERVE',
  ...extra,
});
const biz = (id, extra = {}) => ({
  id,
  name: 'Business ' + id,
  industry: 'ADVERTISING',
  country: 'CA',
  agency_affiliated: false,
  created_at: at,
  modified_at: at,
  creator_id: 't2_creatorperson',
  phone: '+10005550100',
  primary_contact_id: 't2_contactperson',
  ...extra,
});
const catalog = {id: 'cat-0001', business_id: business, name: 'Synthetic catalog', created_at: at, modified_at: at};
function fixture(t, account = record()) {
  const store = new Store(':memory:', Buffer.alloc(32, 95).toString('base64'));
  t.after(() => store.close());
  const key = store.createKey({tenantId: 'g58', userId: 'reader', role: 'reader'}),
    actor = store.authenticate(key);
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: connection,
      tenantId: actor.tenantId,
      gateway,
      accounts: ['t2_allowed'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Reddit reader',
      scopes: ['adsread'],
      userAgent: 'server:amcp-mirror-test:0.1.0 (local mock)',
    },
    {accessToken: 'synthetic'},
  );
  const requests = [],
    answers = {
      '/api/v3/ad_accounts/t2_allowed': {data: account},
      '/api/v3/ad_accounts/t2_allowed/profiles': {
        data: [{id: 't2_profile1', name: 'Profile', business_id: business}],
        pagination: none,
      },
      ['/api/v3/businesses/' + business + '/product_catalogs']: {data: [catalog], pagination: none},
      '/api/v3/product_catalogs/cat-0001': {data: catalog},
      '/api/v3/me/businesses': {
        data: [biz(business), biz(otherBusiness), biz('3a400c2d-6ab0-54ee-ff69-5228a6ea7dd4')],
        pagination: none,
      },
    };
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (raw, init) => {
      const url = new URL(String(raw));
      requests.push({url, method: init.method});
      const answer = answers[decodeURIComponent(url.pathname)];
      if (!answer) throw Error('Unexpected ' + url.pathname);
      return Response.json(answer);
    }),
    undefined,
    {allowWrites: false},
  );
  const read = (action, args = {}, operation = 'reddit_account_ops') =>
    service.call(gateway, {operation, arguments: {action, connection_id: connection, ...args}}, actor);
  return {requests, read, catalogRead: (action, args) => read(action, args, 'reddit_catalog_ops')};
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r));
  return r;
};
const account = {account_id: 't2_allowed'};
const paths = f => f.requests.map(r => r.url.pathname);

// ---- Item 1: business_id is found, not typed ----------------------------------------------------------------------------------

test('a business read with account_id only finds the business from the account record, says so, and the next call needs no manual read', async t => {
  const f = fixture(t),
    r = ok(await f.catalogRead('LIST_PRODUCT_CATALOGS', account));
  assert.deepEqual(paths(f), [
    '/api/v3/ad_accounts/t2_allowed',
    '/api/v3/businesses/' + business + '/product_catalogs',
  ]);
  assert.equal(r.data.found_automatically.business.id, business);
  assert.match(r.data.found_automatically.message, /^Reddit business .*, found automatically: /);
  // The read that found the business is also its ownership observation: the catalog the list showed opens with no profile read at all.
  ok(await f.catalogRead('GET_PRODUCT_CATALOG', {...account, params: {catalog_id: 'cat-0001'}}));
  assert.equal(paths(f).includes('/api/v3/ad_accounts/t2_allowed/profiles'), false);
});

test('a typed business_id that is the account’s own is kept and proven; another one is refused before anything but the account record is read', async t => {
  const f = fixture(t);
  ok(await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, params: {business_id: business}}));
  assert.deepEqual(paths(f), [
    '/api/v3/ad_accounts/t2_allowed',
    '/api/v3/businesses/' + business + '/product_catalogs',
  ]);
  assertRefused(
    await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, params: {business_id: otherBusiness}}),
    'ACCOUNT_SCOPE_MISMATCH',
  );
  assert.equal(f.requests.length, 3, 'the refusal read only the account record');
});

test('an account record that names no business: a call that left it out is refused and says what Reddit lacks; a typed one falls to the ownership rule', async t => {
  const f = fixture(t, record({business_id: undefined}));
  const missing = await f.catalogRead('LIST_PRODUCT_CATALOGS', account);
  assertRefused(missing, 'MISSING_PARAMETER');
  assert.equal(missing.error.details.parameter, 'business_id');
  assert.match(missing.error.message, /names no business/);
  assertRefused(
    await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, params: {business_id: business}}),
    'RESOURCE_SCOPE_REQUIRED',
  );
  assert.equal(
    f.requests.every(r => r.url.pathname === '/api/v3/ad_accounts/t2_allowed'),
    true,
  );
});

test('a dry run reads nothing, and the call is left to the compiler', async t => {
  const f = fixture(t);
  const dry = await f.catalogRead('LIST_PRODUCT_CATALOGS', {...account, dry_run: true});
  assertRefused(dry, 'MISSING_PARAMETER');
  assert.equal(f.requests.length, 0);
});

// ---- Item 2: list my businesses -----------------------------------------------------------------------------------------------

test('LIST_MY_BUSINESSES with only account_id returns the account’s business, counts the withheld ones and drops the people', async t => {
  const f = fixture(t),
    r = ok(await f.read('LIST_MY_BUSINESSES', account));
  assert.equal(f.requests.at(-1).url.pathname, '/api/v3/me/businesses');
  const rows = r.data.data.data;
  assert.deepEqual(
    rows.map(b => b.id),
    [business],
  );
  assert.equal(rows[0].name, 'Business ' + business);
  for (const gone of ['creator_id', 'phone', 'primary_contact_id']) assert.equal(rows[0][gone], undefined, gone);
  assert.equal(r.data.data.withheld.businesses, 2);
  assert.ok(JSON.stringify(r).includes('t2_creatorperson') === false);
});

test('List My Businesses shows nothing no account proves, and an unknown envelope is refused', () => {
  const plan = {gateway, method: 'GET', path: '/api/v3/me/businesses'},
    page = {data: [biz('b1'), biz('b2')], pagination: none};
  const shown = redditReadPage(plan, page, {accounts: ['t2_allowed'], owns: () => false});
  assert.deepEqual(shown.data.data, []);
  assert.equal(shown.data.withheld.businesses, 2);
  assert.match(shown.data.how_to_show, /Read GET_AD_ACCOUNT/);
  const one = redditReadPage(plan, page, {
    accounts: ['t2_allowed'],
    owns: (a, r) => a === 't2_allowed' && r === 'businesses/b2',
  });
  assert.deepEqual(
    one.data.data.map(b => b.id),
    ['b2'],
  );
  assert.equal(one.data.how_to_show, undefined);
  assert.throws(() => redditReadPage(plan, {data: {}}, {accounts: [], owns: () => false}), MirrorError);
});

// ---- Item 3: TikTok R&F inventory estimate help --------------------------------------------------------------------------------

test('DESCRIBE_ACTION of the R&F inventory estimate adds TikTok’s live answers and leaves the captured description as it was', () => {
  const answer = new Introspection(new Registry()).describe('tiktok_native_action', {
    target_action: 'tiktok_rf_inventory_estimate',
  });
  assert.equal(answer.amcp_notes.length, 3);
  assert.match(answer.amcp_notes.join(' '), /location_ids goes inside audience_info/);
  assert.match(answer.amcp_notes.join(' '), /RF_REACH, RF_VIDEO_VIEW, RF_ENGAGEMENT, RF_TRAFFIC or RF_APP_INSTALL/);
  assert.match(answer.amcp_notes.join(' '), /later than today[\s\S]*UTC/);
  // The capture is unchanged: its required list still shows location_ids at the top level.
  assert.ok(JSON.stringify(answer).includes('"location_ids"'));
  const other = new Introspection(new Registry()).describe('tiktok_native_action', {
    target_action: 'tiktok_campaign_get',
  });
  assert.equal(other.amcp_notes, undefined);
});

// ---- Item 4: the provider's sentence and fields for every provider --------------------------------------------------------------

const googleBadRequest = {
  error: {
    code: 400,
    message: 'Synthetic: dimension is not valid.',
    status: 'INVALID_ARGUMENT',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.BadRequest',
        fieldViolations: [{field: 'dimensions[0].name', description: 'Free text of the violation.'}],
      },
    ],
  },
};
test('Google’s INVALID_ARGUMENT answer carries provider_message and the BadRequest field, for every Google API profile', () => {
  for (const g of [
    'ga4_native_action',
    'google_search_console_native_action',
    'gtm_native_action',
    'dv360_native_action',
  ]) {
    const r = providerRefusal(g, googleBadRequest);
    assert.equal(r.text, 'Synthetic: dimension is not valid.', g);
    assert.deepEqual(r.errors, [{field_path: 'dimensions[0].name'}], g);
  }
});

test('Microsoft operation errors become code rows and the sentence is provider_message; shapes with no message give none', () => {
  const body = {OperationErrors: [{Code: 1102, Message: 'Synthetic: the name is invalid.', Details: 'x'}]};
  const r = providerRefusal('microsoft_ads_native_action', body);
  assert.deepEqual(r.errors, [{code: 1102}]);
  assert.equal(r.text, 'Synthetic: the name is invalid.');
  assert.equal(providerRefusal('ga4_native_action', {error: {code: 400, status: 'INVALID_ARGUMENT'}}).text, undefined);
});

test('the generic sentence of the shared shapes covers the other providers, and a provider’s own sentence still wins', () => {
  for (const [g, body] of [
    ['linkedin_native_action', {message: 'Synthetic LinkedIn sentence.', status: 400}],
    ['x_ads_native_action', {errors: [{code: 'INVALID_PARAMETER', message: 'Synthetic X sentence.'}]}],
    ['snapchat_native_action', {request_status: 'ERROR', debug_message: 'Synthetic Snapchat sentence.'}],
    ['reddit_native_action', {error: {message: 'Synthetic Reddit sentence.'}}],
    ['criteo_native_action', {errors: [{title: 'Synthetic Criteo sentence.'}]}],
  ])
    assert.match(providerRefusal(g, body).text, /^Synthetic \w+ sentence\.$/, g);
  assert.equal(providerRefusal('tiktok_native_action', {code: 40002, message: 'TikTok own.'}).text, 'TikTok own.');
});

test('a provider sentence is marked untrusted, and the request remedy points only to what the details hold', () => {
  const withSentence = new MirrorError('UPSTREAM_ERROR', 'Synthetic.', {
    layer: 'request',
    upstream: {},
    http_status: 400,
    provider_message: 'Synthetic cause.',
  });
  assert.ok(errorResult(withSentence, 'request', 0).meta.untrusted_paths.includes('error.details.provider_message'));
  assert.match(errorRemedy(withSentence).action, /details\.provider_message holds the provider.s own sentence/);
  const bare = new MirrorError('UPSTREAM_ERROR', 'Synthetic.', {layer: 'request', upstream: {}, http_status: 400});
  assert.doesNotMatch(errorRemedy(bare).action, /details\.provider_message/);
  assert.match(errorRemedy(bare).action, /the provider gave no sentence of its own/);
});

// ---- Item 5: GA4 help ---------------------------------------------------------------------------------------------------------

test('the Measurement Protocol role note is in operation help only, never in the tool definition tools/list carries', () => {
  const tool = JSON.stringify(new Registry().tools.get('ga4_native_action'));
  assert.doesNotMatch(tool, /higher GA4 property role/);
  const notes = providerHooks('ga4_native_action').listing.operationNotes;
  assert.match(notes('ga4_metadata_ops').join(' '), /higher GA4 property role than read access/);
  assert.equal(notes('ga4_report_ops'), undefined);
});
