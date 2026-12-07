import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';

/**
 * Every rule a request breaks, in one answer, impossibilities first (r25-restate-first, theme C and the A-note; owner 2026-12-02: "do not fix
 * just the issue, everything needs to be fixed", for every provider the API allows). A family that judges its rules one at a time makes a
 * caller learn of each by its own refusal, and the rule that no argument can cure may be the last of them: the owner needed three refusals to
 * learn that a pixel could not be attached to a website ad, and none said where it could be done.
 *
 * - `fixable`: a change of the request's arguments meets the rule.
 * - `impossible`: no argument does. It carries `alternatives`: another route of AMCP with its `next_call`, the provider's own place for it where
 *   its documentation names one, or the plain statement that the provider's API has no route (`api_limit`). A UI path is never invented: where
 *   none is documented, the alternative says only `api_limit`.
 *
 * Provider-neutral on purpose (the seam rule): a family brings its own refusal code, and the rest of the format is shared. The shape is the one
 * the Smart+ ad create has used since r25-field-tiktok #6: the first violation is the message and `details.field`, every violation is in
 * `details.violations` with its own sentence, and `details.violations_count` counts them all.
 */
export type ViolationKind = 'fixable' | 'impossible';
/** Where an impossible rule can be met instead, or that it cannot be met at all. */
export interface Alternative {
  /** `amcp_route`: another call of AMCP; `provider_ui`: the provider's own page; `api_limit`: the provider's API has no route; `not_qualified`: the API may allow it, AMCP does not (yet). */
  kind: 'amcp_route' | 'provider_ui' | 'api_limit' | 'not_qualified';
  text: string;
  /** The call that carries out an `amcp_route`, as the other next_calls of AMCP are built. */
  next_call?: JsonObject;
}
/** One rule of the contract that a request breaks: the field it names and AMCP's own sentence. */
export interface Violation {
  field: string;
  message: string;
  kind?: ViolationKind;
  alternatives?: Alternative[];
  /** Facts the rule's own refusal carried (the IDs it named), kept on its entry and, when it stands alone, in the answer's details. */
  extra?: JsonObject;
  /** The refusal code of a rule that is not the set's default (a family whose rules carry several documented codes); absent = the default. */
  code?: string;
  /** The field is the rule's name, not one its own refusal carried (r25-violations-waves-3d: a lone refusal may then answer without it, as the old throw did). */
  synthetic?: true;
}

/**
 * The rule name of a lone refusal whose field was not its own (r25-error-paths): a lone refusal answered `loneAsOld` carries no field, so a set
 * that folds it in would name its own, shallower rule. The error object remembers the deep name beside its details, so no answer changes.
 */
const ruleFieldOf = new WeakMap<MirrorError, string>();

/** Rule names that stand for a whole part of the request, not a path a nested rule is relative to. */
const rootLabels = new Set(['body', 'query', 'request', 'payload']);

/** The most violations an answer lists; `violations_count` counts them all, and `violations_omitted` the rest. */
const maxViolations = 20;
/** What a multi-violation message says first when any rule is impossible. */
const impossibleFirst =
  'Part of this request cannot be done through this call, whatever its arguments (the impossible rules are listed first, each with its alternatives): ';

/** An `amcp_route` alternative: the call that opens another action of the same gateway (an `inspect`, which lists what that action still needs). */
export function routeAlternative(
  plan: {gateway: string; accountId?: string},
  action: string,
  payload: JsonObject,
  text: string,
): Alternative {
  return {
    kind: 'amcp_route',
    text,
    next_call: {
      tool: 'amcp_write',
      arguments: {
        action: 'inspect',
        gateway: plan.gateway,
        arguments: {action, account_id: plan.accountId, payload},
      },
      meaning: 'Opens ' + action + ' for this account; inspect lists every field it still needs.',
    },
  };
}

/** Raises the refusal of one rule that no argument can cure, with where it can be done instead. */
export function impossibleRule(code: string, field: string, message: string, alternatives: Alternative[]): never {
  throw new MirrorError(code, message, {field, kind: 'impossible', alternatives});
}

/**
 * Runs one rule of the contract. A refusal of the family (`code`) is recorded and the contract goes on to its next rule; true when the rule
 * held. Any other error is no rule of the contract and stands (a state that was not read, a target that is not the one named). A refusal that
 * is itself a list is recorded rule by rule.
 */
export function collectViolations(
  code: string,
  found: Violation[],
  rule: () => void,
  field?: string,
  // Other documented codes of the same contract (r25-violations-waves-1b): a refusal with one of them is recorded with its own `code`. Never
  // ACCOUNT_SCOPE_MISMATCH: that stands and stops at once.
  also: readonly string[] = [],
): boolean {
  try {
    rule();
    return true;
  } catch (e) {
    // The account scope is the access boundary: it stands and stops at once, whatever a family's default code or `also` list says.
    if (e instanceof MirrorError && e.code === 'ACCOUNT_SCOPE_MISMATCH') throw e;
    if (!(e instanceof MirrorError) || (e.code !== code && !also.includes(e.code))) throw e;
    // A refusal with its own status or a localized sentence is not one more rule of a 400 list: it stands, so it never loses either (S3-3).
    if (e.status !== 400 || e.localization) throw e;
    const nested = e.details.violations;
    if (Array.isArray(nested)) {
      for (const v of nested as Violation[]) {
        const {field: f, message, kind, alternatives, code: vc, ...extra} = v as Violation & JsonObject;
        // An entry of a nested list has its own code, or the nested set's default, which is the refusal's code.
        const vcode = vc ?? e.code;
        found.push({
          field: f,
          message,
          ...(vcode !== code ? {code: vcode} : {}),
          ...(kind ? {kind} : {}),
          ...(alternatives ? {alternatives} : {}),
          ...(Object.keys(extra).length ? {extra: extra as JsonObject} : {}),
        });
      }
      return false;
    }
    // Every other key of the refusal (a next_call, the IDs it named, the allowed values) stays on its entry.
    const {
      field: own,
      kind,
      alternatives,
      violations: _l,
      violations_count: _c,
      impossible_count: _i,
      violations_omitted: _o,
      ...rest
    } = e.details;
    let deep = ruleFieldOf.get(e);
    // A rule named relative to its outer rule (GTM's `changeStatus` under `changes[0]`, Criteo's `name` under `data.attributes`) keeps the outer
    // path in front; the root labels that name a whole request part ("body", "query"...) are no path.
    // The deep name is already under the outer one only at a path boundary: `pageSize` is a sibling of `page`, not inside it (r25-creative-leftovers).
    if (
      deep !== undefined &&
      field &&
      !rootLabels.has(field) &&
      !(deep === field || deep.startsWith(field + '.') || deep.startsWith(field + '['))
    )
      deep = field + '.' + deep;
    found.push({
      // `field` names the rule when the family's own refusal carries none (r25-violations-sweep: a refusal never loses its field); a nested
      // set's lone refusal brings the deepest rule name it knew.
      field: String(deep ?? own ?? field ?? 'request'),
      ...(own === undefined || deep !== undefined ? {synthetic: true as const} : {}),
      message: e.message,
      ...(code !== e.code ? {code: e.code} : {}),
      ...(kind === 'impossible' || kind === 'fixable' ? {kind} : {}),
      ...(Array.isArray(alternatives) ? {alternatives: alternatives as Alternative[]} : {}),
      ...(Object.keys(rest).length ? {extra: rest as JsonObject} : {}),
    });
    return false;
  }
}

/** One request's rules: `rule(field, check)` judges one and goes on (true when it held), `done()` refuses once with every broken rule. */
export function violationSet(code: string, also: readonly string[] = [], loneAsOld = false) {
  const found: Violation[] = [];
  return {
    found,
    rule: (field: string, check: () => void) => collectViolations(code, found, check, field, also),
    done: () => refuseViolations(code, found, loneAsOld),
  };
}

/**
 * Refuses once with everything a request broke: the impossible rules first, in the order they were found, then the others. One violation is
 * raised with its own sentence and field. Several are raised as the first one, whose sentence is the message (preceded by one sentence when
 * any rule is impossible), with every violation in `details.violations`. A violation carries `kind` (and, if impossible, `alternatives`) only
 * when some rule of the list set one, so a family that never sets them answers exactly as before.
 */
export function refuseViolations(code: string, found: Violation[], loneAsOld = false): void {
  const impossible = found.filter(v => v.kind === 'impossible'),
    [first, ...rest] = [...impossible, ...found.filter(v => v.kind !== 'impossible')];
  if (!first) return;
  const carried = (v: Violation) => ({
    ...(v.extra ?? {}),
    ...(v.kind ? {kind: v.kind} : {}),
    ...(v.kind === 'impossible' && v.alternatives ? {alternatives: v.alternatives} : {}),
  });
  // `loneAsOld`: a lone refusal whose rule carried no field of its own answers exactly as the old throw did, with none.
  if (!rest.length) {
    const lone = new MirrorError(first.code ?? code, first.message, {
      ...(loneAsOld && first.synthetic ? {} : {field: first.field}),
      ...carried(first),
    });
    if (first.synthetic) ruleFieldOf.set(lone, first.field);
    throw lone;
  }
  // The top level is the first violation: with no impossible rule that is the first in original rule order (what the old throw-first code
  // threw); with one, the impossible-first sort puts it first, as before. Its code, field, sentence and details (a lone refusal's
  // `missing_fields`, ids, allowed values) stay at the top level; `violations` is added beside them.
  const mixed = found.some(v => v.code !== undefined),
    aware = found.some(v => v.kind !== undefined),
    all = [first, ...rest];
  throw new MirrorError(first.code ?? code, (impossible.length ? impossibleFirst : '') + first.message, {
    ...carried(first),
    field: first.field,
    ...(impossible.length ? {impossible_count: impossible.length} : {}),
    violations: all.slice(0, maxViolations).map(v => ({
      field: v.field,
      message: v.message,
      // Once any entry has its own code every entry names one, so a reader never has to know the set's default.
      ...(mixed ? {code: v.code ?? code} : {}),
      ...(aware ? {kind: v.kind ?? 'fixable'} : {}),
      ...carried(v),
    })),
    violations_count: all.length,
    ...(all.length > maxViolations ? {violations_omitted: all.length - maxViolations} : {}),
  });
}
