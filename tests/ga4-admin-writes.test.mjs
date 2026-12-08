// R2.5 M7 GA4 Admin writes (r25-m7-ga4-writes-1): the 13 reviewed writes of the Admin API v1beta, through amcp_write only.
// Fixtures follow the pinned Discovery document (.mirror/VENDOR/ga4-admin-v1beta.json); IDs are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {ga4AdminWriteActions, ga4AdminWriteMethods, ga4AdminWriteScopes} from '../dist/src/ga4-admin-writes.js';
import {providerGrant} from '../dist/src/provider-grants.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'ga4_native_action',
  property = '111222333',
  p = 'properties/' + property,
  edit = 'https://www.googleapis.com/auth/analytics.edit',
  readonly = 'https://www.googleapis.com/auth/analytics.readonly',
  origin = 'https://analyticsadmin.googleapis.com';

const seed = () => ({
  customDimensions: [{name: p + '/customDimensions/3', parameterName: 'tier', displayName: 'Tier', scope: 'EVENT'}],
  customMetrics: [
    {
      name: p + '/customMetrics/4',
      parameterName: 'score',
      displayName: 'Score',
      scope: 'EVENT',
      measurementUnit: 'STANDARD',
    },
  ],
  keyEvents: [
    {
      name: p + '/keyEvents/1',
      eventName: 'purchase',
      countingMethod: 'ONCE_PER_EVENT',
      defaultValue: {numericValue: 5, currencyCode: 'SAR'},
      custom: true,
      deletable: true,
    },
  ],
  conversionEvents: [{name: p + '/conversionEvents/2', eventName: 'lead', custom: true, deletable: true}],
  dataRetentionSettings: {name: p + '/dataRetentionSettings', eventDataRetention: 'TWO_MONTHS'},
});

function fixture(t, {scopes = [readonly, edit], mode = {}} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 78).toString('base64'));
  t.after(() => store.close());
  const key = store.createKey({tenantId: 'ga4-admin-writes', userId: 'owner', role: 'admin'}),
    actor = store.authenticate(key);
  store.putConnection(
    actor,
    {
      id: '22222222-2222-4222-8222-22222222222b',
      tenantId: actor.tenantId,
      gateway,
      accounts: [property],
      writeAccounts: [property],
      enabled: true,
      label: 'Synthetic GA4 writer',
      scopes,
    },
    {accessToken: 'synthetic'},
  );
  saveSpendPolicy(store, actor, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_deletion: true},
  });
  const state = seed(),
    calls = [];
  const transport = new NativeTransport(async (raw, init) => {
    const url = new URL(String(raw)),
      method = init.method,
      body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({url, method, body});
    const path = url.pathname.replace('/v1beta/' + p + '/', '');
    const [collection, id] = path.split('/');
    if (method === 'GET') {
      if (collection === 'dataRetentionSettings') return Response.json(state.dataRetentionSettings);
      if (mode.paginate && url.searchParams.has('pageToken'))
        return Response.json({nextPageToken: url.searchParams.get('pageToken')});
      return Response.json({[collection]: state[collection], ...(mode.paginate ? {nextPageToken: 'again'} : {})});
    }
    if (collection === 'dataRetentionSettings') {
      if (mode.partial) return Response.json({});
      state.dataRetentionSettings = {...state.dataRetentionSettings, ...body};
      return Response.json(state.dataRetentionSettings);
    }
    if (method === 'POST' && !id) {
      if (mode.partial) return Response.json({});
      const row = {...body, name: p + '/' + collection + '/' + (900 + state[collection].length)};
      state[collection].push(row);
      return Response.json(row);
    }
    const index = state[collection].findIndex(r => r.name === p + '/' + collection + '/' + id.replace(':archive', ''));
    if (method === 'PATCH') {
      if (mode.partial) return Response.json({});
      state[collection][index] = {...state[collection][index], ...body};
      const answer = structuredClone(state[collection][index]);
      if (mode.revert) state[collection][index].countingMethod = 'ONCE_PER_EVENT';
      return Response.json(answer);
    }
    if (!mode.partial) state[collection].splice(index, 1);
    return Response.json(mode.partial ? {name: 'x'} : {});
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const prepare = (action, args = {}) =>
    service.call(
      'amcp_write',
      {action: 'prepare', gateway, arguments: {operation: 'ga4_metadata_ops', arguments: {action, property, ...args}}},
      actor,
    );
  const execute = (review, extra = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: review.review_id,
        idempotency_key: review.idempotency_key,
        confirmed: true,
        ...extra,
      },
      actor,
    );
  const verify = review => service.call('amcp_campaign', {action: 'verify', review_id: review.review_id}, actor);
  const writes = () => calls.filter(c => c.method !== 'GET');
  return {store, actor, state, calls, writes, prepare, execute, verify, service};
}

const flags = {spend_change_confirmed: true, destructive_confirmed: true};
// action, arguments, method, path, body, whether it moves spend, whether it destroys.
const cases = [
  [
    'admin_create_custom_dimension',
    {request: {parameterName: 'plan', displayName: 'Plan', scope: 'EVENT'}},
    'POST',
    '/customDimensions',
    {parameterName: 'plan', displayName: 'Plan', scope: 'EVENT'},
  ],
  [
    'admin_update_custom_dimension',
    {name: p + '/customDimensions/3', updateMask: 'displayName', request: {displayName: 'Tier name'}},
    'PATCH',
    '/customDimensions/3?updateMask=displayName',
    {displayName: 'Tier name'},
  ],
  [
    'admin_archive_custom_dimension',
    {name: p + '/customDimensions/3'},
    'POST',
    '/customDimensions/3:archive',
    undefined,
    false,
    true,
  ],
  [
    'admin_create_custom_metric',
    {request: {parameterName: 'depth', displayName: 'Depth', scope: 'EVENT', measurementUnit: 'STANDARD'}},
    'POST',
    '/customMetrics',
    {parameterName: 'depth', displayName: 'Depth', scope: 'EVENT', measurementUnit: 'STANDARD'},
  ],
  [
    'admin_update_custom_metric',
    {name: p + '/customMetrics/4', updateMask: 'description', request: {description: 'Quality score'}},
    'PATCH',
    '/customMetrics/4?updateMask=description',
    {description: 'Quality score'},
  ],
  [
    'admin_archive_custom_metric',
    {name: p + '/customMetrics/4'},
    'POST',
    '/customMetrics/4:archive',
    undefined,
    false,
    true,
  ],
  [
    'admin_create_key_event',
    {request: {eventName: 'sign_up', countingMethod: 'ONCE_PER_EVENT'}},
    'POST',
    '/keyEvents',
    {eventName: 'sign_up', countingMethod: 'ONCE_PER_EVENT'},
    true,
  ],
  [
    'admin_update_key_event',
    {name: p + '/keyEvents/1', updateMask: 'countingMethod', request: {countingMethod: 'ONCE_PER_SESSION'}},
    'PATCH',
    '/keyEvents/1?updateMask=countingMethod',
    {countingMethod: 'ONCE_PER_SESSION'},
    true,
  ],
  ['admin_delete_key_event', {name: p + '/keyEvents/1'}, 'DELETE', '/keyEvents/1', undefined, true, true],
  [
    'admin_create_conversion_event',
    {request: {eventName: 'sign_up'}},
    'POST',
    '/conversionEvents',
    {eventName: 'sign_up'},
    true,
  ],
  [
    'admin_update_conversion_event',
    {
      name: p + '/conversionEvents/2',
      updateMask: 'defaultConversionValue',
      request: {defaultConversionValue: {value: 2, currencyCode: 'SAR'}},
    },
    'PATCH',
    '/conversionEvents/2?updateMask=defaultConversionValue',
    {defaultConversionValue: {value: 2, currencyCode: 'SAR'}},
    true,
  ],
  [
    'admin_delete_conversion_event',
    {name: p + '/conversionEvents/2'},
    'DELETE',
    '/conversionEvents/2',
    undefined,
    true,
    true,
  ],
  [
    'admin_update_data_retention_settings',
    {updateMask: 'eventDataRetention', request: {eventDataRetention: 'FOURTEEN_MONTHS'}},
    'PATCH',
    '/dataRetentionSettings?updateMask=eventDataRetention',
    {eventDataRetention: 'FOURTEEN_MONTHS'},
  ],
];

test('the thirteen writes are the reviewed set and name the two Analytics write scopes', () => {
  assert.equal(ga4AdminWriteActions.length, 13);
  assert.deepEqual(
    ga4AdminWriteActions,
    cases.map(c => c[0]),
  );
  assert.equal(ga4AdminWriteMethods.length, 13);
  assert.deepEqual(ga4AdminWriteScopes, [edit, 'https://www.googleapis.com/auth/analytics']);
});

for (const [action, args, method, path, body, spends, destroys] of cases)
  test(
    action + ': prepare reads the whole list, execute sends exactly the reviewed request and reads it back',
    async t => {
      const f = fixture(t),
        review = await f.prepare(action, args);
      assert.equal(review.success, true, JSON.stringify(review));
      assert.equal(f.writes().length, 0, 'prepare sends no write');
      assert.ok(f.calls.length >= 1 && f.calls.every(c => c.method === 'GET'), 'prepare only reads');
      const done = await f.execute(review.data, flags);
      assert.equal(done.success, true, JSON.stringify(done));
      const [sent] = f.writes();
      assert.equal(sent.method, method);
      assert.equal(sent.url.origin, origin);
      assert.equal(sent.url.pathname + sent.url.search, '/v1beta/' + p + path);
      assert.deepEqual(sent.body ?? {}, body ?? {});
      assert.equal(f.writes().length, 1);
      assert.equal(!!review.data.execute_requirements?.spend_change_confirmed, !!spends, 'spend flag ' + action);
      // The read-back reads the list again and compares the fields sent.
      const back = await f.verify(review.data);
      assert.equal(back.data.status, 'verified', action);
      assert.equal(back.success, true, JSON.stringify(back));
      assert.equal(f.calls.at(-1).method, 'GET');
    },
  );

test('an action on another property than the selected one is refused before anything is sent', async t => {
  const f = fixture(t);
  const r = await f.prepare('admin_update_key_event', {
    name: 'properties/999/keyEvents/1',
    updateMask: 'countingMethod',
    request: {countingMethod: 'ONCE_PER_SESSION'},
  });
  assertRefused(r, ['ACCOUNT_SCOPE_MISMATCH']);
  assert.equal(f.writes().length, 0);
});

test('a child the property list does not return is refused (STATE_NOT_FOUND) for every update, archive and delete', async t => {
  for (const [action, args] of cases.filter(
    c => c[3] !== undefined && /update|archive|delete/.test(c[0]) && c[1].name,
  )) {
    const f = fixture(t),
      name = args.name.replace(/\/\d+$/, '/777');
    const r = await f.prepare(action, {...args, name});
    assertRefused(r, ['STATE_NOT_FOUND']);
    assert.equal(f.writes().length, 0, action);
  }
});

test('a duplicate create is refused before sending and names the existing row', async t => {
  const f = fixture(t);
  for (const [action, request, existing] of [
    [
      'admin_create_custom_dimension',
      {parameterName: 'tier', displayName: 'Other', scope: 'EVENT'},
      p + '/customDimensions/3',
    ],
    [
      'admin_create_custom_metric',
      {parameterName: 'score', displayName: 'Other', scope: 'EVENT', measurementUnit: 'STANDARD'},
      p + '/customMetrics/4',
    ],
    ['admin_create_key_event', {eventName: 'purchase', countingMethod: 'ONCE_PER_EVENT'}, p + '/keyEvents/1'],
    ['admin_create_conversion_event', {eventName: 'lead'}, p + '/conversionEvents/2'],
  ]) {
    const r = await f.prepare(action, {request});
    assertRefused(r, ['CONFIGURATION_EXISTS']);
    assert.match(JSON.stringify(r), new RegExp(existing.replaceAll('/', '\\/')));
  }
  assert.equal(f.writes().length, 0);
});

test('a patch may name only documented mutable fields; the immutable one is refused with its name', async t => {
  const f = fixture(t);
  for (const [action, name, updateMask, request] of [
    ['admin_update_custom_dimension', p + '/customDimensions/3', 'parameterName', {parameterName: 'x'}],
    ['admin_update_custom_dimension', p + '/customDimensions/3', 'scope', {scope: 'USER'}],
    ['admin_update_custom_metric', p + '/customMetrics/4', 'parameterName', {parameterName: 'x'}],
    ['admin_update_key_event', p + '/keyEvents/1', 'eventName', {eventName: 'x'}],
    ['admin_update_conversion_event', p + '/conversionEvents/2', 'eventName', {eventName: 'x'}],
    ['admin_update_key_event', p + '/keyEvents/1', '*', {countingMethod: 'ONCE_PER_SESSION'}],
    ['admin_update_key_event', p + '/keyEvents/1', '', {countingMethod: 'ONCE_PER_SESSION'}],
    ['admin_update_key_event', p + '/keyEvents/1', 'countingMethod,bogus', {countingMethod: 'ONCE_PER_SESSION'}],
  ]) {
    const r = await f.prepare(action, {name, updateMask, request});
    assertRefused(r, ['INVALID_UPDATE_MASK']);
  }
  // A body field the mask does not name is refused too (Google would ignore it).
  assertRefused(
    await f.prepare('admin_update_key_event', {
      name: p + '/keyEvents/1',
      updateMask: 'countingMethod',
      request: {countingMethod: 'ONCE_PER_SESSION', eventName: 'x'},
    }),
    ['INVALID_VENDOR_BODY'],
  );
  assert.equal(f.writes().length, 0);
});

test('key event and conversion event writes need spend_change_confirmed', async t => {
  for (const [action, args] of cases.filter(c => /key_event|conversion_event/.test(c[0]))) {
    const f = fixture(t),
      review = await f.prepare(action, args);
    assert.equal(review.success, true, action);
    const refused = await f.execute(review.data, {destructive_confirmed: true});
    assertRefused(refused, ['SPEND_CONFIRMATION_REQUIRED']);
    assert.equal(f.writes().length, 0, action);
  }
});

test('under the destructive-confirmation tier an archive and a delete need destructive_confirmed', async t => {
  for (const [action, args] of cases.filter(c => c[6])) {
    const f = fixture(t);
    saveSpendPolicy(f.store, f.actor, {
      scope: 'workspace',
      confirmed: true,
      policy: {ask_mode: 'spending', allow_deletion: true, require_destructive_confirmation: true},
    });
    const review = await f.prepare(action, args);
    assert.equal(review.success, true, action);
    assert.match(JSON.stringify(review.data), /cannot be undone|cannot be reversed|not be undone/i);
    assertRefused(await f.execute(review.data, {spend_change_confirmed: true}), ['DESTRUCTIVE_CONFIRMATION_REQUIRED']);
    assert.equal(f.writes().length, 0, action);
  }
});

test('read-back: a provider receipt that names nothing is not a pass', async t => {
  const f = fixture(t, {mode: {partial: true}}),
    review = await f.prepare('admin_update_key_event', cases[7][1]);
  assert.equal(review.success, true);
  const done = await f.execute(review.data, flags);
  assert.notEqual(done.data?.verification?.status ?? 'unverified', 'verified', JSON.stringify(done));
  const back = await f.verify(review.data);
  assert.notEqual(back.data?.status, 'verified', JSON.stringify(back));
});

test('read-back: a row that differs from what was sent is reported, not passed', async t => {
  // The write lands, then the row is changed back before the read-back: the fields sent no longer match.
  const f = fixture(t, {mode: {revert: true}}),
    review = await f.prepare('admin_update_key_event', cases[7][1]);
  assert.ok(review.success);
  assert.equal((await f.execute(review.data, flags)).success, true);
  const back = await f.verify(review.data);
  assert.notEqual(back.data?.status, 'verified', JSON.stringify(back));
  assert.deepEqual(back.data.checks[0].changed_fields, ['/counting_method']);
});

test('a login with analytics.readonly alone is refused at prepare with a reconnect remedy', async t => {
  const f = fixture(t, {scopes: [readonly]});
  for (const [action, args] of cases) {
    const r = await f.prepare(action, args);
    assertRefused(r, ['PROVIDER_WRITE_SCOPE_REQUIRED']);
    assert.match(JSON.stringify(r), /reconnect/i);
  }
  assert.equal(f.writes().length, 0);
});

test('a list that never ends is refused as incomplete state, not read as a partial list', async t => {
  const f = fixture(t, {mode: {paginate: true}}),
    r = await f.prepare('admin_create_key_event', cases[6][1]);
  assertRefused(r, ['INCOMPLETE_STATE']);
  assert.equal(f.writes().length, 0);
});

test('the preview gateway still cannot send an Admin write directly', async t => {
  const f = fixture(t),
    r = await f.service.call(
      gateway,
      {
        operation: 'ga4_metadata_ops',
        arguments: {
          action: 'admin_delete_key_event',
          property,
          name: p + '/keyEvents/1',
          dry_run: false,
          confirmed: true,
        },
      },
      f.actor,
    );
  assertRefused(r, ['INVALID_ARGUMENT', 'WRITE_REVIEW_REQUIRED']);
  assert.equal(f.writes().length, 0);
});

// The scope request is its own commit (the owner has not yet approved analytics.edit); drop this test with it.
test('the GA4 grant requests analytics.edit for writes', () => {
  assert.ok(providerGrant(gateway).requestedWrite.includes(edit));
});
