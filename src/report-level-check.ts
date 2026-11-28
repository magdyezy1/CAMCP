import type {JsonObject} from './types.js';

/**
 * The cross-level check of one source in words (V2-RPT-06, D4; F-L5-05): for each pair of levels, why metrics cannot be
 * compared, how far one level covers the other, which metrics are only partly known and which agree. The facts are
 * `sources[].cross_level` (src/report-level-reconciliation.ts); this module only words them for the PDF and the Excel
 * workbook, and reads the same facts the website's report page does (web/report-quality.js `reportLevelCheckLines`),
 * with the same sentences, so a reader sees one account of the levels wherever they look.
 */
export interface LevelCheckLine {
  text: string;
  /** The server's exact percentage, when the text shows it cut. */
  exact?: string;
}

const sentences = {
  agree: 'Levels agree on {metrics} ({baseline} and {comparison}).',
  covers: '{comparison} rows cover {percent} of {baseline} {metric}.',
  exceeds: '{comparison} rows add up to {percent} of {baseline} {metric}.',
  differs: '{comparison} rows and {baseline} rows differ on {metric}.',
  partial:
    '{metrics} could not be fully compared between {baseline} and {comparison} rows: some values are unknown, or a level was not fully collected.',
  unavailable: '{metrics} cannot be compared between {baseline} and {comparison} rows: {reason}.',
} as const;
/** Why a pair cannot be compared: the closed set of `unavailable_reason` (src/report-level-reconciliation.ts). */
const reasons: Record<string, string> = {
  derived_parent_population: 'the parent rows are rolled up from the selected child rows',
  different_or_unavailable_windows: 'the levels cover different or unavailable date windows',
  different_status_populations: 'the levels include different statuses',
  different_objective_populations: 'an objective filter hides rows at one of the levels',
  unknown_currency: 'the currency is unknown',
  missing_metric: 'a level has no value for it',
  level_failed: 'a level could not be collected',
};
const reasonText = (reason: unknown) =>
  typeof reason === 'string' && Object.hasOwn(reasons, reason)
    ? reasons[reason]!
    : String(reason ?? '').replaceAll('_', ' ');
const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
/** The page's own list format (web/localization.js `uiList`), so the lines read alike. */
const list = (items: string[]) => new Intl.ListFormat('en', {style: 'long', type: 'conjunction'}).format(items);
/**
 * A percentage from the server's exact decimal text, cut and never rounded: whole percent, with more digits only where the
 * cut would read as 0 or as exactly 100 although the figure is not. A figure that differs from 100 never reads as 100.
 * Null for anything that is not a non-negative decimal. No floating point is used.
 */
export function levelCheckPercent(value: unknown): string | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const whole = match[1]!.replace(/^0+(?=\d)/, ''),
    fraction = (match[2] ?? '').replace(/0+$/, ''),
    hides = (digits: number) =>
      !/[1-9]/.test(fraction.slice(0, digits)) && fraction !== '' && (whole === '0' || whole === '100');
  let digits = 0;
  while (digits < fraction.length && hides(digits)) digits++;
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (digits ? '.' + fraction.slice(0, digits) : '') + '%';
}

/**
 * The lines of one source's cross-level check. `levelName` names a platform's level (the platform's own word: ad squad,
 * line item, creative) and `metricName` a metric.
 */
export function reportLevelCheckLines(
  source: JsonObject,
  levelName: (platform: string, level: string) => string,
  metricName: (metric: string) => string,
): LevelCheckLine[] {
  const platform = source.source?.platform as string,
    groups = new Map<string, JsonObject[]>(),
    lower = (text: string) => text.toLowerCase();
  for (const item of Array.isArray(source.cross_level) ? source.cross_level : []) {
    const key = JSON.stringify([
      item.currency ?? null,
      item.timezone ?? null,
      item.baseline?.level,
      item.comparison?.level,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const lines: LevelCheckLine[] = [];
  for (const group of groups.values()) {
    const baseline = levelName(platform, group[0]!.baseline?.level),
      comparison = levelName(platform, group[0]!.comparison?.level),
      state = (name: string) => group.filter(item => item.state === name),
      unavailable = new Map<string, JsonObject[]>();
    for (const item of state('unavailable'))
      unavailable.set(item.unavailable_reason, [...(unavailable.get(item.unavailable_reason) ?? []), item]);
    for (const [reason, items] of unavailable)
      lines.push({
        text: fill(sentences.unavailable, {
          metrics: list(items.map(item => metricName(item.metric))),
          baseline,
          comparison,
          reason: reasonText(reason),
        }),
      });
    for (const item of state('gap')) {
      const exactHundred = /^100(?:\.0+)?$/.test(String(item.coverage_percent ?? '')),
        percent = exactHundred ? null : levelCheckPercent(item.coverage_percent),
        values = {
          comparison,
          baseline: lower(baseline),
          metric: lower(metricName(item.metric)),
          percent: percent ?? '',
        };
      lines.push(
        percent === null
          ? {text: fill(sentences.differs, values)}
          : {
              text: fill(String(item.delta).startsWith('-') ? sentences.covers : sentences.exceeds, values),
              exact: item.coverage_percent + '%',
            },
      );
    }
    if (state('partial').length)
      lines.push({
        text: fill(sentences.partial, {
          metrics: list(state('partial').map(item => metricName(item.metric))),
          baseline,
          comparison,
        }),
      });
    if (state('agree').length)
      lines.push({
        text: fill(sentences.agree, {
          metrics: list(state('agree').map(item => lower(metricName(item.metric)))),
          baseline,
          comparison,
        }),
      });
  }
  return lines;
}
