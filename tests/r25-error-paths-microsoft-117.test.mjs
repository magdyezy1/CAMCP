import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyProviderError} from '../dist/src/provider-error-taxonomy.js';
import {MirrorError, errorRemedy} from '../dist/src/errors.js';

// r25-error-paths item 3. Microsoft, "Handling Service Errors and Exceptions" (learn.microsoft.com/advertising/guides/handle-service-errors-exceptions,
// read 2026-12-07): numeric code 117, symbolic CallRateExceeded, "resubmit the request under the limit after waiting 60 seconds". Synthetic bodies.
const headers = {get: () => null};
const fault = {
  Type: 'AdApiFaultDetail',
  TrackingId: 'synthetic-tracking',
  Errors: [{Code: 117, ErrorCode: 'CallRateExceeded', Message: 'You have exceeded the number of calls', Details: null}],
};
const apiFault = {
  Type: 'ApiFaultDetail',
  OperationErrors: [{Code: 117, ErrorCode: 'CallRateExceeded'}],
  BatchErrors: [],
};
const classify = (body, readOnly, status = 400) =>
  classifyProviderError({gateway: 'microsoft_ads_native_action', status, headers, body, readOnly});

test('error 117 in either fault shape is a throttle: a read is retryable after a minute, a write is not', () => {
  for (const body of [fault, apiFault]) {
    const read = classify(body, true),
      write = classify(body, false, 500);
    assert.deepEqual(
      [read.code, read.layer, read.retryable, read.retryAfterMs, read.documented],
      ['PLATFORM_RATE_LIMIT', 'rate_limit', true, 60000, true],
    );
    assert.deepEqual([write.code, write.retryable], ['PLATFORM_RATE_LIMIT', false]);
  }
});

test('another Microsoft operation error stays generic, and the throttle remedy says wait, not sync or correct an argument', () => {
  const other = classify(
    {Type: 'AdApiFaultDetail', Errors: [{Code: 1010, ErrorCode: 'CampaignServiceInvalidName'}]},
    true,
  );
  assert.notEqual(other.code, 'PLATFORM_RATE_LIMIT');
  const remedy = errorRemedy(
    new MirrorError(
      'PLATFORM_RATE_LIMIT',
      'Platform returned HTTP 400',
      {retry_after_ms: 60000, upstream: {}},
      400,
      true,
    ),
  );
  assert.match(remedy.action, /Wait/);
  assert.doesNotMatch(remedy.action, /sync|correct the argument/i);
});
