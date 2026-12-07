import assert from 'node:assert/strict';
import test from 'node:test';
import {allowlistMeaning, allowlistNotes, opaqueRejection} from '../dist/src/allowlist-notes.js';

// r25-gate49-findings A: one rule, keyed on the shared marker (a key named allowlist between underscores), not on any provider's key name.
test('a note is any string under a key marked allowlist, wherever the review keeps it', () => {
  assert.deepEqual(allowlistNotes({a: {allowlist_note: 'one'}}, {items: [{itinerary_allowlist_note: 'two'}]}), [
    'one',
    'two',
  ]);
  assert.deepEqual(allowlistNotes({allowlisted: 'no', note: 'no', allowlist: 'three'}), ['three']);
  assert.deepEqual(allowlistNotes(undefined, null, 'text'), []);
});
test('only a refusal that names nothing precise is the allowlist answer', () => {
  const opaque = {
    provider_errors: [{code: 'REQUEST_ERROR', enum: 'UNKNOWN', operation_index: 0, field_path: 'operations[0]'}],
  };
  assert.equal(opaqueRejection(opaque), true);
  assert.equal(opaqueRejection({provider_errors: [{code: 'FIELD_ERROR', enum: 'REQUIRED'}]}), false);
  assert.equal(
    opaqueRejection({
      provider_errors: [
        {code: 'REQUEST_ERROR', enum: 'UNKNOWN'},
        {code: 'X', enum: 'REQUIRED'},
      ],
    }),
    false,
  );
  assert.equal(opaqueRejection({provider_errors: [{enum: 'UNKNOWN', policy: {name: 'P'}}]}), false);
  assert.equal(opaqueRejection({}), false);
  const meaning =
    allowlistMeaning(opaque, {allowlist_note: 'Only allowlisted accounts (and store visits). Google decides.'}) ?? '';
  assert.match(
    meaning,
    /most likely.*allowlist.*The review’s note says: "Only allowlisted accounts \(and store visits\)\. Google decides\."/s,
  );
  // the note is its own sentence: never inside another pair of brackets, and said once
  assert.doesNotMatch(meaning, /\([^)]*Only allowlisted/);
  assert.equal(meaning.split('Only allowlisted accounts').length, 2);
  assert.equal(allowlistMeaning(opaque, {other: 'x'}), undefined);
});
