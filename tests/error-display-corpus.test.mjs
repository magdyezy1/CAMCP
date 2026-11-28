// The website shows a refusal as the server wrote it: this runs every sentence the backend writes as a literal through the
// website's error formatter. It replaces the English half of tests/backend-contract-localization.test.mjs and
// tests/backend-wrapper-localization.test.mjs, which checked an Arabic catalogue against the sentences the backend refuses
// with and, in English, that the page shows each one verbatim, keeps the code, the details, the retry flags and the reference,
// and changes nothing. The sentences are found in the source of src/ and server/ (tests/helpers/source-sentences.mjs: every
// literal with a space among the first three arguments of a call or a `new`), a superset of what those two inspectors found.
// always-run: it parses every source file of src/ and server/ for the sentences the backend writes, whatever a change touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {MirrorError, errorResult} from '../dist/src/errors.js';
import {accountWorkflowFixture} from './fixtures/account-workflows-ui.mjs';
import {sourceSentences} from './helpers/source-sentences.mjs';

const sentences = sourceSentences();

test('the scan reads the backend, and still finds the sentences the old pins named', () => {
  // A scan that read nothing would pass the loop below: its size is pinned from below.
  assert.ok(sentences.size > 7000, 'sentences read: ' + sentences.size);
  for (const sentence of [
    'A clone on this platform copies the whole campaign; source takes only the keys in details.supported.',
    'requestMetaData names only the ad account: {sponsoredAccountUrn: "urn:li:sponsoredAccount:<id>"}.',
    'Give exactly one of type (similarity or reach) and ratio.',
    'Expected the reviewed CSV_STRING stream, not JSON, an error or a signed download URL.',
    'Claim into the selected ad account.',
    'Store credentials through Connections, not workspace documents.',
  ])
    assert.ok(sentences.has(sentence), sentence);
});

test('the backend formatter preserves raw native values, uncertainty and the original reference for every sentence of the backend', () => {
  const fixture = accountWorkflowFixture();
  for (const message of sentences) {
    const result = errorResult(
      new MirrorError(
        'ORIGINAL_BACKEND_CODE',
        message,
        {
          native_id: '9007199254740993',
          account_urn: 'urn:li:adAccount:9007199254740993',
          currency_code: 'SAR',
          daily_budget: '0012.3400',
          native_name: 'Original <img> campaign',
          original_false: false,
          omitted_field: undefined,
        },
        409,
        false,
      ),
      'original-backend-reference',
      0,
    );
    const before = JSON.stringify(result);
    fixture.context.response = result;
    fixture.context.error = fixture.run('requestError(response)');
    const displayed = fixture.run('errorMessage(error)');
    assert.ok(displayed.includes(message));
    assert.ok(displayed.includes('original-backend-reference'));
    assert.equal(fixture.context.error.code, 'ORIGINAL_BACKEND_CODE');
    assert.equal(fixture.context.error.message, message);
    assert.equal(fixture.context.error.details, result.error.details);
    assert.equal(result.error.retryable, false);
    assert.equal(result.error.remedy.mutation_retry_safe, false);
    assert.equal(JSON.stringify(result), before);
  }
  for (const message of [
    'Unrecognized provider sentence 00123',
    'Unrecognized native wrapper sentence 00123',
    '9007199254740993',
    'urn:li:adAccount:9007199254740993',
  ]) {
    const result = errorResult(new MirrorError('NATIVE_UNCHANGED', message), 'original-native-reference', 0),
      before = JSON.stringify(result);
    fixture.context.response = result;
    fixture.context.error = fixture.run('requestError(response)');
    assert.ok(fixture.run('errorMessage(error)').includes(message));
    assert.equal(JSON.stringify(result), before);
  }
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.visits.length, 0);
});

test('the registry’s unknown-gateway refusal keeps its backend code and message, and the page shows it with its reference', () => {
  const registry = new Registry();
  let failure;
  try {
    registry.help({gateway: 'unconfigured-synthetic-gateway'}, {});
  } catch (e) {
    failure = e;
  }
  assert.ok(failure instanceof MirrorError);
  assert.equal(failure.code, 'UNKNOWN_GATEWAY');
  assert.equal(failure.message, 'Unknown gateway.');
  const result = errorResult(failure, 'original-registry-reference', 0),
    before = JSON.stringify(result),
    f = accountWorkflowFixture();
  f.context.response = result;
  f.context.error = f.run('requestError(response)');
  assert.ok(f.run('errorMessage(error)').includes(failure.message));
  assert.ok(f.run('errorMessage(error)').includes('original-registry-reference'));
  assert.equal(result.success, false);
  assert.equal(result.error.code, 'UNKNOWN_GATEWAY');
  assert.equal(result.error.remedy.mutation_retry_safe, false);
  assert.equal(JSON.stringify(result), before);
});

// Package r25-field-gclone, round 3 (the lead's review, S4-5): the refusal of a selection key on a platform whose clone takes only
// campaign_id still names source and details.supported.
test('the refusal of a clone selection key on another platform shows its sentence and names the field after it', () => {
  const english =
    'A clone on this platform copies the whole campaign; source takes only the keys in details.supported.';
  assert.ok(sentences.has(english), 'the sentence is one the backend writes');
  const fixture = accountWorkflowFixture();
  fixture.context.response = errorResult(
    new MirrorError(
      'CLONE_UNSUPPORTED',
      english,
      {field: 'source.ad_group_ids', unsupported: ['ad_group_ids'], supported: ['campaign_id']},
      400,
      false,
    ),
    'original-backend-reference',
    0,
  );
  fixture.context.error = fixture.run('requestError(response)');
  // The page names the field after the sentence, in place of its final full stop (details.supported: source.ad_group_ids).
  assert.ok(fixture.run('errorMessage(error)').includes(english.slice(0, -1) + ': source.ad_group_ids.'));
});
