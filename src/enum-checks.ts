import {MirrorError} from './errors.js';
import {violationSet} from './violation-set.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * Enum-typed body fields of a write, checked against the provider's documented value list before anything is sent (r25-enum-checks; live
 * finding 2026-12-04: a campaign create with an invented objective_type and budget_mode passed prepare, and only the provider refused it).
 *
 * Owner rule: never refuse what the platform accepts. So a rule exists only where AMCP holds a documented list, and each says how far to trust it:
 * - `authoritative`: the documentation lists every value; a value outside it is refused, every broken field in one answer.
 * - `advisory`: the list may be stale (a provider that adds values often), conflicts within its own page, or was captured in part; a value
 *   outside it only adds a warning to the review, and the provider decides.
 * An empty or missing `values` is no check at all, never a refusal. A route whose family has hand-written enum rules is left to the family
 * (assertWriteShape skips the table there), so a field is never reported twice. Providers with a pinned vendor schema are covered by the wire
 * contract (src/wire-contracts.ts: enum absent from the pinned document), not repeated here.
 */
export interface EnumRule {
  /** The HTTP methods the rule covers. */
  methods: readonly string[];
  /** The route paths the rule covers (exact, or a pattern), and/or the actions it covers: a match of either applies. */
  paths: readonly (string | RegExp)[];
  actions?: readonly string[];
  /** A body field path: `a.b` nests, `a[]` walks a list of records. The value is a string or a list of strings (a comma-joined string is split). */
  field: string;
  values: readonly string[];
  authority: 'authoritative' | 'advisory';
  /** Where the full list is: the document it was read from (URL and date), and the table that holds it. */
  source: string;
}

/** The most values a refusal lists; the rest are counted and the source names where the full list is. */
const shown = 12;
const echo = (v: string) => (v.length > 60 ? v.slice(0, 60) + '...' : v);

/** Every string at `field` (a dotted path, `[]` walking lists) of `value`. */
function stringsAt(value: unknown, field: string): string[] {
  let level: unknown[] = [value];
  for (const part of field.split('.')) {
    const walk = part.endsWith('[]'),
      key = walk ? part.slice(0, -2) : part;
    level = level.flatMap(v => {
      const next = v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject)[key] : undefined;
      return walk ? (Array.isArray(next) ? next : []) : [next];
    });
  }
  return level
    .flatMap(v => (Array.isArray(v) ? v : [v]))
    .filter((v): v is string => typeof v === 'string')
    .flatMap(v => v.split(',').map(s => s.trim()))
    .filter(Boolean);
}

const covers = (rule: EnumRule, plan: CompiledRequest) =>
  rule.methods.includes(plan.method) &&
  (rule.paths.some(p => (typeof p === 'string' ? p === plan.path : p.test(plan.path))) ||
    !!rule.actions?.includes(plan.action));

export function assertEnumValues(plan: CompiledRequest, rules: readonly EnumRule[]): void {
  const body = plan.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const set = violationSet('INVALID_ENUM_VALUE');
  for (const rule of rules) {
    if (!rule.values.length || !covers(rule, plan)) continue;
    const bad = [...new Set(stringsAt(body, rule.field).filter(v => !rule.values.includes(v)))];
    if (!bad.length) continue;
    const list = rule.values.slice(0, shown).join(', ') + (rule.values.length > shown ? ', ...' : ''),
      what = bad.map(v => '"' + echo(v) + '"').join(', ');
    if (rule.authority === 'advisory') {
      const warning =
        rule.field +
        ' ' +
        what +
        ' is not in the documented values (' +
        list +
        '); sent as given, the provider decides. Source: ' +
        rule.source +
        '.';
      if (!plan.warnings.includes(warning)) plan.warnings.push(warning);
      if (!plan.checkWarnings?.includes(warning)) (plan.checkWarnings ??= []).push(warning);
      continue;
    }
    set.rule(rule.field, () => {
      throw new MirrorError(
        'INVALID_ENUM_VALUE',
        rule.field +
          ' ' +
          what +
          ' is not one of the documented values: ' +
          list +
          (rule.values.length > shown
            ? ' (' + rule.values.length + ' values; the full list is in ' + rule.source + ')'
            : '') +
          '.',
        {
          field: rule.field,
          value: bad.length === 1 ? echo(bad[0]!) : bad.map(echo),
          allowed: rule.values.slice(0, shown),
          allowed_count: rule.values.length,
          source: rule.source,
        },
      );
    });
  }
  set.done();
}
