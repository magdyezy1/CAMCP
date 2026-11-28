// V2-RPT-04: the notes a LinkedIn source adds when it joins the windows of the account's conversion rules reach the interface as the
// collector's sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Script, createContext} from 'node:vm';
import {
  linkedinCurrentMetadataWarning,
  linkedinMixedWindowsWarning,
  linkedinRuleWindowPairsWarning,
  linkedinRuleWindowsWarning,
} from '../dist/src/linkedin-report-source.js';

/** The report builder's scripts, in one context (as the warnings contract does). */
function builder() {
  const context = createContext({document: {addEventListener() {}}, Intl, Date});
  const run = code => new Script(code).runInContext(context);
  run(fs.readFileSync('web/localization.js', 'utf8'));
  run(fs.readFileSync('web/report-quality.js', 'utf8'));
  return {warning: value => ((context.value = value), run('uiSourceWarning(value)'))};
}

test('the window pairs note names each pair in the platform’s words in Arabic and stays as written in English', () => {
  const sentence = linkedinRuleWindowPairsWarning(['30d click / 7d view', '7d click / 1d view']),
    english = builder().warning(sentence);
  assert.equal(english, sentence);
  // A pair it does not know is shown as LinkedIn’s vocabulary gave it, never dropped.
  assert.ok(
    builder()
      .warning(linkedinRuleWindowPairsWarning(['custom']))
      .includes('custom'),
  );
});

test('the fixed notes of the windows join reach the Arabic interface translated', () => {
  const english = builder();
  for (const note of [linkedinRuleWindowsWarning, linkedinMixedWindowsWarning, linkedinCurrentMetadataWarning])
    assert.equal(english.warning(note), note);
});
