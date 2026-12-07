// always-run: pins the remedy of every refusal whose cause is not a caller's argument (r25-remedy-class, audit of 2026-12-07)
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError, errorRemedy} from '../dist/src/errors.js';

const generic = /^Correct the argument the message names/;
const shape = r => [r.category, r.owner, r.mutation_retry_safe];

// Each row: a refusal the audit found to be caused by AMCP's own handling or record, the provider's answer or read, or the account's
// own state, the code and details its site raises, and the remedy it must get. None may tell the caller to correct an argument.
const sites = [
  ['UNKNOWN_JOB_KIND', {}, ['internal', 'amcp', false], /own job or upload handling/],
  ['INVALID_LEASE', {}, ['internal', 'amcp', false], /own job or upload handling/],
  ['INVALID_UPLOAD', {}, ['internal', 'amcp', false], /own job or upload handling/],
  ['INVALID_UPLOAD_URL', {}, ['provider', 'provider', false], /LinkedIn’s answer carried an upload address/],
  ['INVALID_JOB_STATE', {}, ['state', 'operator', false], /record of the plan, run or job/],
  [
    'INVALID_ARGUMENT',
    {remedy_class: 'amcp_state', next_call: {tool: 'amcp_campaign', arguments: {action: 'get', id: 'p2'}}},
    ['state', 'operator', false],
    /record of the plan, run or job/,
  ],
  ['UNSUPPORTED_TIMEZONE_OFFSET', {}, ['state', 'provider_or_account_admin', false], /ad account’s own settings/],
  ['INVALID_TIMEZONE', {remedy_class: 'account_state'}, ['state', 'provider_or_account_admin', false], /ad account’s/],
  [
    'INVALID_ASSET_PARENT',
    {remedy_class: 'account_state', operation: 0},
    ['state', 'provider_or_account_admin', false],
    /ad account’s/,
  ],
  [
    'INVALID_REDDIT_MUTATION',
    {field: 'profile_id', remedy_class: 'provider_read'},
    ['provider', 'provider', false],
    /provider’s own read did not confirm/,
  ],
  [
    'INVALID_X_ENTITY_BATCH',
    {field: 'primary_web_event_tag', remedy_class: 'provider_read'},
    ['provider', 'provider', false],
    /provider’s own read did not confirm/,
  ],
  // A login the provider rejected (src/connection-health.ts refreshGate sends no request): reauthorize it, never "inspect the native error".
  [
    'REAUTHORIZATION_REQUIRED',
    {connection_id: 'c1', since: null},
    ['grant', 'workspace_or_account_admin', false],
    /^Nothing was sent to the provider\..*reauthorizes it from the Connections page/,
  ],
  [
    'REAUTHORIZATION_REQUIRED',
    {layer: 'credential', upstream: {}},
    ['grant', 'workspace_or_account_admin', false],
    /^The provider rejected this login\..*inspect its receipt/,
  ],
  ['REAUTH_REQUIRED', {}, ['auth', 'user', false], /^Nothing was recorded\./],
];

test('a refusal not caused by an argument gets a remedy that does not blame one', () => {
  for (const [code, details, expected, action] of sites) {
    const r = errorRemedy(new MirrorError(code, 'Synthetic.', details));
    assert.deepEqual(shape(r), expected, code);
    assert.match(r.action, action, code);
    assert.doesNotMatch(r.action, generic, code);
    assert.doesNotMatch(r.action, /Correct (the|what)/, code + ' must not ask the caller to correct anything');
    assert.doesNotMatch(r.action, /Inspect the native error/, code);
  }
});

test('a genuine caller mistake still gets "Correct the argument"', () => {
  // The same codes, raised for a caller's own mistake (no marker): the generic remedy stays.
  for (const [code, details] of [
    ['INVALID_ARGUMENT', {field: 'limit'}],
    ['INVALID_TIMEZONE', {field: 'timezone'}],
    ['INVALID_ASSET_PARENT', {operation: 0}],
    ['INVALID_REDDIT_MUTATION', {field: 'profile_id'}],
    ['INVALID_X_ENTITY_BATCH', {field: 'operation_type'}],
    ['MISSING_PARAMETER', {}],
    ['UNSUPPORTED_PARAMETER', {}],
  ]) {
    const r = errorRemedy(new MirrorError(code, 'Synthetic.', details));
    assert.match(r.action, generic, code);
    assert.deepEqual(shape(r), ['request', 'operator', false], code);
  }
});

test('an unknown marker value keeps the generic remedy', () => {
  const r = errorRemedy(new MirrorError('INVALID_ARGUMENT', 'Synthetic.', {remedy_class: 'something_else'}));
  assert.match(r.action, generic);
});
