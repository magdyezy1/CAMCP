import {MirrorError} from './errors.js';
import {violationSet} from './violation-set.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * Enum-typed body fields of a write, checked against the provider's documented value list before anything is sent (r25-enum-checks; live
 * finding 2026-12-04: a campaign create with an invented objective_type and budget_mode passed prepare, and only the provider refused it).
 *
 * Owner rule: never refuse what the platform accepts. So a rule exists only where AMCP holds a documented list, and each says how far to trust it:
 * - `authoritative`: the list is the provider's closed, documented set; a value outside it is refused, every broken field in one answer.
 * - `advisory`: the list may be stale (a provider that adds values often) or was captured in part; a value outside it only adds a warning to
 *   the review, and the provider decides.
 * An empty or missing `values` is no check at all, never a refusal. A route whose family has hand-written enum rules is left to the family
 * (assertWriteShape skips the table there), so a field is never reported twice. Providers with a pinned vendor schema are covered by the wire
 * contract (src/wire-contracts.ts: enum absent from the pinned document), not repeated here.
 * shortcut: top-level body fields only; widen to nested paths when a documented nested list needs it.
 */
export interface EnumRule {
  method: string;
  /** The exact route paths the rule covers. */
  paths: readonly string[];
  /** A top-level body field holding a string or a list of strings. */
  field: string;
  values: readonly string[];
  authority: 'authoritative' | 'advisory';
  /** Where the full list is: the document it was read from, and the table that holds it. */
  source: string;
}

/** The most values a refusal lists; the rest are counted and the source names where the full list is. */
const shown = 12;
const echo = (v: string) => (v.length > 60 ? v.slice(0, 60) + '...' : v);

export function assertEnumValues(plan: CompiledRequest, rules: readonly EnumRule[]): void {
  const body = plan.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const set = violationSet('INVALID_ENUM_VALUE');
  for (const rule of rules) {
    if (!rule.values.length || rule.method !== plan.method || !rule.paths.includes(plan.path)) continue;
    const raw = (body as JsonObject)[rule.field],
      given = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === 'string');
    const bad = [...new Set(given.filter(v => !rule.values.includes(v)))];
    if (!bad.length) continue;
    const list = rule.values.slice(0, shown).join(', ') + (rule.values.length > shown ? ', ...' : ''),
      what = bad.map(v => '"' + echo(v) + '"').join(', ');
    if (rule.authority === 'advisory') {
      const warning =
        rule.field + ' ' + what + ' is not in the documented values (' + list + '); sent as given, the provider decides.';
      if (!plan.warnings.includes(warning)) plan.warnings.push(warning);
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
          (rule.values.length > shown ? ' (' + rule.values.length + ' values; the full list is in ' + rule.source + ')' : '') +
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
