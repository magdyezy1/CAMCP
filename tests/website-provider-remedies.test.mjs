// Package r25-m0-live, the lead's review of 2026-11-15, S2-1. WEB-03 (tests/fixtures/website-remedy.mjs): a remedy written for an
// MCP client is never shown to a person. A provider's refusal of a report reaches the website in two places, and this file runs
// both with the page's own code:
//  - the Reporting Overview's source card (web/workspace.js renderSourceDiagnostic), which shows the server's `next_action` as it
//    is written, so a provider remedy that reaches it must already be worded for people;
//  - the evidence page's capture_preset feedback (web/evidence-workflows.js, through errorMessage in web/app.js), which replaces a
//    remedy written for an MCP client with the wording of its category: for a report, "Narrow it ... or try again later".
// LinkedIn's remedy for an empty answer named a tool and an action, so the card showed MCP-client text, and the evidence page
// showed "Narrow it" where the remedy says to widen the window. TikTok's remedy for a page-count refusal (r25-hotfix) named
// `details.page_facts.rule` and reached the card the same way. Both are now worded for people, and what they say reaches both pages
// as written. The errors and facts below are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';
import {MirrorError, errorResult, providerDataCodes} from '../dist/src/errors.js';
import {reportSourceError} from '../dist/src/report-errors.js';
import {providerRemedies, remedyNamesCode} from '../dist/src/provider-remedies.js';
import {tiktokPageCountMessage} from '../dist/src/tiktok-report-pagination.js';

const app = readFileSync('web/app.js', 'utf8'),
  workspace = readFileSync('web/workspace.js', 'utf8'),
  presentationSource = app.slice(app.indexOf('function requestError('), app.indexOf("const content = $('#content')")),
  diagnosticSource = workspace.slice(
    workspace.indexOf('function renderSourceDiagnostic(error) {'),
    workspace.indexOf('const capabilityFeatureLabels'),
  );
const esc = value =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The page's own presentation code (web/localization.js, the error layer of web/app.js, the source card) in a VM. */
function page() {
  const element = () => ({
    innerHTML: '',
    textContent: '',
    dataset: {},
    addEventListener() {},
    querySelector: () => element(),
    querySelectorAll: () => [],
    setAttribute() {},
    getAttribute: () => null,
  });
  const context = createContext({
    Intl,
    Date,
    URL,
    URLSearchParams,
    structuredClone,
    CSS: {escape: String},
    location: {pathname: '/evidence', search: '', hash: ''},
    history: {replaceState() {}, pushState() {}},
    document: {
      activeElement: null,
      addEventListener() {},
      querySelector: () => element(),
      querySelectorAll: () => [],
      getElementById: () => element(),
      createElement: () => element(),
    },
    $: () => element(),
    content: element(),
    esc,
    date: String,
    toast() {},
    session: {authenticated: true, id: 'person-a', workspaceRole: 'owner', csrf: 'csrf'},
    platforms: [],
    navigationGeneration: 1,
    identityGeneration: 1,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    crypto: {randomUUID: () => '11111111-1111-4111-8111-111111111111'},
  });
  const run = source => new Script(source).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  run(presentationSource);
  run(diagnosticSource);
  return {context, run};
}

const tiktokFacts = rule => ({page: 1, page_size: 7, total_number: 7, total_page: 1, list_length: 7, rule});
const cases = {
  linkedin: {
    source: {platform: 'linkedin', account_id: '100', connection_id: 'synthetic'},
    error: () =>
      new MirrorError(
        'REPORT_EMPTY_AMBIGUOUS',
        'LinkedIn returned no rows. No activity and missing reporting access cannot be distinguished; no zero-performance evidence was saved.',
        {},
        502,
      ),
    says: [/Widen the window within LinkedIn’s limit/, /tell no activity from no access/],
  },
  tiktok: {
    source: {platform: 'tiktok', account_id: '100', connection_id: 'synthetic'},
    error: () =>
      new MirrorError('REPORT_INCOMPLETE', tiktokPageCountMessage, {page_facts: tiktokFacts('page_not_echoed')}, 502),
    says: [
      /Retrying the same request returns the same answer/,
      /Report these details to support, or narrow the request/,
    ],
  },
  // Package r12-fix, item 3: Snapchat's remedy for a stats answer whose timestamp AMCP refused, and X's for an entity whose parent
  // is in neither list. Both are deterministic refusals, and both name what failed in words (no snake_case name, which the page's
  // classifier takes for an MCP client's argument).
  snapchat: {
    source: {platform: 'snapchat', account_id: '1', connection_id: 'synthetic'},
    error: () =>
      new MirrorError(
        'REPORT_DATE_MISMATCH',
        'Snapchat returned an invalid native report timestamp.',
        {timestamp_field: 'finalized_data_end_time'},
        400,
      ),
    says: [
      /missing or invalid finalization time for its non-conversion data/,
      /Retrying the same report returns the same answer/,
      /Report these details to support\./,
    ],
  },
  x: {
    source: {platform: 'x', account_id: '1', connection_id: 'synthetic'},
    error: () =>
      new MirrorError(
        'REPORT_ACCOUNT_MISMATCH',
        'X did not list the line item of {count} of this account’s promoted tweets among the account’s own line items, so their ownership could not be proven.',
        {parent_kind: 'line item', entities_affected: 2},
        502,
        false,
        {count: 2},
      ),
    says: [
      /could not be found among the account’s own objects/,
      /This check protects ownership/,
      /Retrying will not help/,
    ],
  },
};

test('a provider remedy for a provider-data code, which the source card shows as written, is worded for people', () => {
  const agentDirected = page().run('agentDirected'),
    reaching = providerRemedies.filter(rule => [...providerDataCodes].some(code => remedyNamesCode(rule.codes, code)));
  // Today these are LinkedIn's rule for an empty answer and TikTok's for a page-count refusal; a provider that adds another is
  // held to the same rule.
  assert.ok(reaching.length >= 2, 'rules that reach the card: ' + reaching.length);
  for (const rule of reaching)
    assert.equal(agentDirected(rule.remedy.action), false, 'Written for an MCP client: ' + rule.remedy.action);
});

for (const [name, c] of Object.entries(cases))
  test(`en: ${name}'s remedy reaches the source card and the evidence page as written, in no MCP client's words`, () => {
    const p = page(),
      agentDirected = p.run('agentDirected'),
      server = errorResult(c.error(), 'synthetic-reference-0001', 0),
      remedy = server.error.remedy.action,
      shown = remedy;
    assert.ok(shown, 'a remedy to show');
    for (const pattern of c.says) assert.match(remedy, pattern);
    // The classifier of the page itself: this text is for a person, so neither page replaces it.
    assert.equal(agentDirected(remedy), false, 'Written for an MCP client: ' + remedy);
    // Path 1: the Reporting Overview's source card, from the diagnostic the server builds for the source.
    const diagnostic = JSON.parse(JSON.stringify(reportSourceError(c.error(), c.source)));
    assert.equal(diagnostic.next_action, remedy, 'the card carries the remedy');
    const card = p.run('renderSourceDiagnostic')(diagnostic);
    assert.ok(card.includes('<p class="source-next-action">' + esc(shown) + '</p>'), card);
    // Path 2: the evidence page's feedback after capture_preset, from the refusal as the website receives it.
    const error = p.context.requestError(server),
      parts = p.context.errorParts(error),
      text = p.context.errorMessage(error);
    assert.equal(parts.remedy, shown, 'the page shows the remedy, not the wording of its category');
    assert.ok(text.includes(shown));
    // Not the report category's fallback ("Narrow it ... or try again later"), whatever the remedy says to do.
    const fallback = p.run('websiteCategoryRemedies').report;
    assert.equal(text.includes(fallback), false, 'the category fallback is shown');
    assert.equal(agentDirected(parts.remedy), false);
    if (name === 'linkedin') {
      // The remedy says to widen the window: no page may tell the person to narrow it, or to retry.
      assert.doesNotMatch(card + ' ' + text, /Narrow|Retry the report|try again later/i);
    } else {
      // A refusal a retry cannot help never reads "try again later".
      assert.doesNotMatch(card + ' ' + text, /try again later|Retry the report/i);
    }
  });

// Package r25-m2-refusal (L1-08, WEB-03): a parameter refusal TikTok declared in an HTTP 200 answer is rejected, and its remedy
// is AMCP's closed words, the same for an agent and for a person. The error is the one the review raises for it (details as
// src/write-rejection.ts marks them), with TikTok's own sentence, which says which parameter, in the details only.
const rejectedParameterRefusal = () =>
  new MirrorError(
    'PLATFORM_ERROR',
    'Platform reported an unsuccessful result: {refusal}.',
    {
      upstream: {code: 40002, message: 'Your budget must be $50 or more.', request_id: 'synthetic', data: {}},
      provider_message: 'Your budget must be $50 or more.',
      provider_errors: [{code: 40002}],
      http_status: 200,
      request_id: 'synthetic',
      layer: 'unknown',
      provider_code: 40002,
      submission: 'rejected',
      review_id: '11111111-1111-4111-8111-111111111111',
      key_retired: true,
    },
    502,
    false,
    {refusal: 'code 40002'},
  );

test(`en: the remedy of a rejected TikTok parameter refusal reaches a person as written, in no MCP client's words`, () => {
  const p = page(),
    agentDirected = p.run('agentDirected'),
    server = errorResult(rejectedParameterRefusal(), 'synthetic-reference-0003', 0),
    remedy = server.error.remedy.action,
    shown = remedy;
  assert.ok(shown, 'a remedy to show');
  assert.match(remedy, /^TikTok refused a parameter of this request and applied nothing/);
  // The classifier of the page itself: this text is for a person, so the page does not replace it.
  assert.equal(agentDirected(remedy), false, 'Written for an MCP client: ' + remedy);
  const error = p.context.requestError(server),
    parts = p.context.errorParts(error),
    text = p.context.errorMessage(error);
  assert.equal(parts.remedy, shown, 'the page shows the remedy, not the wording of its category');
  assert.ok(text.includes(shown));
  assert.equal(agentDirected(parts.remedy), false);
  // Not the category's own wording ("request"), which the page uses for a remedy written for an MCP client.
  const fallback = p.run('websiteCategoryRemedies').request;
  assert.equal(text.includes(fallback), false, 'the category fallback is shown');
  // TikTok's own sentence is never part of what the remedy says.
  assert.equal(shown.includes('$50'), false);
  // The words of the remedy: TikTok, AMCP and the untrusted marking are all named.
  for (const word of ['TikTok', 'AMCP', 'untrusted']) assert.ok(shown.includes(word), word);
});

// r25-live63-fixes (item 4): Snapchat's pixel refusal was worded for a plan's blocked step only. The server's remedy names recover_step, so the page
// replaces it with its own words, and those now cover a review prepared directly as well as a campaign plan, as the page's WRITE_REJECTED words do.
test(`en: the page's own words for Snapchat's pixel refusal cover a new review and a campaign plan's blocked step`, () => {
  const p = page(),
    server = errorResult(
      new MirrorError(
        'SNAPCHAT_PIXEL_NOT_OWNED',
        'Snapchat accepts only pixels owned by this ad account.',
        {pixel_ids: ['pixel-x'], owned_pixel_ids: ['pixel-own']},
        400,
      ),
      'synthetic-reference-0004',
      0,
    ),
    parts = p.context.errorParts(p.context.requestError(server));
  assert.equal(
    p.run('agentDirected')(server.error.remedy.action),
    true,
    'the server remedy is written for an MCP client',
  );
  assert.match(parts.remedy, /^Nothing was sent\. Prepare a new review with a pixel this ad account owns/);
  assert.match(parts.remedy, /in a campaign plan, correct the blocked step with it/);
  assert.match(parts.remedy, /Snapchat Business Manager/);
  assert.equal(p.run('agentDirected')(parts.remedy), false, 'the page’s words are for a person');
});

// r25-live63-fixes (item 2): a write the provider refuses because the ad account's own status forbids changes. The page words it by the
// provider-error layer (account_state): the account's administrator or billing owner resolves it in the provider's own Ads Manager, and
// reconnecting the login, which the permission layer asks for, does not help.
test(`en: the page's own words for an ad account the provider will not let anyone change name its administrator and billing, and ask for no reconnect`, () => {
  const p = page(),
    server = errorResult(
      new MirrorError(
        'PROVIDER_ACCOUNT_NOT_WRITABLE',
        'Platform returned HTTP 403',
        {layer: 'account_state', provider_code: 200, provider_subcode: 2490592, http_status: 403, upstream: {}},
        403,
      ),
      'synthetic-reference-0005',
      0,
    ),
    parts = p.context.errorParts(p.context.requestError(server));
  assert.equal(parts.remedy, p.run('providerLayerRemedies').account_state);
  assert.match(parts.remedy, /administrator or billing owner/);
  assert.match(parts.remedy, /reconnecting the login does not help/);
  assert.doesNotMatch(parts.remedy, /Connections page|grant/);
  assert.equal(p.run('agentDirected')(parts.remedy), false, 'the page’s words are for a person');
});
