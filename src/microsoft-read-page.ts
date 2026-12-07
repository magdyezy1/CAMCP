import type {CompiledRequest, JsonObject} from './types.js';
import {microsoftContracts, microsoftGateway} from './microsoft-native.js';

/**
 * R2.5 M6 wave 1: the personal-data rule of the new Campaign Management reads (src/microsoft-read-contracts.ts). None of
 * them is documented to answer with a person's e-mail address or phone number, but an answer can carry one in a record
 * it embeds (a contact in a brand kit or a call extension), so a key that names an e-mail address or a phone number is
 * removed, and an e-mail address inside a text is replaced, before anything keeps, logs or returns the page. Applied to
 * the new reads only; every other Microsoft answer is untouched.
 */
const email = /[^\s@"',;<>()]+@[^\s@"',;<>()]+\.[A-Za-z0-9-]+/g;
const personalKey = /e-?mail|phone/i;
function clean(v: unknown, found: {removed: boolean}): unknown {
  if (typeof v === 'string') {
    const text = v.replace(email, 'e-mail removed');
    if (text !== v) found.removed = true;
    return text;
  }
  if (Array.isArray(v)) return v.map(n => clean(n, found));
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v as JsonObject).flatMap(([k, n]) => {
        if (personalKey.test(k)) {
          found.removed = true;
          return [];
        }
        return [[k, clean(n, found)]];
      }),
    );
  return v;
}
/** The page of a new Microsoft read without e-mail addresses and phone numbers, or undefined when it held none. */
export function microsoftReadPage(plan: CompiledRequest, data: unknown): {readonly data: unknown} | undefined {
  if (plan.gateway !== microsoftGateway || !microsoftContracts.get(plan.action)?.loose) return undefined;
  const found = {removed: false},
    out = clean(data, found);
  return found.removed
    ? {
        data:
          out && typeof out === 'object' && !Array.isArray(out)
            ? {...out, personal_data: {email_and_phone: 'removed'}}
            : out,
      }
    : undefined;
}
