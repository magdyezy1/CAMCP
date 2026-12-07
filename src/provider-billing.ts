import {errorInteger, errorObject} from './provider-error-core.js';

/**
 * Whether a provider refused a request because the account has no valid payment method, an outstanding balance or no funding
 * (r25-billing-remedy, live finding 2026-12-05: TikTok's code 40002 for a campaign create on an account with no payment method). A leaf: each
 * provider's adapter registers its own reader as wire.errors.billing, and src/provider-error-taxonomy.ts marks the layer billing. Only
 * refusals a provider documents or was seen to send are read. The provider's sentence only selects the category, is never copied, and stays
 * untrusted in the details. Microsoft has none: its payment codes (1143, 2204) belong to account setup and deletion, which AMCP never sends.
 */

/** The error rows of a GoogleAdsFailure (error.details[].errors[]), bounded as the adapter's own reader is. */
const googleErrorRows = (body: unknown): Record<string, any>[] => {
  const details = errorObject(errorObject(body).error).details;
  return (Array.isArray(details) ? details.slice(0, 10) : []).flatMap((detail: unknown) => {
    const rows = errorObject(detail).errors;
    return (Array.isArray(rows) ? rows.slice(0, 10) : []).map(errorObject);
  });
};
/** TikTok: code 40002 is generic, so only the narrow sentence observed live (outstanding payment, no valid payment method) counts. */
export function tiktokBilling(body: unknown): boolean {
  const message = errorObject(body).message;
  return (
    errorInteger(errorObject(body).code) === 40002 &&
    typeof message === 'string' &&
    // Anchored (r25-error-leftovers S3-E, applied globally): the phrase is in a sentence of its own with no quote or colon before it, so caller text quoted in a refused parameter is no billing refusal.
    /(?:^|[.!?]\s+)[^.:"'“”‘’]{0,100}\b(?:outstanding payment|valid payment method)\b/i.test(message)
  );
}
/**
 * X Ads: FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT (HTTP 403, X Ads API error codes and responses). The page gives the name only, so
 * its meaning is inferred: the request may need more credit than the instrument has left, and the remedy says so (src/errors.ts).
 */
export const xBilling = (_body: unknown, providerCode: string | number | undefined): boolean =>
  providerCode === 'FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT';
/** Google Ads: identityVerificationError NO_EFFECTIVE_BILLING (vendored spec .mirror/VENDOR/google-ads-v25.json: no effective billing linked). */
export const googleBilling = (body: unknown): boolean =>
  googleErrorRows(body).some(row => errorObject(row.errorCode).identityVerificationError === 'NO_EFFECTIVE_BILLING');
