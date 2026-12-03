import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The compact before-state and the short impact of a prepare answer (r25-compact-prepare, owner 2026-12-02: "whatever is applicable
 * globally apply"). One shared rule for every provider; no provider is named here.
 *
 * Only the ANSWER is shortened. The stored review, its state hash, the prerequisites and the execute comparison keep the whole read.
 * `evidence: "full"` returns the whole read and the whole impact.
 *
 * Safety property: nothing the approver needs to judge the change is hidden. A field is kept, with its whole value, when
 * 1. the request names it (a body or query key, or a word of a body or query value: a JSON Patch path, an update mask, a restated field), at any depth;
 * 2. it can spend, activate or serve (budget, bid, cap, status, schedule, delivery and the like); or
 * 3. it identifies a record (an ID, a name, a status), so the approver sees each target and its parents.
 * Everything else is dropped and counted in `omitted_fields`. Keeping too much is harmless; the rule never decides by value.
 */
const norm = (k: string): string => k.replace(/[^a-z0-9]/gi, '').toLowerCase();
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
// A key whose value can spend money, switch delivery on or off, or say when (kept whole).
const disclosure =
  /budget|spend|bid|^cap|cap$|serving|deliver|activ|pause|enable|currency|schedule|startdate|enddate|starttime|endtime|status/;
const identity = /(^|[a-z])(id|ids|name|names|status|type)$/;
const maxDepth = 24;

/** The names a request puts in play: its keys, and the words of its string values (a patch path, an update mask), at any depth. */
export function requestNames(plan: CompiledRequest): Set<string> {
  const names = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > maxDepth) return;
    if (typeof v === 'string') {
      if (v.length <= 200) for (const w of v.split(/[^A-Za-z0-9_]+/)) if (w.length > 1) names.add(norm(w));
    } else if (Array.isArray(v)) for (const item of v) walk(item, depth + 1);
    else if (object(v))
      for (const [k, item] of Object.entries(v)) {
        names.add(norm(k));
        walk(item, depth + 1);
      }
  };
  walk(plan.body, 0);
  walk(plan.query, 0);
  return names;
}

const primitive = (v: unknown): boolean => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const primitiveList = (v: unknown): boolean => Array.isArray(v) && v.length <= 100 && v.every(primitive);
const empty = (v: unknown): boolean =>
  Array.isArray(v) ? v.length === 0 : object(v) ? Object.keys(v).every(k => k === 'omitted_fields') : false;

function prune(value: unknown, names: Set<string>, depth: number): unknown {
  if (depth > maxDepth) return value;
  if (Array.isArray(value)) return value.map(item => prune(item, names, depth + 1)).filter(item => !empty(item));
  if (!object(value)) return value;
  const out: JsonObject = {};
  let omitted = 0;
  for (const [key, v] of Object.entries(value)) {
    const n = norm(key);
    if (names.has(n) || disclosure.test(n)) out[key] = v;
    else if (identity.test(n) && (primitive(v) || primitiveList(v))) out[key] = v;
    else if (v && typeof v === 'object' && !primitiveList(v)) {
      const kept = prune(v, names, depth + 1);
      if (empty(kept)) omitted++;
      else out[key] = kept;
    } else omitted++;
  }
  if (omitted) out.omitted_fields = omitted;
  return out;
}

/** The before-state a prepare answer shows: the request's fields with their before values, every target and parent, every disclosure. */
export function compactState(plan: CompiledRequest, state: unknown[]): unknown[] {
  const names = requestNames(plan);
  return state.map(item => prune(item, names, 0));
}

/** What a compact before_state tells the reader of itself. */
export const compactStateMeaning =
  'before_state is compact: every field this request names with its before value, every target and parent (ID, name, status) and every budget, bid, schedule, delivery or status field. omitted_fields counts what was left out. The stored review and the state check hold the whole read; evidence: "full" returns it.';

// Words of an impact that say a creative is involved.
const creativeKey = /creative|ad_?text|headline|primary_?text|video_?id|image|media|asset|affected_ad/i;
// Keys that carry a disclosure or a changed value: never shortened.
const keepWhole = new Set(['serving_disclosure', 'known_behaviour', 'may_affect_serving']);
const shortenable = new Set(['effect', 'fields_meaning', 'meaning', 'recovery', 'source', 'docs_read', 'enumeration']);
const firstSentence = (s: string): string => {
  const end = s.search(/[.;](\s|$)/);
  return end > 0 && end < 200 ? s.slice(0, end + 1) : s;
};

/**
 * A short impact for a request that touches no creative (r25-compact-prepare): the long explanations of what a creative edit does to its
 * ads are cut to their first sentence and the pointers (source, recovery) are left out; every list, value and flag stays, and so does
 * any impact that can affect serving or names a creative. Undefined stays undefined.
 */
export function shortImpact(plan: CompiledRequest, impact: JsonObject | undefined, creativeGiven: boolean): JsonObject | undefined {
  if (!impact || creativeGiven || impact.may_affect_serving === true) return impact;
  const named = (v: unknown, depth = 0): boolean =>
    depth <= maxDepth &&
    (Array.isArray(v)
      ? v.some(i => named(i, depth + 1))
      : object(v) && Object.entries(v).some(([k, i]) => creativeKey.test(k) || named(i, depth + 1)));
  if (named(plan.body) || named(impact) || /creative|\/ad\//i.test(plan.path)) return impact;
  const out: JsonObject = {};
  let cut = false;
  for (const [k, v] of Object.entries(impact)) {
    if (keepWhole.has(k) || !shortenable.has(k) || typeof v !== 'string') out[k] = v;
    else if (k === 'effect' || k === 'fields_meaning' || k === 'meaning') {
      const first = firstSentence(v);
      if (first.length < v.length) cut = true;
      out[k] = first;
    } else cut = true;
  }
  if (cut) out.detail = 'evidence: "full" returns the whole impact text.';
  return out;
}
