import type {ProviderRemedy} from './provider-remedies.js';

/**
 * The remedies X declares for its own refusals (ARC-04 stage C). errorRemedy (src/errors.ts) consults every provider’s
 * table (src/provider-remedies.ts) before its shared rules. A leaf: nothing is imported at load.
 */
export const xRemedies: readonly ProviderRemedy[] = [
  // The one-candidate rule (r25-auto-xrg, owner 2026-12-02): a funding instrument, a promotable user or a website tag the request leaves out is the one
  // the ad account lists; with several, the person chooses among those. Nothing was sent. r25-auto-finish: the generic create_campaign workflow reads nothing
  // that would prove a funding instrument, so it lists the ad account's instruments even when there is one, and the sentence holds for one as for several.
  {
    codes: [
      'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED',
      'X_PROMOTABLE_USER_CHOICE_REQUIRED',
      'X_WEBSITE_TAG_CHOICE_REQUIRED',
    ],
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was prepared and nothing was sent. The ad account lists funding instruments, promotable users or website tags that could fill what the request left out, and AMCP does not choose among them for the user. Ask the user which one, from details.candidates only (each carries the call that repeats the request with it), then make that call. Never choose for them.',
      mutation_retry_safe: false,
    },
  },
  // An entity whose parent is in neither of the account's own lists (r12-fix item 3, V2-RPT-05; error 3 of the live checks of
  // 2026-11-16). The check proves ownership and reads only what the lists say, so a retry returns the same answer; the shared
  // advice asked for one. Narrowed by details.parent_kind, a closed set set by src/x-overview-detail.ts, so the other
  // REPORT_ACCOUNT_MISMATCH refusals keep the shared advice. No MCP action or argument is named: the website shows this as
  // written (WEB-03; tests/website-provider-remedies.test.mjs).
  {
    codes: ['REPORT_ACCOUNT_MISMATCH'],
    when: details => details.parent_kind === 'campaign' || details.parent_kind === 'line item',
    remedy: {
      category: 'report',
      owner: 'operator',
      action:
        'An entity’s parent (its line item or campaign) could not be found among the account’s own objects. This check protects ownership, so AMCP does not report an entity it cannot trace to the account. Retrying will not help. Check that the parent still exists in this account in X, or report these details to support.',
      mutation_retry_safe: false,
    },
  },
  // Audience targeting (atomic batches and line-item edits): a pause first, then the audience change.
  {
    codes: ['TARGETING_PARENT_NOT_PAUSED'],
    remedy: {
      category: 'state',
      owner: 'operator',
      action:
        'The line item is neither PAUSED nor ACTIVE. Read it, and review the audience change on a PAUSED or ACTIVE line item; an ACTIVE one needs spend_change_confirmed. Do not activate automatically.',
      mutation_retry_safe: false,
    },
  },
  {
    codes: ['X_TARGETING_LIMIT'],
    remedy: {
      category: 'state',
      owner: 'operator',
      action:
        'Narrow the explicitly reviewed operation or selected line items. An incomplete collection cannot authorize execution. Preserve the original key for any submitted request.',
      mutation_retry_safe: false,
    },
  },
  {
    codes: ['X_TARGETING_*', 'INVALID_X_TARGETING_BATCH'],
    remedy: {
      category: 'state',
      owner: 'operator',
      action:
        'Inspect the exact targeting input, selected account, current private-reference eligibility and complete membership. Preserve the original review/key after submission; correct an uncertain result only after scoped read-back.',
      mutation_retry_safe: false,
    },
  },
];
