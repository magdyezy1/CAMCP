// V2-EXP-01: every sentence and label AMCP writes into a chart is listed once and has Arabic in the artifact catalogue
// (src/report-localization.ts, for the SVG and the PDF files). A name from a provider is never in the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chartKinds, reportChartMessages} from '../dist/src/report-chart-spec.js';
import {artifactLocale} from '../dist/src/report-localization.js';

const artifact = artifactLocale({artifact_language: 'ar'}),
  slots = text =>
    [...text.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)]
      .map(match => match[1])
      .sort()
      .join(',');

test('no chart message is listed twice', () => {
  assert.equal(new Set(reportChartMessages).size, reportChartMessages.length, 'no message is listed twice');
});

test('every chart message has Arabic in the artifact catalogue, with the slots of its English', () => {
  for (const key of reportChartMessages) {
    const text = artifact.text(key);
    assert.notEqual(text, key, 'artifact Arabic for: ' + key);
    assert.match(text, /\p{Script=Arabic}/u, key);
    assert.equal(slots(text), slots(key), 'slots of: ' + key);
  }
});

test('the label of every chart kind is one of the messages', () => {
  assert.equal(chartKinds.length, 6);
  for (const kind of chartKinds) assert.ok(reportChartMessages.includes(kind.label), kind.label);
});

test('no message names a provider, and none carries markup', () => {
  for (const key of reportChartMessages) {
    assert.doesNotMatch(key, /meta|google|tiktok|snapchat|linkedin|microsoft|reddit|apple|x ads/i, key);
    assert.doesNotMatch(key, /[<>&]/, key);
  }
});
