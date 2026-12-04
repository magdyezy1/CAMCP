import {MirrorError} from './errors.js';
import {fail} from './family-kit.js';
import {violationSet} from './violation-set.js';
import type {JsonObject} from './types.js';

/**
 * The two reference lists a TikTok catalog create is checked against (r25-tiktok-catalog-regions, owner 2026-12-01). The owner's live check
 * of a catalog create had TikTok refuse every region and currency tried, with code 40002 (a message that the currency must match the
 * selected country): TikTok accepts only a region of the Business Center's own list of regions and, for that region, a currency of its
 * list of locations and currencies. Pages read 2026-12-01 by the lead, not by this package:
 *  - https://business-api.tiktok.com/portal/docs/get-locations-and-currencies/v1.3 : GET /v1.3/catalog/location_currency/get/ takes no
 *    parameter and answers `data.list[]` of `{location: "DE", currency: ["EUR"]}`;
 *  - https://business-api.tiktok.com/portal/docs/get-available-regions/v1.3 : GET /v1.3/catalog/available_country/get/ takes `bc_id` and
 *    answers `data.region_codes`, a list of region codes (the create page takes `region_code` from that list).
 * The live answers are UNVERIFIED until the lead's live check, so an answer that is not exactly one of these shapes is "not read": the
 * create is never refused on it, its review says that the pair could not be checked, and TikTok decides as it did before.
 */
export const locationCurrencyPath = '/v1.3/catalog/location_currency/get/',
  availableCountryPath = '/v1.3/catalog/available_country/get/';
/** The two routes as a plan names them (a plan may carry the wire's `/open_api`). */
export const locationCurrencyRoute = /^\/(?:open_api\/)?v1\.3\/catalog\/location_currency\/get\/$/,
  availableCountryRoute = /^\/(?:open_api\/)?v1\.3\/catalog\/available_country\/get\/$/;

const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
// ISO 3166-1 alpha-2 and ISO 4217 codes. TikTok's text enters a sentence of AMCP's only as one of these, so no other string of its
// answer ever does: an answer that holds anything else is not read at all.
const regionPattern = /^[A-Z]{2}$/,
  currencyPattern = /^[A-Z]{3}$/;
/** A code as it is compared: the caller's text trimmed and in capitals, and '' for what is no text. The request keeps what was typed. */
const compared = (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase() : '');

/**
 * The currencies each location lists, from one answer's `data` (`list` of `{location, currency: [..]}`), or undefined when the answer is
 * not that: no list, an empty one (TikTok lists many locations, so none is not an answer), or a row of another shape.
 */
export function locationCurrencies(data: unknown): Map<string, string[]> | undefined {
  const rows = obj(data) ? data.list : undefined;
  if (!Array.isArray(rows) || !rows.length) return undefined;
  const byLocation = new Map<string, string[]>();
  for (const row of rows) {
    const location = obj(row) ? row.location : undefined,
      currencies = obj(row) ? row.currency : undefined;
    if (
      typeof location !== 'string' ||
      !regionPattern.test(location) ||
      !Array.isArray(currencies) ||
      currencies.some(c => typeof c !== 'string' || !currencyPattern.test(c))
    )
      return undefined;
    byLocation.set(location, [...new Set([...(byLocation.get(location) ?? []), ...(currencies as string[])])].sort());
  }
  return byLocation;
}
/** The region codes of one answer's `data` (`region_codes`), or undefined when the answer is not a non-empty list of them. */
export function availableRegions(data: unknown): string[] | undefined {
  const codes = obj(data) ? data.region_codes : undefined;
  return Array.isArray(codes) && codes.length > 0 && codes.every(c => typeof c === 'string' && regionPattern.test(c))
    ? [...new Set<string>(codes)].sort()
    : undefined;
}

/**
 * A catalog create's `catalog_conf.country` (r25-tiktok-catalog-country, owner 2026-12-01): the live create refuses a body that names the region
 * only as `region_code` (code 40002, four pairs tried, the lists agreeing), and TikTok's own get-catalogs answer calls the field `country`
 * (src/tiktok-catalogs.ts reads it so); the page's v1.2 to v1.3 table says only that `country` became `region_code`. So AMCP sends both, equal.
 * It goes into the plan's body from the compiler, so inspect, prepare and execute show what is sent and a caller who typed it and one who did
 * not are one request to the guard against creating twice. A region that is no text is the shape check's, and so is a country the caller named
 * (admitted only when equal to the region): neither is changed here.
 */
export const catalogCreateRoute = '/v1.3/catalog/create/';
export function withCatalogCountry(body: unknown): unknown {
  const conf = obj(body) ? body.catalog_conf : undefined;
  if (
    !obj(body) ||
    !obj(conf) ||
    conf.country !== undefined ||
    typeof conf.region_code !== 'string' ||
    !conf.region_code.trim()
  )
    return body;
  return {...body, catalog_conf: {...conf, country: conf.region_code}};
}

/**
 * Whether TikTok, or the way to it, failed a read, as against AMCP's own checks around the read (the actor, the grants, the scope guard,
 * the login), which are never swallowed: a provider's refusal carries the HTTP status the transport recorded, and a lost request is
 * UPSTREAM_UNAVAILABLE. Used where a read that fails must not refuse (these two lists).
 */
export const providerFailure = (e: unknown): boolean =>
  e instanceof MirrorError && (e.details.http_status !== undefined || e.code === 'UPSTREAM_UNAVAILABLE');

/**
 * What a review keeps of one list for a create's region or currency: `checked` is false when the list could not be read, and otherwise
 * `listed` says whether TikTok lists the value. `codes` is what TikTok lists, kept only by a refused value (the refusal names them, and a
 * refused review is never stored), so that a listed value keeps a state that does not change when TikTok lists another one.
 */
export type ListState = {role: 'regions' | 'currencies'; checked: boolean; listed?: boolean; codes?: string[]};
export function regionState(listed: string[] | undefined, region: unknown): ListState {
  if (!listed) return {role: 'regions', checked: false};
  return listed.includes(compared(region))
    ? {role: 'regions', checked: true, listed: true}
    : {role: 'regions', checked: true, listed: false, codes: listed};
}
export function currencyState(rows: Map<string, string[]> | undefined, region: unknown, currency: unknown): ListState {
  if (!rows) return {role: 'currencies', checked: false};
  const codes = rows.get(compared(region)) ?? [];
  return codes.includes(compared(currency))
    ? {role: 'currencies', checked: true, listed: true}
    : {role: 'currencies', checked: true, listed: false, codes};
}

/** The most codes one sentence of AMCP's names; the whole list is in the refusal's marked field. */
const namedCodes = 30;
const listOf = (codes: string[]) =>
  codes.length > namedCodes ? codes.slice(0, namedCodes).join(', ') + ' and others' : codes.join(', ');
/** A value the caller typed, as one short word of letters (`region SA`), or "this region" for anything else: no free text is echoed. */
const word = (v: unknown, what: string) => {
  const text = typeof v === 'string' ? v.trim() : '';
  return /^[A-Za-z]{1,8}$/.test(text) ? what + ' ' + text.toUpperCase() : 'this ' + what;
};
const noCurrency = (region: unknown) =>
  'TikTok lists no currency for ' +
  word(region, 'region') +
  ', so AMCP does not create a catalog there. Choose another region (catalog_conf.region_code).';
const unreadCurrency =
  'catalog_conf.currency is required and cannot be changed after the create. AMCP could not read TikTok’s list of currencies to fill it in: name the currency.';

/**
 * Refuses a create whose region TikTok's list of regions for the Business Center does not hold, or whose currency its list of locations
 * and currencies does not hold for that region; `states` are the review's reads of the two lists (`regionState`, `currencyState`). A list
 * that was not read (or a review kept before these reads) checks nothing. The refusals name what TikTok lists, in a field the answer marks
 * as provider text (`listed_regions`, `listed_currencies`). A currency that is missing (a left-out one is filled in when the review is
 * prepared, so none reaches here) is refused as the shape check refuses it.
 */
export function assertCatalogPair(conf: JsonObject, states: unknown[]): void {
  const find = (role: ListState['role']) => {
    const s = states.find(x => obj(x) && x.role === role);
    return obj(s) ? s : undefined;
  };
  // r25-violations-waves-2b (#34): the missing currency and the unlisted region are judged together; the currency list is judged for a region
  // TikTok lists and a currency that was named (a missing currency or an unlisted region has no list to read it against).
  const set = violationSet('INVALID_TIKTOK_CATALOG');
  const named = set.rule('catalog_conf.currency', () => {
    if (typeof conf.currency !== 'string' || !conf.currency.trim())
      fail('INVALID_TIKTOK_CATALOG', 'catalog_conf.currency is required and cannot be changed after the create.', {
        field: 'catalog_conf.currency',
      });
  });
  const regions = find('regions'),
    currencies = find('currencies');
  const listed = set.rule('catalog_conf.region_code', () => {
    if (regions?.checked === true && regions.listed === false) {
      const codes: string[] = Array.isArray(regions.codes) ? regions.codes : [];
      fail(
        'INVALID_TIKTOK_CATALOG',
        'TikTok does not list ' +
          word(conf.region_code, 'region') +
          ' among the regions this Business Center’s catalogs can be delivered to. It lists: ' +
          listOf(codes) +
          ' (all in details.listed_regions). Choose one of them as catalog_conf.region_code: it cannot be changed after the create.',
        {field: 'catalog_conf.region_code', listed_regions: codes},
      );
    }
  });
  if (named && listed)
    set.rule('catalog_conf.currency', () => {
      if (currencies?.checked === true && currencies.listed === false) {
        const codes: string[] = Array.isArray(currencies.codes) ? currencies.codes : [];
        if (!codes.length)
          fail('INVALID_TIKTOK_CATALOG', noCurrency(conf.region_code), {
            field: 'catalog_conf.region_code',
            listed_currencies: codes,
          });
        fail(
          'INVALID_TIKTOK_CATALOG',
          'TikTok does not list ' +
            word(conf.currency, 'currency') +
            ' for ' +
            word(conf.region_code, 'region') +
            '. It lists: ' +
            listOf(codes) +
            ' (details.listed_currencies). Use one of them as catalog_conf.currency: it cannot be changed after the create.',
          {field: 'catalog_conf.currency', listed_currencies: codes},
        );
      }
    });
  set.done();
}

/** What a review says of a pair that could not be checked (a list that was not read): nothing is refused, and TikTok decides. */
export function pairNote(states: unknown[]): JsonObject {
  const unread = (role: ListState['role']) => states.some(s => obj(s) && s.role === role && s.checked === false),
    lists = [unread('regions') ? 'regions' : '', unread('currencies') ? 'currencies' : ''].filter(Boolean);
  return lists.length
    ? {
        region_currency_not_checked: lists,
        region_currency_note:
          'AMCP could not read TikTok’s list of ' +
          lists.join(' and ') +
          ' to check this region and currency, so TikTok decides when the catalog is created: it refuses a pair it does not accept, and nothing is made.',
      }
    : {};
}

/** What a currency that was left out becomes, from TikTok's list of locations and currencies. */
export type CurrencyFor =
  | {kind: 'one'; region: string; currency: string}
  | {kind: 'several'; region: string; currencies: string[]}
  | {kind: 'none'}
  | {kind: 'unread'};
export function currencyFor(rows: Map<string, string[]> | undefined, region: unknown): CurrencyFor {
  if (!rows) return {kind: 'unread'};
  const at = compared(region),
    currencies = rows.get(at) ?? [];
  if (currencies.length === 1) return {kind: 'one', region: at, currency: currencies[0]!};
  return currencies.length ? {kind: 'several', region: at, currencies} : {kind: 'none'};
}
/** The review's statement of a currency that was found: the one TikTok lists for the region, and the read that shows it. */
export const foundCurrency = (currency: string, region: string) =>
  'Currency ' +
  currency +
  ', found automatically: TikTok’s list of locations and currencies (' +
  locationCurrencyPath +
  ') names it as the only currency for region ' +
  region +
  '.';
/** The refusal that asks which of several currencies a catalog is for (its candidates are the caller's to choose from). */
export const currencyChoice = (region: string, currencies: string[]) =>
  'TikTok lists more than one currency for region ' +
  region +
  ': ' +
  currencies.join(', ') +
  '. Ask the user which one this catalog is for, then name it (catalog_conf.currency). details.candidates holds the call for each; none is chosen for you.';
/** The refusal of a left-out currency that TikTok's list cannot fill: no currency listed for the region, or the list not read. */
export function currencyNotFound(found: {kind: 'none'} | {kind: 'unread'}, region: unknown): never {
  if (found.kind === 'none')
    return fail('INVALID_TIKTOK_CATALOG', noCurrency(region), {
      field: 'catalog_conf.region_code',
      listed_currencies: [],
    });
  return fail('INVALID_TIKTOK_CATALOG', unreadCurrency, {field: 'catalog_conf.currency'});
}
