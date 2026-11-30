// R2.5 M5 (r25-m5-google, the lead review S1-1, S2-1 and S2-2): what a create build counts as "starts live". A positive criterion of a campaign or of an ad group
// serves as soon as it exists, whatever its status, unless its parent reads PAUSED, so a build asks spend_change_confirmed for it exactly as the one-service review
// does (googleTargetingWidens); a negative one asks none; AMCP_GOOGLE_NARROWING_EXEMPT=false asks for every criterion; and the gate is judged again at execute.
// Every test runs under ask_mode `spending`, never the default. Synthetic Google; nothing reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {account, admin, at, shoppingCustomer, treeOperations} from './fixtures/google-shopping-build.mjs';

const customer = (world, {policy} = {}) => {
  const x = shoppingCustomer(world);
  saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending', ...policy}});
  return x;
};
const campaignRow = status => ({[at('campaigns', '40')]: {status, advertisingChannelType: 'SEARCH'}});
const withoutStatus = row => Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'status'));
const onCampaign = create => ({
  campaign_criterion_operation: {create: {campaign: at('campaigns', '40'), ...create}},
});
const location = onCampaign({location: {geo_target_constant: 'geoTargetConstants/2682'}});
const language = onCampaign({language: {language_constant: 'languageConstants/1000'}});
const schedule = onCampaign({
  ad_schedule: {day_of_week: 'MONDAY', start_hour: 9, start_minute: 'ZERO', end_hour: 17, end_minute: 'ZERO'},
});
const negativeKeyword = onCampaign({negative: true, keyword: {text: 'free', match_type: 'BROAD'}});
const keywordOn = (group, extra = {}) => ({
  ad_group_criterion_operation: {create: {ad_group: group, keyword: {text: 'acme', match_type: 'EXACT'}, ...extra}},
});
/** Whether the review asks for the flag, and, when it does, that an execute without it sends nothing. */
async function asks(x, operations, {execute = true} = {}) {
  const review = await x.prepare(operations);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
  const needed = review.data.execute_requirements.spend_change_confirmed === true;
  // The synthetic Google applies creates of listing groups only: a test of a keyword reads the review, and an execute is refused without the flag when it asks.
  if (!needed && !execute) return needed;
  const done = await x.execute(review, {spend_change_confirmed: false});
  if (needed) assertRefused(done, 'SPEND_CONFIRMATION_REQUIRED', {writes: x.mutates.length});
  else assert.equal(done.success, true, JSON.stringify(done).slice(0, 900));
  return needed;
}
async function alone(world, operations, options, run) {
  const x = customer(world, options);
  try {
    return await asks(x, operations, run);
  } finally {
    x.store.close();
  }
}

test('S1-1: a positive campaign criterion (location, language, ad schedule) asks the flag under a campaign that serves, and none under a PAUSED one', async () => {
  for (const [what, op] of [
    ['a location', location],
    ['a language', language],
    ['an ad schedule', schedule],
  ]) {
    assert.equal(await alone({campaigns: campaignRow('ENABLED')}, [op]), true, what + ' under a serving campaign');
    assert.equal(await alone({campaigns: campaignRow('PAUSED')}, [op]), false, what + ' under a PAUSED campaign');
  }
  // The same create, one service at a time, asks too: the build asks what its own route asks.
  const x = customer({campaigns: campaignRow('ENABLED')});
  try {
    const one = await x.call('amcp_write', {
      action: 'prepare',
      gateway: 'google_ads_native_action',
      arguments: {
        action: 'google_ads_v23_campaign_criterion_mutate_campaign_criteria',
        account_id: account,
        payload: {
          operations: [
            {create: {campaign: at('campaigns', '40'), location: {geo_target_constant: 'geoTargetConstants/2682'}}},
          ],
        },
      },
    });
    assert.equal(one.data.execute_requirements.spend_change_confirmed, true);
  } finally {
    x.store.close();
  }
});

test('S1-1: a negative criterion narrows delivery and asks none, under a serving campaign too', async () => {
  assert.equal(await alone({campaigns: campaignRow('ENABLED')}, [negativeKeyword]), false);
});

test('S1-1: allow_activation false refuses a positive campaign criterion under a serving campaign, as it refuses an ENABLED child', async () => {
  const x = customer({campaigns: campaignRow('ENABLED')});
  try {
    saveSpendPolicy(x.store, admin, {
      confirmed: true,
      gateway: 'google_ads_native_action',
      account_id: account,
      policy: {enforcement: 'block', allow_activation: false, allow_deletion: false},
    });
    const review = await x.prepare([location]);
    assertRefused(
      review.success ? await x.execute(review, {spend_change_confirmed: true}) : review,
      'POLICY_ACTIVATION_FORBIDDEN',
      {
        writes: x.mutates.length,
      },
    );
    // Under a PAUSED campaign the same criterion starts nothing that serves.
    const paused = customer({campaigns: campaignRow('PAUSED')});
    try {
      saveSpendPolicy(paused.store, admin, {
        confirmed: true,
        gateway: 'google_ads_native_action',
        account_id: account,
        policy: {enforcement: 'block', allow_activation: false, allow_deletion: false},
      });
      assert.equal((await paused.prepare([location])).success, true);
    } finally {
      paused.store.close();
    }
  } finally {
    x.store.close();
  }
});

test('S2-1: AMCP_GOOGLE_NARROWING_EXEMPT=false makes a build ask for every criterion, a keyword under a PAUSED ad group too, as the one-service route does', async () => {
  const world = () => ({
    adGroups: {[at('adGroups', '55')]: {status: 'PAUSED', type: 'SEARCH_STANDARD', campaign: at('campaigns', '40')}},
    campaigns: campaignRow('ENABLED'),
  });
  const before = process.env.AMCP_GOOGLE_NARROWING_EXEMPT;
  try {
    delete process.env.AMCP_GOOGLE_NARROWING_EXEMPT;
    assert.equal(
      await alone(world(), [keywordOn(at('adGroups', '55'))], undefined, {execute: false}),
      false,
      'switch unset: a PAUSED parent covers it',
    );
    assert.equal(await alone(world(), [negativeKeyword]), false, 'switch unset: a negative criterion asks none');
    process.env.AMCP_GOOGLE_NARROWING_EXEMPT = 'false';
    assert.equal(
      await alone(world(), [keywordOn(at('adGroups', '55'))], undefined, {execute: false}),
      true,
      'switch false: it asks',
    );
    assert.equal(await alone(world(), [negativeKeyword]), true, 'switch false: a negative one asks too');
  } finally {
    if (before === undefined) delete process.env.AMCP_GOOGLE_NARROWING_EXEMPT;
    else process.env.AMCP_GOOGLE_NARROWING_EXEMPT = before;
  }
});

test('S2-2: a parent whose status was not read is no PAUSED parent: a positive criterion under it asks', async () => {
  assert.equal(
    await alone({campaigns: {[at('campaigns', '40')]: withoutStatus(campaignRow('ENABLED')[at('campaigns', '40')])}}, [
      location,
    ]),
    true,
  );
});

test('S2-2: a status-free positive keyword under an ad group that serves asks the flag (and none under a PAUSED one)', async () => {
  const groups = status => ({
    adGroups: {[at('adGroups', '55')]: {status, type: 'SEARCH_STANDARD', campaign: at('campaigns', '40')}},
    campaigns: campaignRow('ENABLED'),
  });
  assert.equal(await alone(groups('ENABLED'), [keywordOn(at('adGroups', '55'))], undefined, {execute: false}), true);
  assert.equal(await alone(groups('PAUSED'), [keywordOn(at('adGroups', '55'))], undefined, {execute: false}), false);
});

test('S2-2: a parent that is enabled between prepare and execute is judged again: the build is refused as changed, and nothing is sent', async () => {
  const campaigns = campaignRow('PAUSED'),
    x = customer({campaigns});
  try {
    const review = await x.prepare([location]);
    assert.equal(review.success, true, JSON.stringify(review).slice(0, 700));
    assert.equal(
      review.data.execute_requirements.spend_change_confirmed,
      false,
      'a PAUSED campaign asks none at prepare',
    );
    campaigns[at('campaigns', '40')].status = 'ENABLED';
    assertRefused(await x.execute(review, {spend_change_confirmed: false}), 'STATE_CHANGED', {
      writes: x.mutates.length,
    });
  } finally {
    x.store.close();
  }
});

test('S2-2: a tree built with its ad group under an existing campaign asks the flag when the campaign serves, and none when it is PAUSED', async () => {
  const world = status => ({
    campaigns: {
      [at('campaigns', '40')]: {
        status,
        advertisingChannelType: 'SHOPPING',
        shoppingSetting: {merchantId: '555'},
        biddingStrategyType: 'MANUAL_CPC',
      },
    },
  });
  const build = () => [
    {
      ad_group_operation: {
        create: {
          resource_name: at('adGroups', '-3'),
          name: 'Tree group',
          campaign: at('campaigns', '40'),
          status: 'ENABLED',
          type: 'SHOPPING_PRODUCT_ADS',
          cpc_bid_micros: '800000',
        },
      },
    },
    ...treeOperations(),
  ];
  assert.equal(await alone(world('ENABLED'), build()), true, 'under a serving campaign');
  assert.equal(await alone(world('PAUSED'), build()), false, 'under a PAUSED one');
});
