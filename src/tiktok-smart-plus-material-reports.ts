import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {violationSet} from './violation-set.js';

/**
 * The guided read of the Upgraded Smart+ creative reports (package r25-m4b-smartinsight, matrix R7), per API for Business v1.3, all read
 * 2026-12-05 through the documentation gateway: "Run an Upgraded Smart+ Creative Overview Report" (slug
 * run-an-upgraded-smart-creative-overview-report), "Run an Upgraded Smart+ Creative Breakdown Report" (slug
 * run-an-upgraded-smart-creative-breakdown-report) and "Supported dimensions for Upgraded Smart+ Creative Overview Reports" (slug
 * supported-dimensions-for-upgraded-smart-creative-overview-reports). Both are GET reads. Their own limits are checked before any request:
 * the campaign, ad group and ad ID lists hold at most 200 IDs and exclude one another; the four creative ID lists (main material, ad text,
 * call to action, interactive add-on) share 400 IDs; main_material_ids needs a main_material_types of exactly one type (overview); the overview
 * has no time breakdown (its dimensions are the eight of the supported-dimensions page); a window is at most 365 days, and 7 days with
 * stat_time_hour (breakdown); page_size is 1-100. Nothing is refused that those pages leave open: the metric names are the page's long
 * list ("Supported ad-level metrics for Upgraded Smart+ Creative Reports", slug supported-ad-level-metrics-for-upgraded-smart-creative-reports,
 * read 2026-12-05) and stay TikTok's to judge. The reads change nothing, so no review is involved.
 */
const overviewPath = '/v1.3/smart_plus/material_report/overview/',
  breakdownPath = '/v1.3/smart_plus/material_report/breakdown/';
const levels = ['advertiser_id', 'campaign_id', 'adgroup_id', 'smart_plus_ad_id'],
  overviewDimensions = [
    ...levels,
    'main_material_id',
    'ad_text_entity_id',
    'call_to_action_entity_id',
    'interactive_add_on_entity_id',
  ],
  // "Supported dimensions for Upgraded Smart+ Creative Breakdown Reports" (slug supported-dimensions-for-upgraded-smart-creative-breakdown-reports, read 2026-12-05).
  // The breakdown run page's filter rows also allow the four levels (advertiser_id to smart_plus_ad_id), so they are listed too (last look S3-2).
  breakdownDimensions = [
    ...levels,
    'main_material_id',
    'ad_text_entity_id',
    'call_to_action_entity_id',
    'interactive_add_on_entity_id',
    'stat_time_hour',
    'stat_time_day',
    'stat_time_week',
    'stat_time_month',
  ],
  materialTypes = [
    'VIDEO_NON_SPARK_ADS',
    'VIDEO_SPARK_ADS',
    'CAROUSEL_NON_SPARK_ADS',
    'CAROUSEL_SPARK_ADS',
    'SINGLE_IMAGE_NON_SPARK_ADS',
    'CATALOG_VIDEO',
    'CATALOG_VIDEO_TEMPLATE',
    'CATALOG_CAROUSEL',
    'CATALOG_MULTI_SHOW',
  ],
  parentLists = ['campaign_ids', 'adgroup_ids', 'smart_plus_ad_ids'],
  sharedLists = [
    'main_material_ids',
    'ad_text_entity_ids',
    'call_to_action_entity_ids',
    'interactive_add_on_entity_ids',
  ],
  maxParentIds = 200,
  maxSharedIds = 400,
  maxDays = 365,
  maxHourDays = 7;
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** A query value as TikTok reads it: a JSON array or object may arrive as its text. */
const val = (v: unknown): unknown => {
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};
const whole = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && /^[0-9]{1,9}$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) ? n : undefined;
};
const day = (v: unknown): number | undefined =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'))
    ? Date.parse(v + 'T00:00:00Z') / 86400000
    : undefined;

export function tiktokMaterialReportRoute(p: CompiledRequest): 'overview' | 'breakdown' | undefined {
  if (p.gateway !== 'tiktok_native_action' || p.method !== 'GET') return undefined;
  return p.path === overviewPath ? 'overview' : p.path === breakdownPath ? 'breakdown' : undefined;
}
function invalid(field: string, message: string, details: JsonObject = {}): never {
  throw new MirrorError('INVALID_TIKTOK_MATERIAL_REPORT', message, {field, ...details});
}

/** Checks one creative report read before any request; every broken rule is named at once (src/violation-set.ts). */
export function assertTiktokMaterialReport(p: CompiledRequest): string[] {
  const kind = tiktokMaterialReportRoute(p),
    warnings: string[] = [];
  if (!kind) return warnings;
  const q = p.query as JsonObject,
    set = violationSet('INVALID_TIKTOK_MATERIAL_REPORT'),
    dims = val(q.dimensions),
    filtering = val(q.filtering);
  set.rule('dimensions', () => {
    if (!Array.isArray(dims) || !dims.length || !dims.every(d => typeof d === 'string'))
      invalid(
        'dimensions',
        'dimensions lists the dimensions to group by, for example campaign_id and main_material_id.',
      );
    if (kind === 'overview') {
      const time = (dims as string[]).find(d => d.startsWith('stat_time_'));
      if (time)
        invalid(
          'dimensions',
          'The Upgraded Smart+ creative overview report has no time breakdown (' +
            time +
            '). Use the breakdown report (/smart_plus/material_report/breakdown/) for hour, day, week or month.',
          {use: 'tiktok_smart_plus_material_report_breakdown_run'},
        );
    }
    // A dimension the page does not list is TikTok's to judge (the owner's rule, never refuse what the platform accepts): it warns.
    const listed = kind === 'overview' ? overviewDimensions : breakdownDimensions,
      unlisted = (dims as string[]).filter(d => !listed.includes(d));
    if (unlisted.length)
      warnings.push(
        unlisted.join(', ') +
          ' is not a dimension the ' +
          kind +
          ' report page lists (' +
          listed.join(', ') +
          '); TikTok decides whether it accepts it.',
      );
  });
  set.rule('metrics', () => {
    // The metric names are the page's list of several hundred; they are TikTok's to judge, so only the type is checked here.
    const m = val(q.metrics);
    if (m !== undefined && (!Array.isArray(m) || !m.every(x => typeof x === 'string')))
      invalid('metrics', 'metrics lists metric names such as spend, impressions or clicks.');
  });
  // Each independent rule of the filter is its own rule, so a request that breaks several names them all (last look S3-1); the rules that read
  // the lists only run once the filter is an object whose lists are lists of strings.
  const shapeHeld = set.rule('filtering', () => {
    if (filtering === undefined) return;
    if (!obj(filtering)) invalid('filtering', 'filtering is an object of ID lists.');
    const allowed = [...parentLists, 'main_material_types', ...sharedLists],
      unknown = Object.keys(filtering).filter(k => !allowed.includes(k));
    if (unknown.length)
      warnings.push(
        unknown.join(', ') + ' is not a filter the report pages list (' + allowed.join(', ') + '); TikTok decides.',
      );
    for (const [k, v] of Object.entries(filtering))
      if (allowed.includes(k) && (!Array.isArray(v) || !v.every(x => typeof x === 'string')))
        invalid('filtering.' + k, k + ' lists IDs as strings.');
  });
  if (shapeHeld && obj(filtering)) {
    const named = parentLists.filter(k => filtering[k] !== undefined);
    set.rule('filtering', () => {
      if (named.length > 1)
        invalid('filtering', named.join(' and ') + ' cannot be used together; filter by one of them.', {lists: named});
    });
    for (const k of named)
      set.rule('filtering.' + k, () => {
        if ((filtering[k] as unknown[]).length > maxParentIds)
          invalid(
            'filtering.' + k,
            k + ' holds at most ' + maxParentIds + ' IDs; this request has ' + (filtering[k] as unknown[]).length + '.',
          );
      });
    set.rule('filtering', () => {
      const counts = Object.fromEntries(
          sharedLists.map(k => [k, Array.isArray(filtering[k]) ? (filtering[k] as unknown[]).length : 0]),
        ),
        total = Object.values(counts).reduce((a, b) => a + b, 0);
      if (total > maxSharedIds)
        invalid(
          'filtering',
          'main_material_ids, ad_text_entity_ids, call_to_action_entity_ids and interactive_add_on_entity_ids share ' +
            maxSharedIds +
            ' IDs in one request; this request has ' +
            total +
            '. Split it into ' +
            Math.ceil(total / maxSharedIds) +
            ' requests of at most ' +
            maxSharedIds +
            ' IDs, for example by ad group or by ID list.',
          {counts, total, max: maxSharedIds, requests_needed: Math.ceil(total / maxSharedIds)},
        );
    });
    const types = filtering.main_material_types as unknown[] | undefined,
      typesHeld = set.rule('filtering.main_material_types', () => {
        if (types && !types.every(t => typeof t === 'string' && materialTypes.includes(t)))
          invalid('filtering.main_material_types', 'main_material_types are ' + materialTypes.join(', ') + '.');
      });
    // Depends on the types rule: a list of types that was refused is not judged again here.
    if (typesHeld)
      set.rule('filtering.main_material_ids', () => {
        if (kind === 'overview' && filtering.main_material_ids !== undefined && (!types || types.length !== 1))
          invalid(
            'filtering.main_material_ids',
            'main_material_ids needs main_material_types in the same request, with exactly one type.',
          );
      });
  }
  set.rule('dates', () => {
    const lifetime = kind === 'overview' && val(q.query_lifetime) === true;
    if (kind === 'overview' && q.query_lifetime !== undefined && typeof val(q.query_lifetime) !== 'boolean')
      invalid('query_lifetime', 'query_lifetime is true or false.');
    if (lifetime) return;
    const start = day(q.start_date),
      end = day(q.end_date);
    if (start === undefined || end === undefined)
      invalid(
        'start_date',
        'start_date and end_date are YYYY-MM-DD days in the ad account time zone' +
          (kind === 'overview' ? ' unless query_lifetime is true' : '') +
          '.',
      );
    if (end! < start!) invalid('end_date', 'end_date is not before start_date.');
    const gap = end! - start!,
      hourly = Array.isArray(dims) && dims.includes('stat_time_hour');
    if (gap > maxDays)
      invalid(
        'end_date',
        'The window is at most ' +
          maxDays +
          ' days; this one is ' +
          gap +
          '. Split it into windows of ' +
          maxDays +
          ' days.',
      );
    if (kind === 'breakdown' && hourly && gap > maxHourDays)
      invalid(
        'end_date',
        'With stat_time_hour the window is at most ' + maxHourDays + ' days; this one is ' + gap + '.',
      );
  });
  set.rule('sort_type', () => {
    if (q.sort_type !== undefined && q.sort_type !== 'ASC' && q.sort_type !== 'DESC')
      invalid('sort_type', 'sort_type is ASC or DESC.');
  });
  set.rule('page', () => {
    const page = q.page === undefined ? 1 : whole(q.page);
    if (page === undefined || page < 1) invalid('page', 'page is a whole number from 1.');
  });
  set.rule('page_size', () => {
    const size = q.page_size === undefined ? 10 : whole(q.page_size);
    if (size === undefined || size < 1 || size > 100) invalid('page_size', 'page_size is 1-100.');
  });
  set.done();
  return warnings;
}
/** Compiler hook (src/tiktok-adapter.ts): a creative report read is checked and otherwise planned as before, with a warning for each name the pages do not list. */
export function tiktokMaterialReportPlan(p: CompiledRequest): CompiledRequest {
  const warnings = assertTiktokMaterialReport(p);
  return warnings.length
    ? {...p, warnings: [...p.warnings, ...warnings], checkWarnings: [...(p.checkWarnings ?? []), ...warnings]}
    : p;
}
