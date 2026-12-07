/**
 * The allowlist answer of a provider check (r25-gate49-findings A, gate 49 live check 2026-12-06). A review whose impact carries an allowlist
 * note (Google's SET value rule action: "Google offers SET actions to allowlisted accounts only") is sent as given and the provider decides.
 * When the provider's validate-only check then refuses it with an answer that names no field and no rule, the likely cause is that note, not
 * a mistake of the request: the check's meaning says so, quotes the note and asks for no correction.
 *
 * One rule for every provider: a note is any string held under a key named `allowlist`, or ending or starting with it between underscores
 * (`allowlist_note`, `itinerary_allowlist_note`, `allowlist`), in the review's impact or effects. This module names no provider; a later note
 * under such a key is covered without a change here. A refusal that names a field, a rule or a precise error is left to the correction text.
 */
const noteKey = /(^|_)allowlist(_|$)/;
const opaqueToken = /^(UNKNOWN|UNSPECIFIED|UNRECOGNIZED|UNKNOWN_ERROR)$/i;

/** The allowlist notes the given review parts hold, each once, in the order found. */
export function allowlistNotes(...parts: unknown[]): string[] {
  const found: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(x => walk(x, depth + 1));
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && noteKey.test(k) && x && !found.includes(x)) found.push(x);
      else walk(x, depth + 1);
    }
  };
  parts.forEach(p => walk(p, 0));
  return found;
}

/**
 * Whether a rejected check's rows say nothing precise: at least one row, and each is an unknown or unspecified error (its code or enum) with
 * no policy and no trigger. A check with no rows, or with any row that names a real error, is not opaque.
 */
export function opaqueRejection(check: {provider_errors?: unknown}): boolean {
  const rows = Array.isArray(check.provider_errors) ? check.provider_errors : [];
  return (
    rows.length > 0 &&
    rows.every(r => {
      const row = (r ?? {}) as {code?: unknown; enum?: unknown; policy?: unknown; trigger?: unknown};
      // The enum is the precise word where there is one (Google: code REQUEST_ERROR, enum UNKNOWN); the code is the word otherwise. A field path
      // that is a whole operation (operations[0]) names no field, so it does not count as precision.
      const name = row.enum ?? row.code;
      return name !== undefined && opaqueToken.test(String(name)) && !row.policy && !row.trigger;
    })
  );
}

/** The meaning of a rejected check when it is the allowlist's answer, or undefined when it is not. */
export function allowlistMeaning(check: {provider_errors?: unknown}, ...parts: unknown[]): string | undefined {
  const notes = allowlistNotes(...parts);
  return notes.length && opaqueRejection(check)
    ? 'The provider rejected this request at its check, without applying it, and nothing was sent. Its answer names no field and no rule, which for this request is most likely the platform’s allowlist answer for this account, not a mistake of the request. The review’s note says: "' +
        notes.join(' ') +
        '" A corrected request is not what it asks for: the review cannot be executed here. Ask the platform to enable this for the account, or use an action it offers without allowlisting.'
    : undefined;
}
