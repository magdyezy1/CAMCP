// r25-auto-finish: the whole-token pattern of the leak checks (tests/helpers/whole-id.mjs) keeps each check as strict as the bare number was, and drops only
// the false positives: an ID inside a longer number (a timestamp), a word or a hash, or a decimal. Every form in which the code writes an ID is still found.
import test from 'node:test';
import assert from 'node:assert/strict';
import {leakPattern, wholeId} from './helpers/whole-id.mjs';

test('an ID is found in every form the code writes it in', () => {
  for (const text of [
    JSON.stringify({accountId: '333'}),
    JSON.stringify({path: 'accounts/333/containers/3000'}),
    'Container GTM-OTHER22 is in Tag Manager account 333 of this login, not the selected one.',
    'Account 333.',
    'act_333',
    'fingerprint-333',
    'https://example.test/#/admin/accounts?accountId=333',
    '/rest/adAccounts/333',
    '333',
    '[333,444]',
    '{"id":333}',
  ])
    assert.match(text, wholeId('333'), text);
  assert.match('accounts/3000', wholeId('2000', '3000'));
  assert.match('"2000"', wholeId('2000', '3000'));
});

test('an ID inside a longer number, a word, a hash or a decimal is no leak of it', () => {
  for (const [text, id] of [
    // The 13-digit instants of the answers (Date.now()), and a duration.
    [JSON.stringify({lastSync: 1785333456789}), '333'],
    ['{"at":1700000333000}', '333'],
    ['{"ms":1102.5}', '1102'],
    ['took 0.1102 s', '1102'],
    // Request, review and plan IDs, and hashes (hex), which hold any three or four digits.
    ['5f6c3334-4a9b-4c0d-8e1f-0123456789ab', '333'],
    ['sha256:9e8f333a41c07d52e6b1', '333'],
    ['e333f', '333'],
    ['a333', '333'],
    ['3331', '333'],
    ['13330', '333'],
    ['plan333x', '333'],
    ['x1102', '1102'],
    ['11020', '1102'],
  ])
    assert.doesNotMatch(text, wholeId(id), text);
  // The bare number matches every one of them: that is the flake these patterns remove.
  assert.match(JSON.stringify({lastSync: 1785333456789}), /333/);
  assert.match('sha256:9e8f333a41c07d52e6b1', /333/);
});

test('a pattern with words finds the words as it did and the IDs as whole tokens', () => {
  const found = leakPattern(/Other bound container|fingerprint/, '2000', '222');
  assert.match('Other bound container', found);
  assert.match('{"fingerprint":"x"}', found);
  assert.match('{"containerId":"2000"}', found);
  assert.match('account 222 of this login', found);
  assert.doesNotMatch('{"lastSync":1785222456789,"id":"111"}', found);
  // The flags of the words are kept.
  assert.match('OTHER BOUND CONTAINER', leakPattern(/other bound container/i, '2000'));
  // A question mark or a dot in an ID is text, never a pattern.
  assert.match('id 12.3', wholeId('12.3'));
  assert.doesNotMatch('id 1253', wholeId('12.3'));
});
