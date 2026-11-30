// R2.5 M5 (r25-m5-google, owner friction F5, 2026-11-30): one atomic build edits an EXISTING Performance Max asset group: it creates text assets, links new or
// existing assets to the group and removes links of it, all in one googleAds:mutate. The per-field counts are judged on the END state (the live links, plus
// the adds, minus the removes), never step by step: swapping a headline in a group that holds the minimum of 3 is one review, where it took five reviews
// ordered by hand. Every test runs under ask_mode `spending`, never the default. Synthetic Google; nothing reaches it.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {at, editCustomer, linkTo, newAsset, pmaxGroup, unlink} from './fixtures/google-edit-build.mjs';

before(() => {
  process.env.AMCP_WRITE_RECONCILE_DELAY_MS = '0';
  process.env.AMCP_WRITE_RECONCILE_ROUND_MS = '0';
});
after(() => {
  delete process.env.AMCP_WRITE_RECONCILE_DELAY_MS;
  delete process.env.AMCP_WRITE_RECONCILE_ROUND_MS;
});
const world = (options, extra = {}) => {
  const g = pmaxGroup(options),
    x = editCustomer({rows: g.rows, ...extra});
  return {g, x};
};
const requests = x => x.requests.search.length + x.requests.mutate.length;

test('the owner’s swap is one build: one headline created, linked and one removed, in a group at the minimum of 3 headlines', async t => {
  const {g, x} = world();
  t.after(() => x.store.close());
  const review = await x.prepare([
    newAsset(1, 'Fresh headline'),
    linkTo(g.group, at('assets', -1), 'HEADLINE'),
    unlink(g.headlineLinks[0]),
  ]);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 1200));
  const edit = review.data.creative_impact.build.asset_group_edit;
  assert.equal(edit.counts_before.HEADLINE, 3);
  assert.equal(edit.counts_after.HEADLINE, 3, 'the end state keeps the minimum');
  // The group is PAUSED: nothing under it serves, so no spend flag; the removal is the destructive part and the owner has no switch off.
  assert.equal(review.data.execute_requirements.spend_change_confirmed, false);
  const done = await x.execute(review);
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 1200));
  assert.equal(x.requests.mutate.length, 1, 'one request');
  assert.equal(x.requests.mutate[0].mutate_operations.length, 3);
  // One receipt per operation, inside the one answer.
  assert.equal(done.data.data.mutateOperationResponses.length, 3);
  const verified = await x.verify(review);
  assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1500));
  assert.equal(verified.data.checks.length, 1, 'one read shows the group as it now is');
  const live = Object.values(x.table.asset_group_asset).filter(l => l.field_type === 'HEADLINE');
  assert.equal(live.length, 3);
  assert.ok(!live.some(l => l.resource_name === g.headlineLinks[0]), 'the old link is gone');
  assert.equal(requests(x) > 0, true);
});

test('the end state is judged, not the steps: a removal alone at the minimum is refused naming the field and the limit, and nothing is sent', async t => {
  const {g, x} = world();
  t.after(() => x.store.close());
  const r = await x.prepare([unlink(g.headlineLinks[0])]);
  assertRefused(r, 'PMAX_ASSET_MINIMUMS', {writes: x.requests.mutate.length});
  assert.deepEqual(
    r.error.details.outside_range.map(o => [o.field_type, o.min, o.found]),
    [['HEADLINE', 3, 2]],
  );
  assert.match(r.error.message, /Performance Max requires/);
});

test('the maximum of a field holds on the end state too: 13 more headlines on a group of 3 are refused (limit 15)', async t => {
  const {g, x} = world();
  t.after(() => x.store.close());
  const ops = Array.from({length: 13}, (_, i) => [
    newAsset(i + 1, 'Headline ' + (i + 1)),
    linkTo(g.group, at('assets', -(i + 1)), 'HEADLINE'),
  ]).flat();
  const r = await x.prepare(ops);
  assertRefused(r, 'PMAX_ASSET_MINIMUMS', {writes: x.requests.mutate.length});
  assert.deepEqual(
    r.error.details.outside_range.map(o => [o.field_type, o.max, o.found]),
    [['HEADLINE', 15, 16]],
  );
  // The same 13, with one removed besides, land exactly on the maximum of 15: allowed.
  const ok = await x.prepare([...ops, unlink(g.headlineLinks[0])]);
  assert.equal(ok.success, true, JSON.stringify(ok).slice(0, 600));
});

test('the group must exist and be edited alone: an unknown group, another group, a removal of a link that is not live, a duplicate link', async t => {
  const {g, x} = world();
  t.after(() => x.store.close());
  const gone = at('assetGroups', 9999);
  assertRefused(await x.prepare([newAsset(1, 'A'), linkTo(gone, at('assets', -1), 'HEADLINE')]), 'STATE_NOT_FOUND', {
    writes: x.requests.mutate.length,
  });
  const other = await x.prepare([
    newAsset(1, 'A'),
    linkTo(g.group, at('assets', -1), 'HEADLINE'),
    linkTo(at('assetGroups', 5001), at('assets', 7001), 'HEADLINE'),
  ]);
  assertRefused(other, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /assetGroups\/5001/});
  assert.equal(other.error.details.operation, 2);
  const missing = await x.prepare([unlink(at('assetGroupAssets', '5000~1~HEADLINE'))]);
  assertRefused(missing, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /not a live link/});
  const twice = await x.prepare([
    linkTo(g.group, at('assets', 7001), 'HEADLINE'),
    linkTo(g.group, at('assets', 7001), 'HEADLINE'),
  ]);
  assertRefused(twice, 'INVALID_GOOGLE_BUILD', {writes: x.requests.mutate.length, message: /repeats/});
  // A text asset no operation links is refused too, and a temporary asset group is no group that exists.
  assertRefused(await x.prepare([newAsset(1, 'Lonely'), unlink(g.headlineLinks[0])]), 'INVALID_GOOGLE_BUILD', {
    writes: x.requests.mutate.length,
    message: /linked by no operation/,
  });
  assert.equal(x.requests.mutate.length, 0);
});

test('spend: a group that serves asks the flag for any change of it; a PAUSED group or campaign asks none', async t => {
  for (const [options, asks] of [
    [{status: 'ENABLED', groupStatus: 'ENABLED'}, true],
    [{status: 'PAUSED', groupStatus: 'ENABLED'}, false],
    [{status: 'ENABLED', groupStatus: 'PAUSED'}, false],
  ]) {
    const {g, x} = world(options);
    t.after(() => x.store.close());
    const review = await x.prepare([
      newAsset(1, 'Swap'),
      linkTo(g.group, at('assets', -1), 'HEADLINE'),
      unlink(g.headlineLinks[0]),
    ]);
    assert.equal(review.success, true, JSON.stringify(options) + JSON.stringify(review).slice(0, 500));
    assert.equal(review.data.execute_requirements.spend_change_confirmed, asks, JSON.stringify(options));
    const without = await x.execute(review);
    if (asks) {
      assertRefused(without, 'SPEND_CONFIRMATION_REQUIRED', {writes: x.requests.mutate.length});
      assert.equal((await x.execute(review, {spend_change_confirmed: true})).success, true);
    } else assert.equal(without.success, true, JSON.stringify(without).slice(0, 500));
  }
});

test('removals are the owner’s deletion switch: allow_deletion false refuses the swap, and allow_deletion true with the destructive tier asks for it', async t => {
  const {g, x} = world();
  t.after(() => x.store.close());
  x.policySave({enforcement: 'block', allow_activation: true, allow_deletion: false});
  const swap = () => [newAsset(1, 'Swap'), linkTo(g.group, at('assets', -1), 'HEADLINE'), unlink(g.headlineLinks[0])];
  const forbidden = await x.prepare(swap());
  assertRefused(forbidden.success ? await x.execute(forbidden) : forbidden, 'POLICY_DELETION_FORBIDDEN', {
    writes: x.requests.mutate.length,
  });
  // Links alone remove nothing: allowed under the same switch.
  const adds = await x.prepare([linkTo(g.group, at('assets', 7001), 'HEADLINE')]);
  assert.equal((adds.success ? await x.execute(adds) : adds).success, true);
  x.policySave({
    enforcement: 'block',
    allow_activation: true,
    allow_deletion: true,
    require_destructive_confirmation: true,
  });
  const tier = await x.prepare(swap());
  assert.equal(tier.success, true, JSON.stringify(tier).slice(0, 500));
  assert.equal(tier.data.execute_requirements.destructive_confirmed, true);
  assertRefused(await x.execute(tier), 'DESTRUCTIVE_CONFIRMATION_REQUIRED');
});

for (const [lose, classification] of [
  [true, 'appears_applied'],
  ['dropped', 'appears_not_applied'],
]) {
  test(
    'a lost answer of the swap (' +
      (lose === true ? 'applied' : 'never received') +
      '): uncertain, nothing resent, reconcile settles it as ' +
      classification,
    async t => {
      const {g, x} = world({}, {lose});
      t.after(() => x.store.close());
      const review = await x.prepare([
        newAsset(1, 'Swap'),
        linkTo(g.group, at('assets', -1), 'HEADLINE'),
        unlink(g.headlineLinks[0]),
      ]);
      assert.equal(review.success, true, JSON.stringify(review).slice(0, 500));
      assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
      assertRefused(await x.execute(review), 'WRITE_OUTCOME_UNCERTAIN');
      assert.equal(x.requests.mutate.length, 1, 'never sent again');
      const settled = await x.call('amcp_write', {action: 'reconcile', review_id: review.data.review_id});
      assert.equal(settled.data.classification, classification, JSON.stringify(settled.data));
      assert.equal(x.requests.mutate.length, 1, 'reconcile sends nothing');
    },
  );
}
