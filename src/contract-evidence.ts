import {MirrorError} from './errors.js';
import {effectiveProviderContract, providerContracts} from './provider-contracts.js';
import {writeScopeFamilies} from './contract-families.js';
import {providerSunset} from './provider-sunsets.js';
import {providerVersions} from './provider-hooks.js';
import {wireContractEvidence} from './wire-contracts.js';
import {helpCall} from './help-route.js';
import type {CompiledRequest, JsonObject} from './types.js';
/** A Criteo guide at the version AMCP sends (its adapter's versions, src/criteo-version.ts). */
const criteoGuide = (page: string) => providerVersions('criteo')!.docs!(page);
export const providerMaintenance: Record<string, JsonObject> = {
  criteo: {
    campaigns: criteoGuide('campaigns-endpoints'),
    changelog: 'https://developers.criteo.com/retail-media/changelog/changelog',
    lifecycle: criteoGuide('dsp-analytics-migration-guide'),
    reports: criteoGuide('performance-report'),
    sandbox: 'No AMCP live Criteo sandbox fixture is qualified.',
    traps: [
      'Campaign PUT can clear omitted limits. The qualified family requires complete manual finite-limit fields, standard Criteo-budget balances and no budget overrides; campaign status is computed, not writable.',
      'AMCP sends 2026.07. Its reporting redesign replaced the account, campaign and line item reports with one performance report scoped by filters.accountIds, campaignIds or lineItemIds; AMCP keeps the three action names and sends each to it with its own scope.',
      'In 2026.07 balances page by offset and limit (limit-to-id selects IDs), and spendType is lowercase (onsite, offsite, offsiteAwareness, lockout, unknown).',
      'Report submission is a reviewed one-attempt job creation. It does not change advertising spend, but consumes quota.',
      'Every 2026.07 report uses lowercase timezone; the legacy campaign and line item reports used timeZone. AMCP requires an explicit timezone. Provider wire acceptance still needs live qualification.',
      'Exact account/date/entity scope, successful completion, count, bytes and checksum must all hold before a downloaded report is complete. A complete file does not imply settled attribution.',
    ],
  },
  google: {
    changelog: 'https://developers.google.com/google-ads/api/docs/release-notes',
    lifecycle: 'https://developers.google.com/google-ads/api/docs/sunset-dates',
    sandbox: 'Test accounts under a test manager; production hostname. Project access level and quota are separate.',
    traps: [
      'v23 and v25 use start_date_time/end_date_time in customer timezone, not start_date/end_date.',
      'Discovery validates fields; review contracts still restrict mutation families and batch sizes.',
      'API access belongs to the OAuth client Cloud project (Explorer or higher); developer tokens were sunset 2026-09-09 and are never sent.',
    ],
  },
  microsoft: {
    changelog: 'https://learn.microsoft.com/en-us/advertising/guides/release-notes?view=bingads-13',
    lifecycle: 'https://learn.microsoft.com/en-us/advertising/guides/migrate-to-rest?view=bingads-13',
    sandbox: 'Separate Microsoft sandbox service hosts and credentials.',
    traps: [
      "AMCP sends v13 REST requests. Each operation's REST method, URL and request fields are pinned from Microsoft Learn and checked when a request is compiled; the six WSDLs remain the type model. Microsoft deprecates SOAP on 2027-01-31, and AMCP sends none.",
      'Search writes only; media import remains unsupported.',
    ],
  },
  meta: {
    changelog: 'https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog',
    lifecycle: 'https://developers.facebook.com/docs/graph-api/changelog/',
    sandbox: 'Provider-provisioned sandbox ad accounts; no hostname-only safety guarantee.',
    traps: [
      'Per-account AMCP write grants are separate from Meta token/Page permissions.',
      'v25 rejects legacy AUTOMATED_SHOPPING_ADS/SMART_APP_PROMOTION. New campaigns cannot set existing_customer_budget_percentage; advantage state fields are read-only.',
      'Changelog access can be rate-limited; do not impose unverified blanket creative field bans.',
      'v26.0: creatives of an advertiser with a shop default to destination_type WEBSITE_AND_SHOP unless WEBSITE_AND_SHOP_OPT_OUT is set; Explore placement and poll components are refused; HEC-F ad sets with relaxable targeting need targeting_automation.advantage_audience 0 or 1.',
      'From v22.0 Advantage+ creative features are chosen one by one (degrees_of_freedom_spec.creative_features_spec). AMCP accepts an explicit OPT_OUT for any feature name and an OPT_IN for a feature name of SDK 26.0.2, at v26.0 only, and never chooses one; Meta does not document what a creative made through the API gets for a feature it does not list.',
    ],
  },
  tiktok: {
    changelog: 'https://business-api.tiktok.com/portal/docs',
    sandbox: 'Provider sandbox advertiser and token must be verified before any live fixture.',
    traps: [
      'Native /ad/create/ uses one creatives[] record in each AMCP review. Smart+ differs.',
      'Discover an authorized existing identity, or create a custom (CUSTOMIZED_USER) identity through amcp_write; TikTok-account identities are authorized, not created.',
      'Pixel, CTA and format prerequisites depend on the endpoint and objective. Keep large IDs as strings.',
    ],
  },
  snapchat: {
    changelog: 'https://developers.snap.com/marketing-api/Ads-API/changelog',
    sandbox: 'No general AMCP live sandbox fixture qualified.',
    traps: [
      'Creative collection PUT and JSON Patch have separate native payloads. PATCH was not removed.',
      'Shared creative edits can affect all attached ads and trigger provider re-review.',
    ],
  },
  linkedin: {
    changelog: 'https://learn.microsoft.com/en-us/linkedin/marketing/integrations/recent-changes',
    sandbox: 'No general AMCP live sandbox fixture qualified.',
    traps: [
      'Monthly version is pinned across prepare, mutation and read-back.',
      'Organization DSC requires exact binding, recorded read/write social scopes and matching AVAILABLE media. Provider products and Page roles remain separate.',
      'PUBLISHED non-feed DSC is content; the later ad creative is created PAUSED.',
    ],
  },
  x: {
    changelog: 'https://docs.x.com/x-ads-api/fundamentals/versioning',
    sandbox:
      'ads-api-sandbox.x.com; external media-upload endpoints are not covered by its campaign non-serving guarantee.',
    traps: [
      'No fake PAUSED promoted Tweet. Promotion is activation.',
      'Creative edits may disrupt existing promotions; retain the impact guard and explicit override.',
      'Register the exact media_key without media_category; upload INIT still uses its category.',
    ],
  },
};
/**
 * The sunset entry of a version sent other than the registry's (a reviewed rollback, LinkedIn's), from the provider's
 * reviewed version table (its adapter's versions.reviewed).
 */
function reviewedVersionEnd(id: string, sent?: string): JsonObject | undefined {
  const entry = providerVersions(id)?.reviewed?.find(v => v.version === sent);
  if (!entry || providerSunset(id)?.version === sent) return undefined;
  return {
    provider: id,
    version: entry.version,
    basis: entry.basis,
    sunset: entry.sunset,
    checked: entry.reviewed,
  };
}
/**
 * `plan`, when given, is the compiled request: the version header of its provider (LinkedIn-Version, its adapter's
 * versions.header) is the version reported (PRV-02).
 */
export function providerContractView(gateway?: string, plan?: CompiledRequest): JsonObject | undefined {
  const item = providerContracts.find(c => c.gateway === gateway);
  if (!item) return undefined;
  const header = providerVersions(String(item.id))?.header,
    sent = header ? plan?.headers?.[header] : undefined,
    contract = effectiveProviderContract(item.id, sent)!;
  return {
    ...contract,
    ...(contract.write_scope ? {write_scope: writeScopePrefix + contract.write_scope} : {}),
    status_meaning:
      'unsupported: not built. implemented_unverified and partial_unverified: built (in part) and tested against local fixtures and the pinned provider contract, but not proven against a live account; treat them as unverified. Reviewed writes a workspace has verified on its own accounts are counted per provider by amcp_workspace dashboard and listed a page at a time by amcp_workspace dashboard {sections:["verified_writes"], gateway}.',
    maintenance: providerMaintenance[item.id] ?? {sandbox: 'unqualified', changelog: item.documentation},
    // When the version AMCP sends stops working, as far as AMCP has evidence (F-56).
    version_end: reviewedVersionEnd(String(item.id), sent) ?? providerSunset(String(item.id)) ?? null,
    evidence_interpretation:
      'Catalog evidence is captured compatibility metadata. Vendor schemas, local reviewed contracts and live provider qualification are distinct. Use amcp_write inspect with the exact payload.',
  };
}
const writeScopePrefix = 'Implemented and tested locally; not verified against a live account: ';
/** The reserved value of amcp_tool_help's listed `operation` argument that returns a gateway's whole provider contract; no catalog operation has this name. */
export const contractOperation = 'amcp_contract';
/**
 * The one call that returns a gateway's whole provider contract, every write-scope clause in full (r25-tiktok-help-budget). The contract is
 * `data.amcp_contract` of its answer (the {success, data, meta} envelope, MCP-05); the pointer says no more, to keep a review's reference under 800 bytes.
 */
export const fullContractCall = (gateway?: string): JsonObject =>
  // r25-toolhelp-enum: the route a client that checks tools/list can send (amcp_tool_help for a gateway its frozen schema
  // lists, the provider's own DESCRIBE_ACTION otherwise); with no route (no gateway named) the lenient help call, as before.
  (gateway === undefined ? undefined : helpCall(gateway, contractOperation)) ?? {
    tool: 'amcp_tool_help',
    arguments: {gateway, operation: contractOperation},
  };
/** The answer that returns a gateway's whole provider contract, shared by amcp_tool_help and a provider's DESCRIBE_ACTION. */
export const contractAnswer = (gateway: string): JsonObject | undefined => {
  const whole = providerContractView(gateway);
  return whole ? {gateway, amcp_contract: whole} : undefined;
};
/** The clauses of a write scope: split at "; " outside parentheses, so clauses.join("; ") is the text unchanged. */
export function writeScopeClauses(scope: string): string[] {
  const out: string[] = [];
  let depth = 0,
    from = 0;
  for (let i = 0; i < scope.length; i++) {
    const c = scope[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && depth === 0 && scope[i + 1] === ' ') {
      out.push(scope.slice(from, i));
      from = i + 2;
    }
  }
  out.push(scope.slice(from));
  return out;
}
/**
 * A gateway's contract as its default help shows it: the whole contract except the write scope, which is named by neutral family labels
 * (src/contract-families.ts, never a clause cut short) with the call that returns every clause in full. The whole text is never shortened (providerContractView).
 */
export function providerContractSummary(gateway?: string): JsonObject | undefined {
  const view = providerContractView(gateway);
  if (!view) return view;
  if (typeof view.write_scope !== 'string') return {...view, full_contract: fullContractCall(gateway)};
  return {
    ...view,
    write_scope:
      'Implemented and tested locally; not verified against a live account. The write scope, what is qualified and what is not, is in full_contract, which returns every clause in full; write_scope_families only names its families.',
    write_scope_families: [...(writeScopeFamilies[String(gateway)] ?? [])],
    full_contract: fullContractCall(gateway),
  };
}
/**
 * A reference to a gateway's provider contract (F-29): what identifies the contract and the version AMCP sends, and the
 * call that returns the whole of it. It stands in for the 1.3-6.6 KB contract when the caller already has it.
 */
export function providerContractReference(gateway?: string, plan?: CompiledRequest): JsonObject | undefined {
  const view = providerContractView(gateway, plan);
  if (!view) return undefined;
  // contract_digest identifies the content, so a cached reference that no longer matches is visibly stale (ACC-05).
  const fields = [
    'id',
    'gateway',
    'api_version',
    'contract_version',
    'contract_digest',
    'reviewed_at',
    'reviewed_writes',
    'live_qualification',
    'version_end',
  ];
  return {
    ...Object.fromEntries(fields.filter(f => view[f] !== undefined).map(f => [f, view[f]])),
    full_contract: fullContractCall(gateway),
  };
}
/**
 * What an answer carries of the provider contract and of the state: a reference and a compact view (the default for every caller,
 * r25-compact-prepare, lead decision (c) 2026-12-02), or the whole of both (`evidence: "full"`). The reference keeps the live
 * qualification status, the digest and the `full_contract` pointer. `evidence` is the one switch for both, because it is already a
 * parameter of every action, so tools/list does not change.
 */
export type EvidenceForm = 'full' | 'ref';
export function evidenceForm(value: unknown): EvidenceForm {
  if (value === undefined) return 'ref';
  if (value === 'full' || value === 'ref') return value;
  throw new MirrorError('INVALID_ARGUMENT', 'evidence must be "full" or "ref".', {parameter: 'evidence'});
}
export function executionEvidence(plan: CompiledRequest, form: EvidenceForm = 'full'): JsonObject {
  // PRV-05: what the request's pinned vendor contract shows about its body (shadow or enforced), when it has one.
  const wire = wireContractEvidence(plan);
  return {
    catalog_evidence: plan.evidence,
    ...(plan.contractEvidence ?? {
      route_source: 'AMCP_INDEPENDENT_CONTRACT_OR_CAPTURE',
      live_qualification: 'unverified',
    }),
    ...(wire ? {wire_contract: wire} : {}),
    provider: form === 'ref' ? providerContractReference(plan.gateway, plan) : providerContractView(plan.gateway, plan),
    review_authorization:
      'Existing deployment, actor, account, resource, review and spending gates remain mandatory; provenance never grants access.',
  };
}
