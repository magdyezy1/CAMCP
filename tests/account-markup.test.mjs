// WEB-05: account names, logins and IDs in running markup go through the isolating helpers (tools/check-account-markup.mjs),
// and the report builder keeps native account and login names and metric formulas literal. (This file was
// tests/rtl-layout.test.mjs: its logical-side rule for the stylesheets went with the Arabic interface, owner decision of
// 2026-11-23; its top-bar test moved to tests/shell-header.test.mjs.)
// always-run: lists web/ for the scripts the account-markup rule reads
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {accountMarkupProblems} from '../tools/check-account-markup.mjs';

test('account names in markup go through the isolating helpers; option labels stay plain text', () => {
  assert.deepEqual(
    accountMarkupProblems(
      '`<small>${esc(recordAccountLabel(a.platform, a.connection_id, a.account_id))}</small>`',
      'x.js',
    ).map(problem => problem.split(';')[0]),
    ['x.js:1: recordAccountLabel in markup'],
  );
  assert.equal(accountMarkupProblems('`<p>${esc(accountText(p, c, id))}</p>`', 'x.js').length, 1);
  assert.equal(accountMarkupProblems('`<option value="1">${esc(accountLabel(p, c, a))}</option>`', 'x.js').length, 0);
  for (const file of fs.readdirSync('web').filter(file => file.endsWith('.js')))
    assert.deepEqual(accountMarkupProblems(fs.readFileSync('web/' + file, 'utf8'), file), [], file);
});

test('the report builder keeps native account and login names and metric formulas literal', () => {
  // RPT-07's rendered period comparison: the account name and seven metric formulas ("spend / clicks") sit in running text
  // as isolated native values and left-to-right literals.
  const source = fs.readFileSync('web/reporting-overview.js', 'utf8');
  assert.match(source, /<span><bdi dir="auto" data-native>\$\{esc\(a\.label\)\}<\/bdi><small>/);
  assert.match(
    source,
    /\$\{esc\(uiText\('Login:'\)\)\} <bdi dir="auto" data-native>\$\{esc\(a\.connection_label \?\? a\.label\)\}<\/bdi>/,
  );
  // Design review 2026-10: only a formula is a left-to-right literal; a base metric's aggregation ("sum", "non_additive")
  // is said in words through `metricAggregations`.
  assert.match(
    source,
    /<small class="metric-formula"\$\{m\.formula \? ' dir="ltr"' : ''\}>\$\{esc\(m\.formula \?\? uiText\(metricAggregations\[m\.aggregation\] \?\? m\.aggregation\)\)\}<\/small>/,
  );
});
