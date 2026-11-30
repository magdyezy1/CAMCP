import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {campaignTool} from '../dist/src/campaign-runner.js';
import {fixture as snapchatPlan, createPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-m5-engine (owner Q2, 2026-11-20): a plan holds up to 200 steps; a larger one is refused naming the count and the limit. */
test('the schema says 200', () => {
  assert.equal(campaignTool.inputSchema.properties.steps.maxItems, 200);
});

test('200 steps are accepted and 201 refused, naming the count and the limit', async () => {
  const f = snapchatPlan();
  try {
    const ok = await createPlan(f, squadPlan(200));
    assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 500));
    assert.equal(ok.data.steps.length > 0, true);
    const over = await createPlan(f, squadPlan(201));
    assertRefused(over, 'INVALID_ARGUMENT');
    assert.equal(over.error.details.steps, 201);
    assert.equal(over.error.details.limit, 200);
    assert.match(over.error.message, /200/);
  } finally {
    f.close();
  }
});

test('the step help says 200 and the old 50 is gone', async () => {
  const f = snapchatPlan();
  try {
    const help = await f.call('amcp_campaign', {action: 'help', topic: 'create'});
    const text = JSON.stringify(help);
    assert.match(text, /1–200 explicit steps/);
    assert.doesNotMatch(text, /1–50 explicit steps/);
  } finally {
    f.close();
  }
});
