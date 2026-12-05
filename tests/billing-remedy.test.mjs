// always-run: a provider's billing refusal says what the account lacks, never "correct the request" (r25-billing-remedy)
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError, errorRemedy} from '../dist/src/errors.js';
import {classifyProviderError} from '../dist/src/provider-error-taxonomy.js';

const classify = (gateway, status, body, inBody = false) =>
  classifyProviderError({gateway, status, headers: new Headers(), body, readOnly: false, inBody});
const billingRemedy = /no valid payment method, an outstanding balance, or no funding/;
const remedyOf = c =>
  errorRemedy(
    new MirrorError(c.code, 'Synthetic.', {
      layer: c.layer,
      provider_code: c.providerCode,
      submission: 'rejected',
      http_status: 200,
    }),
  );

test('TikTok 40002 with the live billing sentence is a billing refusal with the billing remedy', () => {
  const c = classify(
    'tiktok_native_action',
    200,
    {
      code: 40002,
      message:
        'Your account has an outstanding payment or no valid payment method. Check your billing settings to continue.',
    },
    true,
  );
  assert.equal(c.layer, 'billing');
  const remedy = remedyOf(c);
  assert.match(remedy.action, billingRemedy);
  assert.match(remedy.action, /billing administrator/);
  assert.match(remedy.action, /will not help/);
  assert.doesNotMatch(remedy.action, /Correct the request/);
  assert.equal(remedy.owner, 'provider_or_account_admin');
  assert.equal(remedy.mutation_retry_safe, false);
});

test('TikTok 40002 about a parameter keeps the parameter remedy', () => {
  const c = classify('tiktok_native_action', 200, {code: 40002, message: 'Campaign name already exists'}, true);
  assert.equal(c.layer, 'unknown');
  assert.match(remedyOf(c).action, /^TikTok refused a parameter of this request/);
});

test('X Ads FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT is a billing refusal', () => {
  const c = classify('x_ads_native_action', 403, {
    errors: [{code: 'FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT', message: 'Synthetic.'}],
  });
  assert.equal(c.layer, 'billing');
  assert.match(remedyOf(c).action, billingRemedy);
  // Another X refusal is not.
  assert.notEqual(
    classify('x_ads_native_action', 404, {errors: [{code: 'FUNDING_INSTRUMENT_NOT_FOUND', message: 'Synthetic.'}]})
      .layer,
    'billing',
  );
});

test('Google Ads identityVerificationError NO_EFFECTIVE_BILLING is a billing refusal', () => {
  const body = reason => ({
    error: {
      code: 400,
      status: 'INVALID_ARGUMENT',
      details: [{errors: [{errorCode: {identityVerificationError: reason}, message: 'Synthetic.'}]}],
    },
  });
  const c = classify('google_ads_native_action', 400, body('NO_EFFECTIVE_BILLING'));
  assert.equal(c.layer, 'billing');
  assert.match(remedyOf(c).action, billingRemedy);
  assert.notEqual(classify('google_ads_native_action', 400, body('BILLING_NOT_ON_MONTHLY_INVOICING')).layer, 'billing');
});

test('Microsoft Advertising operation errors 1143 and 2204 are billing refusals, another code is not', () => {
  const body = code => ({OperationErrors: [{Code: code, Message: 'Synthetic.', ErrorCode: 'Synthetic'}]});
  for (const code of [1143, 2204]) {
    const c = classify('microsoft_ads_native_action', 400, body(code));
    assert.equal(c.layer, 'billing', String(code));
    assert.match(remedyOf(c).action, billingRemedy);
  }
  assert.notEqual(classify('microsoft_ads_native_action', 400, body(1141)).layer, 'billing');
  assert.notEqual(classify('microsoft_ads_native_action', 400, body(11430)).layer, 'billing');
  // The number inside another field (an ID, an amount, a message) is not the error code.
  const other = {
    OperationErrors: [{Code: 1141, Message: 'Account 1143 and balance 2204 are checked.', Details: '"Code":1143'}],
    Id: 1143,
  };
  assert.notEqual(classify('microsoft_ads_native_action', 400, other).layer, 'billing');
  assert.equal(
    remedyOf(classify('microsoft_ads_native_action', 400, other)).action.includes('no valid payment method'),
    false,
  );
});

test('Google Ads NO_EFFECTIVE_BILLING inside another field keeps the old remedy', () => {
  const other = {
    error: {
      code: 400,
      status: 'INVALID_ARGUMENT',
      message: 'NO_EFFECTIVE_BILLING',
      details: [
        {
          errors: [
            {errorCode: {requestError: 'BAD_REQUEST'}, message: 'identityVerificationError NO_EFFECTIVE_BILLING'},
          ],
        },
      ],
    },
  };
  const c = classify('google_ads_native_action', 400, other);
  assert.notEqual(c.layer, 'billing');
  assert.doesNotMatch(remedyOf(c).action, billingRemedy);
});

test('a gateway with no documented billing refusal is never read as one', () => {
  for (const gateway of ['meta_native_action', 'snapchat_native_action', 'reddit_native_action'])
    assert.notEqual(
      classify(gateway, 400, {code: 40002, message: 'outstanding payment or no valid payment method'}).layer,
      'billing',
      gateway,
    );
});
