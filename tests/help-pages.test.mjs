// DOC-03 (owner instruction of 2026-10-24: "DOCS AND HELP ARE MEMBERS ONLY"): the website had no help and no link to
// documentation, so an owner met the guide only on GitHub. tools/help-pages.mjs turns the owner guide into an escaped
// HTML fragment at build time for the members-only /help page. These checks hold it to what the page may show: the
// committed file is the guide as it is now, every character is escaped, only headings, paragraphs, lists, tables,
// emphasis and links reach the page, no script, style or event attribute can, and a link opens another part of the
// guide or a page of the website.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  guideBlocks,
  guideOrder,
  helpFile,
  helpGuideProblems,
  helpGuideText,
  sitePath,
  staticPages,
} from '../tools/help-pages.mjs';
import {loadRouteRegistry} from '../tools/check-routes.mjs';
import {removeTestDirectory} from '../dist/tests/temp.js';

const committed = JSON.parse(fs.readFileSync(helpFile, 'utf8'));
const allowedTags = new Set([
  'div',
  'section',
  'h2',
  'h3',
  'h4',
  'p',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
]);
for (const tag of ['th', 'td', 'strong', 'em', 'code', 'a']) allowedTags.add(tag);
const allowedAttributes = new Set([
  'class',
  'id',
  'href',
  'lang',
  'dir',
  'data-help-language',
  'aria-labelledby',
  'scope',
]);

/** A temporary repository with the guide and the route registry the links are checked against. */
function tree(t, pages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'amcp-help-pages-'));
  t.after(() => removeTestDirectory(root, 'amcp-help-pages-'));
  fs.mkdirSync(path.join(root, 'docs/owner'), {recursive: true});
  fs.mkdirSync(path.join(root, 'web'), {recursive: true});
  fs.copyFileSync('web/routes.js', path.join(root, 'web/routes.js'));
  for (const [file, text] of Object.entries(pages)) fs.writeFileSync(path.join(root, 'docs/owner', file), text);
  return root;
}
const front = '---\nstatus: current\ntier: owner\n---\n\n';

test('the committed fragment is the owner guide as it is now', () => {
  assert.deepEqual(helpGuideProblems('.'), []);
  assert.equal(helpGuideText('.'), fs.readFileSync(helpFile, 'utf8').replaceAll('\r\n', '\n'));
  assert.equal(committed.generator, 'tools/help-pages.mjs');
  assert.deepEqual(Object.keys(committed.languages), ['en']);
  // Every page is a source, with its digest.
  const order = guideOrder('.');
  assert.equal(order[0], 'README.md');
  assert.deepEqual(
    Object.keys(committed.sources),
    order.map(p => 'docs/owner/' + p),
  );
  for (const digest of Object.values(committed.sources)) assert.match(digest, /^sha256:[0-9a-f]{64}$/);
});

test('the fragment holds only the guide’s own markup: no script, style, event attribute or unknown element', () => {
  const {html} = committed.languages.en;
  assert.ok(html.startsWith('<div class="help-guide-language" lang="en" dir="'));
  assert.match(html, / dir="ltr"/);
  for (const m of html.matchAll(/<\/?([a-z0-9]+)([^>]*)>/g)) {
    assert.ok(allowedTags.has(m[1]), '<' + m[1] + '>');
    for (const attribute of m[2].matchAll(/\s([a-z-]+)="([^"]*)"/g)) {
      assert.ok(allowedAttributes.has(attribute[1]), attribute[1]);
      assert.doesNotMatch(attribute[2], /[<>]/);
    }
    // Nothing but attributes in quotes: no bare attribute, no event handler, no style.
    assert.equal(m[2].replace(/\s[a-z-]+="[^"]*"/g, ''), '', m[0]);
  }
  assert.doesNotMatch(html, /<script|<style|javascript:|\son[a-z]+=|style=/i);
  // The text is escaped: an apostrophe of the guide is an entity, never markup.
  assert.match(html, /clients&#39; ad accounts/);
  // Every heading has an id, and every page is a section named by its title.
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const id of ids) assert.match(id, /^help-en-[a-z-]+(?:-\d+)?$/);
  assert.equal((html.match(/<section /g) ?? []).length, guideOrder('.').length);
});

test('every link opens a heading of the guide or a page of this website', () => {
  const routes = [...loadRouteRegistry().map(entry => entry.path), ...staticPages],
    {html} = committed.languages.en,
    ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])),
    links = [...html.matchAll(/<a href="([^"]+)">/g)].map(m => m[1]);
  assert.ok(links.length >= 10, 'the start page links every task');
  for (const href of links)
    if (href.startsWith('#')) assert.ok(ids.has(href.slice(1)), href);
    else {
      assert.ok(routes.includes(href), href);
      assert.doesNotMatch(href, /^\/\/|^[a-z]+:/i, 'a same-site address');
    }
  assert.equal(sitePath('https://amcp.shop/privacy', ['/privacy']), '/privacy');
  for (const target of [
    'https://amcp.shop/unknown',
    'https://amcp.shop/privacy?lang=ar',
    'https://amcp.shop/privacy?next=x',
    'https://amcp.shop/privacy#top',
    'https://user@amcp.shop/privacy',
    'https://amcp.shop.example/privacy',
    'https://example.com/privacy',
  ])
    assert.equal(sitePath(target, ['/privacy']), undefined, target);
});

test('the generator escapes every character and refuses what the Help page cannot show', t => {
  const page = text => ({'README.md': front + '# Guide\n\n' + text + '\n'});
  const html = root => JSON.parse(helpGuideText(root)).languages.en.html;
  // A page escapes markup as text.
  const root = tree(
    t,
    page('Use <script>alert(1)</script> & "quotes" in **bold** and *one* `code` [Privacy](https://amcp.shop/privacy).'),
  );
  const out = html(root);
  assert.ok(
    out.includes('Use &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; in <strong>bold</strong>'),
  );
  assert.ok(out.includes('<em>one</em> <code>code</code> <a href="/privacy">Privacy</a>.'));
  assert.doesNotMatch(out, /<script/);
  // What the page cannot show, or a link that would leave the guide and the website, stops the generator.
  for (const [text, reason] of [
    ['```\ncode\n```', /headings, paragraphs, lists, tables/],
    ['> a quote', /headings, paragraphs, lists, tables/],
    ['<b>raw</b>', /headings, paragraphs, lists, tables/],
    ['![image](a.png)', /headings, paragraphs, lists, tables/],
    ['- one\n  - nested', /no nested lists/],
    ['1. one\n3. three', /counts 1, 2, 3/],
    ['[deploy](../DEPLOY-RAILWAY.md)', /no page of this guide/],
    ['[a site](https://example.com/)', /opens the guide or a page of this website/],
    ['[a page](https://amcp.shop/not-a-page)', /opens the guide or a page of this website/],
    ['[a section](#nowhere)', /names no heading/],
    ['| a | b |\n| c | d |', /header row and a separator row/],
    ['# A second title', /one "# " title/],
  ]) {
    fs.writeFileSync(path.join(root, 'docs/owner/README.md'), front + '# Guide\n\n' + text + '\n');
    assert.match(helpGuideProblems(root).join('\n'), reason, text);
  }
});

test('a link to a section opens that heading; a changed page makes the fragment stale until it is written', t => {
  const root = tree(t, {
    'README.md':
      front + '# Guide\n\n1. [Team](team.md)\n2. [Roles](team.md#roles)\n3. [Café](team.md#caf%C3%A9-hours)\n',
    'team.md':
      front + '# Team\n\n## Roles\n\n| Role | Can |\n|---|---|\n| Owner | Everything |\n\n## Café hours\n\nText.\n',
  });
  assert.match(helpGuideProblems(root)[0], /out of date/);
  assert.deepEqual(helpGuideProblems(root, {write: true}), []);
  assert.deepEqual(helpGuideProblems(root), []);
  const {en} = JSON.parse(fs.readFileSync(path.join(root, helpFile), 'utf8')).languages;
  assert.ok(
    en.html.includes('<a href="#help-en-team">Team</a>') && en.html.includes('<a href="#help-en-team-1">Roles</a>'),
  );
  // A percent-encoded fragment names its heading by the decoded text.
  assert.ok(en.html.includes('<a href="#help-en-team-2">Café</a>'), 'an encoded heading anchor resolves');
  assert.ok(
    en.html.includes('<th scope="col">Role</th>') && en.html.includes('<th scope="row">Owner</th><td>Everything</td>'),
  );
  fs.appendFileSync(path.join(root, 'docs/owner/team.md'), '\nA new line.\n');
  assert.match(helpGuideProblems(root)[0], /generated\/help-guide\.json is out of date/);
  // A page the start page does not link has no place in the guide.
  fs.writeFileSync(path.join(root, 'docs/owner/extra.md'), front + '# Extra\n');
  assert.match(helpGuideProblems(root)[0], /does not link docs\/owner\/extra\.md/);
  assert.equal(guideBlocks(front + '# T\n\nText\non two lines.\n')[1].text, 'Text on two lines.');
});

// The review of wave 4c: condensing the guide dropped section headings that wave 4b had published, so each page keeps
// their anchors on a line of its own (tests/owner-guide.test.mjs). The Help page shows nothing for that line, a guide
// link to one of its anchors opens the heading above it, and every other HTML stays refused.
test('a former section anchor shows nothing on the Help page, and a link to it opens the heading above it', t => {
  const root = tree(t, {
    'README.md': front + '# Guide\n\n1. [Old section](team.md#old-roles)\n',
    'team.md':
      front + '# Team\n\n## Roles\n\n<a id="old-roles"></a><a id="old-members"></a>\n\nOwners do everything.\n',
  });
  assert.deepEqual(helpGuideProblems(root, {write: true}), []);
  const {en} = JSON.parse(fs.readFileSync(path.join(root, helpFile), 'utf8')).languages;
  assert.ok(en.html.includes('<a href="#help-en-team-1">Old section</a>'));
  assert.ok(en.html.includes('<h3 id="help-en-team-1">Roles</h3><p>Owners do everything.</p>'));
  assert.doesNotMatch(en.html, /old-roles|old-members/);
  for (const [text, reason] of [
    ['## Roles\n<a id="old"></a>\n\nText.', /stands alone, between blank lines/],
    ['## Roles\n\n<a id="old"></a>\nText.', /stands alone, between blank lines/],
    ['## Roles\n\n<a id="roles"></a>\n\nText.', /the anchor "roles" repeats an anchor of the page/],
    ['## Roles\n\n<a id="old-roles"></a><a id="old-roles"></a>\n\nText.', /repeats an anchor of the page/],
    ['## Roles\n\n<a id="old-roles"></a> and text\n\nText.', /headings, paragraphs, lists, tables/],
    ['## Roles\n\n<a id="old-roles" class="x"></a>\n\nText.', /headings, paragraphs, lists, tables/],
    ['## Roles\n\n<a name="old-roles"></a>\n\nText.', /headings, paragraphs, lists, tables/],
  ]) {
    fs.writeFileSync(path.join(root, 'docs/owner/team.md'), front + '# Team\n\n' + text + '\n');
    assert.match(helpGuideProblems(root).join('\n'), reason, text);
  }
  // A page still starts with its title.
  fs.writeFileSync(path.join(root, 'docs/owner/team.md'), front + '<a id="old-roles"></a>\n\n# Team\n');
  assert.match(helpGuideProblems(root).join('\n'), /starts with its "# " title/);
});

test('the guide’s tables reflow at phone widths instead of widening the Help page', () => {
  // WCAG 1.4.10: below 720px a review table keeps 30rem, and each of its cells 10rem, the minimum width of a data table
  // that sits in a scrolling region (web/workflows.css). The guide's two-column tables sit in the page itself, so /help
  // scrolled sideways (520 of 320 and 375 CSS pixels in the wave 4c browser qualification) until the guide's tables
  // and their cells were let go of those minimums.
  const css = fs.readFileSync('web/workflows.css', 'utf8');
  assert.match(css, /@media \(max-width: 720px\) \{\s*\.review-table \{\s*min-width: 30rem;/);
  assert.match(css, /\n\.help-guide \.review-table,\n\.help-guide \.review-table td \{\n {2}min-width: 0;\n\}/);
  // The guide reaches the page inside the element that rule names, for a member (server/help-routes.ts).
  assert.match(fs.readFileSync('server/help-routes.ts', 'utf8'), /<div id="help-guide" class="help-guide" hidden>/);
  let tables = 0;
  for (const table of committed.languages.en.html.matchAll(/<table([^>]*)>/g)) {
    tables++;
    // Every table of the guide takes the review table's style, so the rule above reaches it, and none sits in a
    // scrolling region of its own.
    assert.equal(table[1], ' class="review-table"');
  }
  assert.ok(tables >= 2, String(tables));
  assert.doesNotMatch(JSON.stringify(committed.languages), /data-scroll|role=\\"region\\"/);
});
