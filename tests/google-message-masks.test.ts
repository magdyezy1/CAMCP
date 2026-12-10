import test from 'node:test';
import assert from 'node:assert/strict';
import {checkGaql} from '../src/google-gaql.js';
import type {JsonObject} from '../src/types.js';
import {actor, campaign, googleWorld} from './helpers/google-write-fake.js';

/**
 * R2.5 r25-google-rmf-fixes-2, RMF M.98 (field report, 2026-12-10): a campaign update with `update_mask: "maximize_conversions"` and the body
 * `maximize_conversions: {}` made AMCP's own state read select the message `campaign.maximize_conversions`, and Google answered HTTP 400
 * QUERY_ERROR PROHIBITED_FIELD_IN_SELECT_CLAUSE to the prepare. A mask path that names a message is read through the fields of the message and, for
 * a bidding scheme, through `campaign.bidding_strategy_type`, which says which scheme the campaign has (an empty message has no field to say it).
 * The fake Google answers every query through the shared guard (tests/helpers/google-gaql-guard.ts), which now refuses a message in SELECT.
 * The wide sweeps (every message of every resource the family updates, the other mask paths) are in tests/google-gaql-messages.test.mjs.
 *
 * r25-google-rmf-fixes-3 (RMF M.98 again, the owner's showcase run on 057fa493, 2026-12-10): the read of that shape still selected
 * `campaign.maximize_conversions.cpc_bid_ceiling_micros` and `.cpc_bid_floor_micros`, which Google lists as selectable on bidding_strategy and not on campaign, and the live
 * prepare was answered HTTP 400 PROHIBITED_FIELD_IN_SELECT_CLAUSE again. A mask path that names a message is now read only through the fields the repository holds Google's
 * own list for (the bidding schemes of a campaign, src/google-gaql.ts): the shape of the field report reads `campaign.maximize_conversions.target_cpa_micros` and
 * `campaign.bidding_strategy_type` and nothing else of the message, and the shared guard refuses a campaign field Google does not list (tests/google-gaql-guard.test.ts), so
 * a read that selected one would be red here. Any other message is read as its base fields, and the review says that its before value is not read.
 */
const world = () =>
  googleWorld({
    world: {campaigns: {[campaign(1)]: {status: 'PAUSED', channel: 'SEARCH', biddingStrategyType: 'MANUAL_CPC'}}},
  });
type World = ReturnType<typeof world>;
const update = (mask: string, fields: JsonObject) => ({
  update: {resource_name: campaign(1), ...fields},
  update_mask: mask,
});
/** The fields the state read of campaign 1 selected for the review, from the query it sent; each query must also be one Google can answer. */
function selected(x: World): string[] {
  const queries = x.queries().filter(q => / FROM campaign WHERE campaign\.resource_name IN/.test(q));
  assert.ok(queries.length >= 1, x.queries().join('\n'));
  for (const query of x.queries()) assert.deepEqual(checkGaql(query).issues, [], query);
  return /^SELECT (.+) FROM /.exec(queries[0]!)![1]!.split(', ');
}
const verify = (x: World, review: JsonObject) =>
  x.service.call('amcp_campaign', {action: 'verify', review_id: review.data.review_id}, actor) as Promise<any>;

test('RMF M.98: the shape of the field report is prepared, executed and verified; the state read selects the fields, not the message', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [
      update('maximize_conversions', {maximize_conversions: {}}),
    ]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    // The field the campaign field reference lists as selectable and the discriminator: the two fields of the message the live prepare was refused for are not selected.
    const fields = [
      'campaign.resource_name',
      'campaign.name',
      'campaign.maximize_conversions.target_cpa_micros',
      'campaign.bidding_strategy_type',
    ];
    assert.deepEqual(selected(x), fields);
    // The before state says what the mask changes: the campaign bids by MANUAL_CPC and holds no maximize_conversions field.
    assert.match(JSON.stringify(review.data.before_state), /"biddingStrategyType":"MANUAL_CPC"/);
    const done = await x.execute(review);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
    assert.equal(x.writes(), 1);
    // Google switched the scheme: its next read says so, and the read-back (leaves only, as before) agrees with the request.
    x.created.get(campaign(1))!.biddingStrategyType = 'MAXIMIZE_CONVERSIONS';
    const verified = await verify(x, review);
    assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1200));
    assert.deepEqual(verified.data.checks[0].checked_fields, ['maximize_conversions', 'bidding_strategy_type']);
    for (const query of x.queries()) assert.deepEqual(checkGaql(query).issues, [], query);
    // The read-back reads the same two fields and no other of the message: prepare, execute and verify of the field report's shape.
    const campaignReads = x.queries().filter(q => / FROM campaign WHERE campaign\.resource_name IN/.test(q));
    assert.ok(campaignReads.length >= 2, campaignReads.join('\n'));
    for (const query of campaignReads)
      assert.deepEqual(/^SELECT (.+) FROM /.exec(query)![1]!.split(', '), fields, query);
  } finally {
    x.store.close();
  }
});

test('RMF M.98: a campaign that Google did not switch to the scheme is not verified', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [
      update('maximize_conversions', {maximize_conversions: {}}),
    ]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    assert.equal((await x.execute(review)).success, true);
    // Google still names MANUAL_CPC: the empty message alone must not verify a switch it did not make.
    x.created.get(campaign(1))!.biddingStrategyType = 'MANUAL_CPC';
    const verified = await verify(x, review);
    assert.notEqual(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1200));
  } finally {
    x.store.close();
  }
});

test('RMF M.98: a scheme with fields (target_cpa) is read through them and verified', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [
      update('target_cpa', {target_cpa: {target_cpa_micros: '5000000'}}),
    ]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    assert.deepEqual(selected(x), [
      'campaign.resource_name',
      'campaign.name',
      'campaign.target_cpa.cpc_bid_ceiling_micros',
      'campaign.target_cpa.cpc_bid_floor_micros',
      'campaign.target_cpa.target_cpa_micros',
      'campaign.bidding_strategy_type',
    ]);
    assert.equal((await x.execute(review)).success, true);
    const verified = await verify(x, review);
    assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1200));
  } finally {
    x.store.close();
  }
});

test('an ordinary leaf mask is read exactly as before: no discriminator, no expansion', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [update('name', {name: 'DNU renamed'})]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    assert.deepEqual(
      // (A rename also reads the campaigns of that name, for the duplicate check: another query.)
      x.queries().filter(q => / FROM campaign WHERE campaign\.resource_name IN/.test(q)),
      [
        "SELECT campaign.resource_name, campaign.name FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')",
      ],
    );
    assert.equal((await x.execute(review)).success, true);
    const verified = await verify(x, review);
    assert.equal(verified.data.status, 'verified', JSON.stringify(verified.data).slice(0, 1200));
  } finally {
    x.store.close();
  }
});

// The review says what its state read leaves out (the provider's `writes.snapshotNotices`): a notice beside the other reasons and in the impact's `notices`, as Meta's
// account notice is (tests/account-status-notices.test.mjs); it refuses nothing, asks for no flag and adds no request.
const BEFORE = 'before_value_not_read';
const noticesOf = (review: JsonObject): JsonObject[] =>
  (review.data.execute_requirements.reasons as JsonObject[]).filter(r => r.effect === BEFORE);
const flagsOf = (review: JsonObject) => ({
  ...review.data.execute_requirements,
  reasons: undefined,
  idempotency_key: undefined,
});

test('RMF M.98: the review says that the before value of the two fields Google does not let a campaign read select is not read, asks no flag for it, and the update is sent', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [
      update('maximize_conversions', {maximize_conversions: {}}),
    ]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    const [notice, ...more] = noticesOf(review);
    assert.equal(more.length, 0);
    assert.match(
      notice!.reason as string,
      /^The review reads no before value for campaign\.maximize_conversions\.cpc_bid_ceiling_micros, campaign\.maximize_conversions\.cpc_bid_floor_micros: /,
    );
    assert.match(notice!.next_action as string, /Google Ads search/);
    assert.deepEqual(review.data.creative_impact.notices, [notice], 'the impact carries the same notice');
    // A notice, not a refusal: the same request with a mask the read covers asks for what this one asks, and no request is added to read what the notice names.
    const baseline = await x.prepare('campaign_mutate_campaigns', [
      update('maximize_conversions.target_cpa_micros', {maximize_conversions: {target_cpa_micros: '0'}}),
    ]);
    assert.equal(baseline.success, true, JSON.stringify(baseline).slice(0, 800));
    assert.deepEqual(noticesOf(baseline), []);
    assert.deepEqual(flagsOf(review), flagsOf(baseline));
    assert.deepEqual(
      x.queries().filter(q => / FROM campaign WHERE campaign\.resource_name IN/.test(q)),
      [
        "SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.target_cpa_micros, campaign.bidding_strategy_type FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')",
        "SELECT campaign.resource_name, campaign.name, campaign.maximize_conversions.target_cpa_micros FROM campaign WHERE campaign.resource_name IN ('customers/123/campaigns/1')",
      ],
    );
    const done = await x.execute(review);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
    assert.equal(x.writes(), 1);
    assert.equal(done.data.creative_impact.notices[0].effect, BEFORE, 'the answer carries it again');
  } finally {
    x.store.close();
  }
});

test('a mask the read covers in full gives no notice: a scheme with every field listed, a leaf, a rename', async () => {
  for (const [mask, fields] of [
    ['target_cpa', {target_cpa: {target_cpa_micros: '5000000'}}],
    ['maximize_conversions.target_cpa_micros', {maximize_conversions: {target_cpa_micros: '5000000'}}],
    ['name', {name: 'DNU renamed'}],
  ] as [string, JsonObject][]) {
    const x = world();
    try {
      const review = await x.prepare('campaign_mutate_campaigns', [update(mask, fields)]);
      assert.equal(review.success, true, mask + ' ' + JSON.stringify(review).slice(0, 800));
      assert.deepEqual(noticesOf(review), [], mask);
      assert.deepEqual(review.data.creative_impact?.notices ?? [], [], mask);
    } finally {
      x.store.close();
    }
  }
});

test('a message nothing is listed for is read as its base fields alone, and the review names it', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [
      update('network_settings', {network_settings: {target_google_search: false}}),
    ]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    // No field of the message is selected without evidence that Google lets a campaign read select it, and nor is the message.
    assert.deepEqual(selected(x), ['campaign.resource_name', 'campaign.name']);
    const [notice, ...more] = noticesOf(review);
    assert.equal(more.length, 0);
    assert.match(notice!.reason as string, /^The review reads no before value for campaign\.network_settings: /);
    const done = await x.execute(review);
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
  } finally {
    x.store.close();
  }
});

test('a mask that names a field Google refuses on campaign reads the base fields, and the review names the field', async () => {
  const x = world();
  try {
    const review = await x.prepare('campaign_mutate_campaigns', [
      update('maximize_conversions.cpc_bid_ceiling_micros', {
        maximize_conversions: {cpc_bid_ceiling_micros: '1000000'},
      }),
    ]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 800));
    assert.deepEqual(selected(x), ['campaign.resource_name', 'campaign.name']);
    const [notice, ...more] = noticesOf(review);
    assert.equal(more.length, 0);
    assert.match(
      notice!.reason as string,
      /^The review reads no before value for campaign\.maximize_conversions\.cpc_bid_ceiling_micros: /,
    );
  } finally {
    x.store.close();
  }
});
