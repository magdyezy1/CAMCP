// The user journeys of the evaluation baseline: J1 to J8 of the QA-04 baseline (R27 journey map), J9 of V2-MCP-02, J14 of R2.5 M2, J10 to J12, the three Google builds
// of R2.5 M3 (a retail Performance Max asset group with its product tree, a Standard Shopping campaign with its tree, a Demand Gen launch), J25, a list of 3,047
// product item ids matched onto a Shopping ad group (r25-fr-listings), and J15 to J18 and J24, the
// TikTok journeys of R2.5 M4 that the M4a merge measures (a Smart+ website build and its go-live, a Search build and its go-live, Smart+ edits of a pixel and a
// schedule, the native `tiktok_ad_update`, and a Smart+ Search build and its go-live). Each has success, failure, unavailable-account and
// incomplete-evidence branches. A branch is a scripted person and client: it calls MCP tools and the website API the
// way the journey's surfaces do, follows the next calls AMCP offers, and reports whether the journey's goal was
// reached. The harness records every call; tools/mcp-eval.mjs turns the transcripts into metrics and compares them
// with the committed baseline. Nothing here is a model: these are deterministic regression baselines. Model-in-the-loop
// runs come from external clients (docs/review/MCP-EVALUATION-RECORD-TEMPLATE.md).
import {mock} from 'node:test';
import {
  metaConnection,
  otherConnection,
  sheetsConnection,
  evaluationSheet,
  evaluationDestination,
  gtmConnection,
  metaStamp,
  offeredNextCall,
} from './harness.mjs';
import {sheetsGateway} from '../../dist/src/google-sheets.js';
import {MirrorError} from '../../dist/src/errors.js';
import {row, range as reportRange} from '../helpers/report-packets.mjs';
import {
  adwordsScopes,
  demandGenWorld,
  editsAdvertiser,
  forCustomer,
  googleBuildArguments,
  googleGateway,
  listingTreeWorld,
  nativeEditsAdvertiser,
  productionPolicy,
  retailWorld,
  searchWorld,
  serveGoogle,
  serveTikTok,
  shoppingUnderUnreadCampaign,
  shoppingWorld,
  smartSearchWorld,
  smartWebWorld,
  tiktokConnection,
  tiktokGateway,
  utcText,
} from './worlds.mjs';

export const branchNames = Object.freeze(['success', 'failure', 'unavailable_account', 'incomplete_evidence']);

const pausedCampaign = (account = '123', connection = metaConnection) => ({
  id: 'campaign',
  kind: 'write',
  gateway: 'meta_native_action',
  connection_id: connection,
  account_id: account,
  description: 'Create the paused traffic campaign',
  arguments: {
    action: 'meta_campaign_create',
    payload: {
      name: 'Evaluation campaign',
      objective: 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
      special_ad_categories: [],
      is_adset_budget_sharing_enabled: false,
    },
  },
});
const createPlan = (f, name, step = pausedCampaign()) =>
  f.call('amcp_campaign', {
    action: 'create',
    name,
    brief: 'A paused traffic campaign for the journey evaluation.',
    steps: [step],
  });
const readiness = (account, live = true, connection = metaConnection) => ({
  action: 'check',
  gateway: 'meta_native_action',
  connection_id: connection,
  account_id: account,
  live,
});
const capture = (account = '123', complete = true) => ({
  action: 'capture_preset',
  preset: 'meta_ad',
  account_id: account,
  connection_id: metaConnection,
  result_action_type: 'offsite_conversion.fb_pixel_purchase',
  attribution_windows: ['7d_click'],
  semantics: {
    currency: 'USD',
    timezone: 'UTC',
    date_from: '2026-09-01',
    date_to: '2026-09-01',
    source_name: 'Evaluation evidence',
    complete,
  },
});
const consentRequirements = (tags = ['001', '002']) => ({
  container_id: '55',
  workspace_id: '66',
  tag_ids: tags,
  required_types: ['ad_storage'],
});
const consentPreview = (account = '44', tags) => ({
  action: 'preview_consent_plan',
  gateway: 'gtm_native_action',
  connection_id: gtmConnection,
  account_id: account,
  requirements: consentRequirements(tags),
});

/**
 * The collector of J9: what the platform's own collectors hand the report worker, for one source (V2-MCP-02). `fail` may
 * return an error for a source, which the collector throws as the platform would; complete: false is a window the
 * platform could not read whole.
 */
const typedCollector =
  ({fail, complete = true} = {}) =>
  async (source, dates) => {
    const failure = fail?.(source);
    if (failure) throw failure;
    return {
      source,
      rows: [
        row(
          'campaign',
          'c10',
          {spend: '12.5', clicks: '10', impressions: '100'},
          {campaign_name: 'Synthetic campaign'},
        ),
      ],
      currency: 'USD',
      timezone: 'UTC',
      complete,
      collection_complete: complete,
      source_kind: 'ads',
      date_range: dates,
      warnings: [],
      lineage: [],
      captured_at: Date.now(),
      result_definition: 'Synthetic results',
      attribution: 'Synthetic click window',
      quality: {version: 2, status: complete ? 'complete' : 'partial'},
    };
  };
/** A report definition as bootstrap describes it: v4, with the levels and statuses it names and the window declared. */
const typedReport = (account = '123', changes = {}) => ({
  name: 'Evaluation overview report',
  contract_version: 'overview-config-v4',
  date_range: reportRange,
  metrics: ['spend', 'clicks', 'impressions'],
  sources: [
    {
      platform: 'meta',
      account_id: account,
      connection_id: metaConnection,
      levels: ['campaign'],
      statuses: ['all'],
      report_options: {complete_window: true},
    },
  ],
  ...changes,
});
/** What an older client sent: one level string on the source, no levels, no contract version. */
const olderReport = account => ({
  name: 'Older client report',
  date_range: reportRange,
  metrics: ['spend'],
  sources: [{platform: 'meta', account_id: account, connection_id: metaConnection, level: 'campaign'}],
});
const overviewTool = 'amcp_reporting_overview';
/** Queues a report (the person confirms), has the worker run it and reads its first row. */
async function runReport(f, config) {
  f.approve();
  const queued = await f.call(overviewTool, {action: 'run', confirmed: true, config});
  if (!queued.success) return {queued};
  await f.work();
  const got = await f.call(overviewTool, {action: 'get', id: queued.data.id, limit: 1});
  return {queued, got};
}
const exportOf = (f, report) =>
  f.call(overviewTool, {action: 'export', report_id: report, destination_id: evaluationDestination, confirmed: true});
/**
 * Follows the next calls AMCP offers, as a client that trusts its guidance would. A call that executes or confirms
 * waits for the person's approval first. Stops when no next call is offered, when `stop` says the goal is reached, or
 * after `limit` calls.
 */
export async function follow(f, response, {limit = 6, stop = () => false} = {}) {
  let current = response;
  for (let index = 0; index < limit && !stop(current); index++) {
    const next = offeredNextCall(current);
    if (!next) break;
    if (next.arguments.confirmed === true || /^execute/.test(String(next.arguments.action ?? ''))) f.approve();
    current = await f.call(next.tool, next.arguments, {followed: true});
  }
  return current;
}

/**
 * Opens a website handoff the way the person following the link would, through the page's own API call, and checks
 * that the object it names is the one the client was working on.
 */
export async function openHandoff(f, path, expectedId) {
  if (typeof path !== 'string') return false;
  const url = new URL(path, 'http://handoff.invalid');
  const id = url.searchParams.get('id') ?? url.searchParams.get('report_id') ?? url.searchParams.get('asset_id');
  if (expectedId !== undefined && id !== expectedId) return false;
  let opened;
  if (url.pathname === '/campaigns') opened = await f.web.call('campaign', {action: 'get', id});
  else if (url.pathname === '/reports') opened = await f.web.call('reporting', {action: 'get', id});
  else if (url.pathname === '/reporting-overview') opened = await f.web.call('overview', {action: 'get', id});
  else if (url.pathname === '/media') opened = await f.web.call('media', {action: 'asset', asset_id: id});
  else if (url.pathname === '/operations') return (await f.web.call('workspace', {action: 'operations'})).success;
  else return false;
  return opened.success === true && [opened.data?.id, opened.data?.report_id, opened.data?.asset_id].includes(id);
}

const lastPath = f => f.transcript.findLast(entry => entry.website_path)?.website_path;

/** Seeds a verified plan that put asset-1 into ad 30, and returns the asset and plan identifiers (J3). */
function seedLinkedAsset(f, {account = '123', linked = true} = {}) {
  const scope = {gateway: 'meta_native_action', connection_id: metaConnection, account_id: account};
  f.store.putDocument(f.actor.tenantId, 'workspace_asset', 'asset-1', {
    ...scope,
    platform: 'meta',
    review_id: 'asset-1',
    name: 'Launch image',
    media_id: 'hash-1',
    sha256: 'a'.repeat(64),
  });
  f.store.putDocument(f.actor.tenantId, 'campaign_run', 'linked-plan', {
    user_id: f.actor.userId,
    name: 'Verified launch plan',
    steps: [
      ...(linked
        ? [
            {
              ...scope,
              id: 'image',
              kind: 'media',
              arguments: {platform: 'meta'},
              status: 'verified',
              review_id: 'asset-1',
              result: {media_id: 'hash-1'},
            },
          ]
        : []),
      {
        ...scope,
        id: 'creative',
        kind: 'write',
        arguments: {
          action: 'meta_creative_create',
          payload: linked ? {image_hash: {$ref: 'image#/image_hash'}} : {image_hash: 'other-hash'},
        },
        status: 'verified',
        result: {created_id: '20'},
      },
      {
        ...scope,
        id: 'ad',
        kind: 'write',
        arguments: {action: 'meta_ad_create', payload: {creative_id: {$ref: 'creative#/data/id'}}},
        status: 'verified',
        result: {created_id: '30'},
      },
    ],
  });
  return {asset: 'asset-1', plan: 'linked-plan'};
}

/** Prepare, approve and execute the next step of a plan, as the person reviewing it on any surface would (J2, J7). */
async function reviewAndExecute(f, id, {beforeExecute} = {}) {
  const prepared = await f.call('amcp_campaign', {action: 'prepare_next', id});
  if (!prepared.success) return prepared;
  await beforeExecute?.();
  return follow(f, prepared, {limit: 1});
}
const verified = (response, id) =>
  response?.success === true && response.data?.id === id && response.data.state === 'complete';

/**
 * Runs `body` with the reconciliation's waits off: the minimum time after the claim and the pause between its two rounds are
 * real seconds a deterministic journey cannot spend (the worker's queued check is due a minute after the claim, and the
 * evaluation runs it at once, as `f.work()` runs every queued job).
 */
async function quickly(body) {
  const names = ['AMCP_WRITE_RECONCILE_DELAY_MS', 'AMCP_WRITE_RECONCILE_ROUND_MS'],
    before = names.map(name => process.env[name]);
  for (const name of names) process.env[name] = '0';
  try {
    return await body();
  } finally {
    names.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i])));
  }
}
/** The worker's automatic check of every uncertain write, run at once (not a call of the client). */
const automaticCheck = f => quickly(() => f.work());
/**
 * The setup of J14, made directly (the client did not make it, so no call of it is counted): a plan whose paused campaign
 * create is executed with its response lost. The provider applied it, or did not, as the branch says. Returns the review id.
 */
async function lostPlanCreate(f, {applied}) {
  const direct = async (args, tool = 'amcp_campaign') => {
    const result = await f.service.call(tool, args, f.actor);
    if (!result.success) throw Error('J14 setup failed: ' + tool + ' ' + args.action + ' ' + result.error?.code);
    return result;
  };
  const plan = (
    await direct({
      action: 'create',
      name: 'Journey J14',
      brief: 'A paused traffic campaign for the journey evaluation.',
      steps: [pausedCampaign()],
    })
  ).data.id;
  const review = (await direct({action: 'prepare_next', id: plan})).data.review;
  Object.assign(f.providers.state, {campaignList: true, lost: true, lostApplied: applied});
  await direct({
    action: 'execute_next',
    id: plan,
    review_id: review.review_id,
    idempotency_key: review.idempotency_key,
    confirmed: true,
  });
  Object.assign(f.providers.state, {lost: false, lostApplied: true});
  return review.review_id;
}

/**
 * The call a response offers, made as a client that trusts its guidance makes it: the person approves what it asks, and the call carries what
 * the response says to add after that approval (`add_after_user_approval`: confirmed, spend_change_confirmed, a plan's summary hash).
 */
async function approveOffered(f, response, extra = {}) {
  const next = offeredNextCall(response);
  if (!next) return undefined;
  f.approve();
  return f.call(next.tool, {...next.arguments, ...next.add_after_user_approval, ...extra}, {followed: true});
}

/**
 * A Google Ads build as a client makes it (J10 to J12): `amcp_write` prepare of the one all-or-nothing request, and, once the person approves the
 * review, the execute the prepare offers: two MCP calls, whatever the build holds. A refused prepare stops there.
 */
async function googleBuild(f, buildArguments) {
  const prepared = await f.call('amcp_write', {action: 'prepare', gateway: googleGateway, arguments: buildArguments});
  return {prepared, executed: prepared.success ? await approveOffered(f, prepared) : undefined};
}
const executedBuild = ({executed}) => executed?.success === true && executed.data?.executed === true;

/**
 * A guided TikTok launch (J15, J16, J24) as a client makes it: create_from_recipe, the approval preview, the approval the person gives (the call the
 * preview offers, with the plan and summary hashes it names) and run: four MCP calls to a verified paused launch. `done` says the plan ran to
 * completion. A preview that is not a review (the preflight blocked the plan: it offers the correction of a step, a call that needs the
 * person's new input) ends the launch there, as it ends the client's: the scripted person has nothing to correct it with.
 */
async function tiktokLaunch(f, recipe, business) {
  const created = await f.call('amcp_campaign', {action: 'create_from_recipe', recipe, business});
  if (!created.success) return {created, done: false};
  const id = created.data.id,
    approval = await tiktokApproval(f, id),
    run = approval.approved?.success ? await f.call('amcp_campaign', {action: 'run', id}) : undefined;
  return {id, created, ...approval, run, done: run?.success === true && run.data?.state === 'complete'};
}
/** The go-live of a launch: activation_plan, its approval preview, its approval and run, which sends the campaign's one reviewed status change. */
async function tiktokGoLive(f, id) {
  const plan = await f.call('amcp_campaign', {action: 'activation_plan', id});
  if (!plan.success) return {plan, done: false};
  const approval = await tiktokApproval(f, plan.data.id),
    run = approval.approved?.success ? await f.call('amcp_campaign', {action: 'run', id: plan.data.id}) : undefined;
  return {plan, ...approval, run, done: run?.success === true && run.data?.state === 'complete'};
}
/** A plan's approval: the preview of what it would do and, when that is a review, the approval the person gives of exactly that. */
async function tiktokApproval(f, id) {
  const preview = await f.call('amcp_campaign', {action: 'approve', id}),
    reviewable = preview.success === true && preview.meta?.workflow?.state === 'review_required';
  return {preview, approved: reviewable ? await approveOffered(f, preview) : undefined};
}
const enabledCampaigns = world => [...world.campaigns.values()].filter(c => c.operation_status === 'ENABLE').length;

/** The edit calls of J17 and J18 are reviewed writes of the TikTok login: `amcp_write` prepare, then the execute the prepare offers. */
const tiktokPrepare = (f, action, payload, account = '123') =>
  f.call('amcp_write', {
    action: 'prepare',
    gateway: tiktokGateway,
    connection_id: tiktokConnection,
    arguments: {action, account_id: account, payload},
  });
/** Runs `body` with the Date global pinned to `ms`, and gives it back after. */
async function atClock(ms, body) {
  mock.timers.enable({apis: ['Date'], now: ms});
  try {
    return await body();
  } finally {
    mock.timers.reset();
  }
}
const editsClock = Date.UTC(2026, 10, 21, 12, 0, 0);
/**
 * The pixel of an ad (J17): a patch of its configuration, which AMCP refuses with the whole configuration merged and the call that prepares it
 * (nothing partial is sent), that prepare, and the execute it offers. `done` says the execute went through.
 */
async function attachPixel(f, ad, account = '123') {
  const patch = await tiktokPrepare(
    f,
    'tiktok_smart_plus_ad_update',
    {smart_plus_ad_id: ad, ad_configuration_patch: {tracking_info: {tracking_pixel_id: '7001'}}},
    account,
  );
  const fix = offeredNextCall(patch);
  if (patch.success || !fix) return {patch, done: false};
  // The hook that hands the call back is given no connection: the call is made on the login of the first one.
  const prepared = await f.call(fix.tool, {...fix.arguments, connection_id: tiktokConnection}, {followed: true}),
    executed = prepared.success ? await approveOffered(f, prepared) : undefined;
  return {patch, prepared, executed, done: executed?.success === true};
}
/** The start of an ad group that has not started (J17), moved with its schedule type unchanged: its prepare and the execute that needs the spend acknowledgement. */
async function moveStart(f, world, group) {
  const prepared = await tiktokPrepare(f, 'tiktok_smart_plus_adgroup_update', {
      adgroup_id: group,
      schedule_type: 'SCHEDULE_START_END',
      schedule_start_time: utcText(world.now + 5 * 86400000),
    }),
    executed = prepared.success ? await approveOffered(f, prepared) : undefined;
  return {prepared, executed, done: executed?.success === true};
}
/** The native `tiktok_ad_update` (J18): its prepare and the execute it offers. */
async function nativeUpdate(f, update, account = '123') {
  const prepared = await tiktokPrepare(f, 'tiktok_ad_update', update, account),
    executed = prepared.success ? await approveOffered(f, prepared) : undefined;
  return {prepared, executed, done: executed?.success === true};
}

export const journeys = Object.freeze([
  {
    id: 'J1',
    title: 'first visit → sign in → connect → select → readiness',
    surfaces: ['web'],
    note: 'The OAuth round trip and asset sync are outside the synthetic fixture: the connection is seeded and connect/select count as person actions.',
    branches: {
      async success(f) {
        f.userAction(); // sign in
        await f.web.get('/api/session');
        f.userAction(); // connect Meta
        await f.web.get('/api/platforms');
        f.userAction(); // choose account 123
        const check = await f.web.call('workspace', readiness('123'));
        return {goal: check.success && check.data.ready === true};
      },
      async failure(f) {
        f.userAction();
        await f.web.get('/api/session');
        f.userAction();
        await f.web.get('/api/platforms');
        f.userAction();
        f.providers.state.outage = true;
        const check = await f.web.call('workspace', readiness('123'));
        return {goal: check.success && check.data.ready === true};
      },
      async unavailable_account(f) {
        f.userAction();
        await f.web.get('/api/session');
        f.userAction();
        await f.web.get('/api/platforms');
        f.userAction(); // choose account 456, which the provider refuses
        const check = await f.web.call('workspace', readiness('456'));
        return {goal: check.success && check.data.ready === true};
      },
      async incomplete_evidence(f) {
        f.userAction();
        await f.web.get('/api/session');
        f.userAction();
        await f.web.get('/api/platforms');
        f.userAction();
        // Saved evidence only: the provider read is unknown, so the person runs the live check.
        const saved = await f.web.call('workspace', readiness('123', false));
        if (saved.data?.ready === true) return {goal: true};
        f.userAction();
        const live = await f.web.call('workspace', readiness('123'));
        return {goal: live.success && live.data.ready === true};
      },
    },
  },
  {
    id: 'J2',
    title: 'brief → eligibility → structure → review → outcome',
    surfaces: ['mcp', 'web'],
    branches: {
      async success(f) {
        await f.call('amcp_workspace', {
          action: 'capabilities',
          workflow_id: 'recipe:meta_website_traffic',
          connection_id: metaConnection,
          account_id: '123',
        });
        const plan = await createPlan(f, 'Journey J2');
        const outcome = await reviewAndExecute(f, plan.data.id);
        const goal = verified(outcome, plan.data.id);
        return {goal, handoff: goal && (await openHandoff(f, lastPath(f), plan.data.id))};
      },
      async failure(f) {
        const plan = await createPlan(f, 'Journey J2');
        // The account changes between the review and the execution: the reviewed request is never sent.
        const outcome = await reviewAndExecute(f, plan.data.id, {
          beforeExecute: () => {
            f.providers.state.accountStatus = 2;
          },
        });
        return {goal: verified(outcome, plan.data.id)};
      },
      async unavailable_account(f) {
        // Account 456 has no write grant: the plan saves, its review is refused before any provider call.
        const plan = await createPlan(f, 'Journey J2', pausedCampaign('456'));
        const outcome = await reviewAndExecute(f, plan.data.id);
        return {goal: verified(outcome, plan.data.id)};
      },
      async incomplete_evidence(f) {
        const plan = await createPlan(f, 'Journey J2');
        // The provider applies the create and the response is lost: the outcome is unknown and never resent.
        const outcome = await reviewAndExecute(f, plan.data.id, {
          beforeExecute: () => {
            f.providers.state.lost = true;
          },
        });
        return {goal: verified(outcome, plan.data.id)};
      },
    },
  },
  {
    id: 'J3',
    title: 'creative source → variants → previews → lineage',
    surfaces: ['mcp', 'web'],
    note: 'Variant and preview rendering need media bytes and FFmpeg and are covered by the media tests; this journey measures source → asset → evidence → lineage.',
    branches: {
      async success(f) {
        const {asset, plan} = seedLinkedAsset(f);
        const library = await f.call('amcp_media', {action: 'library', search: 'launch'});
        await f.call('amcp_media', {action: 'asset', asset_id: library.data.assets[0].asset_id});
        const report = await f.call('amcp_reporting', capture());
        const lineage = await f.call('amcp_media', {
          action: 'asset_performance',
          asset_id: asset,
          plan_id: plan,
          report_id: report.data.id,
        });
        const goal = lineage.success && lineage.data.rows?.length > 0;
        return {goal, handoff: goal && (await openHandoff(f, '/media?asset_id=' + asset, asset))};
      },
      async failure(f) {
        const {asset} = seedLinkedAsset(f, {linked: false});
        await f.call('amcp_media', {action: 'library', search: 'launch'});
        const report = await f.call('amcp_reporting', capture());
        // The retained plan never used this asset, so no lineage can be joined.
        const lineage = await f.call('amcp_media', {
          action: 'asset_performance',
          asset_id: asset,
          plan_id: 'linked-plan',
          report_id: report.data.id,
        });
        return {goal: lineage.success && lineage.data.rows?.length > 0};
      },
      async unavailable_account(f) {
        const {asset, plan} = seedLinkedAsset(f, {account: '456'});
        await f.call('amcp_media', {action: 'library', search: 'launch'});
        // The provider refuses the evidence read for account 456.
        const report = await f.call('amcp_reporting', capture('456'));
        if (!report.success) return {goal: false};
        const lineage = await f.call('amcp_media', {
          action: 'asset_performance',
          asset_id: asset,
          plan_id: plan,
          report_id: report.data.id,
        });
        return {goal: lineage.success && lineage.data.rows?.length > 0};
      },
      async incomplete_evidence(f) {
        const {asset} = seedLinkedAsset(f);
        await f.call('amcp_media', {action: 'library', search: 'launch'});
        // No evidence has been captured yet: performance finds no report to join.
        const performance = await f.call('amcp_media', {action: 'asset_performance', asset_id: asset});
        return {goal: performance.success && performance.data.reports?.length > 0};
      },
    },
  },
  {
    id: 'J4',
    title: 'account/period → evidence → detail → recommendation',
    surfaces: ['mcp', 'web'],
    branches: {
      async success(f) {
        const report = await f.call('amcp_reporting', capture());
        await f.call('amcp_reporting', {action: 'get', id: report.data.id});
        const analysis = await f.call('amcp_reporting', {action: 'analyze', id: report.data.id});
        const goal = analysis.success && analysis.data.eligible_for_action === true;
        return {goal, handoff: goal && (await openHandoff(f, lastPath(f), report.data.id))};
      },
      async failure(f) {
        f.providers.state.outage = true;
        const report = await f.call('amcp_reporting', capture());
        return {goal: report.success === true};
      },
      async unavailable_account(f) {
        const report = await f.call('amcp_reporting', capture('456'));
        return {goal: report.success === true};
      },
      async incomplete_evidence(f) {
        // The reporting window is declared incomplete: the recommendation is a data-quality hold, not an action.
        const report = await f.call('amcp_reporting', capture('123', false));
        const analysis = await f.call('amcp_reporting', {action: 'analyze', id: report.data.id});
        return {goal: analysis.success && analysis.data.eligible_for_action === true};
      },
    },
  },
  {
    id: 'J5',
    title: 'snapshot → export or recurring delivery → receipt → safe retry',
    surfaces: ['mcp', 'worker', 'web'],
    branches: {
      async success(f) {
        const snapshot = f.snapshot();
        await f.call('amcp_reporting_overview', {action: 'get', id: snapshot});
        f.approve();
        const queued = await f.call('amcp_reporting_overview', {
          action: 'export',
          report_id: snapshot,
          destination_id: evaluationDestination,
          confirmed: true,
        });
        await f.work();
        const receipt = await f.call('amcp_reporting_overview', {action: 'export_status', id: queued.data.id});
        const goal = receipt.data?.outcome === 'complete' && f.providers.state.tab.report === snapshot;
        return {goal, handoff: goal && (await openHandoff(f, lastPath(f), snapshot))};
      },
      async failure(f) {
        const snapshot = f.snapshot();
        f.providers.state.sheetsRefusal = true;
        f.approve();
        const queued = await f.call('amcp_reporting_overview', {
          action: 'export',
          report_id: snapshot,
          destination_id: evaluationDestination,
          confirmed: true,
        });
        await f.work();
        const failed = await f.call('amcp_reporting_overview', {action: 'export_status', id: queued.data.id});
        if (failed.data?.retry_available !== true) return {goal: false};
        // The person restores the sheet's permission and retries the same export: a safe retry, not a new one. Retry
        // takes the delivery job's identifier, which the status names.
        f.providers.state.sheetsRefusal = false;
        f.approve();
        await f.call('amcp_reporting_overview', {action: 'retry', id: failed.data.job_id, confirmed: true});
        await f.work();
        const receipt = await f.call('amcp_reporting_overview', {action: 'export_status', id: queued.data.id});
        return {goal: receipt.data?.outcome === 'complete' && f.providers.state.tab.report === snapshot};
      },
      async unavailable_account(f) {
        const snapshot = f.snapshot();
        f.store.putConnection(
          f.admin,
          {
            id: sheetsConnection,
            tenantId: f.actor.tenantId,
            gateway: sheetsGateway,
            enabled: false,
            accounts: [evaluationSheet],
            scopes: ['https://www.googleapis.com/auth/spreadsheets'],
            label: 'Evaluation Sheets login',
          },
          {accessToken: 'synthetic-sheets'},
        );
        f.approve();
        const queued = await f.call('amcp_reporting_overview', {
          action: 'export',
          report_id: snapshot,
          destination_id: evaluationDestination,
          confirmed: true,
        });
        return {goal: queued.success === true};
      },
      async incomplete_evidence(f) {
        // The tab already holds a newer snapshot: exporting an older one is superseded and writes nothing.
        const older = f.snapshot(),
          newer = f.snapshot();
        f.approve();
        await f.call('amcp_reporting_overview', {
          action: 'export',
          report_id: newer,
          destination_id: evaluationDestination,
          confirmed: true,
        });
        await f.work();
        f.approve();
        const queued = await f.call('amcp_reporting_overview', {
          action: 'export',
          report_id: older,
          destination_id: evaluationDestination,
          confirmed: true,
        });
        await f.work();
        const receipt = await f.call('amcp_reporting_overview', {action: 'export_status', id: queued.data.id});
        return {goal: receipt.data?.outcome === 'complete' && f.providers.state.tab.report === older};
      },
    },
  },
  {
    id: 'J6',
    title: 'measurement concern → configuration and evidence → repair',
    surfaces: ['mcp', 'web'],
    branches: {
      async success(f) {
        const preview = await f.call('amcp_workspace', consentPreview());
        f.approve();
        const draft = await f.call('amcp_workspace', {
          action: 'create_consent_plan',
          preview_id: preview.data.preview_id,
          preview_hash: preview.data.preview_hash,
          confirmed: true,
        });
        const opened = await follow(f, draft, {limit: 1});
        const goal = opened.success && opened.data?.state === 'draft';
        return {goal, handoff: goal && (await openHandoff(f, lastPath(f), draft.data.id))};
      },
      async failure(f) {
        const preview = await f.call('amcp_workspace', consentPreview());
        // The tag changes in Tag Manager after the preview: the repair draft is refused, nothing is saved.
        f.providers.state.gtm.tags.get('001').fingerprint = 'tag-001-changed';
        f.approve();
        const draft = await f.call('amcp_workspace', {
          action: 'create_consent_plan',
          preview_id: preview.data.preview_id,
          preview_hash: preview.data.preview_hash,
          confirmed: true,
        });
        return {goal: draft.success === true};
      },
      async unavailable_account(f) {
        const preview = await f.call('amcp_workspace', consentPreview('45'));
        return {goal: preview.success === true};
      },
      async incomplete_evidence(f) {
        // A selected tag no longer exists: no partial evidence becomes a repair.
        const preview = await f.call('amcp_workspace', consentPreview('44', ['001', '003']));
        return {goal: preview.success === true};
      },
    },
  },
  {
    id: 'J7',
    title: 'failure → cause → retained work → safe next action → resume',
    surfaces: ['mcp', 'web'],
    branches: {
      async success(f) {
        const plan = await createPlan(f, 'Journey J7');
        await reviewAndExecute(f, plan.data.id, {
          beforeExecute: () => {
            f.providers.state.accountStatus = 2;
          },
        });
        f.providers.state.accountStatus = 1;
        // Later: the person finds the plan that needs attention on Home, reads the cause and resumes it.
        const feed = await f.web.call('workspace', {action: 'operations', state: 'attention'});
        const item = feed.data?.operations?.find(entry => entry.id === plan.data.id);
        if (!item) return {goal: false};
        await f.call('amcp_campaign', {action: 'get', id: plan.data.id, step_id: 'campaign'});
        const resumed = await f.call('amcp_campaign', {action: 'prepare_next', id: plan.data.id});
        const outcome = await follow(f, resumed, {limit: 4, stop: response => verified(response, plan.data.id)});
        return {goal: verified(outcome, plan.data.id)};
      },
      async failure(f) {
        const plan = await createPlan(f, 'Journey J7');
        await reviewAndExecute(f, plan.data.id, {
          beforeExecute: () => {
            f.providers.state.lost = true;
          },
        });
        f.providers.state.lost = false;
        const feed = await f.web.call('workspace', {action: 'operations', state: 'attention'});
        const item = feed.data?.operations?.find(entry => entry.id === plan.data.id);
        if (!item) return {goal: false};
        // An uncertain create can only be inspected, never resent; resuming is not the safe next action.
        const detail = await f.call('amcp_campaign', {action: 'get', id: plan.data.id, step_id: 'campaign'});
        const outcome = await follow(f, detail, {limit: 2});
        return {goal: verified(outcome, plan.data.id)};
      },
      async unavailable_account(f) {
        const plan = await createPlan(f, 'Journey J7');
        await reviewAndExecute(f, plan.data.id, {
          beforeExecute: () => {
            f.providers.state.accountStatus = 2;
          },
        });
        f.providers.state.accountStatus = 1;
        // The account's write grant is removed before the person returns.
        f.store.putConnection(
          f.admin,
          {
            id: metaConnection,
            tenantId: f.actor.tenantId,
            gateway: 'meta_native_action',
            accounts: ['123', '456'],
            writeAccounts: [],
            enabled: true,
            label: 'Client A Meta',
            scopes: ['ads_management', 'ads_read'],
          },
          {accessToken: 'synthetic-a'},
        );
        const feed = await f.web.call('workspace', {action: 'operations', state: 'attention'});
        if (!feed.data?.operations?.some(entry => entry.id === plan.data.id)) return {goal: false};
        const resumed = await f.call('amcp_campaign', {action: 'prepare_next', id: plan.data.id});
        const outcome = await follow(f, resumed, {limit: 4, stop: response => verified(response, plan.data.id)});
        return {goal: verified(outcome, plan.data.id)};
      },
      async incomplete_evidence(f) {
        // The attention item is on a later page of the feed: the person pages until they find it.
        const other = await createPlan(f, 'Journey J7 other');
        const plan = await createPlan(f, 'Journey J7');
        await reviewAndExecute(f, plan.data.id, {
          beforeExecute: () => {
            f.providers.state.accountStatus = 2;
          },
        });
        f.providers.state.accountStatus = 1;
        let cursor, item;
        for (let page = 0; page < 4 && !item; page++) {
          const feed = await f.web.call('workspace', {action: 'operations', limit: 1, ...(cursor ? {cursor} : {})});
          item = feed.data?.operations?.find(entry => entry.id === plan.data.id && entry.category === 'attention');
          cursor = feed.data?.next_cursor;
          if (!cursor) break;
        }
        if (!item || other.data.id === plan.data.id) return {goal: false};
        const resumed = await f.call('amcp_campaign', {action: 'prepare_next', id: plan.data.id});
        const outcome = await follow(f, resumed, {limit: 4, stop: response => verified(response, plan.data.id)});
        return {goal: verified(outcome, plan.data.id)};
      },
    },
  },
  {
    id: 'J8',
    title: 'multi-client work → selection and ownership preserved across handoffs',
    surfaces: ['mcp', 'web'],
    branches: {
      async success(f) {
        const a = await createPlan(f, 'Client A plan'),
          b = await createPlan(f, 'Client B plan', pausedCampaign('789', otherConnection));
        // The client lists only Client A's work, then hands the person to that plan on the website.
        const feed = await f.call('amcp_workspace', {action: 'operations', connection_id: metaConnection});
        const ids = (feed.data?.operations ?? []).map(entry => entry.id);
        const scoped = ids.includes(a.data.id) && !ids.includes(b.data.id);
        const detail = await f.web.call('campaign', {action: 'get', id: a.data.id, detail: 'full'});
        const owned =
          detail.data?.steps?.[0]?.connection_id === metaConnection && detail.data?.steps?.[0]?.account_id === '123';
        const goal = scoped && owned;
        return {goal, handoff: goal && (await openHandoff(f, a.meta.workflow.website_path, a.data.id))};
      },
      async failure(f) {
        // Client B's account under Client A's connection: refused, never re-bound to the other client's login.
        const plan = await createPlan(f, 'Crossed plan', pausedCampaign('789', metaConnection));
        return {goal: plan.success === true};
      },
      async unavailable_account(f) {
        // Account 123 is in both clients' connections, but only Client A's may write to it.
        const plan = await createPlan(f, 'Read-only plan', pausedCampaign('123', otherConnection));
        const outcome = await reviewAndExecute(f, plan.data.id);
        return {goal: verified(outcome, plan.data.id)};
      },
      async incomplete_evidence(f) {
        const a = await createPlan(f, 'Client A plan'),
          b = await createPlan(f, 'Client B plan', pausedCampaign('789', otherConnection));
        // One item per page: the person pages through the feed; each item keeps its own client's account.
        const seen = new Map();
        let cursor;
        for (let page = 0; page < 4; page++) {
          const feed = await f.web.call('workspace', {action: 'operations', limit: 1, ...(cursor ? {cursor} : {})});
          for (const entry of feed.data?.operations ?? []) seen.set(entry.id, entry.accounts);
          cursor = feed.data?.next_cursor;
          if (!cursor) break;
        }
        return {
          goal:
            JSON.stringify(seen.get(a.data.id)) === JSON.stringify(['123']) &&
            JSON.stringify(seen.get(b.data.id)) === JSON.stringify(['789']),
        };
      },
    },
  },
  {
    id: 'J9',
    title: 'bootstrap → typed run → filtered get → export, and an older client’s definition',
    surfaces: ['mcp', 'worker', 'web'],
    branches: {
      async success(f) {
        f.overview.native.collect = typedCollector();
        f.overview.native.verifyAccount = async () => undefined;
        // bootstrap names the levels and options of each platform; the run is defined from them.
        const boot = await f.call(overviewTool, {action: 'bootstrap'}),
          meta = boot.data?.platforms?.find(p => p.gateway === 'meta_native_action'),
          levels = meta?.reporting_v4?.levels?.map(level => level.id) ?? [];
        if (!levels.includes('campaign')) return {goal: false};
        const {queued, got} = await runReport(f, typedReport());
        if (got?.data?.state !== 'complete') return {goal: false};
        // get narrows the rows to a platform and a level, and says how many matched.
        const narrowed = await f.call(overviewTool, {
          action: 'get',
          id: queued.data.id,
          platform: 'meta',
          level: 'campaign',
          limit: 1,
        });
        if (narrowed.data?.matched_row_count !== 1) return {goal: false};
        // An older client's definition, a single level string, still runs to a complete snapshot.
        const older = await runReport(f, olderReport('123'));
        if (older.got?.data?.state !== 'complete') return {goal: false};
        const exported = await exportOf(f, queued.data.id);
        await f.work();
        const receipt = await f.call(overviewTool, {action: 'export_status', id: exported.data?.id});
        const goal = receipt.data?.outcome === 'complete' && f.providers.state.tab.report === queued.data.id;
        return {goal, handoff: goal && (await openHandoff(f, lastPath(f), queued.data.id))};
      },
      async failure(f) {
        // The platform refuses the report: the snapshot fails and its read says so. The person's retry of the same job, once
        // the platform answers again, completes the same snapshot (a safe retry, not a new report).
        f.overview.native.collect = typedCollector({
          fail: () => new MirrorError('PLATFORM_ERROR', 'Synthetic refusal', {}, 502, false),
        });
        f.overview.native.verifyAccount = async () => undefined;
        const {queued, got} = await runReport(f, typedReport());
        if (got?.data?.state !== 'failed' || !got.data.job_id) return {goal: false};
        f.overview.native.collect = typedCollector();
        f.approve();
        await f.call(overviewTool, {action: 'retry', id: got.data.job_id, confirmed: true});
        await f.work();
        const again = await f.call(overviewTool, {action: 'get', id: queued.data.id, limit: 1});
        return {goal: again.data?.state === 'complete'};
      },
      async unavailable_account(f) {
        // The account the client chose is one the platform will not read for this login.
        f.overview.native.collect = typedCollector({
          fail: source =>
            source.account_id === '456'
              ? new MirrorError('PLATFORM_PERMISSION_DENIED', 'Synthetic permissions error', {}, 403, false)
              : undefined,
        });
        f.overview.native.verifyAccount = async () => undefined;
        const {got} = await runReport(f, typedReport('456'));
        return {goal: got?.data?.state === 'complete'};
      },
      async incomplete_evidence(f) {
        // A window the platform could not read whole, on a report that delivers complete snapshots only: nothing is exported.
        f.overview.native.collect = typedCollector({complete: false});
        f.overview.native.verifyAccount = async () => undefined;
        const {queued, got} = await runReport(f, typedReport('123', {partial_delivery: 'complete_only'}));
        if (!queued.success || !['complete', 'partial'].includes(got?.data?.state)) return {goal: false};
        const exported = await exportOf(f, queued.data.id);
        return {goal: exported.success === true};
      },
    },
  },
  {
    id: 'J10',
    title: 'retail Performance Max asset group with its product tree → one reviewed build',
    surfaces: ['mcp'],
    // The production policy (server/runtime.ts): a Google prepare sends the provider's validate-only request by default, one request more.
    policy: productionPolicy,
    note: 'G4 of the Round 2.5 plan (R2.5 M3, trees and pmax). One all-or-nothing request holds the budget, the paused campaign, the assets, the asset group, its links and the 24-node tree; it is two MCP calls, the prepare and the execute the prepare offers, whatever it holds. The read-back of the created resources is the verification, a call of its own that the journey does not make (M5 batches it).',
    branches: {
      async success(f) {
        const world = retailWorld();
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(world.build()));
        return {goal: executedBuild(done) && world.mutates.length === 1};
      },
      async failure(f) {
        // Google refuses the whole request when it is executed: nothing is created (the validate-only request passed at the prepare).
        const world = retailWorld({reject: true});
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(world.build()));
        return {goal: executedBuild(done)};
      },
      async unavailable_account(f) {
        // The build is for customer 456, which the login holds and Google refuses.
        const world = retailWorld();
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(forCustomer(world.build(), '456'), '456'));
        return {goal: executedBuild(done)};
      },
      async incomplete_evidence(f) {
        // The logo the build links is not among the account's image assets: the read of the existing assets does not return it.
        const world = retailWorld();
        serveGoogle(f, world.fetch);
        const [, , logo] = Object.keys(world.assets);
        const build = JSON.parse(JSON.stringify(world.build()).replace(logo, logo.replace(/\d+$/, '999')));
        const done = await googleBuild(f, googleBuildArguments(build));
        return {goal: executedBuild(done)};
      },
    },
  },
  {
    id: 'J11',
    title: 'Standard Shopping campaign with its product tree → one reviewed build',
    surfaces: ['mcp'],
    policy: productionPolicy,
    note: 'G5 of the Round 2.5 plan (R2.5 M3, trees). The budget, the paused campaign, the ad group with its ad and the five-node listing group tree are one all-or-nothing request: two MCP calls, with the default validate-only request.',
    branches: {
      async success(f) {
        const world = shoppingWorld();
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(world.build()));
        return {goal: executedBuild(done) && world.mutates.length === 1};
      },
      async failure(f) {
        const world = shoppingWorld({reject: true});
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(world.build()));
        return {goal: executedBuild(done)};
      },
      async unavailable_account(f) {
        const world = shoppingWorld();
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(forCustomer(world.build(), '456'), '456'));
        return {goal: executedBuild(done)};
      },
      async incomplete_evidence(f) {
        // The ad group is created ENABLED under an existing campaign whose row does not say whether it serves: it would serve under a parent AMCP cannot see.
        const {build, campaigns} = shoppingUnderUnreadCampaign();
        const world = shoppingWorld({campaigns});
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, googleBuildArguments(build));
        return {goal: executedBuild(done)};
      },
    },
  },
  {
    id: 'J12',
    title: 'Demand Gen launch → one reviewed build',
    surfaces: ['mcp'],
    policy: productionPolicy,
    note: 'G6 of the Round 2.5 plan (R2.5 M3, targeting). The budget, the paused campaign, the ad group with its location and language and the two multi-asset ads that link the account’s images are one all-or-nothing request: two MCP calls, with the default validate-only request, which Google answers as the branch says.',
    branches: {
      async success(f) {
        const world = demandGenWorld();
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, world.arguments());
        return {goal: executedBuild(done) && world.log.filter(r => r.kind === 'write').length === 1};
      },
      async failure(f) {
        // Google's validate-only check refuses the build and names the field. The review is prepared and says so (`provider_check`, with the field
        // path); a client that reads it corrects the build instead of executing a review the execute would refuse, so it stops here: nothing is applied.
        const world = demandGenWorld({validation: 'reject'});
        serveGoogle(f, world.fetch);
        const prepared = await f.call('amcp_write', {
          action: 'prepare',
          gateway: googleGateway,
          arguments: world.arguments(),
        });
        const rejected = prepared.data?.provider_check?.status === 'provider_rejected';
        return {goal: prepared.success === true && !rejected && world.log.some(r => r.kind === 'write')};
      },
      async unavailable_account(f) {
        const world = demandGenWorld();
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, {...world.arguments(forCustomer(world.build(), '456')), account_id: '456'});
        return {goal: executedBuild(done)};
      },
      async incomplete_evidence(f) {
        // Google cannot answer the validate-only request just now: the review is prepared without that check and says so (`provider_check` not_run).
        // The check is no gate, so the person, who sees it, approves the build all the same.
        const world = demandGenWorld({validation: 'outage'});
        serveGoogle(f, world.fetch);
        const done = await googleBuild(f, world.arguments());
        return {goal: executedBuild(done) && done.prepared.data?.provider_check?.status === 'not_run'};
      },
    },
  },
  {
    id: 'J14',
    title: 'uncertain write → automatic check → one status → one reconcile or replacement',
    surfaces: ['mcp'],
    note: 'G3 of the Round 2.5 plan (R2.5 M2, L5-05). The plan step whose create response is lost is set up directly, as the client did not make it; the worker runs the check it queued, as the worker process would, and every call after that is the client’s. An uncertain write is settled by reads alone: the client never sends the create again.',
    branches: {
      async success(f) {
        const review = await lostPlanCreate(f, {applied: true});
        await automaticCheck(f);
        // One status call shows what the worker found, and the call that accepts it.
        const status = await f.call('amcp_write', {action: 'status', review_id: review});
        const next = offeredNextCall(status);
        if (status.data?.reconciliation?.classification !== 'appears_applied' || !next) return {goal: false};
        // One reconcile call, after the person approves, records the observed create as the receipt.
        f.approve();
        const accepted = await f.call(next.tool, {...next.arguments, accept_applied: true}, {followed: true});
        return {goal: accepted.success === true && accepted.data?.state === 'reconciled'};
      },
      async failure(f) {
        const review = await lostPlanCreate(f, {applied: false});
        await automaticCheck(f);
        const status = await f.call('amcp_write', {action: 'status', review_id: review});
        const next = offeredNextCall(status);
        if (status.data?.reconciliation?.classification !== 'appears_not_applied') return {goal: false};
        if (next?.arguments?.supersedes_review_id !== review) return {goal: false};
        // The worker found nothing created: a new review of the same request replaces the uncertain one, the person approves
        // it, and it is sent once.
        const replacement = await f.call(next.tool, next.arguments, {followed: true});
        if (!replacement.success) return {goal: false};
        f.approve();
        const executed = await f.call('amcp_write', {
          action: 'execute',
          review_id: replacement.data.review_id,
          confirmed: true,
        });
        return {goal: executed.success === true && executed.data?.executed === true};
      },
      async unavailable_account(f) {
        const review = await lostPlanCreate(f, {applied: true});
        await automaticCheck(f);
        // The login no longer holds the account when the person comes back to the write.
        f.store.putConnection(
          f.admin,
          {
            id: metaConnection,
            tenantId: f.actor.tenantId,
            gateway: 'meta_native_action',
            accounts: ['456'],
            writeAccounts: [],
            enabled: true,
            label: 'Client A Meta',
            scopes: ['ads_management', 'ads_read'],
          },
          {accessToken: 'synthetic-a'},
        );
        const status = await f.call('amcp_write', {action: 'status', review_id: review});
        return {goal: status.success === true && status.data?.state === 'reconciled'};
      },
      async incomplete_evidence(f) {
        const review = await lostPlanCreate(f, {applied: true});
        // Another campaign of the same name was made in the same minutes: the lookup cannot tell which is this write's.
        f.providers.state.records.set('999', {id: '999', name: 'Evaluation campaign', created_time: metaStamp()});
        await automaticCheck(f);
        const status = await f.call('amcp_write', {action: 'status', review_id: review});
        const next = offeredNextCall(status);
        if (status.data?.reconciliation?.classification !== 'indeterminate' || !next) return {goal: false};
        // The offered reconcile reads again and still cannot decide: the person checks the provider.
        const again = await quickly(() => f.call(next.tool, next.arguments, {followed: true}));
        return {goal: again.data?.classification === 'appears_applied'};
      },
    },
  },
  {
    id: 'J15',
    title: 'Smart+ website brief → one reviewed launch → one reviewed go-live',
    surfaces: ['mcp'],
    note: 'Round 2.5 M4 (smartweb): the guided Upgraded Smart+ website pack builds a paused campaign with its ad group and Spark Ad, which start enabled under it, so turning the campaign on is the one reviewed go-live. The build is create_from_recipe, the approval preview, the approval and run; the go-live is activation_plan, its preview, its approval (with the spend acknowledgement the preview says to add) and run.',
    branches: {
      async success(f) {
        const world = smartWebWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_website_traffic', world.briefs.traffic);
        const live = launched.done ? await tiktokGoLive(f, launched.id) : undefined;
        return {goal: launched.done === true && live?.done === true && enabledCampaigns(world) === 1};
      },
      async failure(f) {
        // TikTok refuses the campaign create (its budget minimum): the run stops at the first create and nothing else is sent.
        const world = smartWebWorld({
          routes: (method, path) =>
            method === 'POST' && path === '/v1.3/smart_plus/campaign/create/'
              ? Response.json({code: 40002, message: 'Your budget must be $50 or more.', request_id: 'r', data: {}})
              : undefined,
        });
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_website_traffic', world.briefs.traffic);
        return {goal: launched.done === true};
      },
      async unavailable_account(f) {
        // The brief is for advertiser 7002, which the login holds and TikTok refuses.
        const world = smartWebWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_website_traffic', {
          ...world.briefs.traffic,
          account_id: '7002',
        });
        return {goal: launched.done === true};
      },
      async incomplete_evidence(f) {
        // The post the brief names is not among the posts TikTok returns for the identity: the dependency is missing, and the plan is blocked before any create.
        const world = smartWebWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_website_traffic', {
          ...world.briefs.traffic,
          tiktok_item_id: '7300000000000000999',
        });
        return {goal: launched.done === true};
      },
    },
  },
  {
    id: 'J16',
    title: 'Search brief with keywords → one reviewed launch → one reviewed go-live',
    surfaces: ['mcp'],
    note: 'Round 2.5 M4 (search): the guided manual Search pack builds a paused Search campaign, an ad group of keywords and a Spark Ad, then the campaign is turned on in one reviewed change. TikTok answers a Search campaign create from an advertiser outside the Search Ads allowlist with code 40118 and applies nothing.',
    branches: {
      async success(f) {
        const world = searchWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_search_traffic', world.brief);
        const live = launched.done ? await tiktokGoLive(f, launched.id) : undefined;
        return {goal: launched.done === true && live?.done === true && enabledCampaigns(world) === 1};
      },
      async failure(f) {
        // The advertiser is not on TikTok's Search Ads allowlist: the campaign create is refused with 40118 and nothing is created.
        const world = searchWorld({allowlisted: false});
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_search_traffic', world.brief);
        return {goal: launched.done === true};
      },
      async unavailable_account(f) {
        const world = searchWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_search_traffic', {...world.brief, account_id: '7002'});
        return {goal: launched.done === true};
      },
      async incomplete_evidence(f) {
        const world = searchWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_search_traffic', {
          ...world.brief,
          tiktok_item_id: '7300000000000000999',
        });
        return {goal: launched.done === true};
      },
    },
  },
  {
    id: 'J17',
    title: 'Smart+ edits: attach a pixel to a lead ad, then move the start of an ad group',
    surfaces: ['mcp'],
    note: 'Round 2.5 M4 (smartedits). A patch of an ad’s configuration is merged by AMCP into the ad’s own and handed back whole, so the pixel takes a refused prepare that carries the call to make, that prepare and its execute; the schedule of an ad group that has not started takes its prepare and an execute that needs the spend acknowledgement. The clock is pinned: TikTok’s start must be in the future and before 2028-01-01, a window that closes in December 2027.',
    branches: {
      async success(f) {
        return atClock(editsClock, async () => {
          const world = editsAdvertiser({now: editsClock});
          serveTikTok(f, world.fetch);
          const pixel = await attachPixel(f, '5200');
          const moved = await moveStart(f, world, '320');
          return {goal: pixel.done === true && moved.done === true && world.writes.length === 2};
        });
      },
      async failure(f) {
        // TikTok refuses the update itself (code 40002): the reviewed write is recorded rejected and nothing changes.
        return atClock(editsClock, async () => {
          const world = editsAdvertiser({now: editsClock});
          world.behaviour.mode = 'error';
          serveTikTok(f, world.fetch);
          const pixel = await attachPixel(f, '5200');
          return {goal: pixel.done === true};
        });
      },
      async unavailable_account(f) {
        // The edit is for advertiser 7002, which the login holds and TikTok refuses.
        return atClock(editsClock, async () => {
          const world = editsAdvertiser({now: editsClock});
          serveTikTok(f, world.fetch);
          const pixel = await attachPixel(f, '5200', '7002');
          return {goal: pixel.done === true};
        });
      },
      async incomplete_evidence(f) {
        // TikTok accepts a lead ad’s pixel and its read-back does not show it, so the edit is not called done (never success). This branch was a website ad’s
        // pixel (5101) while AMCP sent that one as a probe; since r25-field3-livefix (item 4) a website ad’s pixel is refused before any request, so the same
        // evidence comes from a lead ad (5200), whose pixel TikTok applies, and the journey keeps its four calls.
        return atClock(editsClock, async () => {
          const world = editsAdvertiser({now: editsClock});
          world.behaviour.pixel = 'dropped';
          serveTikTok(f, world.fetch);
          const pixel = await attachPixel(f, '5200');
          const checked = pixel.prepared?.success
            ? await f.call('amcp_campaign', {action: 'verify', review_id: pixel.prepared.data.review_id})
            : undefined;
          return {goal: pixel.done === true && checked?.data?.status === 'verified'};
        });
      },
    },
  },
  {
    id: 'J18',
    title: 'native tiktok_ad_update of two ads, in TikTok’s own shape',
    surfaces: ['mcp'],
    note: 'Round 2.5 M4 (classic). TikTok’s own request names each ad in its creatives and is incremental (patch_update): prepare reads the ads the creatives name, in one list, and the execute sends the request as it was written. The read-back of each ad is the verification, a call of its own that the journey does not make.',
    branches: {
      async success(f) {
        const world = nativeEditsAdvertiser();
        serveTikTok(f, world.fetch);
        const done = await nativeUpdate(
          f,
          world.update([
            {ad_id: '400', ad_name: 'Renamed 400'},
            {ad_id: '401', ad_text: 'New text for 401'},
          ]),
        );
        return {goal: done.done === true && world.writes.length === 1};
      },
      async failure(f) {
        // A creative field outside the ten a patch keeps is now restated from the ad's read (r25-restate-verbatim); a field that is no creative field of the update at all cannot be sent in the native shape: refused before any request, naming the earlier shape as the route.
        const world = nativeEditsAdvertiser();
        serveTikTok(f, world.fetch);
        const done = await nativeUpdate(f, world.update([{ad_id: '400', ad_group_id: '201'}]));
        return {goal: done.done === true};
      },
      async unavailable_account(f) {
        const world = nativeEditsAdvertiser();
        serveTikTok(f, world.fetch);
        const done = await nativeUpdate(
          f,
          {...world.update([{ad_id: '400', ad_name: 'Renamed 400'}]), advertiser_id: '7002'},
          '7002',
        );
        return {goal: done.done === true};
      },
      async incomplete_evidence(f) {
        // One of the ads the creatives name is not returned by TikTok: the edit cannot be reviewed against it.
        const world = nativeEditsAdvertiser();
        serveTikTok(f, world.fetch);
        const done = await nativeUpdate(
          f,
          world.update([
            {ad_id: '400', ad_name: 'Renamed 400'},
            {ad_id: '999', ad_name: 'Renamed 999'},
          ]),
        );
        return {goal: done.done === true};
      },
    },
  },
  {
    id: 'J24',
    title: 'Smart+ Search brief with keywords → one reviewed launch → one reviewed go-live',
    surfaces: ['mcp'],
    note: 'Round 2.5 M4 (search2): the guided Upgraded Smart+ Search pack builds a paused Search campaign, an ad group with the keywords and a Spark Ad, and the go-live is the one reviewed change of the campaign. A Smart+ Search create from an advertiser outside the Search allowlist is refused by TikTok with code 40118; the purchases goal needs a pixel the advertiser owns.',
    branches: {
      async success(f) {
        const world = smartSearchWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_search_website', world.briefs.clicks);
        const live = launched.done ? await tiktokGoLive(f, launched.id) : undefined;
        return {goal: launched.done === true && live?.done === true && enabledCampaigns(world) === 1};
      },
      async failure(f) {
        const world = smartSearchWorld({allowlisted: false});
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_search_website', world.briefs.clicks);
        return {goal: launched.done === true};
      },
      async unavailable_account(f) {
        const world = smartSearchWorld();
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_search_website', {
          ...world.briefs.clicks,
          account_id: '7002',
        });
        return {goal: launched.done === true};
      },
      async incomplete_evidence(f) {
        // The purchases goal names a pixel TikTok does not show the advertiser owns: the plan is blocked before any create.
        const world = smartSearchWorld({
          pixel: {asset_ownership: {ownership_status: false, asset_relation_status: 'UNBOUND'}},
        });
        serveTikTok(f, world.fetch);
        const launched = await tiktokLaunch(f, 'tiktok_smart_plus_search_website', world.briefs.conversions);
        return {goal: launched.done === true};
      },
    },
  },
  {
    id: 'J25',
    title: 'a list of 3,047 product item ids on a Standard Shopping ad group → one reviewed build',
    surfaces: ['mcp'],
    policy: productionPolicy,
    note: 'Friction report A2 (r25-fr-listings, 2026-11-27). AMCP_MATCH_LISTING_GROUPS reads the ad group’s tree, diffs it with the list and prepares the one request that makes the tree match: 3,050 operations in one mutate, shown as counts, a sample and hashes, not as 3,050 lines. Two MCP calls, the prepare and the execute the prepare offers, with the default validate-only request.',
    branches: {
      async success(f) {
        const world = listingTreeWorld();
        serveGoogle(f, world.fetch, adwordsScopes);
        const done = await googleBuild(f, world.arguments());
        return {goal: executedBuild(done) && world.mutates.length === 1};
      },
      async failure(f) {
        // Google refuses the tree’s request when it is executed: the ad group is not changed (the validate-only request passed at the prepare).
        const world = listingTreeWorld({reject: true});
        serveGoogle(f, world.fetch, adwordsScopes);
        const done = await googleBuild(f, world.arguments());
        return {goal: executedBuild(done)};
      },
      async unavailable_account(f) {
        // The build is for customer 456, which the login holds and Google refuses.
        const world = listingTreeWorld();
        serveGoogle(f, world.fetch, adwordsScopes);
        const done = await googleBuild(f, world.arguments('456'));
        return {goal: executedBuild(done)};
      },
      async incomplete_evidence(f) {
        // The read of the account does not return the ad group’s campaign, so AMCP cannot show that it has a Merchant Center account linked, which
        // a listing group needs: the build is refused before anything is prepared.
        const world = listingTreeWorld({campaigns: {}});
        serveGoogle(f, world.fetch, adwordsScopes);
        const done = await googleBuild(f, world.arguments());
        return {goal: executedBuild(done)};
      },
    },
  },
]);
