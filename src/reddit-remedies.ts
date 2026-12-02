import type {ProviderRemedy} from './provider-remedies.js';

/**
 * The remedies Reddit declares for its own refusals (ARC-04 stage C). errorRemedy (src/errors.ts) consults every
 * provider’s table (src/provider-remedies.ts) before its shared rules. A leaf: nothing is imported at load.
 */
export const redditRemedies: readonly ProviderRemedy[] = [
  // The one-candidate rule (r25-auto-xrg, owner 2026-12-02): a post author or a conversion pixel the request leaves out is the one the ad account
  // lists; with several, the person chooses among those. Nothing was sent. A campaign's funding instrument is never a choice (the lead, 2026-12-02:
  // Reddit does not require it, so a campaign is not refused for it).
  {
    codes: ['REDDIT_PROFILE_CHOICE_REQUIRED', 'REDDIT_PIXEL_CHOICE_REQUIRED'],
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was prepared and nothing was sent. The ad account lists more than one profile or pixel for what the request left out, and AMCP does not choose between them for the user. Ask the user which one, from details.candidates only (each carries the call that prepares the request with it), then make that call. Never choose for them.',
      mutation_retry_safe: false,
    },
  },
  // A conversion pixel that is not associated with the ad account.
  {
    codes: ['REDDIT_PIXEL_NOT_IN_ACCOUNT'],
    remedy: {
      category: 'grant',
      owner: 'provider_or_account_admin',
      action:
        'Nothing was submitted. Ask the user which pixel in details.account_pixel_ids to use and prepare a new review with that conversion_pixel_id; in a saved plan, amend the step with amcp_campaign recover_step. Or associate the pixel with this ad account in Reddit Events Manager, then prepare again.',
      mutation_retry_safe: false,
    },
  },
];
