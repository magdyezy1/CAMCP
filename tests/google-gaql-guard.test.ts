import test from 'node:test';
import assert from 'node:assert/strict';
import {gaqlRefusal, refused} from './helpers/google-gaql-guard.js';

// The shared guard of the Google search fakes (r25-google-rmf-fixes, 2026-12-10). Its own file: a refusal it remembers fails the
// file it is remembered in, so the test that makes one on purpose forgets it when it is done.
test('a query with a field v25 lacks is answered as Google answers it and remembered', async t => {
  t.after(() => {
    refused.length = 0;
  });
  const answer = gaqlRefusal('SELECT campaign.id, campaign.start_date, campaign.end_date FROM campaign');
  assert.ok(answer);
  assert.equal(answer.status, 400);
  const body = await answer.json();
  assert.equal(body.error.status, 'INVALID_ARGUMENT');
  const errors = body.error.details[0].errors;
  assert.deepEqual(
    errors.map((e: {errorCode: {queryError: string}}) => e.errorCode.queryError),
    ['UNRECOGNIZED_FIELD', 'UNRECOGNIZED_FIELD'],
  );
  assert.match(errors[0].message, /campaign\.start_date/);
  assert.match(errors[1].message, /campaign\.end_date/);
  assert.equal(refused.length, 1);
});

test('a query the pinned table agrees with, and a body without a query, are left alone', () => {
  assert.equal(
    gaqlRefusal('SELECT campaign.id, campaign.start_date_time, campaign.end_date_time FROM campaign'),
    undefined,
  );
  assert.equal(gaqlRefusal(undefined), undefined);
  assert.equal(gaqlRefusal(42), undefined);
  assert.deepEqual(refused, []);
});
