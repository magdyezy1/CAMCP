import fs from 'node:fs';

/**
 * What the pinned Google Ads v25 Discovery document says about a field, read straight from the document and not from the generated
 * GAQL field table, so a test of the table or of a reader built on it has an answer of its own to compare with (package
 * r25-google-rmf-fixes-2, RMF M.98, 2026-12-10). In the document a property with a `$ref` is one message, a property that is an array
 * of a `$ref` is a list of messages, and anything else is a value.
 */
export const pinned = JSON.parse(fs.readFileSync('.mirror/VENDOR/google-ads-v25.json', 'utf8')).document.schemas;
export const prefix = 'GoogleAdsGoogleadsV25';
/** The GAQL spelling of a Discovery name; the one field the protocol buffer spells with an underscore before a digit is mapped as the generator maps it. */
export const snake = name =>
  name
    .replace(/[A-Z]/g, c => '_' + c.toLowerCase())
    .replace('google_analytics4_settings', 'google_analytics_4_settings');
export const camel = name => name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const upperFirst = name => name.replace(/^[a-z]/, c => c.toUpperCase());
/** The name of the Discovery schema of a GAQL root: a resource (`keyword_plan`, `ad_group_ad`), `metrics` or `segments`. */
export const rootSchemaName = root =>
  root === 'metrics' || root === 'segments'
    ? prefix + 'Common__' + upperFirst(root)
    : prefix + 'Resources__' + upperFirst(camel(root === 'youtube_video_upload' ? 'you_tube_video_upload' : root));
export const resourceSchema = resource => pinned[rootSchemaName(resource)];
const kind = property => (property.$ref ? 'message' : property.items?.$ref ? 'list' : 'value');

/** What a path under a resource is in the document: `message`, `list`, `value`, or `absent` (also when a step before the end is no message). */
export function kindOf(resource, path) {
  let schema = resourceSchema(resource);
  const parts = path.split('.');
  for (const [i, part] of parts.entries()) {
    const property = schema?.properties?.[camel(part)];
    if (!property) return 'absent';
    const k = kind(property);
    if (i === parts.length - 1) return k;
    if (k !== 'message') return 'absent';
    schema = pinned[property.$ref];
  }
  return 'absent';
}

/**
 * The selectable fields under a message, by the document: its values and its lists of messages, and the same inside every message it holds
 * one of (a message that holds itself is not entered again).
 */
export function docLeaves(schemaName, at, open = [schemaName]) {
  const out = [];
  for (const [key, property] of Object.entries(pinned[schemaName].properties ?? {})) {
    const name = at + '.' + snake(key);
    if (property.$ref) {
      if (!open.includes(property.$ref)) out.push(...docLeaves(property.$ref, name, [...open, property.$ref]));
    } else out.push(name);
  }
  return out.sort();
}

/** The properties of a resource that are one message each: `[snake name, schema name]`. */
export const messagesOf = resource =>
  Object.entries(resourceSchema(resource)?.properties ?? {})
    .filter(([, property]) => property.$ref)
    .map(([key, property]) => [snake(key), property.$ref]);

/**
 * Whether the document gives a value below a schema, directly or through the messages it holds one of: a property that is neither one message nor
 * a list of messages (a list of strings is a value). A list of messages is no value: Google selects it as it is. A message that holds itself is
 * entered once.
 */
export function docHoldsValue(schemaName, open = [schemaName]) {
  return Object.values(pinned[schemaName].properties ?? {}).some(property =>
    property.$ref
      ? !open.includes(property.$ref) && docHoldsValue(property.$ref, [...open, property.$ref])
      : !property.items?.$ref,
  );
}

/** The schema of the one message a path names under a resource, or undefined when the path is no message (a value, a list, absent). */
export function messageSchemaAt(resource, path) {
  let schema = resourceSchema(resource),
    ref;
  for (const part of path.split('.')) {
    const property = schema?.properties?.[camel(part)];
    if (!property?.$ref) return undefined;
    ref = property.$ref;
    schema = pinned[ref];
  }
  return ref;
}

/**
 * The public v23 field tables the repository keeps (tests/fixtures/google-*-fields-v23.json, extracted from developers.google.com/google-ads/api/fields/v23
 * by tools/google-*-field-evidence.mjs): `[resource, path, {selectable, repeated}]` for each row. A table with a resource of its own names it in `source`.
 */
export function officialRows(directory = 'tests/fixtures') {
  const rows = [];
  for (const file of fs.readdirSync(directory).filter(name => /^google-.*-fields-v23\.json$/.test(name))) {
    const document = JSON.parse(fs.readFileSync(directory + '/' + file, 'utf8')),
      tables = document.resources ?? {[document.source.split('/').at(-1)]: document};
    for (const [resource, table] of Object.entries(tables))
      for (const [path, flags] of Object.entries(table.fields ?? {})) rows.push([resource, path, flags]);
  }
  return rows;
}
