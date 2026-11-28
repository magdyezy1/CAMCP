import test from 'node:test';
import assert from 'node:assert/strict';
import {artifactLanguageWarnings} from '../dist/src/report-packs.js';

// r25-report-en (owner, 2026-11-23): the deprecation warning of `artifact_language: "ar"` (src/service.ts wrap) reads one thing in an
// answer of amcp_reporting_overview or amcp_workspace: an object under `presentation` or `report_presentation` that has only the
// keys of a presentation, in `data` or up to three levels below it (a list is a level). Synthetic data only.
const ar = {brand_name: '', accent_color: '#354B67', footer: '', template: 'standard', artifact_language: 'ar'};
const fields = data => artifactLanguageWarnings(data).map(warning => warning.field);

test('a presentation that says "ar" is found where AMCP answers hold one, down to three levels below data', () => {
  assert.deepEqual(fields({presentation: ar}), ['data.presentation.artifact_language']);
  assert.deepEqual(fields({report_presentation: ar}), ['data.report_presentation.artifact_language']);
  assert.deepEqual(fields({presentation: {artifact_language: 'ar'}}), ['data.presentation.artifact_language']);
  assert.deepEqual(fields({file_destinations: [{presentation: ar}]}), [
    'data.file_destinations[0].presentation.artifact_language',
  ]);
  assert.deepEqual(fields({a: {b: {c: {presentation: ar}}}}), ['data.a.b.c.presentation.artifact_language']);
  assert.deepEqual(fields({a: {b: [{presentation: ar}]}}), ['data.a.b[0].presentation.artifact_language']);
  // Four levels down, or a list at the third level, is further than an answer of AMCP holds one.
  assert.deepEqual(fields({a: {b: {c: {d: {presentation: ar}}}}}), []);
  assert.deepEqual(fields({a: {b: {c: [{presentation: ar}]}}}), []);
});

test('one warning for an answer: the first place, how many there are, and the value to send', () => {
  const warnings = artifactLanguageWarnings({
    presentation: ar,
    profiles: [{report_presentation: ar}, {report_presentation: {...ar, artifact_language: 'en'}}, {presentation: ar}],
  });
  assert.equal(warnings.length, 1);
  const [warning] = warnings;
  assert.equal(warning.code, 'ARTIFACT_LANGUAGE_DEPRECATED');
  assert.equal(warning.field, 'data.presentation.artifact_language');
  assert.equal(warning.used, 'ar');
  assert.equal(warning.canonical, 'en');
  assert.equal(warning.count, 3);
  assert.match(warning.message, /English only/);
  assert.deepEqual(artifactLanguageWarnings({presentation: {...ar, artifact_language: 'en'}}), []);
  assert.deepEqual(artifactLanguageWarnings({presentation: {brand_name: 'Client'}}), []);
  for (const answer of [null, undefined, 'ar', 7, [], {}]) assert.deepEqual(artifactLanguageWarnings(answer), []);
});

test('the warning cannot fire on anything but a presentation: provider values, native rows and a profile’s own JSON do not draw it', () => {
  const lookalikes = {
    // Provider data: a name or a value that says "ar", and a native row whose own keys look like it.
    rows: [
      {
        entity_name: 'artifact_language',
        native_language: 'ar',
        artifact_language: 'ar',
        native: {artifact_language: 'ar', presentation: {artifact_language: 'ar', stray: 1}},
      },
    ],
    sources: [{raw: {artifact_language: 'ar'}, presentation: {artifact_language: 'ar', stray: true}}],
    // A profile's templates, defaults and variables are the user's JSON, under other keys.
    profiles: [
      {
        variables: {artifact_language: 'ar'},
        defaults: {artifact_language: 'ar'},
        templates: {A: {steps: [{report_presentation: {artifact_language: 'ar', stray: true}}]}},
      },
    ],
    artifact_language: 'ar',
    other: {presentation: 'ar'},
    list: [{presentation: null}, {presentation: [ar]}, {report_presentation: 'ar'}],
  };
  assert.deepEqual(artifactLanguageWarnings(lookalikes), []);
  // The real one is found among them, and is the only place named.
  assert.deepEqual(fields({...lookalikes, presentation: ar}), ['data.presentation.artifact_language']);
  assert.equal(artifactLanguageWarnings({...lookalikes, presentation: ar})[0].count, 1);
});
