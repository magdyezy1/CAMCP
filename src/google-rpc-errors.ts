import {errorObject, type ProviderErrorCandidate} from './provider-error-core.js';
import type {ProviderErrorInput} from './provider-error-taxonomy.js';

/**
 * Google's invalid-argument answer (r25-provider-param-remedy; read 2026-12-07). The google.rpc.Code definitions
 * (https://raw.githubusercontent.com/googleapis/googleapis/master/google/rpc/code.proto) say INVALID_ARGUMENT is "The client specified
 * an invalid argument" and maps to HTTP 400, while FAILED_PRECONDITION (a state refusal) and OUT_OF_RANGE share the 400, so the status
 * alone says nothing: only the body's `error.status` of INVALID_ARGUMENT is read. Shared by every Google API's wire profile.
 */
export const googleInvalidArgument = (input: ProviderErrorInput): boolean =>
  !input.inBody && input.status === 400 && errorObject(errorObject(input.body).error).status === 'INVALID_ARGUMENT';

/**
 * The fields a google.rpc.BadRequest detail names (r25-g58-live-fixes, live finding 2026-12-07; https://github.com/googleapis/googleapis/blob/master/google/rpc/error_details.proto,
 * read 2026-12-07): `error.details[]` of `@type` type.googleapis.com/google.rpc.BadRequest holds `fieldViolations[]`, each with the `field` path and a
 * `description` (free text, never read here). Each field becomes a row's `field_path`; the transport keeps only paths that pass its pattern. Shared by the
 * Google APIs' wire profiles whose errors are google.rpc.Status (GA4, Search Console, Tag Manager, Business Profile, DV360).
 */
export function googleRpcTokens(body: unknown): ProviderErrorCandidate[] {
  const details = errorObject(errorObject(body).error).details;
  return (Array.isArray(details) ? details.slice(0, 10) : []).flatMap(detail => {
    const d = errorObject(detail),
      violations = d['@type'] === 'type.googleapis.com/google.rpc.BadRequest' ? d.fieldViolations : undefined;
    return (Array.isArray(violations) ? violations.slice(0, 20) : []).map(v => ({field_path: errorObject(v).field}));
  });
}

/**
 * Google Ads' GoogleAdsFailure families that its ErrorCode reference (https://developers.google.com/google-ads/api/reference/rpc/v21/ErrorCode,
 * read 2026-12-07) lists as errors of the request's own values: request, field, field mask, header, id, null, not-empty, range, date, date
 * range, time zone, string format, string length, enum, collection size, distinct, URL field, query, and the country, currency, language
 * and region codes. A failure that holds any other family (authorization, quota, mutate, resource limits, a domain's own enums) is not
 * read as a caller argument, because Google Ads answers every one of them with the same INVALID_ARGUMENT status.
 */
const googleAdsRequestFamilies: ReadonlySet<string> = new Set([
  'requestError',
  'fieldError',
  'fieldMaskError',
  'headerError',
  'idError',
  'nullError',
  'notEmptyError',
  'rangeError',
  'dateError',
  'dateRangeError',
  'timeZoneError',
  'stringFormatError',
  'stringLengthError',
  'enumError',
  'collectionSizeError',
  'distinctError',
  'urlFieldError',
  'queryError',
  'countryCodeError',
  'currencyCodeError',
  'languageCodeError',
  'regionCodeError',
]);
export function googleAdsInvalidArgument(input: ProviderErrorInput): boolean {
  if (!googleInvalidArgument(input)) return false;
  const families: string[] = [];
  for (const detail of Array.isArray(errorObject(errorObject(input.body).error).details)
    ? (errorObject(input.body).error as {details: unknown[]}).details.slice(0, 10)
    : [])
    for (const row of Array.isArray(errorObject(detail).errors)
      ? (errorObject(detail).errors as unknown[]).slice(0, 10)
      : [])
      families.push(...Object.keys(errorObject(errorObject(row).errorCode)));
  // No GoogleAdsFailure rows (a malformed request Google rejected before reading it) is the plain INVALID_ARGUMENT.
  return families.every(family => googleAdsRequestFamilies.has(family));
}
