// always-run: the website's sentences are read from the server/ sources
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError, errorResult} from '../dist/src/errors.js';
import {accountWorkflowFixture} from './fixtures/account-workflows-ui.mjs';
import {sourceSentences} from './helpers/source-sentences.mjs';
// The sentences the website's own server modules write through a call or a `new` (tests/helpers/source-sentences.mjs): the
// account, sign-in, discovery, OAuth, media, session and workspace routes and stages. Each is shown by the website's error
// display below.
const owned = sourceSentences([
  'server/account-routes.ts',
  'server/account-security.ts',
  'server/asset-discovery.ts',
  'server/google-account-discovery.ts',
  'server/google-reauthorization.ts',
  'server/http-app.ts',
  'server/media-source-routes.ts',
  'server/password-hashes.ts',
  'server/platform-oauth.ts',
  'server/social-signin.ts',
  'server/user-accounts.ts',
  'server/web-store.ts',
  'server/website.ts',
  'server/access-routes.ts',
  'server/activity-routes.ts',
  'server/connection-routes.ts',
  'server/mcp-consent-routes.ts',
  'server/mcp-token-routes.ts',
  'server/page-routes.ts',
  'server/platform-routes.ts',
  'server/report-download-routes.ts',
  'server/session-routes.ts',
  'server/website-connections.ts',
  'server/website-gates.ts',
  'server/workspace-routes.ts',
]);
test('the website sources are read: the formatter below has their sentences to show', () => {
  assert.ok(owned.size > 150, 'sentences read: ' + owned.size);
});
test('actual en formatter translates every selected website sentence and retains original authority and native data', () => {
  const f = accountWorkflowFixture('en');
  for (const message of owned) {
    const result = errorResult(
        new MirrorError('WEBSITE_ORIGINAL_CODE', message, {
          native_id: '9007199254740993',
          account_urn: 'urn:li:adAccount:9007199254740993',
          currency: 'SAR',
          amount: '0012.34',
          native_name: 'Native <img> name',
        }),
        'original-account-reference',
        0,
      ),
      before = JSON.stringify(result);
    f.context.response = result;
    f.context.error = f.run('requestError(response)');
    const display = f.run('errorMessage(error)');
    assert.ok(display.includes(message));
    assert.ok(display.includes('original-account-reference'));
    assert.equal(f.context.error.message, message);
    assert.equal(f.context.error.code, 'WEBSITE_ORIGINAL_CODE');
    assert.equal(f.context.error.details, result.error.details);
    assert.equal(result.error.remedy.mutation_retry_safe, false);
    assert.equal(JSON.stringify(result), before);
  }
  for (const message of [
    'Native dynamic diagnostic 00123',
    'UNKNOWN_PROVIDER_DIAGNOSTIC',
    '9007199254740993',
    'urn:li:adAccount:9007199254740993',
  ]) {
    f.context.response = errorResult(new MirrorError('NATIVE_CODE', message), 'native-reference', 0);
    f.context.error = f.run('requestError(response)');
    assert.ok(f.run('errorMessage(error)').includes(message));
  }
});
