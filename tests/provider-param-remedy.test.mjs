// always-run: a provider's documented invalid-parameter answer is layer `request` with a remedy that names the caller's argument, never the
// provider's access (r25-provider-param-remedy; live finding 2026-12-07: TikTok 40002 "Invalid start_time or end_time").
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError, errorRemedy} from '../dist/src/errors.js';
import {classifyProviderError} from '../dist/src/provider-error-taxonomy.js';

const classify = (gateway, status, body, {inBody = false, readOnly = true} = {}) =>
  classifyProviderError({gateway, status, headers: new Headers(), body, readOnly, inBody});
const remedyOf = (c, code, extra = {}) =>
  errorRemedy(
    new MirrorError(code ?? c.code, 'Synthetic.', {
      layer: c.layer,
      provider_code: c.providerCode,
      upstream: {},
      http_status: 400,
      ...extra,
    }),
  );
const paramRemedy = /^The provider says a parameter of this request is invalid/;
const inspect = /^Inspect the native error and request ID/;

const google = (status, failures) => ({
  error: {code: 400, status, message: 'Synthetic.', ...(failures ? {details: [{errors: failures}]} : {})},
});
const googleGateways = [
  'dv360_native_action',
  'ga4_native_action',
  'gtm_native_action',
  'google_search_console_native_action',
  'google_business_native_action',
  'google_ads_native_action',
];

test('TikTok 40002 "Invalid start_time or end_time" is a request refusal for a read, with the argument remedy', () => {
  const c = classify(
    'tiktok_native_action',
    200,
    {code: 40002, message: 'Invalid start_time or end_time'},
    {inBody: true},
  );
  assert.equal(c.layer, 'request');
  assert.equal(c.code, 'PLATFORM_ERROR');
  assert.equal(c.documented, true);
  assert.equal(c.retryable, false);
  const remedy = remedyOf(c, undefined, {http_status: 200});
  assert.match(remedy.action, paramRemedy);
  assert.equal(remedy.category, 'request');
  assert.equal(remedy.owner, 'operator');
  assert.equal(remedy.mutation_retry_safe, false);
  assert.doesNotMatch(remedy.action, /access|scope|tier/i);
});

test('a TikTok write refusal is layer request; a rejected one keeps TikTok’s own parameter remedy, an open one inspects the receipt', () => {
  const c = classify(
    'tiktok_native_action',
    200,
    {code: 40002, message: 'Invalid budget'},
    {inBody: true, readOnly: false},
  );
  assert.equal(c.layer, 'request');
  assert.match(
    remedyOf(c, undefined, {submission: 'rejected', http_status: 200}).action,
    /^TikTok refused a parameter/,
  );
  const open = remedyOf(c, undefined, {http_status: 200});
  assert.match(open.action, paramRemedy);
  assert.match(open.action, /may have been applied, so inspect its receipt/);
  assert.doesNotMatch(open.action, /nothing was created or changed/);
});

test('every narrower TikTok 40002 rule still wins over the request layer', () => {
  const layer = message => classify('tiktok_native_action', 200, {code: 40002, message}, {inBody: true}).layer;
  assert.equal(
    layer('Your account doesn’t have access to this Search campaign type. Request access.'),
    'app_eligibility',
  );
  assert.equal(
    layer('Smart+ Spark is an allowlist-only feature. Please contact your TikTok representative.'),
    'app_eligibility',
  );
  assert.equal(layer('OVER_QPS_LIMIT.'), 'rate_limit');
  assert.equal(
    layer(
      'Your account has an outstanding payment or no valid payment method. Check your billing settings to continue.',
    ),
    'billing',
  );
  // Documented codes of the other layers are untouched.
  assert.equal(
    classify('tiktok_native_action', 200, {code: 40001, message: 'x'}, {inBody: true}).layer,
    'role_or_asset_access',
  );
  assert.equal(classify('tiktok_native_action', 200, {code: 40101, message: 'x'}, {inBody: true}).layer, 'credential');
  // A code the table does not map to a parameter stays unknown.
  assert.equal(classify('tiktok_native_action', 200, {code: 40900, message: 'x'}, {inBody: true}).layer, 'unknown');
});

test('provider text quoted after a colon cannot select a sentence rule', () => {
  const quoted =
    'Invalid name: "Your account doesn’t have access to this Search campaign type" and "X is an allowlist-only feature."';
  const c = classify('tiktok_native_action', 200, {code: 40002, message: quoted}, {inBody: true});
  assert.equal(c.layer, 'request');
  const billing = classify(
    'tiktok_native_action',
    200,
    {code: 40002, message: 'Invalid name: "OVER_QPS_LIMIT."'},
    {inBody: true},
  );
  assert.equal(billing.layer, 'request');
});

test('Meta code 100 is a request refusal; subcode 33 (a permission on the asset) and every other code keep their layer', () => {
  const body = (code, subcode) => ({
    error: {code, ...(subcode ? {error_subcode: subcode} : {}), message: 'Synthetic.'},
  });
  for (const readOnly of [true, false]) {
    const c = classify('meta_native_action', 400, body(100, 1487694), {readOnly});
    assert.equal(c.layer, 'request');
    assert.equal(c.code, 'UPSTREAM_ERROR');
    assert.equal(c.providerSubcode, 1487694);
    assert.match(remedyOf(c, undefined, {submission: 'rejected'}).action, paramRemedy);
  }
  assert.equal(classify('meta_native_action', 400, body(100)).layer, 'request');
  assert.equal(classify('meta_native_action', 400, body(100, 33)).layer, 'unknown');
  assert.equal(classify('meta_native_action', 400, body(190)).layer, 'credential');
  assert.equal(classify('meta_native_action', 400, body(200)).layer, 'consent');
  assert.equal(classify('meta_native_action', 400, body(17)).layer, 'rate_limit');
  assert.equal(classify('meta_native_action', 400, body(1)).layer, 'unknown');
});

test('Google family: HTTP 400 with status INVALID_ARGUMENT is a request refusal on every Google gateway', () => {
  for (const gateway of googleGateways) {
    const c = classify(gateway, 400, google('INVALID_ARGUMENT'));
    assert.equal(c.layer, 'request', gateway);
    assert.equal(c.documented, true, gateway);
    assert.match(remedyOf(c).action, paramRemedy, gateway);
    // FAILED_PRECONDITION shares the HTTP 400 but is a state refusal; a bare 400 and an INVALID_ARGUMENT inside a 200 are not read.
    assert.equal(classify(gateway, 400, google('FAILED_PRECONDITION')).layer, 'unknown', gateway);
    assert.equal(classify(gateway, 400, {error: {code: 400, message: 'Synthetic.'}}).layer, 'unknown', gateway);
    assert.equal(classify(gateway, 400, google('INVALID_ARGUMENT'), {inBody: true}).layer, 'unknown', gateway);
    assert.equal(classify(gateway, 403, google('PERMISSION_DENIED')).layer, 'unknown', gateway);
  }
});

test('Google Ads: only the request, field, range and format families are caller arguments', () => {
  const rows = family => [{errorCode: family, message: 'Synthetic.'}];
  for (const family of [
    {requestError: 'REQUIRED_FIELD_MISSING'},
    {fieldError: 'REQUIRED'},
    {rangeError: 'TOO_LOW'},
    {stringLengthError: 'TOO_LONG'},
    {dateRangeError: 'INVALID'},
  ])
    assert.equal(classify('google_ads_native_action', 400, google('INVALID_ARGUMENT', rows(family))).layer, 'request');
  // The same HTTP status and INVALID_ARGUMENT carry state, access and quota families, which are not read as arguments.
  for (const family of [
    {mutateError: 'RESOURCE_ALREADY_EXISTS'},
    {authorizationError: 'USER_PERMISSION_DENIED'},
    {campaignError: 'DUPLICATE_CAMPAIGN_NAME'},
  ])
    assert.equal(classify('google_ads_native_action', 400, google('INVALID_ARGUMENT', rows(family))).layer, 'unknown');
  assert.equal(
    classify(
      'google_ads_native_action',
      400,
      google('INVALID_ARGUMENT', [...rows({fieldError: 'REQUIRED'}), ...rows({mutateError: 'RESOURCE_NOT_FOUND'})]),
    ).layer,
    'unknown',
  );
  // Narrower Google Ads rules win: billing and the throttle.
  assert.equal(
    classify(
      'google_ads_native_action',
      400,
      google('INVALID_ARGUMENT', rows({identityVerificationError: 'NO_EFFECTIVE_BILLING'})),
    ).layer,
    'billing',
  );
  assert.equal(
    classify(
      'google_ads_native_action',
      429,
      google('RESOURCE_EXHAUSTED', rows({quotaError: 'RESOURCE_TEMPORARILY_EXHAUSTED'})),
    ).layer,
    'rate_limit',
  );
});

test('Microsoft Advertising: documented invalid-value operation codes are a request refusal; any other code in the body is not', () => {
  const fault = (...codes) => ({OperationErrors: codes.map(Code => ({Code, Message: 'Synthetic.'}))});
  const c = classify('microsoft_ads_native_action', 400, fault(201));
  assert.equal(c.layer, 'request');
  assert.match(remedyOf(c).action, paramRemedy);
  assert.equal(classify('microsoft_ads_native_action', 400, fault(700, 1538)).layer, 'request');
  assert.equal(classify('microsoft_ads_native_action', 400, fault(106)).layer, 'unknown');
  assert.equal(classify('microsoft_ads_native_action', 400, fault(201, 106)).layer, 'unknown');
  assert.equal(classify('microsoft_ads_native_action', 400, {Message: 'bare'}).layer, 'unknown');
  assert.equal(classify('microsoft_ads_native_action', 400, fault(117)).layer, 'rate_limit');
});

test('a provider whose documentation names no invalid-parameter code stays unknown with the old remedy', () => {
  const bare = {errors: [{message: 'Synthetic.'}], message: 'Synthetic.', error_code: 'X'};
  for (const gateway of [
    'linkedin_native_action',
    'snapchat_native_action',
    'x_ads_native_action',
    'reddit_native_action',
    'criteo_native_action',
    'apple_ads_native_action',
    'adjust_native_action',
  ]) {
    const c = classify(gateway, 400, bare);
    assert.equal(c.layer, 'unknown', gateway);
    assert.match(remedyOf(c).action, inspect, gateway);
  }
  // Even Meta and Google, which map codes, read a bare 400 as before.
  assert.equal(classify('meta_native_action', 400, {error: {message: 'Synthetic.'}}).layer, 'unknown');
  assert.match(remedyOf(classify('meta_native_action', 400, {error: {message: 'Synthetic.'}})).action, inspect);
});

test('an uncertain write is never turned into "correct the argument"', () => {
  const c = classify('meta_native_action', 400, {error: {code: 100, message: 'Synthetic.'}}, {readOnly: false});
  for (const code of ['WRITE_OUTCOME_UNCERTAIN', 'WRITE_PARTIAL_OR_FAILED', 'STATE_CHANGED']) {
    // The error the claim raises carries the layer but not the provider's body.
    const action = errorRemedy(new MirrorError(code, 'Synthetic.', {layer: c.layer, http_status: 400})).action;
    assert.doesNotMatch(action, paramRemedy, code);
    assert.doesNotMatch(action, /Correct that argument/, code);
    if (code === 'WRITE_OUTCOME_UNCERTAIN') assert.match(action, /reconcile provider resources/);
  }
  assert.doesNotMatch(remedyOf(c, 'WRITE_OUTCOME_UNCERTAIN').action, paramRemedy);
  // A refusal after dispatch that is not marked rejected tells the caller to inspect the receipt first.
  assert.match(remedyOf(c).action, /may have been applied, so inspect its receipt before preparing it again/);
});

test('Meta’s own explanation (error_user_msg) keeps its narrower remedy under code 100', () => {
  const body = {error: {code: 100, error_user_msg: 'Synthetic cause.', message: 'Synthetic.'}};
  const c = classify('meta_native_action', 400, body);
  assert.equal(c.layer, 'request');
  const action = remedyOf(c, undefined, {upstream: body, provider_message: 'Synthetic cause.'}).action;
  assert.match(action, /^Meta explained the cause in details\.provider_message/);
});

test('the layer is not a way around the billing remedy or a credential refusal', () => {
  const c = {...classify('meta_native_action', 400, {error: {code: 100}}), layer: 'billing'};
  assert.doesNotMatch(remedyOf(c).action, paramRemedy);
  const cred = classify('meta_native_action', 400, {error: {code: 190}});
  assert.equal(cred.layer, 'credential');
  assert.doesNotMatch(remedyOf(cred, 'REAUTHORIZATION_REQUIRED').action, paramRemedy);
});
