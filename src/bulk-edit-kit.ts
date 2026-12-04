import {MirrorError} from './errors.js';
import type {BulkField, BulkTable} from './bulk-edits.js';
import type {JsonObject} from './types.js';

/** Helpers the provider tables of r25-bulk-edits share (src/bulk-edits.ts); nothing here names a provider. */
export const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
export const refuse = (message: string, extra: JsonObject = {}): never => {
  throw new MirrorError('INVALID_ARGUMENT', message, {field: 'payload.value', ...extra});
};
export const text =
  (label: string, max: number): BulkField['check'] =>
  value => {
    if (typeof value !== 'string' || !value.trim() || [...value].length > max)
      refuse(label + ' is a nonempty text of at most ' + max + ' characters.');
    return value;
  };
export const choice =
  (allowed: string[], aliases: Record<string, string> = {}): BulkField['check'] =>
  value => {
    const v = typeof value === 'string' ? (aliases[value.toUpperCase()] ?? value.toUpperCase()) : undefined;
    if (!v || !allowed.includes(v))
      refuse(
        'The status is one of: ' +
          [...allowed, ...Object.keys(aliases)].join(', ') +
          '. Deleting is never done in bulk: delete one entity with its own review.',
        {allowed},
      );
    return v;
  };

/**
 * The keys a provider's own calls name the account by (advertiser_id for TikTok, customer_id for Google, from each gateway's own argument names).
 * A provider's table registers its keys here; `bulk_set` takes only the keys of the request's own gateway as aliases of `account_id` (owner 2026-12-04).
 */
export const accountKeysOf = new WeakMap<BulkTable, readonly string[]>(),
  knownAccountKeys = new Set<string>();
export const withAccountKeys = (table: BulkTable, keys: readonly string[]): BulkTable => {
  accountKeysOf.set(table, keys);
  for (const key of keys) knownAccountKeys.add(key);
  return table;
};

export const rowsAt = (data: unknown, key: string, inner?: string): JsonObject[] => {
  const list = obj(data) ? data[key] : undefined;
  if (!Array.isArray(list))
    throw new MirrorError('INCOMPLETE_STATE', 'The provider did not answer with its list of ' + key + '.', {}, 502);
  return list.map(x => (inner && obj(x) ? x[inner] : x)).filter(obj);
};
export const single = (data: unknown, wrapper?: string): JsonObject[] => {
  const row = wrapper && obj(data) && obj(data[wrapper]) ? data[wrapper] : data;
  return obj(row) ? [row] : [];
};
export const field = (wire: string, check: BulkField['check']): BulkField => ({check, current: row => row[wire]});
export const lastSegment = (resource: unknown) => String(resource).split('/').pop()!;
