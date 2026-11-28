import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';
test('owner timing summaries translate bounds, distinguish unknown from zero and expose scoped keyboard tables', () => {
  const controller = readFileSync('web/owner-operations.js', 'utf8');
  const helper = controller.slice(
    controller.indexOf('function ownerServiceTimings('),
    controller.indexOf('const ownerCall ='),
  );
  const context = createContext({
    Intl,
    document: {addEventListener() {}},
    renderSettings: () => {},
    date: value => String(value),
    esc: value =>
      String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
  });
  const run = source => new Script(source).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  run(helper);
  context.value = {
    window_start_ms: 1800000,
    unavailable_counters: 0,
    persistence_failures_in_this_process: 0,
    items: [
      {
        category: 'workspace',
        attempts: 2,
        successes: 1,
        errors: 1,
        mean_ms: 0,
        p50_bucket: {lower_ms: 0, upper_ms: 25},
        p95_bucket: {lower_ms: 60000, upper_ms: null},
        omitted_count: 0,
      },
      {
        category: 'media',
        attempts: 0,
        successes: 0,
        errors: 0,
        mean_ms: null,
        p50_bucket: null,
        p95_bucket: null,
        omitted_count: 1,
      },
    ],
  };
  const html = run('ownerServiceTimings(value)');
  assert.match(html, /role="region" tabindex="0"/);
  assert.match(html, /scope="row"/);
  assert.match(html, /scope="col"/);
  assert.match(html, /Unknown/);
  assert.match(html, /Up to 25 ms/);
  assert.match(html, /Over 60,000 ms/);
  assert.match(html, /Measured attempts/);
  assert.match(html, /measured attempts only/);
  assert.doesNotMatch(html, /<td><\/td>/);
  assert.match(run('ownerServiceTimings(undefined)'), /No usable timing observations/);
});

// Design review 2026-10 (WEB-05): the report builder is named by its canonical name in the timing table (WEB-06).
test('every owner timing category has a name, the report builder under its canonical name', () => {
  const controller = readFileSync('web/owner-operations.js', 'utf8'),
    block = controller.slice(controller.indexOf('function ownerServiceTimings('), controller.indexOf('const number ='));
  const labels = [...block.matchAll(/^\s+[a-z_]+: '([^']+)',$/gm)].map(m => m[1]);
  assert.ok(labels.length >= 8, labels.join());
  assert.ok(labels.includes('Report builder'));
  assert.ok(!labels.includes('Reporting Overview'));
});

test('the owner settings sentences AMCP writes about backups and reviewer sign-in are all shown through uiText', () => {
  // Every reviewer line the server can return (setupGaps().reviewer is the web store's testPasswordProblem first): a bad
  // hash, a short password, or the administrator's password reused.
  const problems = [
    ...readFileSync('server/web-store.ts', 'utf8').matchAll(/'(AMCP_TEST_PASSWORD\w* [^']*\.)'/g),
    ...readFileSync('server/user-accounts.ts', 'utf8').matchAll(/'([^']*AMCP_TEST_PASSWORD\w* [^']*\.)'/g),
  ].map(m => m[1]);
  assert.ok(problems.length >= 4, problems.join(' | '));
  assert.ok(problems.includes('AMCP_TEST_PASSWORD must differ from the administrator password.'));
  // Both are rendered through the catalog (they were printed as the server wrote them).
  assert.match(readFileSync('web/owner-operations.js', 'utf8'), /uiText\(h\.backup\.message\)/);
  assert.match(readFileSync('web/account-approvals.js', 'utf8'), /approvalText\(uiText\(setup\.reviewer\)\)/);
});
