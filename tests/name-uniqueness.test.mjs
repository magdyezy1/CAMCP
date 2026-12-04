// Package r25-name-uniqueness (live finding 2026-12-04: TikTok refused a campaign create with 40002, "Campaign name already exists", after the
// review had passed). A provider whose documentation says it refuses a duplicate name has its claimed names read before the write is sent:
// a holder refuses the prepare (NAME_ALREADY_USED), a name taken after the prepare is STATE_CHANGED at execute, and a list that was capped or
// failed leaves the check unknown, which the provider decides. The answers below are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorError} from '../dist/src/errors.js';
import {
  readNames,
  suggestName,
  nameCheckOf,
  nameRefusal,
  nameUnknownReason,
  refusingHolders,
} from '../dist/src/name-uniqueness.js';
import {googleBudgetFixture, budgetAction, gateway as budgetGateway} from './fixtures/google-budget-writes.mjs';
import {googleNameLookup} from '../dist/src/google-name-lookup.js';
import {microsoftNameLookup} from '../dist/src/microsoft-name-lookup.js';
import {gtmNameLookup, gtmNameRefuses} from '../dist/src/gtm-name-lookup.js';
import {tiktokNameLookup, tiktokRenameRefuses, tiktokKeyedCreateRefuses} from '../dist/src/tiktok-name-lookup.js';
import {advertiserWorld, answer} from './helpers/tiktok-advertiser-noise.mjs';
import {standardCreates} from './helpers/tiktok-standard-creates.mjs';
import {assertRefused} from './helpers/assert-refused.mjs';

const holder = (name = 'Spring', id = '9', status = 'PAUSED') => ({kind: 'campaign', name, id, status});

// ---- the shared module
test('a name that ends in a number is suggested with the next one; any other gets (2)', () => {
  assert.equal(suggestName('Spring'), 'Spring (2)');
  assert.equal(suggestName('Spring (2)'), 'Spring (3)');
  assert.equal(suggestName('Spring (x)'), 'Spring (x) (2)');
});

test('the refusal names the holder, its status and a name to try, and says nothing was sent', () => {
  const e = nameRefusal([holder('Spring', '555', 'ENABLE')]);
  assert.equal(e.code, 'NAME_ALREADY_USED');
  assert.equal(e.status, 409);
  assert.match(e.message, /555/);
  assert.match(e.message, /ENABLE/);
  assert.match(e.message, /Spring \(2\)/);
  assert.equal(e.details.submission, 'not_sent');
  assert.deepEqual(e.details.existing, [{kind: 'campaign', id: '555', status: 'ENABLE'}]);
});

test('readNames: a list read whole with no holder is free; a holder is returned whether or not the list was whole', async () => {
  const lookup = whole => ({reads: [{}], held: () => ({holders: [holder()], whole})});
  const free = await readNames({reads: [{}], held: () => ({holders: [], whole: true})}, async () => ({data: {}}));
  assert.deepEqual(free, {holders: []});
  assert.equal(nameCheckOf(free).status, 'free');
  for (const whole of [true, false]) {
    const found = await readNames(lookup(whole), async () => ({data: {}}));
    assert.equal(found.holders.length, 1, 'whole ' + whole);
  }
});

test('readNames: a list that is not whole, a read the provider failed, or an answer that cannot be read leaves the check unknown, never a refusal', async () => {
  const unwhole = await readNames({reads: [{}], held: () => ({holders: [], whole: false})}, async () => ({data: {}}));
  assert.equal(nameCheckOf(unwhole).status, 'unknown');
  assert.equal(nameCheckOf(unwhole).reason, 'list_not_whole');
  const failed = await readNames({reads: [{}], held: () => assert.fail('no answer to read')}, async () => {
    throw new MirrorError('UPSTREAM_UNAVAILABLE', 'down', {http_status: 503}, 503, true);
  });
  assert.deepEqual(failed.holders, []);
  assert.equal(nameCheckOf(failed).reason, 'read_failed:UPSTREAM_UNAVAILABLE');
  const unreadable = await readNames(
    {
      reads: [{}],
      held: () => {
        throw new TypeError('shape');
      },
    },
    async () => ({data: {}}),
  );
  assert.equal(nameCheckOf(unreadable).reason, 'unreadable');
});

test('readNames: an AMCP authority refusal is raised, not turned into unknown', async () => {
  await assert.rejects(
    readNames({reads: [{}], held: () => ({holders: [], whole: true})}, async () => {
      throw new MirrorError('FORBIDDEN', 'not yours', {}, 403);
    }),
    e => assertRefused(e, 'FORBIDDEN'),
  );
});

test('readNames: pages are followed up to five batches; a sixth page leaves the list not whole', async () => {
  let reads = 0;
  const lookup = {
    reads: [{page: 1}],
    more: responses => [{page: responses.length + 1}],
    held: () => ({holders: [], whole: true}),
  };
  const reading = await readNames(lookup, async () => ({data: {n: ++reads}}));
  assert.equal(reads, 5);
  assert.equal(reading.incomplete, 'list_not_whole');
});

// ---- Google Ads
const googlePlan = (kind, operations) => ({
  gateway: 'google_ads_native_action',
  method: 'POST',
  path: '/v25/customers/123/' + kind + ':mutate',
  accountId: '123',
  body: {operations},
});
const read = (path, query = {}, body, method = 'GET') => ({path, query, body, method});
const row = (resource, fields) => ({[resource]: fields});
const results = (...rows) => ({data: {results: rows}});
const campaignRow = (id, name, status = 'PAUSED') =>
  row('campaign', {resourceName: 'customers/123/campaigns/' + id, name, status});

test('Google: a campaign create whose name an enabled or paused campaign holds names it', () => {
  const lookup = googleNameLookup(googlePlan('campaigns', [{create: {name: 'Spring'}}]), read);
  assert.equal(lookup.reads.length, 1);
  const query = lookup.reads[0].body.query;
  assert.match(query, /campaign\.name IN \('Spring'\)/);
  assert.match(query, /campaign\.status IN \('ENABLED', 'PAUSED'\)/);
  const {holders, whole} = lookup.held([results(campaignRow(9, 'Spring'), campaignRow(10, 'Summer'))]);
  assert.deepEqual(holders, [{kind: 'campaign', name: 'Spring', id: 'customers/123/campaigns/9', status: 'PAUSED'}]);
  assert.equal(whole, true);
});

test('Google: a name nobody holds is free, and a list cut at its limit is not whole', () => {
  const lookup = googleNameLookup(googlePlan('campaigns', [{create: {name: 'Spring'}}]), read);
  assert.deepEqual(lookup.held([results()]), {holders: [], whole: true});
  const cut = Array.from({length: 100}, (_, i) => campaignRow(i + 100, 'Other ' + i));
  assert.equal(lookup.held([results(...cut)]).whole, false);
  assert.equal(lookup.held([{data: {results: [], nextPageToken: 'more'}}]).whole, false);
});

test('Google: an ad group clashes only inside its campaign, and only while not removed', () => {
  const create = {name: 'Group', campaign: 'customers/123/campaigns/7'},
    lookup = googleNameLookup(googlePlan('adGroups', [{create}]), read),
    query = lookup.reads[0].body.query;
  assert.match(query, /ad_group\.status != 'REMOVED'/);
  assert.match(query, /ad_group\.campaign IN \('customers\/123\/campaigns\/7'\)/);
  const adGroup = (id, campaign) =>
    row('adGroup', {resourceName: 'customers/123/adGroups/' + id, name: 'Group', status: 'ENABLED', campaign});
  const {holders} = lookup.held([
    results(adGroup(1, 'customers/123/campaigns/7'), adGroup(2, 'customers/123/campaigns/8')),
  ]);
  assert.deepEqual(
    holders.map(h => [h.kind, h.id]),
    [['ad group', 'customers/123/adGroups/1']],
  );
});

test('Google: an asset group is judged inside its campaign too', () => {
  const lookup = googleNameLookup(
    googlePlan('assetGroups', [{create: {name: 'Assets', campaign: 'customers/123/campaigns/7'}}]),
    read,
  );
  const group = (id, campaign) =>
    row('assetGroup', {resourceName: 'customers/123/assetGroups/' + id, name: 'Assets', status: 'ENABLED', campaign});
  assert.equal(
    lookup.held([results(group(1, 'customers/123/campaigns/7'), group(2, 'customers/123/campaigns/8'))]).holders.length,
    1,
  );
});

test('Google: a campaign rename is never its own holder, and another campaign of the new name is', () => {
  const rename = {update: {resourceName: 'customers/123/campaigns/9', name: 'Spring'}, updateMask: 'name'},
    lookup = googleNameLookup(googlePlan('campaigns', [rename]), read);
  assert.deepEqual(lookup.held([results(campaignRow(9, 'Spring'))]).holders, []);
  assert.equal(
    lookup.held([results(campaignRow(9, 'Spring'), campaignRow(10, 'Spring', 'ENABLED'))]).holders.length,
    1,
  );
  // An update that does not set the name claims none.
  assert.equal(
    googleNameLookup(
      googlePlan('campaigns', [
        {update: {resourceName: 'customers/123/campaigns/9', status: 'PAUSED'}, updateMask: 'status'},
      ]),
      read,
    ),
    undefined,
  );
});

test('Google: an ad group rename reads the ad group’s own campaign first and compares inside it', () => {
  const rename = {update: {resourceName: 'customers/123/adGroups/5', name: 'Group'}, updateMask: 'name'},
    lookup = googleNameLookup(googlePlan('adGroups', [rename]), read);
  assert.equal(lookup.reads.length, 2);
  assert.match(lookup.reads[1].body.query, /ad_group\.resource_name IN \('customers\/123\/adGroups\/5'\)/);
  const adGroup = (id, campaign) =>
    row('adGroup', {resourceName: 'customers/123/adGroups/' + id, name: 'Group', status: 'PAUSED', campaign});
  const selves = results(
    row('adGroup', {resourceName: 'customers/123/adGroups/5', campaign: 'customers/123/campaigns/7'}),
  );
  const names = results(
    adGroup(5, 'customers/123/campaigns/7'),
    adGroup(6, 'customers/123/campaigns/8'),
    adGroup(7, 'customers/123/campaigns/7'),
  );
  assert.deepEqual(
    lookup.held([names, selves]).holders.map(h => h.id),
    ['customers/123/adGroups/7'],
  );
  // A rename whose own campaign could not be read is not judged, and the answer is not whole.
  assert.deepEqual(lookup.held([names, results()]), {holders: [], whole: false});
});

test('Google: an unshared budget is no claim, a shared one is, and a name that cannot go into a query is left to Google', () => {
  assert.equal(
    googleNameLookup(googlePlan('campaignBudgets', [{create: {name: 'B', explicitlyShared: false}}]), read),
    undefined,
  );
  const shared = googleNameLookup(googlePlan('campaignBudgets', [{create: {name: 'B'}}]), read);
  assert.match(shared.reads[0].body.query, /campaign_budget\.name IN \('B'\)/);
  assert.equal(googleNameLookup(googlePlan('campaigns', [{create: {name: "O'Brien"}}]), read), undefined);
  assert.equal(googleNameLookup(googlePlan('campaigns', [{create: {name: 'a\nb'}}]), read), undefined);
  // A route that is no named resource claims nothing.
  assert.equal(googleNameLookup(googlePlan('campaignCriteria', [{create: {name: 'x'}}]), read), undefined);
});

test('Google: only an explicitly shared budget holds a budget name; the budget a campaign carries under its own name holds nothing (review S2-1)', () => {
  const lookup = googleNameLookup(googlePlan('campaignBudgets', [{create: {name: 'Brand'}}]), read);
  assert.match(lookup.reads[0].body.query, /campaign_budget\.explicitly_shared = TRUE/);
  const budget = (id, explicitlyShared) =>
    row('campaignBudget', {
      resourceName: 'customers/123/campaignBudgets/' + id,
      name: 'Brand',
      status: 'ENABLED',
      explicitlyShared,
    });
  assert.deepEqual(lookup.held([results(budget(1, false))]).holders, []);
  assert.deepEqual(
    lookup.held([results(budget(1, false), budget(2, true))]).holders.map(h => h.id),
    ['customers/123/campaignBudgets/2'],
  );
});

test('Google: the rows a create’s own lookup already read are the answer at prepare, with no second read; a mismatched answer is read again (review S3-1)', async () => {
  const plan = googlePlan('campaigns', [{create: {name: 'Spring'}}]),
    prefetched = [results(campaignRow(9, 'Spring'), campaignRow(10, 'Spring', 'REMOVED'))],
    seen = googleNameLookup(plan, read, prefetched);
  assert.deepEqual(seen.reads, []);
  const reading = await readNames(seen, async () => assert.fail('a prefetched answer is read again'));
  assert.deepEqual(
    reading.holders.map(h => h.id),
    ['customers/123/campaigns/9'],
    'a removed campaign holds no name',
  );
  assert.equal(reading.incomplete, undefined);
  // Two answers for one resource is not what the create's lookup reads: the check reads for itself.
  assert.equal(googleNameLookup(plan, read, [results(), results()]).reads.length, 1);
  // A create's own search is narrowed to the budgets the campaigns name, so it cannot show a campaign of the name on another budget: read again.
  const onBudget = googlePlan('campaigns', [
    {create: {name: 'Spring', campaignBudget: 'customers/123/campaignBudgets/5'}},
  ]);
  assert.equal(googleNameLookup(onBudget, read, [results()]).reads.length, 1);
  // A cut answer is not whole, and says so.
  const cut = Array.from({length: 100}, (_, i) => campaignRow(i + 100, 'Other ' + i));
  assert.equal(
    (await readNames(googleNameLookup(plan, read, [results(...cut)]), async () => assert.fail('read'))).incomplete,
    'list_not_whole',
  );
});

// ---- Microsoft Advertising
const microsoftPlan = (action, body) => ({
  gateway: 'microsoft_ads_native_action',
  action,
  method: action.startsWith('Add') ? 'POST' : 'PUT',
  path: '/CampaignManagement/v13/' + (action.endsWith('Campaigns') ? 'Campaigns' : 'AdGroups'),
  accountId: '1234',
  body,
});
const campaigns = (...rows) => ({data: {Campaigns: rows}});

test('Microsoft: a campaign create is compared case-insensitively with the account’s active and paused campaigns', () => {
  const lookup = microsoftNameLookup(
    microsoftPlan('AddCampaigns', {Campaigns: [{Name: 'Brand Search', Status: 'Paused'}]}),
  );
  assert.equal(lookup.reads[0].action, 'GetCampaignsByAccountId');
  const {holders, whole} = lookup.held([
    campaigns(
      {Id: '1', Name: 'brand search', Status: 'Paused'},
      {Id: '2', Name: 'Brand Search', Status: 'Deleted'},
      {Id: '3', Name: 'Other', Status: 'Active'},
    ),
  ]);
  assert.deepEqual(holders, [{kind: 'campaign', name: 'Brand Search', id: '1', status: 'Paused'}]);
  assert.equal(whole, true);
});

test('Microsoft: a campaign rename is never its own holder, and a list of a thousand is not whole', () => {
  const lookup = microsoftNameLookup(microsoftPlan('UpdateCampaigns', {Campaigns: [{Id: '1', Name: 'Brand Search'}]}));
  assert.deepEqual(lookup.held([campaigns({Id: '1', Name: 'BRAND SEARCH', Status: 'Active'})]).holders, []);
  assert.equal(lookup.held([campaigns({Id: '2', Name: 'Brand Search', Status: 'Active'})]).holders.length, 1);
  const thousand = Array.from({length: 1000}, (_, i) => ({Id: String(i + 10), Name: 'N' + i, Status: 'Active'}));
  assert.equal(lookup.held([campaigns(...thousand)]).whole, false);
  assert.equal(lookup.held([{data: {Campaigns: null}}]).whole, true);
  // An update that sets no name claims none.
  assert.equal(
    microsoftNameLookup(microsoftPlan('UpdateCampaigns', {Campaigns: [{Id: '1', Status: 'Paused'}]})),
    undefined,
  );
});

test('Microsoft: an ad group is refused only for an exact-case match on an Active ad group of its campaign; a paused holder or a case-only match is a warning (review S2-2)', async () => {
  const lookup = microsoftNameLookup(
    microsoftPlan('AddAdGroups', {CampaignId: '77', AdGroups: [{Name: 'Core', Status: 'Paused'}]}),
  );
  assert.equal(lookup.reads[0].action, 'GetAdGroupsByCampaignId');
  assert.equal(lookup.reads[0].body.CampaignId, '77');
  const answer = rows => [{data: {AdGroups: rows}}];
  const reading = async rows => readNames({...lookup, held: () => lookup.held(answer(rows))}, async () => ({data: {}}));
  const exact = await reading([{Id: '5', Name: 'Core', Status: 'Active'}]);
  assert.deepEqual(
    refusingHolders(exact).map(h => [h.kind, h.id, h.status]),
    [['ad group', '5', 'Active']],
  );
  for (const rows of [
    [{Id: '6', Name: 'Core', Status: 'Paused'}],
    [{Id: '7', Name: 'Core', Status: 'Expired'}],
    [{Id: '8', Name: 'core', Status: 'Active'}],
  ]) {
    const warned = await reading(rows);
    assert.equal(warned.holders.length, 1);
    assert.deepEqual(refusingHolders(warned), [], JSON.stringify(rows));
    assert.equal(nameCheckOf(warned).status, 'warning');
  }
  assert.equal(nameCheckOf(await reading([])).status, 'free');
  assert.equal(
    microsoftNameLookup(microsoftPlan('UpdateAdGroups', {CampaignId: '77', AdGroups: [{Id: '5', Name: 'Core'}]})).held([
      {data: {AdGroups: [{Id: '5', Name: 'Core', Status: 'Active'}]}},
    ]).holders.length,
    0,
  );
});

// ---- Tag Manager (advisory: the API pages are silent, the interface's rule is proved live)
const gtmPlan = (path, method, body) => ({
  gateway: 'gtm_native_action',
  method,
  path,
  accountId: '1',
  body,
  headers: {},
  query: {},
});
const w = 'accounts/1/containers/2/workspaces/3';
test('Tag Manager: an added or renamed tag, trigger or variable whose name another of the kind holds is named, as a warning lookup', () => {
  assert.equal(gtmNameRefuses, false);
  const lookup = gtmNameLookup(
    gtmPlan('/tagmanager/v2/' + w + '/bulk_update', 'POST', {
      changes: [
        {tag: {tagId: 'new_1', name: 'Pixel'}, changeStatus: 'added'},
        {trigger: {triggerId: '9', name: 'All Pages'}, changeStatus: 'updated'},
        {variable: {variableId: '5', name: 'Gone'}, changeStatus: 'deleted'},
      ],
    }),
  );
  assert.equal(lookup.advisory, true);
  assert.deepEqual(
    lookup.reads.map(r => r.path),
    ['/tagmanager/v2/' + w + '/tags', '/tagmanager/v2/' + w + '/triggers'],
  );
  const {holders, whole} = lookup.held([
    {
      data: {
        tag: [
          {tagId: '1', name: 'Pixel'},
          {tagId: '2', name: 'Other'},
        ],
      },
    },
    {
      data: {
        trigger: [
          {triggerId: '9', name: 'All Pages'},
          {triggerId: '10', name: 'All Pages'},
        ],
      },
    },
  ]);
  assert.deepEqual(
    holders.map(h => [h.kind, h.id]),
    [
      ['tag', '1'],
      ['trigger', '10'],
    ],
  );
  assert.equal(whole, true);
});

test('Tag Manager: a page that names a next page is followed, and one left unread makes the list not whole; a plain create and update are read too', () => {
  const lookup = gtmNameLookup(gtmPlan('/tagmanager/v2/' + w + '/variables', 'POST', {name: 'Var'}));
  const first = {data: {variable: [], nextPageToken: 't2'}};
  const next = lookup.more([first]);
  assert.equal(next[0].query.pageToken, 't2');
  assert.equal(lookup.held([first]).whole, false);
  assert.equal(lookup.held([first, {data: {variable: [{variableId: '3', name: 'Var'}]}}]).whole, true);
  assert.equal(gtmNameLookup(gtmPlan('/tagmanager/v2/' + w + '/variables/3', 'PUT', {name: 'Var'})).reads.length, 1);
  assert.equal(gtmNameLookup(gtmPlan('/tagmanager/v2/' + w + '/variables/3', 'POST', {name: 'Var'})), undefined);
});

// ---- TikTok, through the review lifecycle (src/write-review.ts)
const campaignRowOf = (id, name, status = 'ENABLE') => ({
  campaign_id: id,
  campaign_name: name,
  operation_status: status,
});
/** A TikTok whose campaign list answers a name read with `rows`; `page` shapes its page_info, a function of the page asked for. */
function nameWorld({
  rows = [],
  page = n => ({page: n, page_size: 100, total_number: rows.length, total_page: 1}),
} = {}) {
  const state = {rows, page, asked: []};
  const get = (path, url) => {
    if (path !== '/v1.3/campaign/get/') return undefined;
    const filtering = JSON.parse(url.searchParams.get('filtering') ?? '{}');
    if (filtering.campaign_name === undefined) return undefined;
    const asked = Number(url.searchParams.get('page') ?? 1);
    state.asked.push({name: filtering.campaign_name, page: asked});
    return Response.json(answer({list: state.rows, page_info: state.page(asked)}));
  };
  return {state, get};
}
const world = () => advertiserWorld({rotating: false});

test('TikTok: a campaign create whose name a campaign holds is refused at prepare, naming it, with nothing stored and nothing sent', async () => {
  const names = nameWorld({rows: [campaignRowOf('555', 'Synthetic campaign')]}),
    f = standardCreates(world(), {tenant: 'name-prepare', get: names.get});
  try {
    const refused = await f.prepare('campaign');
    assertRefused(refused, 'NAME_ALREADY_USED', {writes: () => f.sent.length, message: /555/});
    assert.match(refused.error.message, /ENABLE/);
    assert.match(refused.error.message, /Synthetic campaign \(2\)/);
    assert.deepEqual(names.state.asked, [{name: 'Synthetic campaign', page: 1}]);
  } finally {
    f.close();
  }
});

test('TikTok: the corrected name prepares, says the check found it free, and executes', async () => {
  const names = nameWorld({rows: [campaignRowOf('555', 'Synthetic campaign')]}),
    f = standardCreates(world(), {tenant: 'name-free', get: names.get});
  try {
    const review = (await f.prepare('campaign', p => ({...p, campaign_name: 'Synthetic campaign (2)'}))).data;
    assert.equal(review.name_check.status, 'free');
    assert.equal(f.store.document(f.tenant, 'write_review', review.review_id).name_check.status, 'free');
    assert.equal((await f.execute(review)).success, true);
    assert.equal(f.sent.length, 1);
  } finally {
    f.close();
  }
});

test('TikTok: only an exact, live name holds it: another case, a deleted campaign and a fuzzy neighbour hold nothing', async () => {
  const names = nameWorld({
      rows: [
        campaignRowOf('1', 'synthetic campaign'),
        campaignRowOf('2', 'Synthetic campaign', 'DELETE'),
        campaignRowOf('3', 'Synthetic campaign 2024'),
      ],
    }),
    f = standardCreates(world(), {tenant: 'name-exact', get: names.get});
  try {
    const review = (await f.prepare('campaign')).data;
    assert.equal(review.name_check.status, 'free');
  } finally {
    f.close();
  }
});

test('TikTok: a name taken after the prepare is STATE_CHANGED at execute, nothing claimed or sent', async () => {
  const names = nameWorld(),
    f = standardCreates(world(), {tenant: 'name-execute', get: names.get});
  try {
    const review = (await f.prepare('campaign')).data;
    assert.equal(review.name_check.status, 'free');
    names.state.rows = [campaignRowOf('777', 'Synthetic campaign', 'DISABLE')];
    names.state.page = n => ({page: n, page_size: 100, total_number: 1, total_page: 1});
    const refused = await f.execute(review);
    assertRefused(refused, 'STATE_CHANGED', {writes: () => f.sent.length});
    assert.equal(refused.error.details.submission, 'not_sent');
    assert.deepEqual(refused.error.details.existing, [{kind: 'campaign', id: '777', status: 'DISABLE'}]);
    assert.equal(refused.error.details.suggested_name, 'Synthetic campaign (2)');
    // The remedy names the new holder and a name to try, not the generic state hashes (review S3-3), and the next call is given.
    assert.equal(refused.error.details.reason, 'name_taken');
    assert.match(refused.error.remedy.action, /took the name this review claims/);
    assert.match(refused.error.remedy.action, /suggested_name/);
    assert.ok(refused.error.details.next_call, 'the call that prepares it again');
    assert.equal(f.claimState(review), undefined);
  } finally {
    f.close();
  }
});

test('TikTok: a list that is not whole leaves the check unknown, the review says so, and execute leaves it to TikTok', async () => {
  // Page 1 says there are two pages and the second answer repeats page 1: the list was not read whole.
  const names = nameWorld({page: () => ({page: 1, page_size: 100, total_number: 150, total_page: 2})}),
    f = standardCreates(world(), {tenant: 'name-unknown', get: names.get});
  try {
    const review = (await f.prepare('campaign')).data;
    assert.equal(review.name_check.status, 'unknown');
    assert.equal(review.name_check.reason, 'list_not_whole');
    assert.ok(
      review.execute_requirements.reasons.some(
        r => r.effect === 'name_not_checked' && /provider decides/.test(r.reason),
      ),
    );
    assert.equal((await f.execute(review)).success, true);
    assert.equal(f.sent.length, 1);
  } finally {
    f.close();
  }
});

test('the compact view keeps the review’s name lines: the default prepare answer and a plan step’s review view both carry name_check and its reason', async () => {
  const names = nameWorld({page: () => ({page: 1, page_size: 100, total_number: 150, total_page: 2})}),
    f = standardCreates(world(), {tenant: 'name-compact', get: names.get});
  try {
    // No `evidence` is sent: the compact form (r25-compact-prepare) is the answer.
    const review = (await f.prepare('campaign')).data;
    assert.equal(review.name_check.status, 'unknown');
    assert.ok(review.execute_requirements.reasons.some(r => r.effect === 'name_not_checked'));
    const {reviewView} = await import('../dist/src/campaign-view.js');
    const view = reviewView(review, 'run', 'step');
    assert.equal(view.name_check.status, 'unknown');
    assert.ok(view.execute_requirements.reasons.some(r => r.effect === 'name_not_checked'));
  } finally {
    f.close();
  }
});

test('TikTok: a create that carries a request_id is a warning, never a refusal: the page says that key is how a duplicate name is created (review S1-1)', async () => {
  assert.equal(tiktokKeyedCreateRefuses, false);
  const names = nameWorld({rows: [campaignRowOf('555', 'Synthetic campaign')]}),
    f = standardCreates(world(), {tenant: 'name-keyed', get: names.get});
  try {
    const review = (await f.prepare('campaign', p => ({...p, request_id: '700100200300'}))).data;
    assert.equal(review.name_check.status, 'warning');
    assert.deepEqual(
      review.name_check.existing.map(e => e.id),
      ['555'],
    );
    assert.ok(review.execute_requirements.reasons.some(r => r.effect === 'name_may_clash'));
    assert.equal((await f.execute(review)).success, true);
    assert.equal(f.sent.length, 1);
    // The warning is read once, at prepare: its answer is never used at execute.
    assert.equal(names.state.asked.length, 1);
    // The same create without a key is the live case: refused.
    assertRefused(await f.prepare('campaign'), 'NAME_ALREADY_USED', {writes: () => f.sent.length - 1});
  } finally {
    f.close();
  }
});

test('TikTok: a Smart+ create (it always carries a request_id) is advisory, a classic one without a key refuses (review S1-1)', () => {
  const plan = (path, body) => ({
    gateway: 'tiktok_native_action',
    method: 'POST',
    path,
    accountId: '9000000000000000001',
    body,
  });
  assert.equal(
    tiktokNameLookup(plan('/v1.3/smart_plus/campaign/create/', {campaign_name: 'Spring', request_id: '1'}), read)
      .advisory,
    true,
  );
  assert.equal(
    tiktokNameLookup(plan('/v1.3/campaign/create/', {campaign_name: 'Spring', request_id: '1'}), read).advisory,
    true,
  );
  assert.equal(tiktokNameLookup(plan('/v1.3/campaign/create/', {campaign_name: 'Spring'}), read).advisory, undefined);
});

test('TikTok: a warning-only check is not read again at execute (review S2-3)', async () => {
  const names = nameWorld({rows: [campaignRowOf('555', 'Renamed')]}),
    f = standardCreates(world(), {tenant: 'name-no-reread', get: names.get});
  try {
    const review = (
      await f.write({
        action: 'prepare',
        arguments: {
          action: 'tiktok_campaign_update',
          account_id: f.world.id,
          payload: {advertiser_id: f.world.id, campaign_id: '300', campaign_name: 'Renamed'},
        },
      })
    ).data;
    assert.equal(names.state.asked.length, 1);
    assert.equal((await f.execute(review)).success, true);
    assert.equal(names.state.asked.length, 1, 'no name read at execute');
  } finally {
    f.close();
  }
});

test('TikTok: a holder on the first page is a refusal although the list has more pages', async () => {
  const names = nameWorld({
      rows: [campaignRowOf('555', 'Synthetic campaign')],
      page: n => ({page: n, page_size: 100, total_number: 500, total_page: 5}),
    }),
    f = standardCreates(world(), {tenant: 'name-evidence', get: names.get});
  try {
    assertRefused(await f.prepare('campaign'), 'NAME_ALREADY_USED', {writes: () => f.sent.length});
  } finally {
    f.close();
  }
});

test('TikTok: an ad group or ad create claims no name: no campaign name read is made for it', async () => {
  const names = nameWorld({rows: [campaignRowOf('555', 'Synthetic ad group')]}),
    f = standardCreates(world(), {tenant: 'name-children', get: names.get});
  try {
    for (const kind of ['adgroup', 'ad']) assert.equal((await f.prepare(kind)).success, true, kind);
    assert.deepEqual(names.state.asked, []);
  } finally {
    f.close();
  }
});

test('TikTok: the lookup reads the campaign list by the name, for a classic and a Smart+ create, and for no other route', () => {
  const plan = (path, body) => ({
    gateway: 'tiktok_native_action',
    method: 'POST',
    path,
    accountId: '9000000000000000001',
    body,
  });
  for (const path of ['/v1.3/campaign/create/', '/v1.3/smart_plus/campaign/create/']) {
    const lookup = tiktokNameLookup(plan(path, {campaign_name: '  Spring  '}), read);
    assert.equal(lookup.reads[0].path, '/v1.3/campaign/get/');
    assert.deepEqual(lookup.reads[0].query.filtering, {campaign_name: 'Spring'});
  }
  for (const path of ['/v1.3/adgroup/create/', '/v1.3/ad/create/'])
    assert.equal(
      tiktokNameLookup(plan(path, {campaign_name: 'Spring', adgroup_name: 'Spring'}), read),
      undefined,
      path,
    );
  // A rename is read too, but advisory (the one switch is tiktokRenameRefuses), and a status-only update claims no name.
  const rename = tiktokNameLookup(plan('/v1.3/campaign/update/', {campaign_id: '5', campaign_name: 'Spring'}), read);
  assert.equal(rename.advisory, true);
  assert.equal(tiktokRenameRefuses, false);
  assert.equal(tiktokNameLookup(plan('/v1.3/campaign/update/', {campaign_id: '5'}), read), undefined);
  assert.equal(tiktokNameLookup(plan('/v1.3/campaign/create/', {campaign_name: 'Spring'}), read).advisory, undefined);
});

test('TikTok: a rename to a held name is a warning in the review, never a refusal, and never a changed state at execute; the renamed campaign is no holder of its own name', async () => {
  const names = nameWorld({rows: [campaignRowOf('300', 'Renamed'), campaignRowOf('555', 'Renamed')]}),
    f = standardCreates(world(), {tenant: 'name-rename', get: names.get});
  try {
    const review = (
      await f.write({
        action: 'prepare',
        arguments: {
          action: 'tiktok_campaign_update',
          account_id: f.world.id,
          payload: {advertiser_id: f.world.id, campaign_id: '300', campaign_name: 'Renamed'},
        },
      })
    ).data;
    assert.equal(review.name_check.status, 'warning');
    assert.deepEqual(
      review.name_check.existing.map(e => e.id),
      ['555'],
    );
    assert.ok(review.execute_requirements.reasons.some(r => r.effect === 'name_may_clash'));
    assert.equal((await f.execute(review)).success, true);
    assert.equal(f.sent.length, 1);
  } finally {
    f.close();
  }
});

// ---- review round 2 (S4-1, S3-2, S4-2, S4-3, S4-4)
test('a match that differs only by whitespace is a warning, never a refusal: neither TikTok nor Microsoft documents trimming (review S4-1)', () => {
  const tiktok = (claim, rowName) => {
    const lookup = tiktokNameLookup(
      {
        gateway: 'tiktok_native_action',
        method: 'POST',
        path: '/v1.3/campaign/create/',
        accountId: '9000000000000000001',
        body: {campaign_name: claim},
      },
      read,
    );
    return lookup.held([{data: {data: {list: [campaignRowOf('5', rowName)], page_info: {page: 1, total_page: 1}}}}]);
  };
  const reading = found => ({holders: found.holders});
  assert.deepEqual(
    refusingHolders(reading(tiktok('Spring', 'Spring'))).map(h => h.id),
    ['5'],
  );
  assert.deepEqual(
    refusingHolders(reading(tiktok('Spring ', 'Spring '))).map(h => h.id),
    ['5'],
  );
  for (const [claim, rowName] of [
    ['Spring ', 'Spring'],
    ['Spring', ' Spring'],
    ['Spring', 'Spring '],
  ]) {
    const found = tiktok(claim, rowName);
    assert.equal(found.holders.length, 1, JSON.stringify([claim, rowName]));
    assert.deepEqual(refusingHolders(reading(found)), [], JSON.stringify([claim, rowName]));
  }
  const microsoft = (claim, rowName) =>
    microsoftNameLookup(microsoftPlan('AddCampaigns', {Campaigns: [{Name: claim, Status: 'Paused'}]})).held([
      campaigns({Id: '1', Name: rowName, Status: 'Paused'}),
    ]);
  assert.deepEqual(
    refusingHolders(reading(microsoft('Brand', 'BRAND'))).map(h => h.id),
    ['1'],
    'case is cited',
  );
  assert.deepEqual(refusingHolders(reading(microsoft('Brand ', 'Brand'))), []);
  assert.equal(microsoft('Brand ', 'Brand').holders.length, 1);
});

test('Tag Manager: the review’s own workspace snapshot answers the check with no read; a rename to the name an entity already holds claims nothing (review S3-2)', async () => {
  const snapshot = {
    amcpWorkspaceSnapshot: 1,
    path: w,
    entities: {
      tag: {1: {tagId: '1', name: 'Pixel'}},
      trigger: {},
      variable: {3: {variableId: '3', name: 'Var'}},
    },
  };
  const lookup = gtmNameLookup(
    gtmPlan('/tagmanager/v2/' + w + '/bulk_update', 'POST', {
      changes: [{tag: {tagId: 'new_1', name: 'Pixel'}, changeStatus: 'added'}],
    }),
    undefined,
    undefined,
    [snapshot],
  );
  assert.deepEqual(lookup.reads, []);
  const reading = await readNames(lookup, async () => assert.fail('the snapshot was read again'));
  assert.deepEqual(
    reading.holders.map(h => [h.kind, h.id]),
    [['tag', '1']],
  );
  assert.equal(reading.incomplete, undefined);
  // Without the snapshot the lists are read, as before.
  assert.equal(
    gtmNameLookup(
      gtmPlan('/tagmanager/v2/' + w + '/bulk_update', 'POST', {
        changes: [{tag: {tagId: 'new_1', name: 'Pixel'}, changeStatus: 'added'}],
      }),
    ).reads.length,
    1,
  );
  const put = gtmPlan('/tagmanager/v2/' + w + '/variables/3', 'PUT', {name: 'Var'});
  assert.equal(gtmNameLookup(put, undefined, undefined, [{variableId: '3', name: 'Var'}]), undefined);
  assert.equal(gtmNameLookup(put, undefined, undefined, [{variableId: '3', name: 'Old'}]).reads.length, 1);
});

test('an unknown check of an advisory lookup says nothing of the provider refusing; one of a documented rule does (review S4-3)', async () => {
  const unknown = {reads: [{}], held: () => ({holders: [], whole: false})};
  const advisory = nameCheckOf(await readNames({...unknown, advisory: true}, async () => ({data: {}}))),
    refusing = nameCheckOf(await readNames(unknown, async () => ({data: {}})));
  assert.equal(advisory.status, 'unknown');
  assert.equal(advisory.advisory, true);
  assert.doesNotMatch(nameUnknownReason(advisory), /refuses/);
  assert.match(nameUnknownReason(refusing), /refuses the write/);
});

test('a name read is made once: a read the provider fails is not retried, and the review is prepared with the check unknown (review S4-4)', async () => {
  let calls = 0;
  const f = standardCreates(world(), {
    tenant: 'name-once',
    get: (path, url) => {
      if (
        path !== '/v1.3/campaign/get/' ||
        JSON.parse(url.searchParams.get('filtering') ?? '{}').campaign_name === undefined
      )
        return undefined;
      calls++;
      return new Response('unavailable', {status: 503});
    },
  });
  try {
    const review = (await f.prepare('campaign')).data;
    assert.equal(review.name_check.status, 'unknown');
    assert.match(review.name_check.reason, /^read_failed:/);
    assert.equal(calls, 1, 'a read-only request is otherwise tried three times');
  } finally {
    f.close();
  }
});

test('the parts of a group show their own name check, and name reasons of different holders are not merged (review S4-2)', async () => {
  const {groupReasonKey} = await import('../dist/src/write-groups.js');
  const clash = reason => ({effect: 'name_may_clash', reason});
  assert.notEqual(groupReasonKey(clash('holder 1')), groupReasonKey(clash('holder 2')));
  assert.equal(groupReasonKey(clash('holder 1')), groupReasonKey(clash('holder 1')));
  // Any other effect reason is still one per effect.
  assert.equal(
    groupReasonKey({effect: 'stops_delivery', reason: 'a'}),
    groupReasonKey({effect: 'stops_delivery', reason: 'b'}),
  );
  assert.equal(groupReasonKey({flag: 'spend_change_confirmed', reason: 'a'}), 'spend_change_confirmed');
  // A group of 30 shared budgets is two parts; each part's answer carries its own name_check, and so do the plan's views of it.
  const f = googleBudgetFixture();
  try {
    const group = await f.write({
      action: 'prepare',
      gateway: budgetGateway,
      connection_id: 'g',
      arguments: {
        action: budgetAction,
        account_id: '123',
        payload: {
          operations: Array.from({length: 30}, (_, i) => ({
            create: {name: 'Group budget ' + i, amountMicros: '5000000', deliveryMethod: 'STANDARD'},
          })),
        },
      },
    });
    assert.equal(group.data.group, true, JSON.stringify(group).slice(0, 300));
    assert.deepEqual(
      group.data.parts.map(p => p.name_check?.status),
      ['free', 'free'],
    );
    const {reviewView} = await import('../dist/src/campaign-view.js');
    const view = reviewView({...group.data, parts: group.data.parts}, 'run', 'step');
    assert.deepEqual(
      view.parts.map(p => p.name_check?.status),
      ['free', 'free'],
    );
  } finally {
    f.close();
  }
});
