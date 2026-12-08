import type {CompiledRequest, JsonObject} from './types.js';
import {merchantGateway} from './google-merchant-actions.js';

/**
 * R2.5 M15: the personal-data and credential rule of every Merchant Center read. An account's users, a business's customer
 * service contact, a reviewer of a product and a data source's fetch login can all be in an answer, so a key that names an
 * e-mail address, a phone number, a user name, a password, a secret or a reviewer is removed, an e-mail address inside a
 * text is replaced (the local part of a user's resource name, accounts/{id}/users/{e-mail}, included), and the login in a
 * link (https://user:password@host) is cut off, before anything keeps, logs or returns the page. The answer counts and
 * names what it removed; a page that held none is untouched. The paging token stays: it is no secret of the caller. Each
 * page of a read of several is scrubbed on its own; the note describes the last page (src/pagination.ts: everything that
 * is not a row collection does).
 */
const email = /[^\s@"',;<>()/]+@[^\s@"',;<>()/]+\.[A-Za-z0-9-]+/g;
const linkLogin = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gi;
const personKey =
  /e-?mail|phone|user_?name|pass(?:word|phrase)|secret|reviewer_?(?:name|id|image)|(?:first|last|full|contact)_?name/i;
type Found = {keys: Map<string, number>; emails: number; logins: number};

function clean(v: unknown, found: Found): unknown {
  if (typeof v === 'string') {
    const unlinked = v.replace(linkLogin, '$1'),
      text = unlinked.replace(email, 'e-mail removed');
    if (unlinked !== v) found.logins++;
    if (text !== unlinked) found.emails++;
    return text;
  }
  if (Array.isArray(v)) return v.map(n => clean(n, found));
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v as JsonObject).flatMap(([k, n]) => {
        if (personKey.test(k)) {
          found.keys.set(k, (found.keys.get(k) ?? 0) + 1);
          return [];
        }
        return [[k, clean(n, found)]];
      }),
    );
  return v;
}

/** The page of a Merchant read without e-mail addresses, phone numbers, user names, secrets and link logins, or undefined when it held none. */
export function merchantReadPage(plan: CompiledRequest, data: unknown): {readonly data: unknown} | undefined {
  if (plan.gateway !== merchantGateway) return undefined;
  const found: Found = {keys: new Map(), emails: 0, logins: 0},
    out = clean(data, found);
  if (!found.keys.size && !found.emails && !found.logins) return undefined;
  if (!out || typeof out !== 'object' || Array.isArray(out)) return {data: out};
  return {
    data: {
      ...out,
      personal_data: {
        removed_fields: [...found.keys.keys()].sort(),
        removed_count: [...found.keys.values()].reduce((a, b) => a + b, 0),
        email_addresses_replaced: found.emails,
        link_logins_removed: found.logins,
      },
    },
  };
}
