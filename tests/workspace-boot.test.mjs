// The workspace's boot (web/app.js): who is signed in is asked first, and the files of a page start once the session
// says this person may open it. R25 en-only (owner, 2026-11-23): the interface is English, so boot never reads a stored
// language, never asks for a catalog and never fetches one for the page: these two tests held that order together with
// the shell chunk of the Arabic catalog (tests/web-locale-chunks.test.mjs, now deleted); the English half is here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Script, createContext} from 'node:vm';

/** The workspace's boot at a page, answering /api/session with `answer`; the page's files are recorded. */
function boot(pathname, answer, available = () => true) {
  const app = fs.readFileSync('web/app.js', 'utf8'),
    start = app.indexOf('(async () => {\n  // All deferred feature scripts'),
    code = app.slice(start, app.indexOf('})();', start) + 5),
    events = [];
  const context = createContext({
    document: {readyState: 'complete', body: {classList: {contains: () => false}}},
    location: {hash: '', pathname},
    pageAssetsFor: path => (path === '/settings' ? ['owner-operations.js', 'account-approvals.js'] : []),
    loadPageAsset: async file => events.push('script ' + file),
    // A boot that reads a stored language or asks for a catalog shows up as an event the tests below refuse.
    pageLocaleChunks: () => ['workspace', 'owner-operations', 'account-approvals'],
    uiPrefetchChunks: chunks => events.push('chunks ' + chunks.join(' ')),
    initializeUILocale: async () => events.push('catalog requested'),
    applyUILocale: () => {},
    routeAvailable: (path, who) => available(path, who),
    api: async path => {
      events.push('request ' + path);
      return answer;
    },
    refresh: async () => events.push('render'),
    fragmentTarget: () => null,
  });
  const running = new Script(code).runInContext(context);
  return {events, context, running};
}

test('the workspace asks who is signed in, and a signed-in page’s files start as soon as the session answers', async () => {
  const f = boot('/settings', {authenticated: true});
  await f.running;
  assert.deepEqual(
    f.events,
    ['request /api/session', 'script owner-operations.js', 'script account-approvals.js', 'render'],
    'Everything the first page needs starts before the page renders, and nothing asks for a language',
  );
  assert.equal(f.context.session.authenticated, true);
});

test('a signed-out or out-of-scope visitor downloads no page files (regression: they started before the session answered)', async () => {
  // Signed out at a signed-in page, and a test account at a page outside its scope: only the session is requested,
  // and the page still renders (the sign-in or scope notice).
  for (const f of [
    boot('/settings', {authenticated: false}),
    boot('/settings', {authenticated: true, testAccount: true}, (path, who) => !who.testAccount),
  ]) {
    await f.running;
    assert.deepEqual(f.events, ['request /api/session', 'render']);
  }
});
