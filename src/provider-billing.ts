import {errorInteger, errorObject} from './provider-error-core.js';

/**
 * Whether a provider refused a request because the account has no valid payment method, an outstanding balance or no funding
 * (r25-billing-remedy, live finding 2026-12-05: TikTok's code 40002 for a campaign create on an account with no payment method). A leaf.
 * Only refusals a provider documents or was seen to send are read; a provider with none here has no documented billing refusal
 * AMCP could verify. The provider's sentence only selects the category, is never copied, and stays untrusted in the details.
 *
 * - TikTok: code 40002 is generic, so only the narrow sentence observed live (outstanding payment, no valid payment method) counts.
 * - X Ads: FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT (HTTP 403, X Ads API error codes and responses).
 * - Microsoft Advertising: operation error codes 1143 and 2204 (below).
 * - Google Ads: identityVerificationError NO_EFFECTIVE_BILLING (vendored spec .mirror/VENDOR/google-ads-v25.json: no effective billing linked).
 */
/** The error rows of a GoogleAdsFailure (error.details[].errors[]), bounded as the adapter's own reader is. */
const googleErrorRows = (body: unknown): Record<string, any>[] =>
  (Array.isArray(errorObject(errorObject(body).error).details) ? errorObject(errorObject(body).error).details.slice(0, 10) : []).flatMap(
    (detail: unknown) => (Array.isArray(errorObject(detail).errors) ? errorObject(detail).errors.slice(0, 10) : []).map(errorObject),
  );
/** The Code of each Microsoft error row, found only under the containers its error shapes use (bounded), never inside another field. */
function microsoftCodes(value: unknown, depth = 0): string[] {
  if (!value || typeof value !== 'object' || depth > 3) return [];
  if (Array.isArray(value)) return value.slice(0, 20).flatMap(v => microsoftCodes(v, depth + 1));
  const row = value as Record<string, unknown>,
    own = row.Code ?? row.code;
  return [
    ...(typeof own === 'number' || typeof own === 'string' ? [String(own)] : []),
    ...['Errors', 'OperationErrors', 'BatchErrors', 'PartialErrors', 'error', 'Detail', 'detail'].flatMap(key =>
      microsoftCodes(row[key], depth + 1),
    ),
  ];
}
export function billingRefusal(gateway: string, body: unknown, providerCode: string | number | undefined): boolean {
  if (gateway === 'tiktok_native_action') {
    const message = errorObject(body).message;
    return (
      errorInteger(errorObject(body).code) === 40002 &&
      typeof message === 'string' &&
      /outstanding payment|valid payment method/i.test(message)
    );
  }
  if (gateway === 'x_ads_native_action') return providerCode === 'FUNDING_INSTRUMENT_EXCEEDS_AVAILABLE_CREDIT_LIMIT';
  if (gateway === 'google_ads_native_action')
    return googleErrorRows(body).some(row => errorObject(row.errorCode).identityVerificationError === 'NO_EFFECTIVE_BILLING');
  // Microsoft Advertising operation error codes 1143 (the payment option should be set for this account) and 2204 (billing of the balance amount failed),
  // https://learn.microsoft.com/en-us/advertising/guides/operation-error-codes?view=bingads-13 (read 2026-12-05); the code sits in an Errors/OperationErrors row.
  if (gateway === 'microsoft_ads_native_action')
    return microsoftCodes(body).some(code => code === '1143' || code === '2204');
  return false;
}

