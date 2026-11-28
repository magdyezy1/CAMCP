import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Script, createContext} from 'node:vm';

// An empty result says how many rows matched; one row is "1 row", not "1 rows".
test('the empty-result message counts one row in the singular and several in the plural', () => {
  const context = createContext({
    Intl,
    Date,
    URLSearchParams,
    structuredClone,
    $: () => null,
    CSS: {escape: String},
    esc: value =>
      String(value ?? '').replace(
        /[&<>"']/g,
        c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c],
      ),
    document: {addEventListener() {}, querySelector: () => null, querySelectorAll: () => []},
  });
  const run = code => new Script(code).runInContext(context);
  run(fs.readFileSync('web/localization.js', 'utf8'));
  for (const file of ['report-library', 'report-source-settings', 'report-quality', 'reporting-overview'])
    run(fs.readFileSync('web/' + file + '.js', 'utf8'));
  const empty = (count, version) => {
    context.report = {
      state: 'complete',
      config: {contract_version: version, date_range: {}},
      row_count: 0,
      source_row_count: count,
      scoped_row_count: count,
      empty_reason: 'objective_filter',
      sources: [],
    };
    return String(run('renderReportEmpty(report)'));
  };
  const say = (key, count) => key.replace('{count}', String(count));
  for (const [count, matched, returned] of [
    [
      1,
      '{count} row matched the source filters. Review the objective selections above.',
      '{count} row was returned before filtering. Review the objective selections above.',
    ],
    [
      2,
      '{count} rows matched the source filters. Review the objective selections above.',
      '{count} rows were returned before filtering. Review the objective selections above.',
    ],
  ]) {
    assert.ok(empty(count, 'overview-config-v4').includes(say(matched, count)), 'en ' + count + ' matched');
    assert.ok(empty(count, 'overview-config-v3').includes(say(returned, count)), 'en ' + count + ' returned');
  }
  assert.doesNotMatch(empty(1, 'overview-config-v4'), /1 rows/);
});
