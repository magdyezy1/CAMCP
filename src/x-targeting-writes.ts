import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {violationSet} from './violation-set.js';

const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const nativeId = /^[a-z0-9]+$/;
const fields = ['line_item_id', 'targeting_type', 'targeting_value', 'operator_type'];
function invalid(message: string, details: JsonObject = {}): never {
  throw new MirrorError('INVALID_TARGETING_MUTATION', message, details);
}

export function xTargetingKind(plan: CompiledRequest) {
  if (plan.gateway !== 'x_ads_native_action') return undefined;
  if (plan.method === 'POST' && /^\/12\/accounts\/[^/]+\/targeting_criteria$/.test(plan.path)) return 'create' as const;
  if (plan.method === 'DELETE' && /^\/12\/accounts\/[^/]+\/targeting_criteria\/[^/]+$/.test(plan.path))
    return 'delete' as const;
  return undefined;
}
function parent(plan: CompiledRequest): string {
  const body = object(plan.body) ? plan.body : invalid('Provide one native targeting criterion.');
  const lineItem = body.line_item_id;
  if (typeof lineItem !== 'string' || !nativeId.test(lineItem)) invalid('Provide the exact parent line_item_id.');
  return lineItem;
}
export function assertXTargeting(plan: CompiledRequest) {
  if (xTargetingKind(plan) !== 'create') return;
  // Every independent rule is judged and the criterion is refused once with all that are broken (r25-violations-waves-1).
  const set = violationSet('INVALID_TARGETING_MUTATION');
  const body = object(plan.body) ? plan.body : invalid('Provide one native targeting criterion.');
  for (const key of Object.keys(body))
    set.rule(key, () => {
      if (!fields.includes(key)) invalid('Unqualified targeting field: ' + key, {field: key});
    });
  set.rule('line_item_id', () => void parent(plan));
  // X owns the targeting_type vocabulary and rejects unknown tokens itself; only shape is checked.
  set.rule('targeting_type', () => {
    if (typeof body.targeting_type !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(body.targeting_type))
      invalid('targeting_type must be a native X targeting type token.');
  });
  set.rule('targeting_value', () => {
    if (
      typeof body.targeting_value !== 'string' ||
      !body.targeting_value.trim() ||
      body.targeting_value.length > 1024 ||
      /[\r\n]/.test(body.targeting_value)
    )
      invalid('targeting_value must be a nonempty single-line native string.');
  });
  set.rule('operator_type', () => {
    if (body.operator_type !== undefined && !['EQ', 'NE'].includes(String(body.operator_type)))
      invalid('operator_type must be EQ or NE.');
  });
  set.done();
}

/** Reads resolve the parent line item on create and the criterion itself on delete, so the
 * existing single-entity x_ads state contract validates them unchanged. */
export function xTargetingSnapshots(plan: CompiledRequest): CompiledRequest[] {
  const account = plan.path.match(/^\/12\/accounts\/[^/]+/)![0];
  const read = (path: string): CompiledRequest => ({
    ...plan,
    action: 'AMCP_STATE_READ',
    method: 'GET',
    path,
    query: {},
    body: undefined,
    headers: {},
    readOnly: true,
    destructive: false,
    requiresConfirmation: false,
    responseControls: undefined,
    specialTransport: undefined,
  });
  // A criterion is created under its line item, which is read as a PARENT (R2.5 M1: whole but for what X computes by itself;
  // its status is what the paused-parent check below reads, its budget and flight what the criterion will serve under); a
  // deletion reads the criterion itself.
  return xTargetingKind(plan) === 'delete'
    ? [read(plan.path)]
    : [{...read(account + '/line_items/' + parent(plan)), stateRole: 'parent'}];
}

/** A criterion carries no status of its own, and X exposes no atomic non-batch path, so a
 * half-applied set is a valid, servable, narrower audience rather than a visible failure.
 * A paused parent makes partial application unable to spend. r25-active-campaigns (owner 2026-12-02: "ads cant launch paused only active"):
 * an ACTIVE line item is accepted too, and the edit then asks for spend_change_confirmed (`xServingTargetingEdit`, at prepare and at execute),
 * so an X launch needs no separate activation step. A line item in any other state, or one not read, is refused as before. */
export function validateXTargetingState(plan: CompiledRequest, states: unknown[]) {
  if (xTargetingKind(plan) !== 'create') return;
  const state = states[0],
    row = object(state) && object(state.data) ? state.data : undefined;
  if (row?.entity_status !== 'PAUSED' && row?.entity_status !== 'ACTIVE')
    throw new MirrorError(
      'TARGETING_PARENT_NOT_PAUSED',
      'X applies targeting criteria one at a time, so a partly applied set would serve as a narrower audience. Pause the line item, or keep it ACTIVE and provide spend_change_confirmed, apply every criterion, then resume it.',
      {line_item_id: row?.id ?? null, entity_status: row?.entity_status ?? null},
    );
}
/**
 * The acknowledgement a targeting criterion needs on a line item the review reads ACTIVE (r25-active-campaigns item 3, owner 2026-12-02): it is
 * served with a partly changed audience until the last criterion is applied. Asked by src/preflight.ts only with the review's state, as the
 * paused-parent rule is: the one criterion's parent line item (`data`), or an atomic batch's line items (`lines`). Undefined for a paused line
 * item, a request that is no targeting create, and a state it cannot read (the state check refuses that one before).
 */
export function xServingTargetingEdit(plan: CompiledRequest, state: readonly unknown[]): string | undefined {
  const first = state[0];
  const batch = plan.method === 'POST' && /^\/12\/batch\/accounts\/[^/]+\/targeting_criteria$/.test(plan.path);
  const kind = xTargetingKind(plan);
  // A deletion's state is the criterion and then its line item (xTargetingDeleteParentRead).
  const parentActive = (s: unknown) => object(s) && object(s.data) && s.data.entity_status === 'ACTIVE';
  const parent = kind === 'delete' ? state.slice(1).find(parentActive) : undefined;
  // r25-gate49-findings B3: an ACTIVE line item whose end_time has passed serves nothing; the flag stays (the owner can extend it), the reason says so.
  const end = object(parent) && object(parent.data) ? Date.parse(String(parent.data.end_time ?? '')) : NaN;
  if (parent && end < Date.now())
    return 'This removes a targeting criterion of a line item that is ACTIVE but has ended (its end_time has passed), so it serves nothing now. Removing the criterion widens who it can reach (X: a line item with no criteria targets all users worldwide) only if it is extended. Review before_state and provide spend_change_confirmed=true.';
  if (parent)
    return 'This removes a targeting criterion of a line item that is ACTIVE, which widens who it can reach (X: a line item with no criteria targets all users worldwide) and is served at once. Review before_state and provide spend_change_confirmed=true.';
  const serving = batch
    ? object(first) && Array.isArray(first.lines) && first.lines.some(l => object(l) && l.entity_status === 'ACTIVE')
    : kind === 'create' && parentActive(first);
  return serving
    ? 'This changes the targeting of a line item that is ACTIVE, so it serves a partly changed audience until the last criterion is applied. Review before_state and provide spend_change_confirmed=true.'
    : undefined;
}
/**
 * After the read of a criterion to delete, the read of the line item it names (R2.5 r25-targetclear-global; the owner's rule that a fix found on one
 * platform is applied to every provider whose API allows it): removing a criterion widens delivery, so on an ACTIVE line item it asks for
 * spend_change_confirmed as a create does. X's DELETE (docs.x.com/x-ads-api/campaign-management/reference, read 2026-12-06) names only the criterion.
 */
export function xTargetingDeleteParentRead(
  plan: CompiledRequest,
  read: CompiledRequest,
  data: unknown,
): CompiledRequest[] {
  if (xTargetingKind(plan) !== 'delete' || read.path !== plan.path) return [];
  const row = object(data) && object(data.data) ? data.data : undefined,
    lineItem = row?.line_item_id;
  if (typeof lineItem !== 'string' || !nativeId.test(lineItem)) return [];
  const account = plan.path.match(/^\/12\/accounts\/[^/]+/)![0];
  return [{...read, path: account + '/line_items/' + lineItem, query: {}, stateRole: 'parent'}];
}
