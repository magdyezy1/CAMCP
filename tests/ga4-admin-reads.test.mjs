// R2.5 M7 wave 1: the property-scoped Google Analytics Admin API v1beta reads, as actions of ga4_metadata_ops.
// Fixtures follow Google's Admin API reference (resource names, list envelopes, nextPageToken); IDs are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {actionContracts} from '../dist/src/action-contracts.js';
import {vendorContractInventory} from '../dist/tools/vendor-contract-inventory.js';
import {ga4AdminReadActions} from '../dist/src/ga4-admin-reads.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'ga4_native_action',
  connection = '22222222-2222-4222-8222-22222222222a',
  property = '111222333',
  stream = '444555',
  secretValue = 'synthetic-mp-secret-value-0001',
  creator = 'creator@example.test';
const p = 'properties/' + property,
  account = 'accounts/777888';

const bodies = {
  [p]: {name: p, displayName: 'Synthetic property', timeZone: 'Asia/Riyadh', currencyCode: 'SAR'},
  [p + '/dataRetentionSettings']: {name: p + '/dataRetentionSettings', eventDataRetention: 'TWO_MONTHS'},
  [p + '/keyEvents']: {keyEvents: [{name: p + '/keyEvents/1', eventName: 'purchase'}], nextPageToken: 'k2'},
  [p + '/keyEvents/1']: {name: p + '/keyEvents/1', eventName: 'purchase'},
  [p + '/conversionEvents']: {conversionEvents: [{name: p + '/conversionEvents/2', eventName: 'lead'}]},
  [p + '/conversionEvents/2']: {name: p + '/conversionEvents/2', eventName: 'lead'},
  [p + '/customDimensions']: {customDimensions: [{name: p + '/customDimensions/3', parameterName: 'tier'}]},
  [p + '/customDimensions/3']: {name: p + '/customDimensions/3', parameterName: 'tier'},
  [p + '/customMetrics']: {customMetrics: [{name: p + '/customMetrics/4', parameterName: 'score'}]},
  [p + '/customMetrics/4']: {name: p + '/customMetrics/4', parameterName: 'score'},
  [p + '/dataStreams']: {dataStreams: [{name: p + '/dataStreams/' + stream, type: 'WEB_DATA_STREAM'}]},
  [p + '/dataStreams/' + stream]: {name: p + '/dataStreams/' + stream, type: 'WEB_DATA_STREAM'},
  [p + '/dataStreams/' + stream + '/measurementProtocolSecrets']: {
    measurementProtocolSecrets: [
      {name: p + '/dataStreams/' + stream + '/measurementProtocolSecrets/5', displayName: 'server', secretValue},
    ],
    nextPageToken: 's2',
  },
  [p + '/dataStreams/' + stream + '/measurementProtocolSecrets/5']: {
    name: p + '/dataStreams/' + stream + '/measurementProtocolSecrets/5',
    displayName: 'server',
    secretValue,
  },
  [p + '/firebaseLinks']: {firebaseLinks: [{name: p + '/firebaseLinks/6', project: 'projects/7'}]},
  [p + '/googleAdsLinks']: {
    googleAdsLinks: [{name: p + '/googleAdsLinks/8', customerId: '1234567890', creatorEmailAddress: creator}],
  },
};
// action, its arguments beyond the property, and the path Google is asked for.
const cases = [
  ['admin_get_property', {}, p],
  ['admin_get_data_retention_settings', {}, p + '/dataRetentionSettings'],
  ['admin_list_key_events', {}, p + '/keyEvents'],
  ['admin_get_key_event', {name: p + '/keyEvents/1'}, p + '/keyEvents/1'],
  ['admin_list_conversion_events', {}, p + '/conversionEvents'],
  ['admin_get_conversion_event', {name: p + '/conversionEvents/2'}, p + '/conversionEvents/2'],
  ['admin_list_custom_dimensions', {}, p + '/customDimensions'],
  ['admin_get_custom_dimension', {name: p + '/customDimensions/3'}, p + '/customDimensions/3'],
  ['admin_list_custom_metrics', {}, p + '/customMetrics'],
  ['admin_get_custom_metric', {name: p + '/customMetrics/4'}, p + '/customMetrics/4'],
  ['admin_list_data_streams', {}, p + '/dataStreams'],
  ['admin_get_data_stream', {name: p + '/dataStreams/' + stream}, p + '/dataStreams/' + stream],
  [
    'admin_list_measurement_protocol_secrets',
    {parent: p + '/dataStreams/' + stream},
    p + '/dataStreams/' + stream + '/measurementProtocolSecrets',
  ],
  [
    'admin_get_measurement_protocol_secret',
    {name: p + '/dataStreams/' + stream + '/measurementProtocolSecrets/5'},
    p + '/dataStreams/' + stream + '/measurementProtocolSecrets/5',
  ],
  ['admin_list_firebase_links', {}, p + '/firebaseLinks'],
  ['admin_list_google_ads_links', {}, p + '/googleAdsLinks'],
  ['admin_get_account', {name: account}, account],
  ['admin_get_data_sharing_settings', {name: account + '/dataSharingSettings'}, account + '/dataSharingSettings'],
  ['admin_list_properties', {request: {filter: 'parent:' + account}}, 'properties'],
];
const people = ['person@example.test', 'second@example.test', '203.0.113.9'];
const history = {
  changeHistoryEvents: [
    {
      id: '1',
      actorType: 'USER',
      userActorEmail: people[0],
      changes: [
        {
          resource: p + '/googleAdsLinks/8',
          action: 'CREATED',
          resourceAfterChange: {googleAdsLink: {creatorEmailAddress: people[1], customerId: '1234567890'}},
        },
      ],
    },
  ],
};
const report = {
  dimensionHeaders: [{dimensionName: 'userEmail'}, {dimensionName: 'accessMechanism'}, {dimensionName: 'userIP'}],
  metricHeaders: [{metricName: 'accessCount'}],
  rows: [
    {
      dimensionValues: [{value: people[0]}, {value: 'Google Analytics UI'}, {value: people[2]}],
      metricValues: [{value: '3'}],
    },
  ],
  rowCount: 1,
};
bodies[account] = {name: account, displayName: 'Synthetic account', regionCode: 'SA'};
bodies[account + '/dataSharingSettings'] = {
  name: account + '/dataSharingSettings',
  sharingWithGoogleSupportEnabled: false,
};
bodies.properties = {properties: [{name: p, parent: account, displayName: 'Synthetic property'}]};
bodies[account + ':searchChangeHistoryEvents'] = history;
bodies[account + ':runAccessReport'] = report;
bodies[p + ':runAccessReport'] = report;

function fixture(t, override = {}, listing = true) {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64'));
  t.after(() => store.close());
  const key = store.createKey({tenantId: 'ga4-admin-reads', userId: 'reader', role: 'reader'}),
    actor = store.authenticate(key);
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: connection,
      tenantId: actor.tenantId,
      gateway,
      accounts: [property],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic GA4 reader',
      scopes: ['https://www.googleapis.com/auth/analytics.readonly'],
    },
    {accessToken: 'synthetic'},
  );
  // What ga4_sync_properties stores from accountSummaries.list: the property and the account that holds it.
  if (listing)
    store.putDocument(actor.tenantId, 'website_assets', connection, {
      groups: [
        {
          kind: 'properties',
          assets: [{id: property, kind: 'properties', name: 'Synthetic property', parentId: account, source: 'vendor'}],
          complete: true,
          checkedAt: Date.now(),
        },
      ],
      selected: ['properties:' + property],
      lastSync: Date.now(),
    });
  const requests = [];
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (raw, init) => {
      const url = new URL(String(raw));
      requests.push({url, method: init.method, body: init.body ?? null});
      const body = {...bodies, ...override}[url.pathname.replace(/^\/v1beta\//, '')];
      if (!body) throw Error('Unexpected ' + url.pathname);
      return Response.json(body);
    }),
    undefined,
    {allowWrites: false},
  );
  const read = (action, args = {}) =>
    service.call(
      gateway,
      {operation: 'ga4_metadata_ops', arguments: {action, property, connection_id: connection, ...args}},
      actor,
    );
  return {store, requests, read};
}

test('every admin read has the shape the Admin API documents and is a native read in the ledger', async t => {
  const f = fixture(t),
    rows = actionContracts(new Registry()).filter(r => r.gateway === gateway && ga4AdminReadActions.includes(r.action));
  assert.equal(ga4AdminReadActions.length, 22);
  assert.equal(rows.length, 22);
  for (const row of rows) assert.equal(row.status, 'native_read', JSON.stringify(row));
  for (const [action, args, path] of cases) {
    const before = f.requests.length,
      r = await f.read(action, args);
    assert.equal(r.success, true, action + ' ' + JSON.stringify(r));
    assert.equal(f.requests.length, before + 1, action);
    const sent = f.requests.at(-1);
    assert.equal(sent.method, 'GET', action);
    assert.equal(sent.url.origin, 'https://analyticsadmin.googleapis.com', action);
    assert.equal(sent.url.pathname, '/v1beta/' + path, action);
    assert.equal(sent.body, null, action);
    // Everything Google answered is provider text: the envelope says so.
    assert.deepEqual(r.meta.untrusted_paths, ['data'], action);
    assert.ok(r.meta.untrusted_provider_content, action);
  }
});

test('the ledger maps 47 of the 55 Admin methods: the 22 reads, accountSummaries.list and the 13 reviewed writes (by path shape)', () => {
  const registry = new Registry(),
    actions = actionContracts(registry),
    summary = vendorContractInventory(actions).summary.find(s => s.source_file.endsWith('ga4-admin-v1beta.json'));
  assert.equal(summary.methods, 55);
  // The inventory matches by method and path shape, so the generic {+name} PATCH and DELETE routes of the 13 writes also cover the
  // methods that share their shape (e.g. dataStreams.patch, accounts.delete): 23 + 24 = 47 of 55, 8 unmapped.
  assert.equal(summary.mapped, 47);
  assert.equal(summary.no_mapped_action, 8);
});

test('a list asks for one page and hands back the next page token', async t => {
  const f = fixture(t),
    r = await f.read('admin_list_key_events', {request: {pageSize: 25, pageToken: 'k1'}});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(f.requests[0].url.searchParams.get('pageSize'), '25');
  assert.equal(f.requests[0].url.searchParams.get('pageToken'), 'k1');
  assert.equal(r.data.data.nextPageToken, 'k2');
  assert.equal(r.data.data.keyEvents[0].eventName, 'purchase');
  const over = await f.read('admin_list_key_events', {request: {pageSize: 'many'}});
  assertRefused(over, 'INVALID_PARAMETER');
  assert.equal(f.requests.length, 1);
});

test('a property the login does not hold, or another property named by the resource, is refused before any request', async t => {
  const f = fixture(t);
  assertRefused(await f.read('admin_list_data_streams', {property: '999000111'}), 'CONNECTION_REQUIRED');
  assertRefused(
    await f.read('admin_get_data_stream', {name: 'properties/999000111/dataStreams/1'}),
    'ACCOUNT_SCOPE_MISMATCH',
  );
  assertRefused(await f.read('admin_get_key_event', {name: p + '/dataStreams/1'}), 'INVALID_RESOURCE_NAME');
  assertRefused(
    await f.read('admin_list_measurement_protocol_secrets', {parent: 'properties/999000111/dataStreams/1'}),
    'ACCOUNT_SCOPE_MISMATCH',
  );
  assert.equal(f.requests.length, 0);
});

test('a Measurement Protocol secret value never reaches the caller, the audit or the log', async t => {
  const f = fixture(t),
    logged = [],
    {log, error, warn, info} = console,
    write = process.stdout.write.bind(process.stdout),
    writeError = process.stderr.write.bind(process.stderr);
  for (const name of ['log', 'error', 'warn', 'info']) console[name] = (...a) => logged.push(a.join(' '));
  process.stdout.write = chunk => (logged.push(String(chunk)), true);
  process.stderr.write = chunk => (logged.push(String(chunk)), true);
  let list, one;
  try {
    list = await f.read('admin_list_measurement_protocol_secrets', cases[12][1]);
    one = await f.read('admin_get_measurement_protocol_secret', cases[13][1]);
  } finally {
    Object.assign(console, {log, error, warn, info});
    process.stdout.write = write;
    process.stderr.write = writeError;
  }
  assert.equal(list.success, true, JSON.stringify(list));
  assert.equal(one.success, true, JSON.stringify(one));
  assert.deepEqual(list.data.data.measurementProtocolSecrets, [
    {name: p + '/dataStreams/' + stream + '/measurementProtocolSecrets/5', displayName: 'server', secretPresent: true},
  ]);
  assert.equal(list.data.data.nextPageToken, 's2');
  assert.equal(one.data.data.secretPresent, true);
  assert.equal(one.data.data.displayName, 'server');
  const audit = JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all());
  for (const [where, text] of [
    ['list', JSON.stringify(list)],
    ['get', JSON.stringify(one)],
    ['audit', audit],
    ['log', logged.join('\n')],
  ])
    assert.equal(text.includes(secretValue), false, 'the secret value reached the ' + where);
  assert.ok(audit.includes('request_completed'), 'the read was audited');
});

test('a list of Google Ads links drops the creator e-mail address and keeps the link', async t => {
  const f = fixture(t),
    r = await f.read('admin_list_google_ads_links'),
    text = JSON.stringify(r);
  assert.equal(r.success, true, text);
  assert.equal(text.includes(creator), false);
  assert.deepEqual(r.data.data.googleAdsLinks, [{name: p + '/googleAdsLinks/8', customerId: '1234567890'}]);
  assert.deepEqual(r.data.data.personal_data, {creator_email: 'removed'});
  assert.equal(JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all()).includes(creator), false);
});

test('an account read needs an account the login lists; properties.list needs its parent filter', async t => {
  const f = fixture(t);
  for (const [action, args] of [
    ['admin_get_account', {name: 'accounts/999000'}],
    ['admin_get_data_sharing_settings', {name: 'accounts/999000/dataSharingSettings'}],
    ['admin_list_properties', {request: {filter: 'parent:accounts/999000'}}],
    ['admin_search_change_history_events', {account: 'accounts/999000', request: {}}],
    [
      'admin_run_access_report_account',
      {entity: 'accounts/999000', request: {dimensions: [{dimensionName: 'accessMechanism'}]}},
    ],
  ])
    assertRefused(await f.read(action, args), 'ACCOUNT_SCOPE_MISMATCH');
  // No filter, or a filter that is not one account's parent, is no account the login lists.
  for (const filter of [undefined, 'ancestor:' + account, 'parent:accounts/1 OR parent:' + account])
    assertRefused(await f.read('admin_list_properties', {request: filter ? {filter} : {}}), [
      'ACCOUNT_SCOPE_MISMATCH',
      'MISSING_PARAMETER',
    ]);
  assert.equal(f.requests.length, 0);
  // A login with no stored listing holds no account.
  const bare = fixture(t, {}, false);
  assertRefused(await bare.read('admin_get_account', {name: account}), 'ACCOUNT_SCOPE_MISMATCH');
  assert.equal(bare.requests.length, 0);
});

test('change history and access reports reach the caller, the audit and the log without e-mail or IP addresses', async t => {
  const f = fixture(t),
    logged = [],
    {log, error, warn, info} = console,
    write = process.stdout.write.bind(process.stdout),
    writeError = process.stderr.write.bind(process.stderr);
  for (const name of ['log', 'error', 'warn', 'info']) console[name] = (...a) => logged.push(a.join(' '));
  process.stdout.write = chunk => (logged.push(String(chunk)), true);
  process.stderr.write = chunk => (logged.push(String(chunk)), true);
  let changes, byAccount, byProperty;
  const dimensions = [{dimensionName: 'accessMechanism'}];
  try {
    changes = await f.read('admin_search_change_history_events', {account, request: {pageSize: 10}});
    byAccount = await f.read('admin_run_access_report_account', {entity: account, request: {dimensions}});
    byProperty = await f.read('admin_run_access_report_property', {request: {dimensions}});
  } finally {
    Object.assign(console, {log, error, warn, info});
    process.stdout.write = write;
    process.stderr.write = writeError;
  }
  for (const r of [changes, byAccount, byProperty]) assert.equal(r.success, true, JSON.stringify(r));
  assert.deepEqual(
    f.requests.map(r => [r.method, r.url.pathname]),
    [
      ['POST', '/v1beta/' + account + ':searchChangeHistoryEvents'],
      ['POST', '/v1beta/' + account + ':runAccessReport'],
      ['POST', '/v1beta/' + p + ':runAccessReport'],
    ],
  );
  const event = changes.data.data.changeHistoryEvents[0];
  assert.equal(event.actorType, 'USER');
  assert.equal(event.userActorEmail, undefined);
  assert.equal(event.changes[0].resourceAfterChange.googleAdsLink.customerId, '1234567890');
  for (const r of [byAccount, byProperty]) {
    // The columns that named people are gone from the headers and every row; the others stay.
    assert.deepEqual(r.data.data.dimensionHeaders, [{dimensionName: 'accessMechanism'}]);
    assert.deepEqual(r.data.data.rows[0].dimensionValues, [{value: 'Google Analytics UI'}]);
    assert.deepEqual(r.data.data.rows[0].metricValues, [{value: '3'}]);
  }
  const audit = JSON.stringify(f.store.db.prepare('SELECT * FROM audit').all());
  for (const [where, text] of [
    ['change history', JSON.stringify(changes)],
    ['account report', JSON.stringify(byAccount)],
    ['property report', JSON.stringify(byProperty)],
    ['audit', audit],
    ['log', logged.join('\n')],
  ])
    for (const person of people) assert.equal(text.includes(person), false, person + ' reached the ' + where);
});

test('an access report that asks for or filters on an e-mail or IP dimension is refused before any request', async t => {
  const f = fixture(t);
  for (const request of [
    {dimensions: [{dimensionName: 'userEmail'}]},
    {dimensions: [{dimensionName: 'userIP'}]},
    {dimensions: [{dimensionName: 'accessMechanism'}], dimensionFilter: {accessFilter: {fieldName: 'userEmail'}}},
  ]) {
    assertRefused(await f.read('admin_run_access_report_property', {request}), 'PERSONAL_DATA_READ_FORBIDDEN');
    assertRefused(
      await f.read('admin_run_access_report_account', {entity: account, request}),
      'PERSONAL_DATA_READ_FORBIDDEN',
    );
  }
  assert.equal(f.requests.length, 0);
});

test('a column whose values are e-mail or IP addresses is dropped whatever its header says', async t => {
  const odd = {
    dimensionHeaders: [{dimensionName: 'someNewDimension'}, {dimensionName: 'accessMechanism'}],
    rows: [{dimensionValues: [{value: people[1]}, {value: 'API'}], metricValues: [{value: '1'}]}],
    rowCount: 1,
  };
  const f = fixture(t, {[p + ':runAccessReport']: odd}),
    r = await f.read('admin_run_access_report_property', {request: {dimensions: [{dimensionName: 'accessMechanism'}]}});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.deepEqual(r.data.data.dimensionHeaders, [{dimensionName: 'accessMechanism'}]);
  assert.deepEqual(r.data.data.rows[0].dimensionValues, [{value: 'API'}]);
  assert.equal(JSON.stringify(r).includes(people[1]), false);
  // The refusal is by Google's documented names, exactly: a request is not refused for another spelling.
  assertRefused(
    await f.read('admin_run_access_report_property', {request: {dimensions: [{dimensionName: 'userEmail'}]}}),
    'PERSONAL_DATA_READ_FORBIDDEN',
  );
  const other = await f.read('admin_run_access_report_property', {
    request: {dimensions: [{dimensionName: 'useremail'}]},
  });
  assert.equal(other.success, true, JSON.stringify(other));
});

test('an empty Measurement Protocol secret list is an empty list, not a secret', async t => {
  // Google answers an empty list with an empty object.
  const f = fixture(t, {[p + '/dataStreams/' + stream + '/measurementProtocolSecrets']: {}});
  const r = await f.read('admin_list_measurement_protocol_secrets', cases[12][1]);
  assert.equal(r.success, true, JSON.stringify(r));
  assert.deepEqual(r.data.data.measurementProtocolSecrets, []);
});
