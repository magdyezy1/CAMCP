import type {JsonObject} from './types.js';

/**
 * Clearing a TikTok list targeting setting ("no limit"), shared by the Smart+ and the classic ad group edits (r25-targetclear-global; gate 47, verified
 * live 2026-12-06: after an explicit empty list TikTok's get returns the key absent).
 */
/** A setting that holds a limit: not absent, null, blank, false or an empty list. */
export const tiktokFilled = (v: unknown) =>
  v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && !v.length);
/** The settings of a targeting object that a caller sent as an empty list: each says "no limit". */
export const tiktokClearedTargeting = (spec: JsonObject): string[] =>
  Object.keys(spec).filter(k => Array.isArray(spec[k]) && !spec[k].length);
/**
 * The read-back's evidence of each clear: a key the read leaves out, null or [] is cleared; only a nonempty value still held means TikTok kept it and the clear
 * was not applied, and that value is shown.
 */
export function tiktokClearCheck(names: string[], row: JsonObject): JsonObject | undefined {
  if (!names.length) return undefined;
  const notApplied: JsonObject = {},
    applied: string[] = [];
  for (const k of names)
    if (tiktokFilled(row[k])) notApplied[k] = {read: row[k]};
    else applied.push(k);
  return {
    clear_check: {
      applied,
      not_applied: notApplied,
      meaning: Object.keys(notApplied).length
        ? 'TikTok kept the old value of ' +
          Object.keys(notApplied).join(', ') +
          ': the clear was not applied (the value it still holds is shown).'
        : 'Each cleared setting reads back as no value.',
    },
  };
}
/** How a review says a clear. */
export const tiktokClearedText = 'cleared (no limit)';
