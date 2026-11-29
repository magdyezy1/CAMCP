import assert from 'node:assert/strict';
import test from 'node:test';
import {metaCreativeStoredLinks} from '../dist/src/meta-creative-assets.js';

// r25-meta-catalog-scope addendum (lead, 2026-11-29): Meta reads "https://a.example" back as "https://a.example/".
// RFC 3986 6.2.3: for http and https an empty path equals "/". Nothing else is normalized.
const story = (link, cta) => ({template_data: {link, call_to_action: {type: 'SHOP_NOW', value: {link: cta ?? link}}}});
const back = (sent, read) => metaCreativeStoredLinks(sent, read);

test('a bare origin read back with "/" is the sent link, in link and in the call to action', () => {
  const read = story('https://a.example/');
  assert.deepEqual(back(story('https://a.example'), read), story('https://a.example'));
  // The other direction: sent with "/", read without it.
  assert.deepEqual(back(story('https://a.example/'), story('https://a.example')), story('https://a.example/'));
});

test('link_data and video_data links are covered', () => {
  for (const part of ['link_data', 'video_data']) {
    const sent = {[part]: {link: 'https://a.example', call_to_action: {value: {link: 'https://a.example'}}}},
      read = {[part]: {link: 'https://a.example/', call_to_action: {value: {link: 'https://a.example/'}}}};
    assert.deepEqual(back(sent, read), sent, part);
  }
});

test('any other difference still mismatches: a real path, a query, the host, the scheme, case', () => {
  for (const [sent, read] of [
    ['https://a.example/x', 'https://a.example/x/'],
    ['https://a.example', 'https://a.example/?q=1'],
    ['https://a.example', 'https://b.example/'],
    ['https://a.example', 'http://a.example/'],
    ['https://a.example/X', 'https://a.example/x'],
    ['https://a.example', 'https://a.example/#f'],
    ['https://a.example', 'https://a.example//'],
  ]) {
    assert.deepEqual(back(story(sent), story(read)), story(read), sent + ' vs ' + read);
  }
});
