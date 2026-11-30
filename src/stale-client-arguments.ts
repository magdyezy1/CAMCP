import type {JsonObject} from './types.js';

/**
 * A client that cached tools/list from before a release sends an argument its cached schema does not declare as text
 * (production c2c842a1, 2026-11-30: result_fields as '["campaign.id"]'). For the read-projection and paging arguments of a
 * native gateway, and only those, text that parses to exactly the declared type is read as that value; the caller then checks
 * the result against the captured schema and names the field in meta.argument_warnings. Arguments that change what is written
 * (payloads, IDs, confirmed, dry_run) are never in this list.
 */
const arrays = ['result_fields', 'fields'] as const;
const integers = {max_items: [1, 10000], max_pages: [1, Number.MAX_SAFE_INTEGER]} as const;
const booleans = ['aggregate_pages', 'compact'] as const;

export function staleClientArguments(
  input: JsonObject,
  fieldsAreProjection: boolean,
): {input: JsonObject; warnings: JsonObject[]} | undefined {
  const out: JsonObject = {...input},
    warnings: JsonObject[] = [];
  const took = (field: string, as: string) => {
    warnings.push({
      code: 'ARGUMENT_SENT_AS_TEXT',
      field,
      message:
        field +
        ' arrived as text and was read as ' +
        as +
        ': the client’s tool list may be stale. Reconnect the client to send it typed.',
    });
  };
  for (const field of arrays) {
    const v = input[field];
    if (typeof v !== 'string' || (field === 'fields' && !fieldsAreProjection)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(v);
    } catch {
      continue;
    }
    if (Array.isArray(parsed) && parsed.every(x => typeof x === 'string')) {
      out[field] = parsed;
      took(field, 'a list of field paths');
    }
  }
  for (const [field, [min, max]] of Object.entries(integers)) {
    const v = input[field];
    if (typeof v !== 'string' || !/^\d{1,15}$/.test(v)) continue;
    const n = Number(v);
    if (n >= min! && n <= max!) {
      out[field] = n;
      took(field, 'an integer');
    }
  }
  for (const field of booleans) {
    const v = input[field];
    if (v !== 'true' && v !== 'false') continue;
    out[field] = v === 'true';
    took(field, 'a boolean');
  }
  return warnings.length ? {input: out, warnings} : undefined;
}
