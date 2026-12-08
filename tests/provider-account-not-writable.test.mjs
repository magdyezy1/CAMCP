// always-run: r25-live63-fixes item 2 (the gate-63 live checks, 2026-12-08). A write to an ad account the provider will not let anyone change
// was answered as a missing permission: Meta's code 200 with subcode 2490592 ("Ad account not writable") or 4841021 ("Ad account can't be
// edited") is PROVIDER_PERMISSION_MISSING at the consent layer, so the remedy told the person to reauthorize a login that was fine, when the
// account administrator or billing owner has to resolve the account's status (billing, account quality) in the platform. Those two subcodes
// are now PROVIDER_ACCOUNT_NOT_WRITABLE at the layer `account_state`, and the other providers answer the same way where their own documents
// name the state (Google Ads' CUSTOMER_NOT_ENABLED and ACTION_NOT_PERMITTED_FOR_SUSPENDED_ACCOUNT, Microsoft's operation errors 1008 and 2192).
// Every body below is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeTransport} from '../dist/src/transport.js';
import {classifyProviderError} from '../dist/src/provider-error-taxonomy.js';
import {MirrorError, errorRemedy, errorResult} from '../dist/src/errors.js';
import {reportErrorCategory, reportSourceError} from '../dist/src/report-errors.js';

const notWritable = 'PROVIDER_ACCOUNT_NOT_WRITABLE';
const classify = (gateway, status, body, readOnly = false) =>
  classifyProviderError({gateway, status, headers: new Headers(), body, readOnly});
const meta = error => ({error: {message: 'Synthetic Meta refusal', type: 'OAuthException', ...error}});
const connection = gateway => ({
  id: 'c',
  tenantId: 't',
  gateway,
  accounts: ['123'],
  label: 'synthetic',
  enabled: true,
  scopes: [],
});
const writePlan = (gateway, path, body) => ({
  gateway,
  action: 'create',
  method: 'POST',
  path,
  query: {},
  headers: {},
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: false,
  accountId: '123',
  evidence: 'TEST',
  warnings: [],
});
/** The refusal the transport raises for a write (`sent`, a body its vendor contract accepts) the provider answered with `body` at `status`. */
async function refused(gateway, path, status, body, sent = {name: 'draft'}) {
  let calls = 0;
  const transport = new NativeTransport(
    async () => {
      calls++;
      return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
    },
    async () => {},
  );
  const error = await transport
    .request(writePlan(gateway, path, sent), connection(gateway), {accessToken: 'TEST_CREDENTIAL_NOT_REAL'})
    .then(
      () => assert.fail('expected a refusal'),
      e => e,
    );
  assert.ok(error instanceof MirrorError, String(error));
  assert.equal(calls, 1, 'A refused write is sent once');
  return error;
}

test('Meta code 200 with subcode 2490592 or 4841021 is an account that cannot be written, at HTTP 400 and 403, never a missing permission', () => {
  for (const status of [400, 403])
    for (const subcode of [2490592, 4841021]) {
      const where = status + ' ' + subcode,
        c = classify('meta_native_action', status, meta({code: 200, error_subcode: subcode}));
      assert.equal(c.code, notWritable, where);
      assert.equal(c.layer, 'account_state', where);
      assert.equal(c.retryable, false, where);
      assert.equal(c.providerCode, 200, where);
      assert.equal(c.providerSubcode, subcode, where);
      // Observed at the live check and absent from Meta's error reference (read 2026-12-08), so it is never reported as a table entry.
      assert.equal(c.documented, false, where);
    }
});

test('a Meta permission refusal that is not one of those two subcodes keeps PROVIDER_PERMISSION_MISSING at the consent layer', () => {
  for (const [body, label] of [
    [{code: 200}, 'code 200 without a subcode'],
    [{code: 200, error_subcode: 1487194}, 'another code 200 subcode'],
    [{code: 200, error_subcode: 2490591}, 'one below 2490592'],
    [{code: 200, error_subcode: 4841022}, 'one above 4841021'],
    [{code: 200, error_subcode: '2490592'}, 'the subcode as text'],
    [{code: 10, error_subcode: 2490592}, 'code 10 with the subcode'],
    [{code: 299, error_subcode: 4841021}, 'code 299 with the subcode'],
  ]) {
    const c = classify('meta_native_action', 403, meta(body));
    assert.equal(c.code, 'PROVIDER_PERMISSION_MISSING', label);
    assert.equal(c.layer, 'consent', label);
    assert.equal(c.documented, true, label);
  }
  // A subcode is read under code 200 only: another code with it keeps its own classification.
  for (const code of [100, 190, 17])
    assert.notEqual(classify('meta_native_action', 400, meta({code, error_subcode: 2490592})).code, notWritable, code);
});

test('the refusal names who must act: the account administrator or billing owner, in the platform; reauthorizing the login does not help', async () => {
  for (const status of [400, 403])
    for (const subcode of [2490592, 4841021]) {
      const error = await refused(
        'meta_native_action',
        '/v26.0/act_123/campaigns',
        status,
        meta({code: 200, error_subcode: subcode}),
      );
      assert.equal(error.code, notWritable);
      assert.equal(error.status, status);
      assert.equal(error.retryable, false);
      assert.equal(error.details.layer, 'account_state');
      assert.equal(error.details.provider_code, 200);
      assert.equal(error.details.provider_subcode, subcode);
      const out = errorResult(error, 'synthetic-reference-0001', 1);
      assert.equal(out.error.category, 'provider');
      assert.equal(out.error.remedy.owner, 'provider_or_account_admin');
      assert.equal(out.error.remedy.mutation_retry_safe, false);
      for (const text of [out.error.remedy.action, out.error.next_action]) {
        assert.match(text, /account administrator or billing owner/);
        assert.match(text, /billing or account quality/);
        assert.match(text, /reauthorizing the login does not help/);
        assert.doesNotMatch(
          text,
          /Reconnect|Reauthorize the login in Connections|permission this login has not granted/,
        );
      }
    }
});

test('the remedy says nothing was changed only for a write the provider is proven not to have applied', async () => {
  const error = await refused(
    'meta_native_action',
    '/v26.0/act_123/campaigns',
    400,
    meta({code: 200, error_subcode: 2490592}),
  );
  // A refusal the review marks rejected (src/write-rejection.ts: Meta's 4xx answer with code 200) applied nothing; any other stays open.
  const rejected = errorRemedy(
      new MirrorError(error.code, 'm', {...error.details, submission: 'rejected'}, error.status),
    ),
    open = errorRemedy(error);
  assert.match(rejected.action, /^Nothing was created or changed, and nothing in the request is wrong\./);
  assert.match(open.action, /may have been applied, so inspect its receipt and do not send it again/);
  assert.doesNotMatch(open.action, /Nothing was created or changed/);
  for (const remedy of [rejected, open]) {
    assert.equal(remedy.category, 'provider');
    assert.match(remedy.action, /account administrator or billing owner/);
  }
});

const googleFailure = (errorCode, status = 403) => ({
  error: {
    code: status,
    status: 'PERMISSION_DENIED',
    message: 'Synthetic.',
    details: [{errors: [{errorCode, message: 'Synthetic.'}]}],
  },
});

test('Google Ads: a write refused because the customer is not enabled or the account is suspended is an account that cannot be written', async () => {
  // The AuthorizationError values of Google Ads' API reference (v22, read 2026-12-08): "The customer account can't be accessed because it is not
  // yet enabled or has been deactivated" and "... because the Google Ads account is suspended".
  for (const authorizationError of ['CUSTOMER_NOT_ENABLED', 'ACTION_NOT_PERMITTED_FOR_SUSPENDED_ACCOUNT']) {
    const c = classify('google_ads_native_action', 403, googleFailure({authorizationError}));
    assert.equal(c.code, notWritable, authorizationError);
    assert.equal(c.layer, 'account_state', authorizationError);
    assert.equal(c.retryable, false, authorizationError);
    assert.equal(c.documented, true, authorizationError);
    assert.equal(c.providerCode, authorizationError, authorizationError);
    const error = await refused(
      'google_ads_native_action',
      '/v25/customers/123/campaigns:mutate',
      403,
      googleFailure({authorizationError}),
      {operations: [{create: {name: 'draft'}}]},
    );
    assert.equal(error.code, notWritable, authorizationError);
    assert.equal(error.details.layer, 'account_state', authorizationError);
    assert.equal(error.details.provider_code, authorizationError, authorizationError);
    assert.equal(errorResult(error, 'synthetic-reference-0002', 1).error.remedy.owner, 'provider_or_account_admin');
  }
});

test('Google Ads: a read of such an account, and every other authorization error, keep their own classification', () => {
  for (const authorizationError of ['CUSTOMER_NOT_ENABLED', 'ACTION_NOT_PERMITTED_FOR_SUSPENDED_ACCOUNT']) {
    const read = classify('google_ads_native_action', 403, googleFailure({authorizationError}), true);
    assert.equal(read.code, 'PROVIDER_ACCESS_DENIED', authorizationError);
    assert.equal(read.layer, 'unknown', authorizationError);
  }
  // A Cloud project without production access, a missing role and a developer token are not the account's state.
  for (const authorizationError of [
    'ACTION_NOT_PERMITTED',
    'USER_PERMISSION_DENIED',
    'DEVELOPER_TOKEN_NOT_APPROVED',
    'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION',
  ])
    assert.equal(
      classify('google_ads_native_action', 403, googleFailure({authorizationError})).code,
      'PROVIDER_ACCESS_DENIED',
      authorizationError,
    );
  // Only the authorization family names an account state: the same words in another family are not read.
  assert.notEqual(
    classify('google_ads_native_action', 400, googleFailure({requestError: 'CUSTOMER_NOT_ENABLED'}, 400)).code,
    notWritable,
  );
  // A quota refusal keeps its throttle, and no other Google service reads the authorization family.
  assert.equal(
    classify('google_ads_native_action', 429, googleFailure({quotaError: 'RESOURCE_TEMPORARILY_EXHAUSTED'}, 429)).code,
    'PLATFORM_RATE_LIMIT',
  );
  assert.notEqual(
    classify('ga4_native_action', 403, googleFailure({authorizationError: 'CUSTOMER_NOT_ENABLED'})).code,
    notWritable,
  );
});

// Microsoft's operation error codes page (learn.microsoft.com/advertising/guides/operation-error-codes, read 2026-12-08): 1008
// CampaignServiceInvalidAccountStatus "The account status is not valid for the requested operation" and 2192 "The account may not be updated
// given its current lifecycle status".
const microsoftFault = (...codes) => ({
  TrackingId: 'synthetic',
  OperationErrors: codes.map(Code => ({Code, Message: 'Synthetic.'})),
});
const microsoft = (body, readOnly = false) => classify('microsoft_ads_native_action', 400, body, readOnly);

test('Microsoft Advertising: a write refused for the account status (operation errors 1008 and 2192) is an account that cannot be written', () => {
  for (const code of [1008, 2192]) {
    const c = microsoft(microsoftFault(code));
    assert.equal(c.code, notWritable, String(code));
    assert.equal(c.layer, 'account_state', String(code));
    assert.equal(c.retryable, false, String(code));
    assert.equal(c.documented, true, String(code));
  }
  // One account-status error among others still says the account cannot be changed; the codes of a batch are all read.
  assert.equal(microsoft(microsoftFault(1101, 1008)).code, notWritable);
  assert.equal(microsoft({BatchErrors: [{Code: 2192}]}).code, notWritable);
});

test('Microsoft Advertising: a read, a throttle and every other operation error keep their own classification', () => {
  for (const code of [1008, 2192])
    assert.notEqual(microsoft(microsoftFault(code), true).code, notWritable, String(code));
  // 117 (CallRateExceeded) is a throttle whatever else the fault holds.
  const throttled = microsoft(microsoftFault(117, 1008));
  assert.equal(throttled.code, 'PLATFORM_RATE_LIMIT');
  assert.equal(throttled.layer, 'rate_limit');
  // 1126 transitions an account's status and 105 is a credential failure: neither says the account cannot be written.
  for (const code of [105, 1126, 1101, 1007, 1009, 2191, 2193])
    assert.notEqual(microsoft(microsoftFault(code)).code, notWritable, String(code));
  assert.notEqual(
    microsoft({Message: 'The account status is not valid for the requested operation.'}).code,
    notWritable,
  );
});

test('the report diagnostic of this refusal is a provider failure with the account administrator’s next step, never a permission check', () => {
  const error = new MirrorError(
    notWritable,
    'Platform returned HTTP 403',
    {layer: 'account_state', provider_code: 200, provider_subcode: 2490592, http_status: 403},
    403,
  );
  assert.equal(reportErrorCategory(notWritable, {layer: 'account_state'}, 403), 'provider');
  assert.equal(reportErrorCategory('UPSTREAM_ERROR', {layer: 'account_state'}, 400), 'provider');
  const d = reportSourceError(error, {platform: 'meta', account_id: '123', connection_id: 'c'});
  assert.equal(d.category, 'provider');
  assert.equal(d.layer, 'account_state');
  assert.match(d.next_action, /account administrator or billing owner/);
  assert.match(d.next_action, /reconnecting the login does not help/);
  assert.doesNotMatch(d.next_action, /account permissions and provider app\/API access|Reauthorize the login/);
});
