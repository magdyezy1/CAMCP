import test from 'node:test';
import assert from 'node:assert/strict';
import {surfaceFixture} from '../tools/measure-tool-list.mjs';
import {setDeprecationClock} from '../dist/src/provider-deprecations.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {restoreClockAfter} from './helpers/tiktok-cutoff-clock.mjs';

// R2.5 M5 S4-6 (M4a, the lead's review S4-6): from the cut-off's effective date the retired website purchases pack leaves the capabilities summary
// and recipe_context. `recipes` keeps listing it, marked `retired` (tests/m4a-merge-joins.test.mjs J-7), and create_from_recipe keeps refusing it
// (tests/tiktok-manual-cutoff.test.mjs).
const retired = 'tiktok_website_conversions',
  replacement = 'tiktok_smart_plus_website_conversions',
  clock = iso => setDeprecationClock(() => Date.parse(iso));
const summaryIds = async f => {
  const ids = [];
  let page = await f.service.call('amcp_workspace', {action: 'capabilities', limit: 25}, f.actor);
  for (;;) {
    assert.equal(page.success, true, JSON.stringify(page.error));
    ids.push(...page.data.workflows.map(w => w.id));
    if (!page.data.next_cursor) return ids;
    page = await f.service.call(
      'amcp_workspace',
      {action: 'capabilities', limit: 25, cursor: page.data.next_cursor},
      f.actor,
    );
  }
};
const context = (f, recipe) => f.service.call('amcp_campaign', {action: 'recipe_context', recipe}, f.actor);

test('on 2026-12-31 the summary and recipe_context list the purchases pack; on 2027-01-02 they leave it out and keep its replacement', async t => {
  restoreClockAfter(t);
  const f = surfaceFixture();
  t.after(f.close);
  clock('2026-12-31T23:59:59Z');
  const before = await summaryIds(f);
  assert.ok(before.includes('recipe:' + retired) && before.includes('recipe:' + replacement));
  assert.equal((await context(f, retired)).success, true);
  clock('2027-01-02T00:00:00Z');
  const after = await summaryIds(f);
  assert.deepEqual(
    after,
    before.filter(id => id !== 'recipe:' + retired),
    'only the retired pack leaves, the order of the rest is kept',
  );
  const graph = await f.service.call('amcp_workspace', {action: 'capabilities', view: 'graph'}, f.actor);
  assert.ok(!graph.data.workflows.some(w => w.id === 'recipe:' + retired));
  const gone = await context(f, retired);
  assertRefused(gone, 'RECIPE_NOT_FOUND');
  assert.deepEqual(gone.error.details.retired, {
    deprecation: 'tiktok_manual_sales_app_lead_creates',
    effective_date: '2027-01-01',
  });
  assert.equal((await context(f, replacement)).success, true);
});
test('`recipes` still lists the retired pack, marked retired, after the date', async t => {
  restoreClockAfter(t);
  const f = surfaceFixture();
  t.after(f.close);
  clock('2027-01-02T00:00:00Z');
  const rows = (await f.service.call('amcp_campaign', {action: 'recipes'}, f.actor)).data.recipes;
  assert.equal(rows.find(r => r.id === retired)?.retired?.effective_date, '2027-01-01');
  assert.equal(rows.find(r => r.id === replacement)?.retired, undefined);
});
