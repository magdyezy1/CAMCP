import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError} from '../dist/src/errors.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {fixture as snapchatPlan, createPlan, squadPlan} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-m5-engine, S4-5: a REVISION_CONFLICT from the save of prepare_next names the call that tries again, as the settle of a step names its resume. */
test('a revision conflict at the save of prepare_next carries next_call prepare_next', async () => {
  const f = snapchatPlan();
  try {
    const id = (await createPlan(f, squadPlan(2))).data.id,
      put = f.store.putDocument.bind(f.store);
    f.store.putDocument = (...args) => {
      if (args[1] !== 'campaign_run') return put(...args);
      f.store.putDocument = put;
      throw new MirrorError('REVISION_CONFLICT', 'The plan changed.', {}, 409);
    };
    const out = await f.call('amcp_campaign', {action: 'prepare_next', id});
    assertRefused(out, 'REVISION_CONFLICT');
    assert.deepEqual(out.error.details.next_call, {tool: 'amcp_campaign', arguments: {action: 'prepare_next', id}});
    const again = await f.call('amcp_campaign', out.error.details.next_call.arguments);
    assert.equal(again.success, true, JSON.stringify(again).slice(0, 400));
  } finally {
    f.close();
  }
});
