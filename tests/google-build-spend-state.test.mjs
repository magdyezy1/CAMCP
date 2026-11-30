// R2.5 M5 (r25-m5-google, row 32 of the split; S4-11, row 28): a create build asks for spend_change_confirmed only when it starts a child that serves at
// once under a parent that serves (Q1, owner 2026-11-15); a build that creates its own PAUSED campaign and its children asks none (the owner's decision of
// 2026-11-19, Q14). A Standard Shopping tree under a PAUSED ad group asks none either; under a serving one it does. Every test runs under ask_mode
// `spending`, never the default. Synthetic Google; nothing reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {admin, at, existingAdGroup, shoppingCustomer, treeEdit} from './fixtures/google-shopping-build.mjs';

const customer = rows => {
  const x = shoppingCustomer(rows);
  saveSpendPolicy(x.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  return x;
};
const budget = {
  campaign_budget_operation: {
    create: {
      resource_name: at('campaignBudgets', '-1'),
      name: 'Budget',
      amount_micros: '5000000',
      delivery_method: 'STANDARD',
      explicitly_shared: false,
    },
  },
};
const newCampaign = {
  campaign_operation: {
    create: {
      resource_name: at('campaigns', '-2'),
      name: 'Own campaign',
      status: 'PAUSED',
      advertising_channel_type: 'SEARCH',
      campaign_budget: at('campaignBudgets', '-1'),
      manual_cpc: {},
      network_settings: {target_google_search: true, target_search_network: false, target_content_network: false},
      contains_eu_political_advertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    },
  },
};
const adGroup = campaign => ({
  ad_group_operation: {
    create: {name: 'Group', campaign, status: 'ENABLED', type: 'SEARCH_STANDARD', cpc_bid_micros: '1000000'},
  },
});
const existingCampaign = status => ({
  campaigns: {[at('campaigns', '40')]: {status, advertisingChannelType: 'SEARCH'}},
});
/** Whether the review asks for the flag; an execute without it is refused when it does and applied when it does not. */
async function asks(x, operations) {
  const review = await x.prepare(operations);
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
  const needed = review.data.execute_requirements.spend_change_confirmed === true,
    done = await x.execute(review, {spend_change_confirmed: false});
  if (needed) assertRefused(done, 'SPEND_CONFIRMATION_REQUIRED', {writes: x.mutates.length});
  else assert.equal(done.success, true, JSON.stringify(done).slice(0, 900));
  return needed;
}

test('a build that creates its own PAUSED campaign and an ENABLED ad group under it asks no spend flag', async t => {
  const x = customer({});
  t.after(() => x.store.close());
  assert.equal(await asks(x, [budget, newCampaign, adGroup(at('campaigns', '-2'))]), false);
});

test('an ENABLED ad group under an existing campaign asks the flag when the campaign serves, and none when it is PAUSED', async t => {
  const serving = customer(existingCampaign('ENABLED'));
  t.after(() => serving.store.close());
  assert.equal(await asks(serving, [adGroup(at('campaigns', '40'))]), true, 'a serving parent');
  const paused = customer(existingCampaign('PAUSED'));
  t.after(() => paused.store.close());
  assert.equal(await asks(paused, [adGroup(at('campaigns', '40'))]), false, 'a paused parent');
});

test('the serving child is found through a build’s own chain: an ENABLED ad under a new PAUSED ad group of a serving campaign asks none; a new ENABLED one asks', async t => {
  const x = customer(existingCampaign('ENABLED'));
  t.after(() => x.store.close());
  const group = status => ({
    ad_group_operation: {
      create: {
        resource_name: at('adGroups', '-3'),
        name: 'Chain',
        campaign: at('campaigns', '40'),
        status,
        type: 'SEARCH_STANDARD',
        cpc_bid_micros: '1000000',
      },
    },
  });
  const ad = {
    ad_group_ad_operation: {
      create: {
        ad_group: at('adGroups', '-3'),
        status: 'ENABLED',
        ad: {
          responsive_search_ad: {
            headlines: [{text: 'One'}, {text: 'Two'}, {text: 'Three'}],
            descriptions: [{text: 'Alpha one.'}, {text: 'Beta two.'}],
          },
          final_urls: ['https://example.test/'],
        },
      },
    },
  };
  const fresh = async operations => {
    const y = customer(existingCampaign('ENABLED'));
    try {
      return await asks(y, operations);
    } finally {
      y.store.close();
    }
  };
  assert.equal(await fresh([group('PAUSED'), ad]), false, 'the ad sits under a PAUSED group');
  assert.equal(await fresh([group('ENABLED'), ad]), true, 'the group itself serves under a serving campaign');
});

test('S4-11: a Standard Shopping tree under a PAUSED ad group asks no flag; under an ad group that serves it does', async t => {
  const paused = customer(existingAdGroup());
  t.after(() => paused.store.close());
  const review = await paused.prepareEdit(treeEdit());
  assert.equal(review.success, true, JSON.stringify(review).slice(0, 900));
  assert.equal(review.data.execute_requirements.spend_change_confirmed, false);
  const done = await paused.execute(review, {spend_change_confirmed: false});
  assert.equal(done.success, true, JSON.stringify(done).slice(0, 900));

  const rows = existingAdGroup();
  rows.adGroups[at('adGroups', '55')].status = 'ENABLED';
  rows.campaigns[at('campaigns', '40')].status = 'ENABLED';
  const serving = customer(rows);
  t.after(() => serving.store.close());
  const live = await serving.prepareEdit(treeEdit());
  assert.equal(live.success, true, JSON.stringify(live).slice(0, 900));
  assert.equal(live.data.execute_requirements.spend_change_confirmed, true);
  assertRefused(await serving.execute(live, {spend_change_confirmed: false}), 'SPEND_CONFIRMATION_REQUIRED', {
    writes: serving.mutates.length,
  });
});
