import type {Store} from './store.js';
import type {Registry} from './catalog.js';
import type {NativeTransport} from './transport.js';
import type {CredentialProvider} from './auth.js';
import type {Actor, Connection, JsonObject} from './types.js';
import {ScopeGuard, normalizeAccount} from './scope.js';
import {ReportCollectionBudget} from './report-collection-budget.js';
import {assertGoogleAdsScope} from './google-contracts.js';
import {googleAdsCustomers} from './google-version.js';
import {metaPrefix} from './meta-version.js';
import {MirrorError} from './errors.js';
import {bad, fingerprint, validate, type ToolCall} from './workspace-core.js';
import {measurementLedgerLimits} from './measurement-ledger.js';
import {gapContext, gapFence, gapRecord, type GapContext, type GapOut, type LevelRead} from './tracking-gaps-core.js';
import {tiktokTrackingGaps} from './tracking-gaps-tiktok.js';
import {metaGapPermitted, metaTrackingGaps} from './tracking-gaps-meta.js';
import {snapchatGapPermitted, snapchatTrackingGaps} from './tracking-gaps-snapchat.js';
import {redditTrackingGaps} from './tracking-gaps-reddit.js';
import {googleTrackingGaps} from './tracking-gaps-google.js';
import {linkedinTrackingGaps} from './tracking-gaps-linkedin.js';
import {dv360TrackingGaps} from './tracking-gaps-dv360.js';
import {xTrackingGaps} from './tracking-gaps-x.js';
import {microsoftTrackingGaps} from './tracking-gaps-microsoft.js';

/**
 * The read-only `tracking_gaps` action of the workspace tool (r25-tracking-gaps, owner 2026-12-03): the live campaigns, ad groups and ads on a
 * goal that needs conversion tracking, each `present`, `missing` or `unknown`, on every provider whose API names the field. It reuses the
 * measurement ledger's allowance (`measurementLedgerLimits`: 96 requests, 8000 rows, 8 MiB, 150 seconds for the whole read), its fence (actor,
 * login, account permission) and the readiness binding of the login's access to the account. Nothing is sent, saved or tested; a failed or
 * capped read leaves its level unknown, never "none". A provider whose API names no such field is listed as `unavailable` with the reason,
 * and no request is sent for it.
 */
type Ready = {
  gateway: string;
  permitted?: (c: Connection) => void;
  /** The route the ScopeGuard checks the account binding against before any request; a native-call adapter (LinkedIn, Microsoft) has none: the call authorizes each read. */
  probe?: (account: string) => [string, JsonObject];
  run: (ctx: GapContext, call: ToolCall) => Promise<void>;
  prepare?: (c: Connection) => void;
};
const ready: Ready[] = [
  {
    gateway: 'tiktok_native_action',
    probe: a => ['/v1.3/adgroup/get/', {advertiser_id: a}],
    run: c => tiktokTrackingGaps(c),
  },
  {
    gateway: 'meta_native_action',
    permitted: metaGapPermitted,
    probe: a => [metaPrefix + 'act_' + a + '/adsets', {}],
    run: c => metaTrackingGaps(c),
  },
  {
    gateway: 'snapchat_native_action',
    permitted: snapchatGapPermitted,
    probe: a => ['/v1/adaccounts/' + a + '/adsquads', {}],
    run: c => snapchatTrackingGaps(c),
  },
  {
    gateway: 'reddit_native_action',
    probe: a => ['/api/v3/ad_accounts/' + a + '/ad_groups', {}],
    run: c => redditTrackingGaps(c),
  },
  {
    gateway: 'google_ads_native_action',
    prepare: assertGoogleAdsScope,
    probe: a => [googleAdsCustomers + a + '/googleAds:search', {}],
    run: c => googleTrackingGaps(c),
  },
  {gateway: 'linkedin_native_action', run: (c, call) => linkedinTrackingGaps(c, call)},
  {gateway: 'microsoft_ads_native_action', run: (c, call) => microsoftTrackingGaps(c, call)},
  {gateway: 'x_ads_native_action', probe: a => ['/12/accounts/' + a + '/line_items', {}], run: c => xTrackingGaps(c)},
  {
    gateway: 'dv360_native_action',
    probe: a => ['/v4/advertisers/' + a + '/lineItems', {}],
    run: c => dv360TrackingGaps(c),
  },
];
/** Providers whose API (as AMCP's vendored contracts name it) has no field linking a campaign, ad group or ad to its tracking. */
export const trackingGapsUnavailable: Readonly<Record<string, string>> = Object.freeze({
  criteo_native_action:
    'Criteo’s vendored API contract (.mirror/VENDOR/criteo-retail-2026-07.json) and captured catalog (.mirror/CATALOG/criteo_native_action.json) have no pixel, tag or conversion-tracking field on a campaign, line item or ad: the only conversion word they hold is a report metric.',
  amazon_native_action:
    'No action catalog of Amazon Ads is captured (.mirror/CATALOG/amazon_native_action.json lists none), so no field linking an entity to its tracking can be named.',
});
/** Providers that have no such concept: they are attribution providers themselves, or have no pixel at all. */
export const trackingGapsNotApplicable: Readonly<Record<string, string>> = Object.freeze({
  apple_ads_native_action:
    'Apple Ads measures installs through AdServices attribution and has no pixel or conversion tag to attach.',
  adjust_native_action:
    'Adjust is a mobile measurement partner itself: it is the tracking, not an entity that needs one.',
});
export const trackingGapsGateways = [
  ...ready.map(r => r.gateway),
  ...Object.keys(trackingGapsUnavailable),
  ...Object.keys(trackingGapsNotApplicable),
];

export async function trackingGaps(
  store: Store,
  registry: Registry,
  transport: NativeTransport,
  credentials: CredentialProvider,
  call: ToolCall,
  actor: Actor,
  input: JsonObject,
): Promise<JsonObject> {
  const gateway = String(input.gateway),
    adapter = ready.find(r => r.gateway === gateway),
    unavailable = trackingGapsUnavailable[gateway],
    notApplicable = trackingGapsNotApplicable[gateway];
  if (!adapter && !unavailable && !notApplicable)
    bad(
      'tracking_gaps covers Google Ads, Meta, TikTok, Snapchat, Reddit, LinkedIn, X, Microsoft Advertising and Display & Video 360 ad accounts, and names the providers whose API has no such field or that need none.',
      'TRACKING_GAPS_UNQUALIFIED',
      {
        qualified: ready.map(r => r.gateway),
        unavailable: Object.keys(trackingGapsUnavailable),
        not_applicable: Object.keys(trackingGapsNotApplicable),
      },
    );
  validate(input.requirements ?? {}, []);
  if (typeof input.account_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(input.account_id))
    bad('Choose the exact ad account ID.');
  const account = normalizeAccount(gateway, input.account_id),
    connection = store.resolveConnection(actor, gateway, account, input.connection_id),
    requested_at = Date.now(),
    scope = {gateway, connection_id: connection.id, account_id: account};
  if (!adapter) {
    // Nothing is read for a provider with no such field: the account binding is still checked, so the answer names a login of this workspace.
    store.assertActorActive(actor);
    const levels: LevelRead[] = [
      unavailable
        ? {
            level: 'entity',
            state: 'unavailable',
            reason: 'no_provider_field',
            field: 'none',
            rows: 0,
            detail: unavailable,
          }
        : {
            level: 'entity',
            state: 'not_applicable',
            reason: 'no_tracking_concept',
            field: 'none',
            rows: 0,
            detail: notApplicable,
          },
    ];
    return {
      ...gapRecord({scope, levels, entities: [], skipped: 0, source_references: []}, {}),
      requested_at,
      captured_at: Date.now(),
      network_requests: 0,
    };
  }
  adapter.prepare?.(connection);
  const probe = adapter.probe?.(account);
  const ledger = fingerprint({tracking_gaps: gateway, account_id: account, connection_id: connection.id, requested_at});
  const fence = gapFence(store, actor, gateway, account, connection, adapter.permitted ?? (() => {}));
  let usage: JsonObject = {};
  const budget = new ReportCollectionBudget(
    undefined,
    ledger,
    state => {
      usage = state;
    },
    measurementLedgerLimits,
  );
  const out: Partial<GapOut> = {};
  try {
    // A native-call adapter (no probe route: LinkedIn, Microsoft) has the call fetch its own credentials.
    const auth = probe ? ((await credentials.get(connection)) as unknown as JsonObject) : {};
    const ctx = gapContext(
      {store, registry, transport, actor, connection, auth, account, fence, budget, references: [], ledger},
      gateway,
    );
    if (probe)
      new ScopeGuard(registry, store).authorize(ctx.plan('AMCP_TRACKING_GAPS', 'GET', probe[0], probe[1]), connection);
    fence();
    await budget.run(() => adapter.run(ctx, call));
    fence();
    Object.assign(out, {
      scope,
      levels: ctx.levels,
      entities: ctx.entities,
      skipped: ctx.skipped.n,
      source_references: ctx.references,
    });
  } catch (error) {
    // The whole-read allowance ending between levels is a limit, not a "none".
    if (error instanceof MirrorError && error.code === 'REPORT_COLLECTION_LIMIT')
      throw new MirrorError(
        'TRACKING_GAPS_LIMIT',
        'The tracking gaps read exceeded its read limits. Narrow it to one account or read the entities one level at a time.',
        {dimension: error.details.dimension},
        422,
      );
    throw error;
  } finally {
    budget.close();
  }
  return {
    ...gapRecord(out as GapOut, {}),
    requested_at,
    captured_at: Date.now(),
    network_requests: usage.requests ?? 0,
    collection_usage: {requests: usage.requests, rows: usage.rows, bytes: usage.bytes, elapsed_ms: usage.elapsed_ms},
  };
}

/** The `check` requirement `tracking: true`: one check from the same read (workspace check, live). */
export function trackingCheck(record: JsonObject): {pass: boolean | null; message: string} {
  const s = (record.summary ?? {}) as JsonObject;
  if (record.verdict === 'no_gaps')
    return {pass: true, message: 'No live entity on a goal that needs tracking lacks it.'};
  if (record.verdict === 'gaps_found')
    return {
      pass: false,
      message:
        String(s.missing) + ' live entities on a goal that needs tracking have none; read tracking_gaps for the list.',
    };
  return {
    pass: null,
    message:
      record.verdict === 'unavailable'
        ? 'This providerâ€™s API names no tracking field, so tracking is not checked.'
        : 'Tracking could not be read completely, so it is not passed.',
  };
}
