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
/** How a review says a clear. */
export const tiktokClearedText = 'cleared (no limit)';
