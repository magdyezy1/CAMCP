import type {JsonObject} from './types.js';
import {noSecrets, obj} from './workspace-core.js';

/** A plan holds at most this many steps, after `foreach` has made its one step per entry (owner Q2, 2026-11-20; r25-m5-engine). */
export const maxPlanSteps = 200;
const entryKeys = ['account_id', 'connection_id', 'gateway', 'vars'];
const eachName = /\{\{each\.([A-Za-z0-9_-]+)\}\}/g;
type Refuse = (message: string, details?: JsonObject) => never;

/**
 * `foreach` (r25-m5-engine): a step with `foreach: [{account_id, connection_id, gateway?, vars?}]` becomes one literal step per entry, ids
 * `<id>-<n>`, before anything else is checked, so the stored plan, its hashes and its summary hold the explicit steps and never `foreach`.
 * `{{each.<name>}}` takes the entry's `vars`; `depends_on` and `$ref` of another foreach step of the same length follow the entry; a plain
 * predecessor stays as named; a plain step that depends on a foreach step waits for all its steps. A plan without foreach is returned as it is.
 */
export function expandForeach(raw: JsonObject[], refuse: Refuse): JsonObject[] {
  const lengths = new Map<string, number>();
  let total = 0;
  for (const s of raw) {
    if (obj(s) && s.foreach !== undefined) {
      if (!Array.isArray(s.foreach) || !s.foreach.length || s.foreach.length > maxPlanSteps)
        refuse('foreach is a list of 1–' + maxPlanSteps + ' entries {account_id, connection_id, gateway?, vars?}.', {
          field: 'foreach',
          step: s.id,
        });
      if (typeof s.id === 'string') lengths.set(s.id, s.foreach.length);
      total += s.foreach.length;
    } else total++;
  }
  if (total > maxPlanSteps)
    refuse('A plan holds at most ' + maxPlanSteps + ' steps; this one has ' + total + ' once foreach is expanded.', {
      field: 'steps',
      steps: total,
      limit: maxPlanSteps,
    });
  if (!lengths.size && raw.length === total) return raw;
  return raw.flatMap(s => {
    if (!obj(s)) return [s];
    const {foreach, ...step} = s,
      deps: unknown[] = Array.isArray(step.depends_on) ? step.depends_on : [];
    if (foreach === undefined)
      return [
        {
          ...step,
          ...(deps.length
            ? {
                depends_on: deps.flatMap(d =>
                  typeof d === 'string' && lengths.has(d)
                    ? Array.from({length: lengths.get(d)!}, (_, i) => d + '-' + (i + 1))
                    : [d],
                ),
              }
            : {}),
        },
      ];
    return (foreach as unknown[]).map((entry, i) => {
      const n = i + 1;
      if (!obj(entry) || Object.keys(entry).some(k => !entryKeys.includes(k)))
        refuse('Each foreach entry is {account_id, connection_id, gateway?, vars?}.', {
          field: 'foreach',
          step: s.id,
          entry: n,
        });
      if (typeof entry.account_id !== 'string' || typeof entry.connection_id !== 'string')
        refuse('Each foreach entry needs an account_id and a connection_id (entry ' + n + ' of step ' + s.id + ').', {
          field: 'foreach',
          step: s.id,
          entry: n,
        });
      const vars: JsonObject = entry.vars ?? {};
      if (!obj(vars) || Object.values(vars).some(v => typeof v !== 'string' && typeof v !== 'number'))
        refuse('foreach vars are text or numbers (entry ' + n + ' of step ' + s.id + ').', {
          field: 'foreach',
          step: s.id,
          entry: n,
        });
      noSecrets(vars);
      const walk = (v: unknown): unknown => {
        if (typeof v === 'string') {
          // A $ref to a foreach step of the same length follows the entry: `a#/data/...` in entry 2 reads `a-2#/data/...`.
          const ref = /^([A-Za-z][A-Za-z0-9_-]*)#/.exec(v);
          const followed =
            ref && lengths.get(ref[1]!) === (foreach as unknown[]).length
              ? ref[1] + '-' + n + v.slice(ref[1]!.length)
              : v;
          return followed.replace(eachName, (_, name: string) => {
            if (!Object.hasOwn(vars, name))
              refuse('{{each.' + name + '}} is not in the vars of entry ' + n + ' of step ' + s.id + '.', {
                field: 'foreach',
                step: s.id,
                entry: n,
                allowed: Object.keys(vars),
              });
            return String(vars[name]);
          });
        }
        if (Array.isArray(v)) return v.map(walk);
        return obj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
      };
      const out = walk(step) as JsonObject;
      out.id = s.id + '-' + n;
      out.account_id = entry.account_id;
      out.connection_id = entry.connection_id;
      if (entry.gateway !== undefined) out.gateway = entry.gateway;
      if (deps.length)
        out.depends_on = deps.map(d => {
          if (typeof d !== 'string' || !lengths.has(d)) return d;
          if (lengths.get(d) !== (foreach as unknown[]).length)
            refuse(
              'Step ' + s.id + ' and the foreach step ' + d + ' it depends on have a different number of entries.',
              {
                field: 'depends_on',
                step: s.id,
              },
            );
          return d + '-' + n;
        });
      return out;
    });
  });
}
