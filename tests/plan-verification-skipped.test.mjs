import test from 'node:test';
import assert from 'node:assert/strict';
import {stepRows, lastPlanner} from '../dist/src/plan-verification.js';

/** r25-m5-verify: a step that found its target already as planned sent nothing, so there is no write to read back: one unreadable row, never as_planned. */
test('a skipped step yields exactly one unreadable NOTHING_SENT row and never as_planned', () => {
  const step = {step_id: 'already', scope: 'g\0 1', skipped: true, items: []};
  const rows = stepRows(step, lastPlanner([step]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'unreadable');
  assert.equal(rows[0].code, 'NOTHING_SENT');
  assert.equal(rows[0].step_id, 'already');
  assert.notEqual(rows[0].state, 'as_planned');
  assert.equal(rows[0].live, undefined);
});
