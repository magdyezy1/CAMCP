import type {ProviderRemedy} from './provider-remedies.js';

/**
 * The remedies LinkedIn declares for its own refusals (ARC-04 stage C). errorRemedy (src/errors.ts) consults every
 * provider’s table (src/provider-remedies.ts) before its shared rules. A leaf: nothing is imported at load.
 */
export const linkedinRemedies: readonly ProviderRemedy[] = [
  // The one-candidate rule for a lead form (r25-auto-finish, owner 2026-12-02): a form decides what the ad is, so a lead generation brief that leaves
  // it out is refused with the ad account's forms even when there is only one, and AMCP never chooses. Nothing was sent.
  {
    codes: ['LINKEDIN_LEAD_FORM_CHOICE_REQUIRED'],
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was sent. A lead form decides what the ad is, so AMCP never chooses one for the user, not even when the ad account has only one. Ask the user which form to use, from details.candidates only (each carries the call that sends it), then repeat the call with that form. Never choose for them.',
      mutation_retry_safe: false,
    },
  },
  // An empty analytics answer (R25 M0, owner 2026-11-15, error 8 of the live checks): no activity and missing reporting
  // access look alike, so no zero is saved, and retrying the same window gives the same answer. The remedy says what to do
  // instead. It names no tool, action or argument, because the website shows it as written, on the Overview's source card and
  // on the evidence page (WEB-03: web/app.js agentDirected; tests/website-provider-remedies.test.mjs). LinkedIn keeps daily
  // rows for the current month and the previous five calendar months (src/linkedin-reporting.ts linkedInDailyRange), which
  // is a limit of the daily capture only; the account's analytics read (linkedin_rest_ad_analytics_get) is the native read
  // that proves which of the two it is.
  {
    codes: ['REPORT_EMPTY_AMBIGUOUS'],
    remedy: {
      category: 'report',
      owner: 'operator',
      action:
        'No rows cannot tell no activity from missing reporting access, so nothing was saved as zero. Widen the window within LinkedIn’s limit (for daily rows, the current month and the previous five calendar months), check that this login can read the account’s reporting, or read the account’s analytics natively (LinkedIn’s adAnalytics read) to tell no activity from no access. Retrying the same window gives the same answer.',
      mutation_retry_safe: false,
    },
  },
  // r25-remedy-class (2026-12-07): LinkedIn's own answer to the upload's first call carried an address AMCP cannot parse. The request is not at
  // fault, so the shared "correct the argument" advice would be wrong. The file was not stored.
  {
    codes: ['INVALID_UPLOAD_URL'],
    remedy: {
      category: 'provider',
      owner: 'provider',
      action:
        'LinkedIn’s answer carried an upload address AMCP cannot use, so the file was not stored; no argument of this call is at fault. Prepare the same upload again later, and report the request ID if it recurs.',
      mutation_retry_safe: false,
    },
  },
  // Audience templates: the selected account, the complete template collection and the segments it names.
  {
    codes: ['LINKEDIN_TEMPLATE_*', 'INVALID_AUDIENCE_TEMPLATE'],
    remedy: {
      category: 'state',
      owner: 'operator',
      action:
        'Check the selected account, complete template collection and referenced segment ownership/readiness. Use the documented native criteria and partial-update shape. Keep the original review/key after an uncertain submission; inspect state before preparing a correction.',
      mutation_retry_safe: false,
    },
  },
];
