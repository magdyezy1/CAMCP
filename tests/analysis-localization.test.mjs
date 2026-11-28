import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';
import {campaignRecommendation} from '../dist/src/report-metrics.js';
import {recommendationV4} from '../dist/src/report-advice-v4.js';
import {snapchatAllowanceWarning} from '../dist/src/snapchat-overview-detail.js';
import {campaignAllowanceWarning} from '../dist/src/report-source.js';

function fixture() {
  const context = createContext({document: {addEventListener() {}}, Intl});
  const run = code => new Script(code).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  run(readFileSync('web/report-quality.js', 'utf8'));
  return {context, run};
}
const nativeRow = () => ({
  source_kind: 'paid',
  complete: true,
  currency: 'SAR',
  timezone: 'Asia/Riyadh',
  captured_at: Date.now(),
  objective_group: 'sales',
  campaign_key: 'native-001',
  date_to: '2026-09-01',
  metrics: {spend: 100, conversions: 20, cpa: 5},
  attribution: 'native attribution',
  result_definition: 'native purchase',
});

test('X detail warnings translate exact authored copy without translating provider data', () => {
  const en = fixture();
  for (const message of [
    'X refused the active-entities read; every scoped entity was requested instead (at most 100 analytics requests).',
    'Some X entities have activity on the publisher network (PUBLISHER_NETWORK), which this report does not request yet. That delivery and its spend are not in these totals, so coverage is partial and budget guidance is withheld.',
    'X omitted requested native entity IDs; the returned subset is retained.',
    'Some selected X entities have no reported activity in this window (X active entities). They are not listed and are never counted as zero.',
    'Some X campaigns run line items with different objectives; they are shown as Mixed and their results are not combined.',
    'X returned metrics that are not additive counts or amounts, such as rates; they are not summed over hours and are left out.',
  ]) {
    en.context.message = message;
    assert.equal(en.run('uiSourceWarning(message)'), message);
  }
  en.context.message = 'Native X diagnostic <unsafe>';
  assert.equal(en.run('uiSourceWarning(message)'), en.context.message);
});

test('missing-target recommendations retain the original reason and expose exact display parameters', () => {
  const row = nativeRow(),
    before = structuredClone(row),
    result = campaignRecommendation(row, {});
  assert.equal(result.decision, 'needs_target');
  assert.equal(result.reason, 'Set a CPA target in SAR for this objective or campaign.');
  assert.deepEqual(result.reason_localization, {key: 'target_required', kpi: 'CPA', currency: 'SAR'});
  assert.deepEqual(row, before);
  assert.equal(result.requires_review, true);
  assert.equal(result.automatic_execution, false);
});

test('only authored report explanations translate; native values that resemble other UI labels remain unchanged', () => {
  const f = fixture();
  assert.equal(f.run('typeof uiReportExplanation'), 'function');
  for (const value of [
    'Home',
    'Complete',
    'Original provider diagnostic <img>',
    'Native result 0012.34',
    'Set a CUSTOM target in ABC for this objective or campaign.',
  ]) {
    f.context.message = value;
    assert.equal(f.run('uiReportExplanation(message)'), value);
  }
  const english = fixture();
  english.context.message = f.context.message;
  assert.equal(english.run('uiReportExplanation(message)'), f.context.message);
});

test('Arabic target explanations use structured metadata and preserve unknown and legacy reasons', () => {
  const f = fixture();
  f.context.rec = campaignRecommendation(nativeRow(), {});
  const original = JSON.stringify(f.context.rec);
  assert.equal(f.run('typeof uiRecommendationReason'), 'function');
  const text = f.run('uiRecommendationReason(rec)');
  assert.equal(text, 'Set a CPA target in SAR for this objective or campaign.');
  assert.match(text, /CPA/);
  assert.match(text, /SAR/);
  assert.equal(JSON.stringify(f.context.rec), original);
  for (const reason_localization of [
    undefined,
    {key: 'unsupported', kpi: 'CPA', currency: 'SAR'},
    {key: 'target_required', kpi: 3, currency: 'SAR'},
  ]) {
    f.context.rec = {decision: 'needs_target', reason: 'Original legacy reason Home', reason_localization};
    assert.equal(f.run('uiRecommendationReason(rec)'), 'Original legacy reason Home');
  }
});

test('a conversion value under a cost per result target says why in English and Arabic, as authored report copy (package results)', () => {
  // A value-based row: its result is money, so it has no cost per result for a cost per result target to be compared with.
  const advice = recommendationV4(
      {
        ...nativeRow(),
        result: {value: '600', cost_per_result: null, definition_id: 'google:conversion_value'},
        result_context: {definition: {unit: 'currency', aggregation: 'sum'}},
      },
      {sales: {target: 5, currency: 'SAR'}},
    ),
    en = fixture();
  assert.equal(advice.decision, 'needs_review');
  assert.match(advice.reason, /cost per result target cannot be compared with it/);
  en.context.rec = advice;
  assert.equal(en.run('uiRecommendationReason(rec)'), advice.reason);
});

test('a value-based row with no target is asked for a ROAS target, translated from the existing parameters (package results)', () => {
  // The prompt is structured: the website fills one authored template with the KPI and the currency, so no new copy is needed.
  const advice = recommendationV4(
      {
        ...nativeRow(),
        result: {value: '600', cost_per_result: null, definition_id: 'google:conversion_value'},
        result_context: {definition: {unit: 'currency', aggregation: 'sum'}},
      },
      {},
    ),
    en = fixture();
  assert.equal(advice.decision, 'needs_target');
  assert.equal(advice.reason, 'Set a ROAS target in SAR for this objective or campaign.');
  assert.deepEqual(advice.reason_localization, {key: 'target_required', kpi: 'ROAS', currency: 'SAR'});
  en.context.rec = advice;
  assert.equal(en.run('uiRecommendationReason(rec)'), advice.reason);
});

test('collector warnings with a count or field name translate through fixed templates and keep the exact value', () => {
  const en = fixture();
  const warnings = [
    [
      'Requested native metric metrics.misspelled_field was not returned as a number; formulas that use it stay unavailable. Check the field name for this provider.',
      'metrics.misspelled_field',
    ],
    [
      '4 X campaigns have no reported activity in this window (X active entities). They are not listed and are never counted as zero.',
      '4',
    ],
    [
      '1 X campaign has no reported activity in this window (X active entities). They are not listed and are never counted as zero.',
      '1',
    ],
    ['3 requested IDs matched no entity in this account.', '3'],
    ['1 requested ID matched no entity in this account.', '1'],
    ['2 active X campaigns are missing from the campaign list; they are shown by ID.', '2'],
    ['1 active X campaign is missing from the campaign list; it is shown by ID.', '1'],
    [
      'TikTok ad group optimization events could not be read, so conversions use one generic result definition and campaigns optimizing for different events are not told apart.',
      'TikTok',
    ],
    // Package results (F-L5-19): the campaign keeps its spend when the ad group report that names its result fails.
    [
      'TikTok’s ad group results could not be read, so campaign results are unknown. Spend, impressions and clicks are unchanged.',
      'TikTok',
    ],
  ];
  for (const [warning, value] of warnings) {
    en.context.warning = warning;
    const text = en.run('uiSourceWarning(warning)');
    assert.ok(text.includes(value), text);
    assert.equal(en.run('uiSourceWarning(warning)'), warning, 'English keeps the collector sentence');
  }
  // Provider text that only resembles a template stays exactly as written.
  for (const value of ['Requested native metric <img> was not returned', 'Native warning 0012.34']) {
    en.context.warning = value;
    assert.equal(en.run('uiSourceWarning(warning)'), value);
  }
});

test('Apple says the allowance warning in the sentence Snapchat does, so one template translates both (package results)', () => {
  const en = fixture();
  assert.equal(campaignAllowanceWarning(8, 30), snapchatAllowanceWarning(8, 30));
  en.context.warning = campaignAllowanceWarning(8, 30);
  assert.equal(en.run('uiSourceWarning(warning)'), campaignAllowanceWarning(8, 30));
});

test('the Snapchat allowance warning translates through its template and keeps both counts', () => {
  // V2-RPT-07: the ad squad level ended at the whole-job allowance after reading some of an account's campaigns.
  const en = fixture(),
    warning = snapchatAllowanceWarning(12, 40);
  en.context.warning = warning;
  assert.equal(en.run('uiSourceWarning(warning)'), warning, 'English keeps the collector sentence');
});
