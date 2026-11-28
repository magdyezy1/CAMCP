import test from 'node:test';
import assert from 'node:assert/strict';
import {accountWorkflowFixture} from './fixtures/account-workflows-ui.mjs';
import {portfolioRefusalFixture} from './fixtures/portfolio-refusal-data.mjs';
import {sourceSentences} from './helpers/source-sentences.mjs';
import {MirrorError, errorResult} from '../dist/src/errors.js';
// Every sentence the seven portfolio sources write through a call or a `new` (tests/helpers/source-sentences.mjs).
const owned = sourceSentences([
  'src/portfolio.ts',
  'src/google-portfolio.ts',
  'src/meta-portfolio.ts',
  'src/linkedin-portfolio.ts',
  'src/snapchat-portfolio.ts',
  'src/tiktok-portfolio.ts',
  'src/x-portfolio.ts',
]);
test('the portfolio sources are read: the formatter below has their sentences to show', () => {
  assert.ok(owned.size > 100, 'sentences read: ' + owned.size);
});
test('actual en formatter translates owned portfolio copy while retaining envelopes, hints, references and native values', () => {
  const f = accountWorkflowFixture('en');
  for (const message of owned) {
    const result = errorResult(
        new MirrorError('PORTFOLIO_INVALID_RESPONSE', message, {
          native_id: '9007199254740993',
          amount: '0012.34',
          currency: 'SAR',
          state: 'UNKNOWN',
          native_name: 'Native <img> name',
        }),
        'synthetic-portfolio-reference',
        0,
      ),
      before = JSON.stringify(result);
    f.context.response = result;
    f.context.error = f.run('requestError(response)');
    const text = f.run('errorMessage(error)');
    assert.ok(text.includes(message));
    assert.ok(text.includes('synthetic-portfolio-reference'));
    assert.equal(f.context.error.message, message);
    assert.equal(f.context.error.code, 'PORTFOLIO_INVALID_RESPONSE');
    assert.equal(f.context.error.details, result.error.details);
    assert.equal(JSON.stringify(result), before);
    const hint = result.error.next_action;
    if (typeof hint === 'string') assert.ok(text.includes(hint));
  }
  for (const message of ['Native <img> diagnostic 00123', 'FUTURE_PROVIDER_REASON', 'المعرّف الأصلي 00123', '']) {
    f.context.response = errorResult(
      new MirrorError('NATIVE_CODE', message, {native_id: '9007199254740993'}),
      'native-reference',
      0,
    );
    f.context.error = f.run('requestError(response)');
    const original = JSON.stringify(f.context.response),
      text = f.run('errorMessage(error)');
    assert.ok(text.includes(message));
    assert.equal(f.context.error.message, message);
    assert.equal(JSON.stringify(f.context.response), original);
  }
});
for (const provider of ['google', 'meta', 'linkedin', 'snapchat', 'tiktok', 'x'])
  test(
    'actual ' + provider + ' inventory collector retains its original refusal through both language formatters',
    async () => {
      const f = portfolioRefusalFixture(provider);
      try {
        const input = JSON.stringify(f.input),
          result = await f.service.call('amcp_workspace', f.input, f.actor);
        assert.equal(result.success, false, JSON.stringify(result));
        assert.equal(result.error.code, f.code);
        assert.equal(result.error.message, f.message);
        assert.equal(result.data, undefined);
        assert.equal(f.requests.length, 1);
        assert.equal(JSON.stringify(f.input), input);
        assert.equal(f.store.documents(f.actor.tenantId, 'decision_report').length, 0);
        assert.equal(f.store.documents(f.actor.tenantId, 'campaign_plan').length, 0);
        assert.equal(f.store.documents(f.actor.tenantId, 'write_review').length, 0);
        const before = JSON.stringify(result);
        const ui = accountWorkflowFixture('en');
        ui.context.response = result;
        ui.context.error = ui.run('requestError(response)');
        const text = ui.run('errorMessage(error)');
        assert.ok(text.includes(f.message));
        assert.ok(text.includes(result.meta.requestId));
        assert.equal(ui.context.error.message, f.message);
        assert.equal(JSON.stringify(result), before);
        assert.equal(f.requests.length, 1);
      } finally {
        f.close();
      }
    },
  );
