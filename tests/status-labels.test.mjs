// WEB-05: the pages show AMCP's own state words ("implemented unverified", "unknown", "incomplete"), the Home capability
// block and AMCP-authored error guidance. These tests guard that every first-party state value has a label, that the Home
// and reporting vocabulary stays in step with the server, and that provider messages are shown as the provider wrote them.
// always-run: lists web/ for the status labels of every script
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Script, createContext} from 'node:vm';
import {workspaceCapabilities} from '../dist/src/capabilities.js';
import {reportPlatforms} from '../dist/src/report-metrics.js';
import {reportPresets} from '../dist/src/report-presets.js';
import {loadRouteRegistry} from '../tools/check-routes.mjs';

/** localization.js and workspace.js (and optionally capability-center.js) in a page. */
function page({capabilityCenter = false} = {}) {
  const content = {innerHTML: ''},
    calls = [];
  const context = createContext({
    URL,
    Map,
    Set,
    Intl,
    content,
    document: {addEventListener() {}, querySelector: () => null, querySelectorAll: () => []},
    esc: value =>
      String(value ?? '').replace(
        /[&<>"']/g,
        c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c],
      ),
    date: value => String(value),
    workHome: () => '',
    workspaceBind() {},
    navigationGeneration: 1,
    identityGeneration: 1,
    calls,
  });
  const run = source => new Script(source).runInContext(context);
  run(fs.readFileSync('web/localization.js', 'utf8'));
  run(fs.readFileSync('web/workspace.js', 'utf8'));
  if (capabilityCenter) run(fs.readFileSync('web/capability-center.js', 'utf8'));
  return {run, context, content};
}
const literals = text => [...text.matchAll(/'([a-z][a-z_]*)'/g)].map(m => m[1]);

/** First-party state values, read from the server sources that assign them and from the website's own badges. */
function firstPartyStates() {
  const values = new Set();
  // The workflow outcome classifier lists every state AMCP's first-party tools report.
  const outcomes = fs.readFileSync('src/workflow-outcomes.ts', 'utf8');
  for (const m of outcomes.matchAll(/\[((?:'[a-z_]+',?\s*)+)\]\.includes\(raw\)/g))
    for (const v of literals(m[1])) values.add(v);
  // Capability implementation states and scenario evidence states.
  for (const v of literals(/implementation: ('[a-z_]+')/.exec(fs.readFileSync('src/capabilities.ts', 'utf8'))[1]))
    values.add(v);
  const scenarios = /evidence_status:([\s\S]*?),\n/.exec(fs.readFileSync('src/report-scenarios.ts', 'utf8'))[1];
  for (const v of literals(scenarios)) values.add(v);
  // Literal states passed to badge() in the website (the second argument, an explicit label, is excluded).
  for (const file of fs.readdirSync('web').filter(name => name.endsWith('.js'))) {
    const source = fs.readFileSync('web/' + file, 'utf8');
    for (const m of source.matchAll(/\bbadge\(([^(),]*(?:\([^()]*\)[^(),]*)*)[,)]/g))
      for (const v of literals(m[1])) values.add(v);
  }
  return values;
}

test('every first-party state value has a label, and badges show it', () => {
  const states = firstPartyStates();
  for (const expected of ['implemented_unverified', 'unknown', 'incomplete', 'ready', 'blocked', 'review_ready'])
    assert.ok(states.has(expected), 'The state inventory reads ' + expected);
  assert.ok(states.size >= 30, 'The inventory covers the outcome classifier: ' + states.size);
  const english = page(),
    labels = english.run('statusLabels'),
    missing = [];
  for (const state of [...states].sort()) {
    if (!Object.hasOwn(labels, state)) {
      missing.push(state + ': no label in statusLabels');
      continue;
    }
    const label = labels[state];
    assert.match(label, /^[A-Z]/, state + ' has a sentence-case label');
    english.context.value = state;
    assert.ok(english.run('badge(value)').includes('>' + label + '</span>'), state);
  }
  assert.deepEqual(missing, []);
  // A value without a label keeps its earlier spaced form instead of an empty badge.
  assert.match(english.run("badge('custom_state')"), />custom state<\/span>/);
});

test('every reviewed contract status has a capability label; required inputs use the list', () => {
  const union = /export type ContractStatus =([\s\S]*?);/.exec(fs.readFileSync('src/action-contracts.ts', 'utf8'))[1],
    statuses = literals(union),
    english = page({capabilityCenter: true}),
    labels = english.run('capabilityLabels');
  assert.ok(statuses.length >= 9);
  for (const status of statuses) assert.ok(Object.hasOwn(labels, status), status);
  // Workflow states that are not capability vocabulary fall back to the shared status labels.
  assert.equal(english.run("capabilityLabel('implemented_unverified')"), 'Implemented, not live-verified');
  assert.equal(english.run("capabilityLabel('constructor')"), 'constructor', 'Prototype names are not labels');
  assert.equal(english.run("uiList(['A', 'B', 'C'])"), 'A, B, and C');
});

// An empty workspace as src/capabilities.ts reads it: documents and the logins this actor reaches (connectionsFor,
// the account resolver every listing uses since SEC-08).
const fakeStore = {documents: () => [], listConnections: () => [], connectionsFor: () => []};
test('the Home capability vocabulary and reporting workflow names match the server', () => {
  const server = workspaceCapabilities(fakeStore, {tenantId: 'tenant-a'}),
    english = page({capabilityCenter: true}),
    features = JSON.parse(english.run('JSON.stringify(capabilityFeatureLabels)')),
    capabilityLabels = JSON.parse(english.run('JSON.stringify(capabilityLabels)'));
  assert.deepEqual(
    Object.fromEntries(Object.entries(features).filter(([id]) => id !== 'meaning')),
    Object.fromEntries(server.features.map(f => [f.id, [f.name, f.coverage]])),
    'web/workspace.js capabilityFeatureLabels follows src/capabilities.ts',
  );
  assert.deepEqual(features.meaning, [server.meaning]);
  for (const [platform, provider] of Object.entries(reportPlatforms)) {
    assert.equal(capabilityLabels['report:' + platform], provider.name + ' reporting', platform);
    assert.equal(
      capabilityLabels['report-kind:' + provider.kind],
      provider.kind + ' context with native metric definitions and source evidence.',
      provider.kind,
    );
  }
});

// OWNER-REVIEWER-QA: the guided presets build some capture names from their level (src/meta-guided-reports.ts and the
// TikTok and Snapchat ones), so no script of the Capabilities page writes them: its labels carry the built names.
test('the capture labels of the Capabilities page are the server’s preset names', () => {
  const route = [...loadRouteRegistry()].find(entry => entry.path === '/capabilities');
  assert.ok(route?.assets?.length, 'the registry lists the Capabilities page’s scripts');
  const names = reportPresets.map(preset => preset.name);
  assert.ok(names.length >= 29, 'the guided presets: ' + names.length);
  // The labels that carry the built names into the page are the server's names.
  const labels = JSON.parse(page({capabilityCenter: true}).run('JSON.stringify(capabilityLabels)')),
    captures = Object.entries(labels).filter(([id]) => id.startsWith('capture:'));
  assert.ok(captures.length > 0);
  for (const [id, name] of captures)
    assert.equal(name, reportPresets.find(preset => 'capture:' + preset.id === id)?.name, id);
});

test('Home renders the capability block with the server’s evidence wording', async () => {
  const server = workspaceCapabilities(fakeStore, {tenantId: 'tenant-a'}),
    dashboard = {connections: [], campaigns: [], capabilities: server};
  const view = page();
  view.context.workspaceCall = async () => dashboard;
  await view.run('renderOverview()');
  const html = view.content.innerHTML,
    start = html.indexOf('<h2>Capabilities and evidence'),
    block = html.slice(start, html.indexOf('</section>', start));
  assert.ok(start > 0, 'en');
  for (const f of server.features) assert.ok(block.includes(f.name), 'en ' + f.name);
  assert.ok(block.includes(server.meaning));
  for (const f of server.features) assert.ok(block.includes('<strong>' + f.name + '</strong><small>' + f.coverage));
  assert.ok(block.includes('>Implemented, not live-verified</span>'));
});

test('AMCP error guidance is shown as written while a provider message stays exactly as the provider wrote it', () => {
  const english = page();
  english.context.owned = {
    code: 'REPORT_PERIODS_FAILED',
    message: 'Every calendar period failed for this source.',
    next_action: 'Review this source’s error, correct its connection or report settings, then retry.',
  };
  assert.deepEqual(JSON.parse(english.run('JSON.stringify(uiOwnedError(owned))')), {
    message: 'Every calendar period failed for this source.',
    nextAction: 'Review this source’s error, correct its connection or report settings, then retry.',
  });
  // The provider's own message is shown literally, even when it happens to equal an AMCP sentence.
  english.context.provider = {
    code: 'PROVIDER_REPORT_FAILED',
    message: 'Every calendar period failed for this source.',
    provider: {code: '40002', message: 'Every calendar period failed for this source.'},
    next_action: 'Reconnect the affected provider account.',
  };
  assert.deepEqual(JSON.parse(english.run('JSON.stringify(uiOwnedError(provider))')), {
    message: 'Every calendar period failed for this source.',
    nextAction: 'Reconnect the affected provider account.',
  });
  english.context.providerOnly = {code: 'X', message: 'AMCP wrapper text', provider: {code: '1'}};
  assert.equal(english.run('uiOwnedError(providerOnly).message'), 'AMCP wrapper text', 'No provider message: literal');
  assert.deepEqual(JSON.parse(english.run('JSON.stringify(uiOwnedError(null))')), {message: '', nextAction: ''});
});

// The failed TikTok source card showed AMCP's guidance and the provider's message; the delivery history printed a failed
// run's AMCP message raw as well.
test('a failed report source renders AMCP guidance and the provider message literally', () => {
  // WEB-07: provider diagnostics are a shell helper (web/workspace.js), shared by Activity and the report builder.
  const source = fs.readFileSync('web/workspace.js', 'utf8'),
    diagnostic = source.slice(
      source.indexOf('function renderSourceDiagnostic(error) {'),
      source.indexOf('const capabilityFeatureLabels'),
    ),
    english = page();
  english.run(diagnostic);
  english.context.owned = {
    code: 'REPORT_PERIODS_FAILED',
    message: 'Every calendar period failed for this source.',
    next_action: 'Review this source’s error, correct its connection or report settings, then retry.',
  };
  const owned = english.run('renderSourceDiagnostic(owned)');
  assert.ok(owned.includes('<p>Every calendar period failed for this source.</p>'), owned);
  assert.ok(
    owned.includes(
      '<p class="source-next-action">Review this source’s error, correct its connection or report settings, then retry.</p>',
    ),
    owned,
  );
  assert.ok(owned.includes('<code>REPORT_PERIODS_FAILED</code>'), 'The code stays literal');
  english.context.native = {
    code: 'PROVIDER_REPORT_FAILED',
    message: 'Every calendar period failed for this source.',
    provider: {code: '40002', message: 'Advertiser <id> has no permission'},
    next_action: 'Reconnect the affected provider account.',
  };
  const native = english.run('renderSourceDiagnostic(native)');
  assert.ok(native.includes('<p>Advertiser &lt;id&gt; has no permission</p>'), 'The provider message is literal');
  assert.ok(native.includes('Reconnect the affected provider account.'), 'AMCP guidance is shown');
  assert.ok(native.includes('<code>40002</code>'));
  // A failed scheduled delivery shows its AMCP message through the same rule.
  assert.match(fs.readFileSync('web/report-delivery.js', 'utf8'), /esc\(uiOwnedError\(s\.error\)\.message\)/);
});
