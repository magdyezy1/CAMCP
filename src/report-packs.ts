import {audit, bad, fingerprint, optional, validate, writer} from './workspace-core.js';
import {visibleProfile} from './client-scope.js';
import {MirrorError} from './errors.js';
import type {Store} from './store.js';
import type {Actor, JsonObject} from './types.js';
import {reportPlatforms, recommendationValidityMs} from './report-metrics.js';
import {normalizeAccount} from './scope.js';
import {presentationProfilePage} from './report-repository.js';
import {reportResultMappedFrom} from './report-table.js';
export const defaultPresentation = {brand_name: '', accent_color: '#354B67', footer: '', template: 'standard'};
export function presentationStyle(value: JsonObject = {}) {
  validate(value, ['brand_name', 'accent_color', 'footer', 'template', 'artifact_language'], 4096, 'presentation');
  // PDF and Excel files are English only (r25-report-en, owner 2026-11-23). "ar" from an earlier call is still accepted, stored as
  // it came and never rewritten, and gives English: the answer to a call that sends or reads it carries a warning that names "en".
  if (value.artifact_language !== undefined && !['en', 'ar'].includes(value.artifact_language))
    bad('PDF and Excel files are in English: send "en" or leave artifact_language out ("ar" gives English).');
  const style = {...defaultPresentation, ...value};
  for (const [key, limit] of [
    ['brand_name', 100],
    ['footer', 200],
  ] as const)
    if (typeof style[key] !== 'string' || style[key].length > limit || /[\u0000-\u001f\u007f]/.test(style[key]))
      bad('Use a short, single-line ' + key + '.');
  if (!/^#[0-9a-fA-F]{6}$/.test(style.accent_color) || !['standard', 'compact'].includes(style.template))
    bad('Choose a six-digit hex accent color and standard or compact template.');
  return style;
}
const presentationKeys = new Set(['brand_name', 'accent_color', 'footer', 'template', 'artifact_language']);
/** An object of the shape `presentationStyle` accepts and AMCP stores: no key but the five of a presentation. */
const isPresentation = (value: unknown): value is JsonObject =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every(key => presentationKeys.has(key));
/**
 * Where an answer holds a presentation that says `artifact_language: "ar"`, as paths from `data`. It reads one thing: an object
 * stored under a key named `presentation` or `report_presentation` whose keys are all presentation keys, held by `data` or by a
 * record or list of records no more than three levels below it (a pack, a destination, an export, an approved profile; a list is a
 * level). A bare `artifact_language` key anywhere else, a provider's value, a native row, and the templates, defaults and variables of
 * a profile (under other keys) are never read as one.
 */
export function arabicPresentationFields(value: unknown, path = 'data', depth = 0): string[] {
  if (!value || typeof value !== 'object' || depth > 3) return [];
  if (Array.isArray(value))
    return value.flatMap((item, index) => arabicPresentationFields(item, path + '[' + index + ']', depth + 1));
  return Object.entries(value).flatMap(([key, item]) =>
    (key === 'presentation' || key === 'report_presentation') && isPresentation(item)
      ? item.artifact_language === 'ar'
        ? [path + '.' + key + '.artifact_language']
        : []
      : arabicPresentationFields(item, path + '.' + key, depth + 1),
  );
}
/**
 * The `meta.argument_warnings` entry (in the style of src/action-aliases.ts) of an answer that holds "ar", sent or stored and read
 * back: one, naming the first place and how many there are. The files are English; the old value keeps working; nothing is rewritten.
 */
export function artifactLanguageWarnings(data: unknown): JsonObject[] {
  const [first, ...rest] = arabicPresentationFields(data);
  if (first === undefined) return [];
  return [
    {
      code: 'ARTIFACT_LANGUAGE_DEPRECATED',
      field: first,
      used: 'ar',
      canonical: 'en',
      count: rest.length + 1,
      message:
        first +
        ' is "ar": PDF and Excel files are English only, so the files are in English. Send "en", or leave artifact_language out. A later release may refuse "ar" with INVALID_ARGUMENT.',
    },
  ];
}
export function retainedPresentation(store: Store, tenant: string, id: string) {
  const record = optional(store, tenant, 'report_presentation', id);
  return {
    presentation: presentationStyle(record?.presentation),
    presentation_revision: record?.revision ?? 0,
    presentation_source: record?.profile_source ?? null,
  };
}
/** Caller checks all report sources first. The transaction has no provider side effects. */
export function savePresentation(
  store: Store,
  actor: Actor,
  id: string,
  input: JsonObject,
  profileSource?: JsonObject,
) {
  writer(store, actor);
  if (input.confirmed !== true) bad('Confirm saving the client report presentation.', 'CONFIRMATION_REQUIRED');
  if (input.presentation === undefined)
    bad('Supply the presentation fields to save, or an empty object to reset them.');
  const presentation = presentationStyle(input.presentation);
  if (!Number.isSafeInteger(input.presentation_revision) || input.presentation_revision < 0)
    bad('Supply the current presentation_revision, or 0 for a new presentation.');
  return store.transaction(() => {
    const current = retainedPresentation(store, actor.tenantId, id);
    if (current.presentation_revision !== input.presentation_revision)
      throw new MirrorError('REVISION_CONFLICT', 'Reload the report pack before changing its presentation.', {}, 409);
    store.putDocument(actor.tenantId, 'report_presentation', id, {
      presentation,
      updated_at: Date.now(),
      updated_by: actor.userId,
      ...(profileSource ? {profile_source: profileSource} : {}),
    });
    audit(store, actor, 'report_presentation_saved', {report_id: id, revision: input.presentation_revision + 1});
    return retainedPresentation(store, actor.tenantId, id);
  });
}
function approvedProfileStyle(profile: JsonObject, report: JsonObject) {
  if (
    typeof profile.approved_by !== 'string' ||
    !profile.approved_by ||
    !Number.isFinite(profile.approved_at) ||
    profile.report_presentation === undefined
  )
    bad('Choose an approved client profile with report branding.', 'PROFILE_NOT_APPROVED');
  if (typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 100)
    bad('The approved profile has no valid name.', 'INVALID_PROFILE');
  const bindings = profile.bindings ?? [];
  if (!Array.isArray(bindings)) bad('The approved profile has invalid account bindings.', 'INVALID_PROFILE');
  if (
    bindings.length &&
    report.config.sources.some((source: JsonObject) => {
      const gateway = reportPlatforms[source.platform]?.gateway;
      if (!gateway) return true;
      return !bindings.some(
        (binding: JsonObject) =>
          binding?.gateway === gateway &&
          binding.connection_id === source.connection_id &&
          normalizeAccount(gateway, binding.account_id) === normalizeAccount(gateway, source.account_id),
      );
    })
  )
    bad(
      "Every report source must belong to this profile's exact account and login bindings.",
      'PROFILE_ACCOUNT_MISMATCH',
    );
  return presentationStyle(profile.report_presentation);
}
/** Caller has checked all snapshot sources. Project only reusable branding metadata, never campaign templates. */
export function presentationProfiles(store: Store, actor: Actor, report: JsonObject, input: JsonObject) {
  store.assertActorActive(actor);
  const offset = input.offset ?? 0,
    limit = input.limit ?? 30;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    bad('Use an offset >= 0 and a page size of 1–100.');
  const rows = presentationProfilePage(store, actor.tenantId, offset);
  const profiles: JsonObject[] = [];
  let scanned = 0;
  for (const row of rows) {
    scanned++;
    const p = JSON.parse(row.data);
    try {
      profiles.push({
        id: row.id,
        revision: row.revision,
        name: p.name,
        approved_at: p.approved_at,
        presentation: approvedProfileStyle(p, report),
      });
    } catch (e) {
      if (!(e instanceof MirrorError)) throw e;
    }
    if (profiles.length >= limit) break;
  }
  const more = scanned < rows.length || rows.length === 100;
  return {
    profiles,
    // The paging fields every AMCP list carries (MCP-07): has_more, and next_offset while it is true.
    has_more: more,
    next_offset: more ? offset + scanned : null,
    network_requests: 0,
  };
}
/** Copy an exact approved profile revision; later profile edits/deletion never rewrite saved report presentations. */
export function applyProfilePresentation(store: Store, actor: Actor, report: JsonObject, input: JsonObject) {
  writer(store, actor);
  if (!Number.isSafeInteger(input.profile_revision) || input.profile_revision < 1)
    bad('Supply the exact approved profile_revision.');
  return store.transaction(() => {
    // A profile outside the actor's client access set is not found (SEC-08).
    const profile = visibleProfile(store, actor, input.profile_id);
    if (profile.revision !== input.profile_revision)
      throw new MirrorError(
        'REVISION_CONFLICT',
        'Reload the approved client profile before applying its branding.',
        {},
        409,
      );
    const presentation = approvedProfileStyle(profile, report);
    return savePresentation(
      store,
      actor,
      report.id,
      {...input, presentation},
      {
        profile_id: profile.id,
        profile_revision: profile.revision,
        profile_name: profile.name,
        approved_at: profile.approved_at,
      },
    );
  });
}
/** A presentation of an existing snapshot. No fresh queries, currency conversion or extra aggregation. */
export function reportPack(
  report: JsonObject,
  retained = {presentation: defaultPresentation, presentation_revision: 0},
  now = Date.now(),
) {
  if (!['complete', 'partial'].includes(report.state))
    bad('Create a report pack from a finished snapshot.', 'REPORT_NOT_READY');
  // DEC-01: frozen recommendations carry an as-of time; the pack says when they stop being current.
  const validUntil = (report.rows ?? []).reduce((earliest: number | null, row: JsonObject) => {
      const at =
        typeof row.recommendation?.valid_until === 'number'
          ? row.recommendation.valid_until
          : typeof row.captured_at === 'number'
            ? row.captured_at + recommendationValidityMs
            : null;
      return at === null ? earliest : earliest === null ? at : Math.min(earliest, at);
    }, null),
    expired = validUntil !== null && now > validUntil;
  return {
    version: 2,
    ...retained,
    snapshot_id: report.id,
    title: report.config.name,
    client_name: report.config.client_name ?? '',
    state: report.state,
    created_at: report.completed_at,
    date_range: report.config.date_range,
    grain: report.config.grain ?? 'total',
    row_count: report.rows.length,
    summary: report.summary ?? [],
    // RPT-05: the pack names platforms as AMCP displays them ("Meta", not "meta").
    platform_names: Object.fromEntries(
      [
        ...(report.summary ?? []).map((s: JsonObject) => s.platform),
        ...(report.sources ?? []).map((s: JsonObject) => s.source?.platform),
      ]
        .filter((p): p is string => typeof p === 'string' && Object.hasOwn(reportPlatforms, p))
        .map(p => [p, reportPlatforms[p]!.name]),
    ),
    custom_metrics: report.config.custom_metrics ?? [],
    source_hash: fingerprint({rows: report.rows, config: report.config}),
    sources: (report.sources ?? []).map((s: JsonObject) => ({
      platform: s.source?.platform,
      account_id: s.source?.account_id,
      complete: s.complete,
      row_count: s.row_count,
      error: s.error ? {code: s.error.code, message: s.error.message} : null,
      attribution: s.attribution,
      result_definition: s.result_definition,
      query_fingerprint: s.query_fingerprint,
    })),
    csv_path: '/api/reporting-overview/' + encodeURIComponent(report.id) + '.csv',
    xlsx_path: '/api/reporting-overview/' + encodeURIComponent(report.id) + '.xlsx',
    pdf_path: '/api/reporting-overview/' + encodeURIComponent(report.id) + '.pdf',
    evidence_path: '/api/reporting-overview/' + encodeURIComponent(report.id) + '.metadata.json',
    recommendations_valid_until: validUntil === null ? null : new Date(validUntil).toISOString(),
    recommendations_expired: expired,
    notes: (report.notices ?? []).map((notice: JsonObject) => notice.message),
    limitations: [
      'Account currencies, timezones, attribution and conversion definitions remain separate.',
      'Reach and frequency are not summed. Calculated ratios come from compatible additive totals.',
      // F-L5-12: a mapped result is AMCP's choice among the platform's reported fields (the Result mapped from column).
      ...((report.rows ?? []).some((row: JsonObject) => reportResultMappedFrom(row) !== '')
        ? [
            'Results shown as mapped are chosen by AMCP from the platform’s reported fields; they are not read from a result column of the platform’s own.',
          ]
        : []),
      'Recommendations are advisory; a separate review is required for advertising changes.',
      ...(expired ? ['Recommendations in this snapshot have expired. Refresh the report before acting on them.'] : []),
    ],
    network_requests: 0,
  };
}
