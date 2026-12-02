import {MirrorError} from './errors.js';

/**
 * The one way AMCP counts the length of a text a provider limits before it sends (r25-snap-shapes item 5, owner 2026-12-02):
 * UTF-16 code units, so an emoji outside the Basic Multilingual Plane counts as two and a text is never counted as fewer
 * characters than code points. A provider whose documents name another counting rule counts its own way; where they do not say, this one.
 */
export const textUnits = (text: string): number => text.length;

/** One text over its limit, as the refusal names it. */
export interface TextLimit {
  readonly field: string;
  readonly limit: number;
  readonly count: number;
}

/**
 * The refusal of texts over their limits: every violation at once, each naming the field, the limit, the count and the counting rule.
 * `source` is the document the limits come from. Throws nothing when `over` is empty.
 */
export function assertTextLimits(over: readonly TextLimit[], source: string): void {
  if (!over.length) return;
  throw new MirrorError(
    'INVALID_ARGUMENT',
    over
      .map(o => o.field + ' allows ' + o.limit + ' characters and has ' + o.count + '.')
      .join(' ') +
      ' AMCP counts UTF-16 units, so an emoji counts as two or more characters. Shorten the text before sending.',
    {text_limits: over.map(o => ({...o})), source},
  );
}

/** The texts of `record` that are over `limits` (field to limit); `prefix` names the record in the field (`creatives[0].`). */
export function textsOver(record: unknown, limits: Readonly<Record<string, number>>, prefix = ''): TextLimit[] {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return [];
  return Object.entries(limits).flatMap(([field, limit]) => {
    const value = (record as Record<string, unknown>)[field];
    return typeof value === 'string' && textUnits(value) > limit
      ? [{field: prefix + field, limit, count: textUnits(value)}]
      : [];
  });
}
