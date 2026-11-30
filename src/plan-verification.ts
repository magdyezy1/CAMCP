import type {JsonObject} from './types.js';
import {changeRank} from './plan-approval.js';
import {differing} from './verification-reads.js';
import {valueAt, type InspectedItem} from './write-verification.js';
import {obj} from './workspace-core.js';

/**
 * The rows of `verify_plan` (R2.5 M5, r25-m5-verify, L6-34): for every field a plan's writes set, what was planned, what the provider holds now, and
 * whether they agree. The planned value of a field is the one the last settled step of the plan set on that resource, so a step that set it before is
 * not a row of its own (its value was replaced by the plan itself). Nothing here reads or saves: it compares what `WriteVerifier.inspect` returned.
 */
/** A call stops starting reads this long after it began, so that it answers (and names its next page) before a client's 25 seconds (src/service.ts). */
export const verifyPlanBudgetMs = 15000;
/** The most a value of a row shows; a longer one is named by its size, as a mismatch's diff names it. */
const valueBytes = 300;
const clip = (v: unknown) => {
  const text = JSON.stringify(v ?? null);
  return text.length > valueBytes ? {omitted_bytes: Buffer.byteLength(text)} : (v ?? null);
};
/** Every leaf of an expected object as a path (`/a/b`), the paths `differing` names. */
export function leaves(value: unknown, path = '', out: [string, unknown][] = []): [string, unknown][] {
  if (obj(value)) for (const [k, v] of Object.entries(value)) leaves(v, path + '/' + k, out);
  else out.push([path, value]);
  return out;
}
/** What names a resource of a step: its provider, its account and its own ID. */
export interface PlanStep {
  step_id: string;
  scope: string;
  /** The step found its target already as planned and sent nothing: it has no write to read back. */
  skipped?: boolean;
  items: InspectedItem[];
}
const slot = (scope: string, item: InspectedItem, path: string) => [scope, item.resource_id, path].join('\0');
/** The step that planned each field of each resource last, over the steps in plan order. */
export function lastPlanner(steps: PlanStep[]): Map<string, string> {
  const owner = new Map<string, string>();
  for (const s of steps)
    for (const item of s.items)
      if (item.planned) for (const [path] of leaves(item.planned)) owner.set(slot(s.scope, item, path), s.step_id);
  return owner;
}
export type VerifyRow = JsonObject & {state: 'as_planned' | 'differs' | 'unreadable'};
/** The rows of one step: one for each field it is the last to plan, and one for each item it could not read. Money, status and dates come first. */
/** The items of a step whose rows are its own: the reads it must make (a field a later step replaced is read for that later step). */
export const ownedItems = (step: PlanStep, owner: Map<string, string>) =>
  step.items.filter(
    i => !i.planned || leaves(i.planned).some(([path]) => owner.get(slot(step.scope, i, path)) === step.step_id),
  );
export const rankRows = <T extends JsonObject>(rows: T[]): T[] => [...rows].sort((a, b) => rank(a) - rank(b));
export function stepRows(step: PlanStep, owner: Map<string, string>): VerifyRow[] {
  const rows: VerifyRow[] = [];
  if (step.skipped)
    return [
      {
        step_id: step.step_id,
        resource_id: null,
        field: null,
        state: 'unreadable',
        code: 'NOTHING_SENT',
        reason:
          'Nothing was sent for this step (the target already held every value), so there is no write to read back.',
      },
    ];
  for (const item of step.items) {
    if (!item.planned || item.resource_id === undefined) {
      // A write that no read can check as a whole (its own read-back saves a receipt, or it was refused for this reader).
      rows.push({
        step_id: step.step_id,
        resource_id: item.resource_id ?? null,
        field: null,
        state: 'unreadable',
        ...why(item),
      });
      continue;
    }
    const changed = new Set(item.live ? differing(item.planned, item.live) : []);
    for (const [path, planned] of leaves(item.planned)) {
      if (owner.get(slot(step.scope, item, path)) !== step.step_id) continue;
      const base = {step_id: step.step_id, resource_id: item.resource_id, field: path, planned: clip(planned)};
      if (!item.live) {
        rows.push({
          ...base,
          state: 'unreadable',
          ...why(item),
        });
        continue;
      }
      const live = valueAt(item.live, path);
      if (live === undefined && item.optional?.includes(path.split('/')[1]!))
        rows.push({
          ...base,
          state: 'unreadable',
          code: 'FIELD_NOT_RETURNED',
          reason: 'The provider’s read does not return this field.',
        });
      else rows.push({...base, live: clip(live), state: changed.has(path) ? 'differs' : 'as_planned'});
    }
  }
  return rankRows(rows);
}
/** Why an item has no live value: the refusal it met, or that the time of the call ran out before its turn. */
const why = (item: InspectedItem) =>
  item.unread
    ? {code: 'TIME_BUDGET', reason: 'Not read: the time of one call ran out. Continue with next_cursor.'}
    : {code: item.unreadable?.code ?? 'VERIFICATION_UNSUPPORTED', reason: item.unreadable?.message ?? 'Not read.'};
const rank = (row: JsonObject) => (typeof row.field === 'string' ? changeRank(row.field.split('/').at(-1) ?? '') : 5);
