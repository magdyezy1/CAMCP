import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {browserWorkflowSite} from './fixtures/browser-workflow-sites.mjs';
import {createPublicAssets} from '../dist/server/public-assets.js';

// R25 en-only (owner, 2026-11-23: "Remove Arabic entirely"): the policy is one English document. The Arabic address of
// it (?lang=ar), which a provider's console may have registered, goes to the English page.
test('the full static privacy policy is public without login, content scripts, cookies or provider reads', async () => {
  const site = await browserWorkflowSite('empty');
  try {
    for (const query of ['', '?lang=en', '?lang=fr', '?lang=en&lang=ar', '?lang=../../private']) {
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(site.origin + '/privacy' + query, {method, redirect: 'manual'}),
          body = await response.text();
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('location'), null);
        assert.equal(response.headers.get('set-cookie'), null);
        assert.equal(response.headers.get('content-language'), 'en');
        assert.match(response.headers.get('content-type'), /^text\/html/);
        if (method === 'HEAD') {
          assert.equal(body, '');
          continue;
        }
        const publicAssets = createPublicAssets('web');
        assert.equal(body, publicAssets.html('privacy.html'));
        assert.equal(
          body.replace(/\/assets\/v\/[0-9a-f]{64}\//g, '/assets/'),
          fs.readFileSync('web/privacy.html', 'utf8'),
        );
        assert.doesNotMatch(body, /<iframe\b/i);
        assert.deepEqual(
          [...body.matchAll(/<script\b[^>]*>/gi)].map(m => m[0]),
          ['<script src="/assets/v/' + publicAssets.version + '/theme.js">'],
        );
        assert.match(body, /<html lang="en" dir="ltr">/);
        // Updated for the retention periods and self-service deletion of owner decision P3 (SEC-07).
        assert.match(body, /datetime="2026-10-30"/);
        assert.doesNotMatch(body, /policy-languages|data-locale-choice|hreflang|lang=(?:en|ar)/);
      }
    }
    for (const method of ['GET', 'HEAD']) {
      const moved = await fetch(site.origin + '/privacy?lang=ar', {method, redirect: 'manual'});
      assert.equal(moved.status, 301);
      assert.equal(moved.headers.get('location'), '/privacy');
      assert.equal(moved.headers.get('cache-control'), 'public, max-age=86400');
      assert.equal(moved.headers.get('set-cookie'), null);
      await moved.arrayBuffer();
    }
    // Followed, the Arabic address ends on the English policy.
    const followed = await fetch(site.origin + '/privacy?lang=ar');
    assert.equal(followed.status, 200);
    assert.equal(followed.headers.get('content-language'), 'en');
    assert.match(await followed.text(), /<html lang="en" dir="ltr">/);
    assert.deepEqual(site.counts(), {nativeReads: 0, refused: 0, writes: 0, syntheticWrites: 0});
  } finally {
    await site.close();
  }
});

test('the policy has its own canonical address and no alternate language', () => {
  const html = fs.readFileSync('web/privacy.html', 'utf8');
  assert.ok(html.includes('<link rel="canonical" href="https://amcp.shop/privacy">'));
  assert.doesNotMatch(html, /hreflang/);
});
