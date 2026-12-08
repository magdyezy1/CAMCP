import type {ProviderRemedy} from './provider-remedies.js';

/**
 * The rules of TikTok's page-count check (src/tiktok-report-pagination.ts) that refuse a report on what one TikTok answer
 * says: the page counts are missing, do not match the page asked for, or contradict the rows. The check reads only the
 * answer, so the same request gets the same answer and a retry cannot help (r25-hotfix, V2-RPT-01). The rules that may
 * follow TikTok's own data still moving (`total_changed`, `fewer_rows_than_declared`, `totals_mismatch`) are left out:
 * they keep the shared retry advice.
 */
const pageCountRules: readonly string[] = [
  'page_info_missing',
  'page_not_echoed',
  'total_not_integer',
  'page_longer_than_size',
  'more_rows_than_declared',
];
const pageCountRefusal = (details: Record<string, unknown>): boolean => {
  const facts = details.page_facts;
  return (
    !!facts &&
    typeof facts === 'object' &&
    !Array.isArray(facts) &&
    pageCountRules.includes((facts as Record<string, unknown>).rule as string)
  );
};

/**
 * The remedies TikTok declares for its own refusals (ARC-04 stage C). errorRemedy (src/errors.ts) consults every
 * provider’s table (src/provider-remedies.ts) before its shared rules. A leaf: nothing is imported at load.
 */
export const tiktokRemedies: readonly ProviderRemedy[] = [
  // The one-candidate rule (r25-auto-tiktok, owner 2026-12-01): a value the request leaves out is the one identity, pixel or store the advertiser
  // lists; with several, the person chooses among those. An Instant Form, and the pixel or app of a catalog's event source, are never filled, so
  // their refusal lists even a single one.
  {
    codes: [
      'TIKTOK_IDENTITY_CHOICE_REQUIRED',
      'TIKTOK_PIXEL_CHOICE_REQUIRED',
      'TIKTOK_STORE_CHOICE_REQUIRED',
      'TIKTOK_INSTANT_FORM_CHOICE_REQUIRED',
      'TIKTOK_APP_CHOICE_REQUIRED',
      'TIKTOK_APP_ATTRIBUTION_CHOICE_REQUIRED',
      // r25-smartplus-catalog: the catalog of a catalog campaign's ad group, and the product set of an ad that asks for PRODUCT_SET.
      'TIKTOK_CATALOG_CHOICE_REQUIRED',
      'TIKTOK_PRODUCT_SET_CHOICE_REQUIRED',
    ],
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was sent. This is a choice AMCP does not make for the user: the advertiser lists more than one, or it is a choice AMCP never makes (an Instant Form, or the pixel or app of a catalog). Ask the user which one, from details.candidates only (each carries the call that sends it), then repeat the call with that value. Never choose for them.',
      mutation_retry_safe: false,
    },
  },
  // A pixel a classic ad group or ad names that the advertiser's pixel list does not hold (r25-pixel-ownership, 2026-12-08; src/tiktok-pixel-ownership.ts).
  {
    codes: ['TIKTOK_PIXEL_NOT_OWNED'],
    remedy: {
      category: 'grant',
      owner: 'provider_or_account_admin',
      action:
        'Nothing was sent. Ask the user which pixel in details.owned_pixels to use, or whether to leave the pixel out, then prepare a new review with that pixel_id (a saved plan step: amcp_campaign recover_step with the pixel_id patch the refusal names). Or have the pixel’s owner make it available to this advertiser in TikTok, then prepare again.',
      mutation_retry_safe: false,
    },
  },
  // r25-bind-panel (item 5), found live 2026-12-02: TikTok answers a catalog create with code 40002 ("currency matches the selected country") when the login has
  // no catalog access in that Business Center, and the owner confirmed it in TikTok's own Catalogs page. The create's family adds the Business Center the
  // request named to the details (src/tiktok-catalogs.ts, withCatalogAccessHint); this is the rule of the generic one below with one sentence more, first
  // because the first rule that answers wins. TikTok's message stays in the details, marked untrusted. In AMCP's words alone, with no field, argument or
  // path in it, so the website shows it to a person as written (WEB-03).
  {
    codes: ['PLATFORM_ERROR'],
    when: details =>
      details.submission === 'rejected' &&
      details.http_status === 200 &&
      details.provider_code === 40002 &&
      typeof details.catalog_create_bc_id === 'string',
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'TikTok refused a parameter of this request and applied nothing, so nothing was created or changed. The code and TikTok’s own message, which AMCP marks as untrusted, name which parameter. TikTok also gives this code when the login has no catalog access in the Business Center this request named; an administrator of that Business Center grants it in TikTok Business Center, under Assets, then Catalogs. Otherwise correct the request and prepare it again as a new review; this review is never sent again.',
      mutation_retry_safe: false,
    },
  },
  // A parameter refusal TikTok declared in an HTTP 200 answer, which AMCP rejects (R2.5 M2, Q16; src/tiktok-write-rejection.ts:
  // `submission: rejected`, and TikTok's own code in the answer). Before it, the live check of 2026-11-16 (LV-8) was told to look at
  // access, scopes and the app tier. This says what happened in AMCP's words alone; TikTok's code and sentence, which name the
  // parameter, are in the details, the sentence marked untrusted. It names no argument, field or path, so the website shows it to a
  // person as written (WEB-03; tests/website-provider-remedies.test.mjs). A refusal of the login's role,
  // consent or eligibility is rejected too, and keeps the remedy of its own code.
  {
    codes: ['PLATFORM_ERROR'],
    when: details => details.submission === 'rejected' && details.http_status === 200,
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'TikTok refused a parameter of this request and applied nothing, so nothing was created or changed. The code and TikTok’s own message, which AMCP marks as untrusted, name which parameter. Correct the request and prepare it again as a new review; this review is never sent again.',
      mutation_retry_safe: false,
    },
  },
  // A Smart+ ad edit whose ad_configuration_patch AMCP merged into the ad's current configuration (r25-m4-smartedits; QUESTIONS L4 (a)):
  // nothing is wrong with the request, and nothing was sent. The refusal carries the merged configuration (`details.fix`) and the call
  // that prepares it (`details.next_call`), so the default advice of its code (correct the argument the message names) would send the
  // caller the wrong way. In AMCP's words alone, with no field, argument or path in it, so the website shows it to a person as written
  // (WEB-03).
  {
    codes: ['INVALID_TIKTOK_SMART_PLUS_AD'],
    when: details => Array.isArray(details.fix) && details.field === 'ad_configuration_patch',
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was sent. AMCP merged the change into the ad’s current settings, and it never sends part of a configuration. Prepare the edit again with the merged settings this answer carries; the next call is ready in the answer.',
      mutation_retry_safe: false,
    },
  },
  // A Smart+ ad or ad group edit that asks for something no argument can change (r25-restate-first; src/violation-set.ts): the answer lists
  // each rule, those that cannot be met first, and for each of them where it can be done instead. It comes before the remedy of several rules,
  // whose advice (correct every rule) would be wrong for them. In AMCP's words alone, with no field, argument or path in it (WEB-03).
  {
    codes: [
      'INVALID_TIKTOK_SMART_PLUS_AD',
      'INVALID_TIKTOK_SMART_PLUS_ADGROUP_UPDATE',
      'INVALID_TIKTOK_SMART_PLUS_CAMPAIGN_UPDATE',
    ],
    when: details =>
      details.kind === 'impossible' || (typeof details.impossible_count === 'number' && details.impossible_count > 0),
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was sent. Part of what this request asks for cannot be done through this call, whatever its arguments are. The details list every rule it breaks, those that cannot be met first, and for each of them where it can be done instead: another call of AMCP that is ready in the answer, a page of the provider where its documentation names one, or the plain fact that the provider’s API has no route. Meet the other rules, use an alternative, and prepare a new review; this one is never sent.',
      mutation_retry_safe: false,
    },
  },
  // A Smart+ ad create or edit that breaks several rules of its contract (r25-field-tiktok #6, round 2; the lead's review, S3-1). The
  // message of such a refusal is the first rule's own sentence, so that a page shows it as it does a refusal of that one rule,
  // and this remedy says there are more: it is the next action, in AMCP's words alone, with no field, argument or path in it, so the
  // website shows it to a person as written (WEB-03). A refusal of one rule has no `violations`, and keeps
  // the shared remedy of its code. The count is in `details.violations_count`, the rules in `details.violations`.
  {
    codes: ['INVALID_TIKTOK_SMART_PLUS_AD'],
    when: details => Array.isArray(details.violations) && details.violations.length > 1,
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'This request breaks more than one rule, and the message states the first. Correct every rule it breaks and prepare the request again; the details of the answer list each rule with its field and its sentence. Nothing was sent.',
      mutation_retry_safe: false,
    },
  },
  // A report whose page counts AMCP's check refused (live checks of 2026-11-15, error 7). It names what AMCP saw, that
  // the same request returns the same answer, and what to do, instead of the shared advice to retry the report. It names no
  // argument or path (details.page_facts.rule) in the text: the website shows it as written, on the Overview's source card
  // and on the evidence page (WEB-03; r25-m0-live S2-1, tests/website-provider-remedies.test.mjs).
  {
    codes: ['REPORT_INCOMPLETE'],
    when: pageCountRefusal,
    remedy: {
      category: 'report',
      owner: 'operator',
      action:
        'TikTok’s page counts for this report were missing or did not match the page AMCP asked for or the rows TikTok returned, so AMCP did not accept it as complete (the details name the check that failed). Retrying the same request returns the same answer. Report these details to support, or narrow the request (a shorter date range, or fewer levels) and send that instead.',
      mutation_retry_safe: false,
    },
  },
  // Report tasks: the original task, its access token and its receipt are kept.
  {
    codes: ['TIKTOK_REPORT_TOKEN_CHANGED'],
    remedy: {
      category: 'report',
      owner: 'operator',
      action:
        'Preserve the original task and receipt. TikTok requires its original access token; do not silently switch logins or regenerate the report. If that authorization is unavailable, explicitly review a new task.',
      mutation_retry_safe: false,
    },
  },
  {
    codes: ['TIKTOK_REPORT_PENDING'],
    remedy: {
      category: 'report',
      owner: 'operator',
      action: 'Poll the same task later; do not submit another task.',
      mutation_retry_safe: false,
    },
  },
  {
    codes: ['TIKTOK_REPORT_FAILED', 'TIKTOK_REPORT_CANCELED', 'TIKTOK_REPORT_EXPIRED', 'TIKTOK_REPORT_NOT_CANCELLABLE'],
    remedy: {
      category: 'report',
      owner: 'operator',
      action:
        'Inspect the original task status and reviewed definition. Preserve completed output; only an explicit new review may create a replacement.',
      mutation_retry_safe: false,
    },
  },
  {
    codes: ['TIKTOK_REPORT_*'],
    remedy: {
      category: 'report',
      owner: 'operator',
      action:
        'Inspect the report contract and original status. Retry only a failed read; fix the definition or split large output through an explicit new review.',
      mutation_retry_safe: false,
    },
  },
];
