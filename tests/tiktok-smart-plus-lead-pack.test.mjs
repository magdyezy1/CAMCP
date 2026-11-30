import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {campaignRecipe, campaignRecipes} from '../dist/src/campaign-recipes.js';
import {recipeDependencies} from '../dist/src/capability-eligibility.js';
import {recipeObjective} from '../dist/src/recipe-context.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {
  smartPlusLeadAccount,
  smartPlusLeadAdvertiser,
  smartPlusLeadBriefs,
} from './fixtures/tiktok-smart-plus-lead.mjs';

/**
 * The Smart+ Instant Form lead generation pack, `tiktok_smart_plus_instant_form` (package r25-m4b-smartlead, matrix R13): a paused LEAD_GENERATION
 * campaign, an Instant Form ad group and a Spark Ad with the published form, the last two starting ENABLE under the disabled campaign so that the
 * go-live is one reviewed change of the campaign. Its preflight reads the form, the identity, the post and the CTA portfolio. Synthetic advertiser
 * (tests/fixtures/tiktok-smart-plus-web.mjs) with a list of published forms added; nothing reaches TikTok.
 */
const gateway = 'tiktok_native_action',
  CONNECTION = '32323232-3232-4323-8323-323232323232',
  actor = {tenantId: 'tiktok-smart-plus-lead-pack', userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  account = smartPlusLeadAccount,
  pack = 'tiktok_smart_plus_instant_form',
  placeholder = 'assigned when the plan is saved';
const {form: brief, search: searchBrief} = smartPlusLeadBriefs(CONNECTION);
function setup(options = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 74).toString('base64'));
  store.putConnection(
    admin,
    {
      id: CONNECTION,
      tenantId: actor.tenantId,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'TikTok login',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const advertiser = smartPlusLeadAdvertiser(options);
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(advertiser.fetch, undefined, undefined, undefined, 10000),
    undefined,
    {
      allowWrites: true,
      requireBeforeState: true,
      maxBudgetChange: 0,
    },
  );
  const calls = [];
  const call = input => {
    calls.push(input.action);
    return service.call('amcp_campaign', input, actor);
  };
  return {store, call, calls, ...advertiser, close: () => store.close()};
}
async function launch(f, business, recipe = pack) {
  const created = await f.call({action: 'create_from_recipe', recipe, business});
  if (!created.success) return {created};
  const id = created.data.id,
    preview = await f.call({action: 'approve', id}),
    approved = await f.call({
      action: 'approve',
      id,
      confirmed: true,
      plan_hash: preview.data.plan_hash,
      summary_hash: preview.data.summary_hash,
    });
  assert.equal(approved.success, true, JSON.stringify(approved).slice(0, 1200));
  return {created, id, result: await f.call({action: 'run', id})};
}

test('the pack is a guided recipe that groups as leads and names the form among its dependencies', () => {
  const definition = campaignRecipes.find(r => r.id === pack);
  assert.ok(definition, 'registered');
  assert.equal(definition.platform, 'tiktok');
  for (const key of [
    'name',
    'account_id',
    'connection_id',
    'currency',
    'daily_budget',
    'location_ids',
    'tiktok_item_id',
    'identity_type',
    'identity_id',
    'call_to_action_id',
    'start_time',
    'page_id',
  ])
    assert.ok(definition.required.includes(key), 'requires ' + key);
  assert.ok(
    !definition.required.includes('destination_url') && !definition.required.includes('pixel_id'),
    'a form has no landing page or pixel',
  );
  assert.equal(recipeObjective(pack), 'leads');
  assert.ok(recipeDependencies[pack].objects.includes('published_instant_form'));
  assert.deepEqual(recipeDependencies[pack].actions, [
    'tiktok_smart_plus_campaign_create',
    'tiktok_smart_plus_adgroup_create',
    'tiktok_smart_plus_ad_create',
  ]);
});

test('a brief compiles to a DISABLE lead campaign, an ENABLE Instant Form ad group and an ENABLE Spark Ad with the form; the plan’s keys are placeholders', () => {
  const plan = campaignRecipe(pack, brief);
  assert.deepEqual(
    plan.steps.map(s => [s.id, s.depends_on]),
    [
      ['smart_plus_campaign', []],
      ['smart_plus_adgroup', ['smart_plus_campaign']],
      ['smart_plus_ad', ['smart_plus_adgroup']],
    ],
  );
  const [c, g, a] = plan.steps.map(s => s.arguments.payload);
  assert.equal(c.objective_type, 'LEAD_GENERATION');
  assert.equal(c.sales_destination, undefined);
  assert.equal(c.operation_status, 'DISABLE');
  assert.equal(c.request_id, placeholder);
  assert.equal(c.budget, 25.5);
  assert.equal(g.request_id, placeholder);
  assert.equal(g.operation_status, 'ENABLE');
  assert.equal(g.promotion_type, 'LEAD_GENERATION');
  assert.equal(g.promotion_target_type, 'INSTANT_PAGE');
  assert.equal(g.optimization_goal, 'LEAD_GENERATION');
  assert.equal(g.billing_event, 'OCPM');
  assert.equal(g.pixel_id, undefined);
  assert.deepEqual(a.page_list, [{page_id: '7700149'}]);
  assert.equal(a.landing_page_url_list, undefined);
  assert.deepEqual(plan.steps[2].prerequisites, ['tiktok_spark_post', 'tiktok_cta_portfolio', 'tiktok_instant_form']);
  for (const [extra, field] of [[{end_time: '2026-12-31T10:00:00+03:00'}, 'end_time']])
    assert.throws(
      () => campaignRecipe(pack, {...brief, ...extra}),
      e => e.details?.field === field,
      field,
    );
  // A brief without its form is the generic incomplete-brief refusal.
  assert.throws(() => campaignRecipe(pack, {...brief, page_id: undefined}), /Complete the brief/);
});

test('a launch builds the three objects, preflight reads the form, and the go-live is one reviewed change of the campaign', async t => {
  const f = setup();
  t.after(f.close);
  const {id, result} = await launch(f, brief);
  assert.equal(result.success, true, JSON.stringify(result).slice(0, 1500));
  assert.ok(f.requests.includes('GET /v1.3/page/get/'), 'the published forms were read before any create');
  assert.ok(
    f.requests.indexOf('GET /v1.3/page/get/') < f.requests.findIndex(r => r.startsWith('POST')),
    'read before the first write',
  );
  assert.deepEqual(
    f.writes.map(w => w.path),
    ['/v1.3/smart_plus/campaign/create/', '/v1.3/smart_plus/adgroup/create/', '/v1.3/smart_plus/ad/create/'],
  );
  const [c, g, a] = f.writes.map(w => w.body);
  assert.match(c.request_id, /^[1-9][0-9]{0,18}$/);
  assert.notEqual(c.request_id, g.request_id);
  assert.deepEqual(a.page_list, [{page_id: '7700149'}]);
  const plan = (await f.call({action: 'get', id, detail: 'full'})).data;
  assert.ok(
    plan.steps.every(s => s.status === 'verified'),
    JSON.stringify(plan.steps.map(s => s.status)),
  );
  const activation = await f.call({action: 'activation_plan', id});
  assert.equal(activation.success, true, JSON.stringify(activation).slice(0, 800));
  const draft = (await f.call({action: 'get', id: activation.data.id, detail: 'full'})).data;
  assert.deepEqual(
    draft.steps.map(s => [s.id, s.arguments.action]),
    [['activate_campaign', 'tiktok_smart_plus_campaign_status_update']],
  );
});

test('a form TikTok does not return for the advertiser blocks the plan at preflight, before anything is created', async t => {
  const f = setup({forms: [{page_id: '7700150', status: 'PUBLISHED'}]});
  t.after(f.close);
  const created = await f.call({action: 'create_from_recipe', recipe: pack, business: brief});
  assert.equal(created.success, true, JSON.stringify(created).slice(0, 600));
  assert.equal((await f.call({action: 'preflight', id: created.data.id})).success, true);
  const preflight = (await f.call({action: 'get', id: created.data.id, detail: 'full'})).data.preflight,
    blocked = preflight.checks.find(c => c.status === 'blocked');
  assert.equal(preflight.status, 'blocked');
  assert.equal(blocked.step, 'smart_plus_ad');
  assert.equal(blocked.error.code, 'CAMPAIGN_PREREQUISITE_REQUIRED');
  assert.equal(blocked.error.details.field, 'page_id');
  assert.notEqual((await f.call({action: 'run', id: created.data.id})).data?.state, 'complete');
  assert.equal(f.writes.length, 0, 'nothing was created');
});
const searchPack = 'tiktok_smart_plus_instant_form_search';
const records = searchBrief.keywords;

test('the Lead Search pack groups as leads, compiles a Search campaign with the keywords on its Instant Form ad group, and the plain pack takes no keywords', () => {
  const definition = campaignRecipes.find(r => r.id === searchPack);
  assert.ok(definition && definition.required.includes('keywords') && definition.required.includes('page_id'));
  assert.equal(recipeObjective(searchPack), 'leads', 'the objective, not the word search, decides');
  assert.equal(recipeObjective('tiktok_smart_plus_search_website'), 'search', 'the website Search pack is unchanged');
  assert.ok(recipeDependencies[searchPack].objects.includes('search_keywords'));
  assert.ok(recipeDependencies[searchPack].objects.includes('smart_plus_search_allowlist'));
  const [c, g, a] = campaignRecipe(searchPack, searchBrief).steps.map(s => s.arguments.payload);
  assert.deepEqual(
    [c.objective_type, c.is_search_campaign, c.budget_optimize_on, c.budget_mode, c.budget],
    ['LEAD_GENERATION', true, false, 'BUDGET_MODE_INFINITE', undefined],
  );
  assert.deepEqual(g.search_keywords, records);
  assert.equal(g.targeting_optimization_mode, 'MANUAL');
  assert.deepEqual(g.placements, ['PLACEMENT_TIKTOK']);
  assert.equal(g.budget_mode, 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET');
  assert.equal(g.budget, 25.5);
  assert.deepEqual(a.page_list, [{page_id: '7700149'}]);
  // Keys the pack does not use are not read (a landing page, a pixel, keywords on the plain pack), as in every other pack: the plan is the same.
  assert.deepEqual(
    campaignRecipe(pack, {...brief, destination_url: 'https://example.com/', pixel_id: '8800', keywords: records}),
    campaignRecipe(pack, brief),
  );
  assert.throws(
    () => campaignRecipe(searchPack, {...searchBrief, keywords: [{keyword: 'bad!', match_type: 'PHRASE_WORD'}]}),
    e => e.code === 'RECIPE_INPUT_INVALID' && String(e.details?.field).startsWith('keywords'),
  );
});

test('a Lead Search launch builds the three objects with its keywords and goes live in one change of the campaign', async t => {
  const f = setup();
  t.after(f.close);
  const {id, result} = await launch(f, searchBrief, searchPack);
  assert.equal(result.success, true, JSON.stringify(result).slice(0, 1500));
  assert.deepEqual(
    f.writes.map(w => w.path),
    ['/v1.3/smart_plus/campaign/create/', '/v1.3/smart_plus/adgroup/create/', '/v1.3/smart_plus/ad/create/'],
  );
  assert.equal(f.writes[0].body.is_search_campaign, true);
  assert.deepEqual(f.writes[1].body.search_keywords, records);
  const plan = (await f.call({action: 'get', id, detail: 'full'})).data;
  assert.ok(
    plan.steps.every(s => s.status === 'verified'),
    JSON.stringify(plan.steps.map(s => s.status)),
  );
  const activation = await f.call({action: 'activation_plan', id});
  const draft = (await f.call({action: 'get', id: activation.data.id, detail: 'full'})).data;
  assert.deepEqual(
    draft.steps.map(s => s.id),
    ['activate_campaign'],
  );
});
test('the go-live of a Lead Search launch is one reviewed change of the campaign that needs the spend flag when AMCP asks for spending approvals', async t => {
  const f = setup();
  t.after(f.close);
  // r25-approval-modes: this test is about the spending gate; the default is never.
  saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'spending'}});
  const {id, result} = await launch(f, searchBrief, searchPack);
  assert.equal(result.success, true, JSON.stringify(result).slice(0, 1200));
  const activation = await f.call({action: 'activation_plan', id});
  assert.equal(activation.success, true, JSON.stringify(activation).slice(0, 800));
  const before = f.writes.length,
    preview = await f.call({action: 'approve', id: activation.data.id});
  const approve = extra =>
    f.call({
      action: 'approve',
      id: activation.data.id,
      confirmed: true,
      plan_hash: preview.data.plan_hash,
      summary_hash: preview.data.summary_hash,
      ...extra,
    });
  assert.equal((await approve({})).success, true);
  const stopped = await f.call({action: 'run', id: activation.data.id});
  assert.equal(stopped.data?.run?.stopped, 'needs_spend_change_confirmed', JSON.stringify(stopped).slice(0, 800));
  assert.equal(f.writes.length, before, 'nothing is sent without spend_change_confirmed');
  assert.equal((await approve({spend_change_confirmed: true})).success, true);
  const live = await f.call({action: 'run', id: activation.data.id});
  assert.equal(live.success, true, JSON.stringify(live).slice(0, 1200));
  assert.equal(f.writes.length, before + 1, 'exactly one status change');
  assert.equal(f.writes.at(-1).path, '/v1.3/smart_plus/campaign/status/update/');
  assert.equal([...f.campaigns.values()][0].operation_status, 'ENABLE');
});
