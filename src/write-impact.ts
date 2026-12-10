import type {CompiledRequest, JsonObject} from './types.js';
import {familyOf} from './reviewed-families.js';
// A provider's impact (ARC-01 phase B, wave 4c): its adapter's `writes.impact` (Snapchat's creative edits and segment
// replacements, Meta's creative choices), asked after a family's own where this stage named the provider.
import {providerHooks} from './provider-hooks.js';
import {providerOf} from './provider-adapters.js';
import {namesActiveStatus} from './spend-effects.js';

/**
 * r25-active-campaigns (owner 2026-12-02, "every platform"): the review of a campaign created with an active status says that it can serve
 * at once and what that needs. The provider says which requests create campaigns (`createsCampaign`); the active status is the generic match's
 * (src/spend-effects.ts), so the disclosure names exactly the creates that ask for spend_change_confirmed on account of their status.
 * Undefined for every other request, for a campaign that starts paused and, since r25-m13-x-linkedin (L4-25), for one created under a parent the
 * review reads paused (a LinkedIn campaign under its campaign group: the provider's `writes.pausedChildCreation`), which serves nothing and asks no flag.
 */
function activeCampaignImpact(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  const provider = providerOf(plan.gateway);
  if (plan.readOnly || !provider?.createsCampaign?.(plan) || !namesActiveStatus(plan)) return undefined;
  if (providerHooks(plan.gateway)?.writes?.pausedChildCreation?.(plan, state)) return undefined;
  return {
    provider: provider.id,
    may_affect_serving: true,
    effect:
      'Creates a campaign with an active status: it can start serving as soon as it has live ad groups or ads, so execute needs ' +
      'spend_change_confirmed, and the owner’s allow_activation must permit it. A budget over the owner’s caps is still refused.',
  };
}

/** An impact with `notices` added to the ones it already carries (Snapchat's create notices), or made of them alone: {provider, notices}. */
export const withNotices = (provider: string, impact: JsonObject | undefined, notices: JsonObject[]): JsonObject => ({
  ...(impact ?? {provider}),
  notices: [...(Array.isArray(impact?.notices) ? impact.notices : []), ...notices],
});

/**
 * r25-live63-fixes item 3: the notices the provider draws from the account row the review already read (`writes.accountNotices`) join the impact
 * whatever made it, a family, the provider or an active campaign. They ride the impact's `notices`, which src/write-review.ts shows beside the
 * review's other reasons; they ask for no flag and add no request. So do the notices of what the provider's own state reads leave out
 * (`writes.snapshotNotices`, r25-google-rmf-fixes-3), asked only where those reads answered (`ownReads`): a family that reads the state itself (src/write-snapshots.ts)
 * leaves out what it leaves out, not what the provider's reads do.
 */
function withAccountNotices(
  plan: CompiledRequest,
  state: unknown[],
  impact: JsonObject | undefined,
  ownReads: boolean,
): JsonObject | undefined {
  const provider = providerOf(plan.gateway),
    writes = providerHooks(plan.gateway)?.writes,
    notices = [
      ...(writes?.accountNotices?.(plan, state) ?? []),
      ...(ownReads ? (writes?.snapshotNotices?.(plan) ?? []) : []),
    ];
  return provider && notices.length ? withNotices(provider.id, impact, notices) : impact;
}

/** What a reviewed write changes beyond its target: a family's impact first, then its provider's; undefined for none. */
export function writeImpact(
  plan: CompiledRequest,
  state: unknown[],
  override: boolean,
  connectionId: string,
): JsonObject | undefined {
  const family = familyOf(plan),
    existing =
      family?.impact?.(plan, state, {creativeEditConfirmed: override, connectionId}) ??
      providerHooks(plan.gateway)?.writes?.impact?.(plan, state),
    active = activeCampaignImpact(plan, state);
  // The serving disclosure of an ACTIVE campaign create is never dropped: it joins the impact a family or provider gives
  // (their own keys win, so a family's provider/effect stay; the disclosure is added under serving_disclosure).
  return withAccountNotices(
    plan,
    state,
    !active ? existing : existing ? {...existing, may_affect_serving: true, serving_disclosure: active.effect} : active,
    !family?.snapshots,
  );
}
