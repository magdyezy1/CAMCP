import test from 'node:test';
import assert from 'node:assert/strict';
import {compileMicrosoft} from '../dist/src/microsoft-native.js';
import {resolveMicrosoftParent, microsoftParentScanBudget} from '../dist/src/microsoft-parent-lookup.js';

// r25-gate50-findings: the campaign of an ad group is found from the account's own lists for every Microsoft write that names an ad group.
// The reader is a synthetic one: campaign 10 holds ad groups 100 and 101, campaign 20 holds 200.
const holders = {10: ['100', '101'], 20: ['200']};
function stage() {
  const seen = [];
  return {
    seen,
    open: () => async request => {
      seen.push(request.action);
      if (request.action === 'GetCampaignsByAccountId')
        return {status: 200, data: {Campaigns: Object.keys(holders).map(Id => ({Id}))}};
      return {status: 200, data: {AdGroups: (holders[request.body.CampaignId] ?? []).map(Id => ({Id}))}};
    },
  };
}
const without = {account_id: '123'};
const plans = {
  keyword: ad => ({
    ...without,
    action: 'AddKeywords',
    payload: {AdGroupId: ad, Keywords: [{Text: 'x', MatchType: 'Exact'}]},
  }),
  ad: ad => ({...without, action: 'DeleteAds', payload: {AdGroupId: ad, AdIds: ['1']}}),
  association: (...ads) => ({
    ...without,
    action: 'SetAdExtensionsAssociations',
    ad_extension_types: ['SitelinkAdExtension'],
    payload: {
      AssociationType: 'AdGroup',
      AdExtensionIdToEntityIdAssociations: ads.map((EntityId, i) => ({EntityId, AdExtensionId: String(800 + i)})),
    },
  }),
};

test('keywords, ads and ad group associations get their campaign from the account lists', async () => {
  for (const [name, input, campaign] of [
    ['keyword', plans.keyword('200'), '20'],
    ['ad', plans.ad('101'), '10'],
    ['association', plans.association('100', '101'), '10'],
  ]) {
    const plan = compileMicrosoft(input),
      s = stage(),
      found = await resolveMicrosoftParent(plan, s);
    assert.equal(plan.scopeContext.campaignId, campaign, name);
    assert.equal(found.campaign.id, campaign, name);
    assert.match(found.message, /found automatically/, name);
  }
});

test('a typed campaign_id, a read, or a request with no ad group is never looked up', async () => {
  const s = stage(),
    typed = compileMicrosoft({...plans.keyword('200'), campaign_id: '20'});
  assert.equal(await resolveMicrosoftParent(typed, s), undefined);
  assert.equal(
    await resolveMicrosoftParent(
      compileMicrosoft({
        ...without,
        action: 'GetCampaignsByAccountId',
        payload: {AccountId: '123', CampaignType: 'Search'},
      }),
      s,
    ),
    undefined,
  );
  const campaignWrite = compileMicrosoft({
    ...without,
    action: 'UpdateCampaigns',
    payload: {Campaigns: [{Id: '10', Status: 'Paused'}]},
  });
  assert.equal(await resolveMicrosoftParent(campaignWrite, s), undefined);
  assert.deepEqual(s.seen, []);
});

test('an ad group in no campaign, ad groups of two campaigns, and an association across campaigns are refused with their reason', async () => {
  const none = compileMicrosoft(plans.keyword('999'));
  await assert.rejects(
    resolveMicrosoftParent(none, stage()),
    e => e.code === 'STATE_NOT_FOUND' && /999/.test(e.message),
  );
  assert.equal(none.scopeContext?.campaignId, undefined);
  const across = compileMicrosoft(plans.association('100', '200'));
  await assert.rejects(
    resolveMicrosoftParent(across, stage()),
    e => e.code === 'INVALID_MICROSOFT_REQUEST' && /different campaigns \(10, 20\)/.test(e.message),
  );
});

test('the scan stops at its bound and says what it read', async () => {
  assert.equal(microsoftParentScanBudget, 40);
  const reads = [];
  const deep = {
    open: () => async request => {
      reads.push(request.action);
      return request.action === 'GetCampaignsByAccountId'
        ? {status: 200, data: {Campaigns: Array.from({length: 60}, (_, i) => ({Id: String(i + 1)}))}}
        : {status: 200, data: {AdGroups: []}};
    },
  };
  await assert.rejects(
    resolveMicrosoftParent(compileMicrosoft(plans.keyword('999')), deep),
    e => e.code === 'INVALID_MICROSOFT_REQUEST' && /read 39 of this account’s 60 Search campaigns/.test(e.message),
  );
  assert.equal(reads.length, 40);
});
