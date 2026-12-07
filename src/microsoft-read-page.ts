import type {CompiledRequest, JsonObject} from './types.js';
import {microsoftContracts, microsoftGateway} from './microsoft-native.js';

/**
 * R2.5 M6 wave 1: the personal-data rule of the new Campaign Management reads (src/microsoft-read-contracts.ts). None of
 * them is documented to answer with a person's e-mail address or phone number, but an answer can carry one in a record
 * it embeds (a contact in a brand kit or a call extension), so a key that names an e-mail address or a phone number is
 * removed, and an e-mail address inside a text is replaced, before anything keeps, logs or returns the page. Applied to
 * the new reads only; every other Microsoft answer is untouched.
 *
 * Part 2 (lead rules 2 and 3, 2026-12-08), by the contract's properties (src/microsoft-read-contracts-2.ts):
 * - `people` (conversion, import and company rows) also removes keys naming a person (user, login, first, last, full or
 *   contact name) or a click ID (MSCLKID, GCLID, ClickId), and the answer counts and names what it removed.
 * - `withhold` names result fields holding a key or a signed link: the value never leaves this function, and the answer
 *   says whether one exists.
 * - `signedLinks` replaces any URL that carries a signature or token in its query (a media URL), and counts them.
 */
const email = /[^\s@"',;<>()]+@[^\s@"',;<>()]+\.[A-Za-z0-9-]+/g;
const basicKey = /e-?mail|phone/i;
const peopleKey = /e-?mail|phone|(?:user|login|first|last|full|contact)_?name|click_?id|msclkid|gclid/i;
const signedParameter =
  /^(?:sig|signature|token|access_token|x-amz-signature|x-amz-credential|x-goog-signature|se|sv|sp|sr|expires|policy)$/i;
type Found = {keys: Map<string, number>; emails: number; links: number};
function signedLink(text: string): boolean {
  if (!/^https?:\/\//i.test(text)) return false;
  try {
    return [...new URL(text).searchParams.keys()].some(k => signedParameter.test(k));
  } catch {
    return false;
  }
}
function clean(v: unknown, found: Found, key: RegExp, links: boolean): unknown {
  if (typeof v === 'string') {
    if (links && signedLink(v)) {
      found.links++;
      return 'signed link withheld';
    }
    const text = v.replace(email, 'e-mail removed');
    if (text !== v) found.emails++;
    return text;
  }
  if (Array.isArray(v)) return v.map(n => clean(n, found, key, links));
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v as JsonObject).flatMap(([k, n]) => {
        if (key.test(k)) {
          found.keys.set(k, (found.keys.get(k) ?? 0) + 1);
          return [];
        }
        return [[k, clean(n, found, key, links)]];
      }),
    );
  return v;
}
/** The page of a new Microsoft read without e-mail addresses, phone numbers, keys and signed links, or undefined when it held none. */
export function microsoftReadPage(plan: CompiledRequest, data: unknown): {readonly data: unknown} | undefined {
  if (plan.gateway !== microsoftGateway) return undefined;
  const c = microsoftContracts.get(plan.action);
  if (!c?.loose) return undefined;
  const found: Found = {keys: new Map(), emails: 0, links: 0},
    part2 = !!(c.people || c.withhold || c.signedLinks),
    withheld: JsonObject = {};
  let body = data;
  // A withheld field is taken out first, so its value is never copied anywhere: only whether one exists is said.
  if (c.withhold && data && typeof data === 'object' && !Array.isArray(data)) {
    const rest = {...(data as JsonObject)};
    for (const f of c.withhold) {
      withheld[f] = typeof rest[f] === 'string' && rest[f] ? 'a value exists; it is never returned' : 'no value';
      delete rest[f];
    }
    body = rest;
  }
  const out = clean(body, found, c.people ? peopleKey : basicKey, !!c.signedLinks);
  const removed = found.keys.size > 0 || found.emails > 0;
  if (!removed && !found.links && !c.withhold) return undefined;
  if (!out || typeof out !== 'object' || Array.isArray(out)) return {data: out};
  return {
    data: {
      ...out,
      ...(!part2 ? {personal_data: {email_and_phone: 'removed'}} : {}),
      ...(part2 && removed
        ? {
            personal_data: {
              removed_fields: [...found.keys.keys()].sort(),
              removed_count: [...found.keys.values()].reduce((a, b) => a + b, 0),
              email_addresses_replaced: found.emails,
            },
          }
        : {}),
      ...(found.links ? {signed_links_withheld: found.links} : {}),
      ...(c.withhold ? {withheld} : {}),
    },
  };
}
