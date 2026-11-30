import type {CompiledRequest, JsonObject} from './types.js';
import type {CampaignPreflight} from './provider-adapter.js';
import {validateMetaCreative} from './meta-creative-features.js';
import {metaPrerequisites} from './meta-prerequisites.js';

// Meta's part of a campaign plan's preflight, its adapter's `campaign.preflight` (ARC-01 phase B, wave 4c: moved from
// src/campaign-preflight.ts, which keeps every check a step passes and their order).

/** A creative's own contract, and the step's Page and media read live before any predecessor is created. */
export const metaPreflight: CampaignPreflight = Object.freeze<CampaignPreflight>({
  // A reference to an earlier step's image hash (the website recipe's creative takes the uploaded image's hash) takes a 32-character
  // placeholder while the plan is checked, as a Page-story or catalog creative's hash is shape-checked (phase-2 review, lead's decision
  // 2026-11-30). The placeholder varies only by ordinal; the real hash is shape-checked and read against the ad account when the step is
  // prepared, after substitution. Every other reference keeps the generic number.
  reference: ({path, ordinal}) =>
    /\/(image_hash|frame_image_hash|site_link_image_hash|hash)$/.test(path)
      ? String(ordinal).padStart(32, '0')
      : undefined,
  async contract(plan: CompiledRequest) {
    if (plan.path.endsWith('/adcreatives')) validateMetaCreative(plan.body as JsonObject, plan.path);
    return undefined;
  },
  prerequisites: async (plan: CompiledRequest, {service, actor, connectionId}, refs: string[], declared: string[]) =>
    (await metaPrerequisites(service, actor, plan, connectionId, refs, declared)) ?? [],
});
