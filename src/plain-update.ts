import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';

/**
 * Plain fields in place of a provider's native update form (r25-update-shapes, owner 2026-12-02: "whatever is applicable globally apply").
 * A caller may send an update as the fields it changes, `{status: 'PAUSED'}`; the provider's adapter (`CompileHooks.plainUpdate`) turns them
 * into its native form (a JSON Patch list, a Rest.li patch, an update mask) before any shape check, so the frozen request is the one sent.
 * This module names no provider and widens nothing: it only spells what the caller wrote.
 */
export const fieldsObject = (body: unknown): JsonObject | undefined =>
  body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length
    ? (body as JsonObject)
    : undefined;

const refuse = (message: string, field: string): never => {
  throw new MirrorError('INVALID_PARAMETER', message, {field});
};

/** A field name a native patch path or mask can carry unchanged. */
const fieldName = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The paths of an update mask for the fields: one per leaf, so a nested object changes only the leaf it names and never its siblings.
 * A list and a null are leaves. An empty nested object names nothing and is refused. `deep: false` names the top-level fields only, for a
 * provider whose contract replaces each named field whole.
 */
export function maskPaths(fields: JsonObject, deep: boolean, prefix = ''): string[] {
  return Object.entries(fields).flatMap(([key, value]) => {
    if (!fieldName.test(key)) return refuse('A field name is a plain name: ' + key.slice(0, 40), key.slice(0, 40));
    const path = prefix + key;
    if (!deep || !value || typeof value !== 'object' || Array.isArray(value)) return [path];
    const inner = Object.keys(value);
    if (!inner.length) return refuse(path + ' is an empty object, which names no field to change.', path);
    return maskPaths(value as JsonObject, deep, path + '.');
  });
}

/** A JSON Patch list that replaces each top-level field with its value (an `add` where the review's read shows the field absent: the provider's adapter decides). */
export function jsonPatchOps(fields: JsonObject): JsonObject[] {
  return Object.entries(fields).map(([key, value]) => {
    if (!/^[A-Za-z0-9_-]+$/.test(key)) refuse('A field name is a plain name: ' + key.slice(0, 40), key.slice(0, 40));
    return {op: 'replace', path: '/' + key, value};
  });
}

/**
 * A parent a route names in its path and every record also names (r25-update-shapes item 1). Returns the parent to put in the path when the path
 * leaves it out and every record names the same one; undefined when the path has it or the records do not all name one. A record that names
 * another parent than the path, or two records that name different parents, are refused: the request is at fault, not a grant.
 */
export function parentFromRecords(records: unknown, field: string, given: unknown): string | undefined {
  if (!Array.isArray(records) || !records.length) return undefined;
  const named = records.map(r => (r && typeof r === 'object' ? (r as JsonObject)[field] : undefined));
  const ids = named
    .filter((v): v is string | number => (typeof v === 'string' && v !== '') || typeof v === 'number')
    .map(String);
  const present = given !== undefined && given !== null && given !== '';
  const clash = new Set(present ? [...ids, String(given)] : ids).size > 1;
  if (clash)
    throw new MirrorError(
      'INVALID_PARAMETER',
      'The records and the route name different parents (' + field + '). Send one parent.',
      {field, parent_conflict: true},
    );
  return !present && ids.length === records.length ? ids[0] : undefined;
}
