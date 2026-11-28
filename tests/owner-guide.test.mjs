// DOC-03 (owner decision P12): the primary audience is workspace owners at agencies and in-house teams. Before it, a new
// owner met release-engineering status pages; there was no owner guide. The guide is in English only (owner decision of
// 2026-11-23). These checks hold it to its job: it covers each owner task, it stays in plain language and short (the
// ticket's target is about 1,500 words; the first guide held about 5,000), the names it gives the website's pages and
// controls are the website's own, and its links stay inside the guide or the website, so the members-only Help page
// (tools/help-pages.mjs) can show it as it is.
// always-run: lists the owner guide pages in docs/owner and reads the website's scripts for the names the guide uses
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {markdownAnchors, markdownLinks, parseTarget, resolveLink} from '../tools/docs-links.mjs';
import {frontMatter, stripFrontMatter} from '../tools/docs-front-matter.mjs';

const folder = 'docs/owner',
  pages = fs
    .readdirSync(folder)
    .filter(file => file.endsWith('.md'))
    .sort(),
  // The guide's text, without the front matter every documentation page opens with.
  read = file => stripFrontMatter(fs.readFileSync(file, 'utf8')),
  // The website's own text: the scripts and pages it ships.
  website = fs
    .readdirSync('web')
    .filter(file => /\.(?:js|html)$/.test(file))
    .map(file => fs.readFileSync('web/' + file, 'utf8'))
    .join('\n'),
  // Whether the website writes a name as a whole message: between quotes, backticks or tag brackets.
  written = name => new RegExp('[\'"`>]' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"`<]').test(website);
// What the owner guide must cover (DOC-03): connecting accounts, readiness, paused launches through review, reports and
// exports, the measurement hub, recovery, team and clients, privacy and retention, and what stays owner-run.
const topics = [
  'README.md',
  'connect.md',
  'readiness.md',
  'campaigns.md',
  'results.md',
  'measurement.md',
  'recovery.md',
  'team.md',
  'privacy.md',
  'owner-run.md',
];
// The website's names the guide uses, as the website writes them. The names test holds this list complete: every bold
// or italic name of the guide that the website writes as a whole message is here.
const labels = [
  'Help',
  'Workspace settings',
  'Pause all writes',
  'Connections',
  'Connect',
  'Connection result',
  'Manage',
  'Save selection',
  'Save and check access',
  'Resource write access',
  'Save write access',
  'Administrator setup required',
  '+ Connect another',
  'Make default',
  'Reauthorize',
  'Reauthorization required',
  'Declined permissions',
  'Disconnect',
  'AI connectors',
  'Home',
  'Account readiness',
  'Accounts and their readiness',
  'Check account',
  'Prerequisites',
  'Capabilities',
  'Capabilities and evidence',
  'Technical details',
  'Implemented, not live-verified',
  'Campaigns',
  'Create paused campaign plan',
  'Check prerequisites again',
  'Approve this complete plan',
  'Save plan approval',
  'Run the approved plan',
  'Prepare again',
  'Read-back evidence',
  'Account spending policy',
  'Allow activation after review',
  'Allow deletion after review',
  'Report builder',
  'Pull report',
  'Recommendations',
  'Save report',
  'Download CSV',
  'Export now to Google Sheets',
  'Deliver complete reports only',
  'Allow clearly marked partial reports',
  'Reporting',
  'Schedules',
  'Evidence & analysis',
  'Unconfirmed Google Sheets delivery',
  'Report file downloads',
  'Measurement',
  'Measurement evidence ledger',
  'Observed',
  'Unknown',
  'Unavailable',
  'Not applicable',
  'Inspect a sanitized event trace',
  'Operations',
  'Monitoring inbox',
  'Audit activity',
  'Check the provider (read-only)',
  'Accept as applied',
  'Prepare support bundle',
  'Your account',
  'Workspace members',
  'Workspace security',
  'Confirm it’s you',
  'Clients & templates',
  'Working client',
  'Client access sets',
  'Retention',
  'Delete your account',
  'Privacy',
];

/** A line of a former section's anchors (`<a id="..."></a>`), which keeps an old address: markup, not prose. */
const anchorLine = /^(?:<a id="[^"]+"><\/a>)+$/gm;
/** The words of a page's prose: Markdown markers (list numbers, table pipes, heading marks) are not words. */
const words = file =>
  read(file)
    .replace(anchorLine, '')
    .split(/\s+/)
    .filter(word => word && !/^(?:\||[-*]|\d+\.|#+|\|?(?:---\|)+)$/.test(word)).length;

test('the owner guide covers each owner task', () => {
  assert.deepEqual(pages, [...topics].sort());
  // Privacy is designed to the GDPR and the KSA PDPL (owner decision P3), said as not legal advice.
  assert.match(read(folder + '/privacy.md'), /GDPR/);
  assert.match(read(folder + '/privacy.md'), /PDPL/);
  assert.match(read(folder + '/privacy.md'), /not legal advice/);
  // The entry points lead to it: the repository README and the documentation map.
  const target = folder + '/README.md';
  assert.ok(
    markdownLinks(read('README.md')).some(link => resolveLink('README.md', link.target.split('#')[0]) === target),
    'README.md links ' + target,
  );
  assert.ok(
    markdownLinks(read('docs/README.md')).some(
      link => resolveLink('docs/README.md', link.target.split('#')[0]) === target,
    ),
    'docs/README.md links ' + target,
  );
  // Every page says what it is: a current page for workspace owners (tools/docs-front-matter.mjs).
  for (const file of pages.map(page => folder + '/' + page))
    assert.deepEqual(frontMatter(fs.readFileSync(file, 'utf8')).data, {status: 'current', tier: 'owner'}, file);
});

// The first guide held about 5,000 words, a long read for the owner it addresses; the ticket's target is about 1,500.
// The detail it dropped moved to the operator tier (docs/operations/OWNER-TASKS.md) and to the guides it named.
test('the guide stays at about 1,500 words', () => {
  const total = pages.reduce((sum, page) => sum + words(folder + '/' + page), 0);
  assert.ok(total <= 1650, 'the guide has ' + total + ' words; its target is about 1,500');
  assert.ok(total >= 1200, 'the guide has ' + total + ' words: is a task missing?');
  assert.ok(fs.existsSync('docs/operations/OWNER-TASKS.md'), 'the owner tasks keep their operator steps');
});

test('the guide names the website’s pages and controls by their own names', () => {
  const guide = pages.map(page => read(folder + '/' + page)).join('\n');
  for (const label of labels) {
    assert.ok(written(label), 'The website no longer has "' + label + '": update docs/owner/ to the name it uses now.');
    assert.ok(guide.includes(label), 'the guide uses "' + label + '"');
  }
  // The list is complete: a bold or italic website name in the guide is checked too. A bold lead-in that ends its own
  // sentence ("**Plan.**", "**One switch stops everything:**") is the guide's wording, not a name.
  const named = new Set(
    [...guide.matchAll(/\*\*([^*]+?)\*\*|(?<!\*)\*([^*\s][^*]*?)\*(?!\*)/g)]
      .map(m => (m[1] ?? m[2]).trim())
      .filter(span => !/[.:]$/.test(span))
      .flatMap(span => span.split(' → '))
      .filter(name => written(name)),
  );
  assert.deepEqual([...named].filter(name => !labels.includes(name)).sort(), []);
});

test('the guide stays in plain language: no tool names, codes, environment names, register IDs or batch notes', () => {
  for (const file of pages.map(page => folder + '/' + page)) {
    const text = read(file).replace(/\]\([^)]*\)/g, ']');
    for (const [pattern, what] of [
      [/\bamcp_[a-z_]+/, 'an MCP tool name'],
      [/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/, 'an error code or environment variable'],
      [/\b(?:[A-Z]{2,4}-\d{2}|B\d{2}|[DPRQ]\d{1,2})\b/, 'a review register, package or decision ID'],
      [/\bbatch \d+/i, 'a batch note'],
      [/\b[0-9a-f]{7,40}\b/, 'a commit hash'],
    ])
      assert.doesNotMatch(text, pattern, file + ' contains ' + what);
  }
});

// The review of wave 4c: condensing the guide dropped most of its section headings (connect.md#several-logins, ...),
// which wave 4b had published, so a link to one from outside the repository opened its page at the top. Each page keeps
// every anchor it had, as a heading or as a former section's anchor before the text that holds that section now.
test('every section anchor the guide had before it was condensed still opens its page', () => {
  const former = JSON.parse(fs.readFileSync('tests/fixtures/owner-guide-anchors.json', 'utf8')).pages;
  assert.deepEqual(Object.keys(former).sort(), pages.map(page => folder + '/' + page).sort());
  for (const [file, anchors] of Object.entries(former)) {
    const text = fs.readFileSync(file, 'utf8'),
      now = markdownAnchors(text);
    for (const anchor of anchors) assert.ok(now.has(anchor), file + '#' + anchor + ' resolves');
    // A former section's anchors are the ones the page had: the line keeps old addresses and invents none.
    const kept = [...read(file).matchAll(anchorLine)].flatMap(m => [...m[0].matchAll(/id="([^"]+)"/g)].map(a => a[1]));
    for (const anchor of kept) assert.ok(anchors.includes(anchor), file + ': ' + anchor + ' is no former anchor');
  }
});

// The members-only Help page shows the guide on the website (DOC-03), where a link can only open another part of the
// guide or a page of the website: a link to another page of the guide, or to a page of amcp.shop.
test('the guide links only to its own pages and to pages of the website', () => {
  for (const file of pages.map(page => folder + '/' + page))
    for (const link of markdownLinks(read(file))) {
      const target = parseTarget(link.target);
      if (target.kind === 'external') {
        assert.match(link.target, /^https:\/\/amcp\.shop\/[a-z-]+$/, file + ' links ' + link.target);
        continue;
      }
      const resolved = target.kind === 'section' ? file : resolveLink(file, target.file);
      assert.ok(
        path.posix.dirname(resolved) === path.posix.dirname(file) && pages.includes(path.posix.basename(resolved)),
        file + ' links ' + link.target + ', outside the guide',
      );
    }
});
