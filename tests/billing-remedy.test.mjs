// always-run: a provider's billing refusal says what the account lacks, never "correct the request" (r25-billing-remedy)
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError, errorRemedy} from '../dist/src/errors.js';
import {classifyProviderError} from '../dist/src/provider-error-taxonomy.js';
import {advertiserWorld} from './helpers/tiktok-advertiser-noise.mjs';
import {standardCreates} from './helpers/tiktok-standard-creates.mjs';
import {assertRefused} from './helpers/assert-refused.mjs';

const classify = (gateway, status, body, inBody = false) =>
  classifyProviderError({gateway, status, headers: new Headers(), body, readOnly: false, inBody});
const billingRemedy = /no valid payment method, an outstanding balance, or no funding/;
const unprovenWording = /may have been applied, so inspect its receipt and do not send it again/;
const remedyOf = (c, extra = {}) =>
  errorRemedy(
    new MirrorError(c.code, 'Synthetic.', {
      layer: c.layer,
      provider_code: c.providerCode,
      submission: 'rejected',
      http_status: 200,
      ...extra,
    }),
  );
const liveSentence =
  'Your account has an outstanding payment or no valid payment method. Check your billing settings to continue.';

test('TikTok 40002 with the live billing sentence is a billing refusal with the billing remedy', () => {
  const c = classify('tiktok_native_action', 200, {code: 40002, message: liveSentence}, true);
  assert.equal(c.layer, 'billing');
  const remedy = remedyOf(c);
  assert.match(remedy.action, billingRemedy);
  assert.match(remedy.action, /billing administrator/);
  assert.match(remedy.action, /will not help/);
  assert.match(remedy.action, /A review the details mark as rejected was not applied: nothing was created or changed/);
  assert.doesNotMatch(remedy.action, /Correct the request/);
  assert.equal(remedy.owner, 'provider_or_account_admin');
  assert.equal(remedy.mutation_retry_safe, false);
  // Without the mark of a rejected review the remedy claims nothing about the write.
  const open = remedyOf(c, {submission: undefined});
  assert.match(open.action, unprovenWording);
  assert.doesNotMatch(open.action, /nothing was created or changed/);
});

test('TikTok 40002 about a parameter keeps the parameter remedy', () => {
  const c = classify('tiktok_native_action', 200, {code: 40002, message: 'Campaign name already exists'}, true);
  // r25-provider-param-remedy: a 40002 parameter refusal is now layer `request` (it was `unknown`); its rejected-write remedy is unchanged.
  assert.equal(c.layer, 'request');
  assert.match(remedyOf(c).action, /^TikTok refused a parameter of this request/);
});

test('X Ads FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT is a billing refusal with its own remedy about the remaining credit', () => {
  const c = classify('x_ads_native_action', 403, {
    errors: [{code: 'FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT', message: 'Synthetic.'}],
  });
  assert.equal(c.layer, 'billing');
  const action = remedyOf(c, {submission: undefined}).action;
  assert.match(action, /remaining credit is below what this request needs: lower the budget, or add credit/);
  assert.match(action, /billing admin/);
  assert.doesNotMatch(action, /nothing in the request is wrong|nothing was created or changed/i);
  assert.match(action, unprovenWording);
  // Another X refusal is not.
  assert.notEqual(
    classify('x_ads_native_action', 404, {errors: [{code: 'FUNDING_INSTRUMENT_NOT_FOUND', message: 'Synthetic.'}]})
      .layer,
    'billing',
  );
});

test('Google Ads identityVerificationError NO_EFFECTIVE_BILLING is a billing refusal that claims nothing about the write', () => {
  const body = reason => ({
    error: {
      code: 400,
      status: 'INVALID_ARGUMENT',
      details: [{errors: [{errorCode: {identityVerificationError: reason}, message: 'Synthetic.'}]}],
    },
  });
  const c = classify('google_ads_native_action', 400, body('NO_EFFECTIVE_BILLING'));
  assert.equal(c.layer, 'billing');
  const action = remedyOf(c, {submission: undefined}).action;
  assert.match(action, billingRemedy);
  assert.match(action, unprovenWording);
  assert.doesNotMatch(action, /nothing was created or changed/);
  assert.notEqual(classify('google_ads_native_action', 400, body('BILLING_NOT_ON_MONTHLY_INVOICING')).layer, 'billing');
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

test('a gateway with no documented billing refusal is never read as one (Microsoft included: its payment codes belong to account setup)', () => {
  for (const gateway of [
    'meta_native_action',
    'snapchat_native_action',
    'reddit_native_action',
    'microsoft_ads_native_action',
  ])
    assert.notEqual(
      classify(gateway, 400, {
        code: 40002,
        message: 'outstanding payment or no valid payment method',
        OperationErrors: [{Code: 1143}, {Code: 2204}],
      }).layer,
      'billing',
      gateway,
    );
});

// The write path, through the real service: a review TikTok's proof marks rejected may say that nothing was applied; the same refusal
// in an answer that proof does not cover leaves the review uncertain, and the remedy must not claim it (review of d6ef88ed, S2-1).
// The harness is TikTok's, the only one with a reviewed-write fixture for a provider whose refusal can be proven.
const refusal = (status = 200) =>
  Response.json({code: 40002, message: liveSentence, request_id: 'synthetic-billing', data: {}}, {status});

test('through the service: a proven rejection says nothing was applied', async () => {
  const f = standardCreates(advertiserWorld({rotating: false}), {tenant: 'billing-proven', post: () => refusal(200)});
  try {
    const review = (await f.prepare('campaign', payload => payload)).data;
    const first = await f.execute(review);
    assertRefused(first, 'PLATFORM_ERROR');
    assert.equal(first.error.details.layer, 'billing');
    assert.equal(first.error.details.submission, 'rejected');
    assert.equal(f.claimState(review), 'rejected');
    assert.match(first.error.remedy.action, /A review the details mark as rejected was not applied/);
    assert.match(first.error.remedy.action, billingRemedy);
  } finally {
    f.close();
  }
});

test('through the service: the same refusal in an answer the proof does not cover leaves the review uncertain and claims nothing', async () => {
  const f = standardCreates(advertiserWorld({rotating: false}), {tenant: 'billing-unproven', post: () => refusal(400)});
  try {
    const review = (await f.prepare('campaign', payload => payload)).data;
    const first = await f.execute(review);
    assertRefused(first, 'UPSTREAM_ERROR');
    assert.equal(first.error.details.layer, 'billing');
    assert.notEqual(first.error.details.submission, 'rejected');
    assert.equal(f.claimState(review), 'uncertain');
    assert.match(first.error.remedy.action, billingRemedy);
    assert.match(first.error.remedy.action, unprovenWording);
    assert.doesNotMatch(first.error.remedy.action, /nothing was created or changed|will not help/);
  } finally {
    f.close();
  }
});
