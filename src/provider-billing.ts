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
    return /"identityVerificationError"\s*:\s*"NO_EFFECTIVE_BILLING"/.test(JSON.stringify(body ?? null));
  // Microsoft Advertising operation error codes 1143 (the payment option should be set for this account) and 2204 (billing of the balance amount failed),
  // https://learn.microsoft.com/en-us/advertising/guides/operation-error-codes?view=bingads-13 (read 2026-12-05); the code sits in an Errors/OperationErrors row.
  if (gateway === 'microsoft_ads_native_action')
    return /"(?:Code|code)"\s*:\s*"?(?:1143|2204)"?\s*[,}]/.test(JSON.stringify(body ?? null));
  return false;
}
