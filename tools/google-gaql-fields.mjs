import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {pinnedGoogleAdsVersion} from './google-bid-fields.mjs';

/**
 * The field table behind AMCP's local GAQL check (R2.5 M12, G9-GAQL; src/google-gaql.ts), generated from the pinned Discovery
 * document rather than maintained by hand, so a query that names a field the pinned version lacks is refused before any
 * request and a newly pinned version changes the table only through `npm run generate:gaql`
 * (`npm run generate:gaql:check` fails while the table is stale).
 *
 * The table is the message graph of the document, not a list of paths (a flat list of every reachable path is 28 thousand
 * entries): `roots` maps each GAQL resource, `metrics` and `segments` to the index of its message, and each entry of
 * `messages` maps the snake_case name of a field to the index of its message type, or 0 for a value that has none (a
 * string, a number, an enum, a list of those). Indexes start at 1: message n is `messages[n - 1]`. A GAQL path is valid
 * when it can be walked from its first name down this graph.
 *
 * One message and a list of messages differ for a query (r25-google-rmf-fixes-2, RMF M.98, 2026-12-10): the document gives a
 * field that is one message a `$ref` and a list of messages an array of a `$ref`, and Google refuses the first in SELECT when
 * it holds a value (PROHIBITED_FIELD_IN_SELECT_CLAUSE) and selects the second (campaign.url_custom_parameters). The table keeps the
 * difference: the index of a list of messages is negative (`-n` is a list of message n), so `Math.abs` is the message in both.
 *
 * Names: Discovery spells a field in lowerCamelCase and GAQL in snake_case, so the table holds the snake_case of each name
 * (`startDateTime` is `start_date_time`). The protocol buffer name may or may not put an underscore before a digit
 * (`category_level1` has none), and the camelCase cannot say which; `underscoreBeforeDigit` lists the one field known to
 * have it, and the check accepts a queried name that differs from a field only by such an underscore.
 */
const snake = name => name.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
const lowerFirst = name => name.replace(/^[A-Z]/, c => c.toLowerCase());
/**
 * The fields whose protocol buffer name has an underscore before a digit, by the name the camelCase gives: GAQL spells the
 * field `google_analytics_4_settings` (src/google-ads-login.ts reads it). Generation fails when the document no longer has one.
 */
const underscoreBeforeDigit = {google_analytics4_settings: 'google_analytics_4_settings'};
/** The resources GAQL spells differently from the message: the message is YouTubeVideoUpload, the resource youtube_video_upload. */
const resourceSpelling = {you_tube_video_upload: 'youtube_video_upload'};
/** The roots that are not resources: no query selects FROM them. */
export const sharedRoots = {metrics: 'Common__Metrics', segments: 'Common__Segments'};
/**
 * The messages that hold a value and that the public v23 field tables nevertheless list as selectable (r25-google-rmf-fixes-2, 2026-12-10).
 * The document cannot say which message Google refuses in SELECT; the tables of tests/fixtures/google-*-fields-v23.json list every message
 * that holds a value through its fields and never as a whole, except this one (its fields are not listed). The check refuses the others
 * and leaves this one to Google; a message with no field, or only lists, is not refused either, as the tables list some of those whole.
 * tests/google-gaql-messages.test.mjs derives this list from the tables again and compares it with this one.
 */
export const selectableMessages = ['keyword_plan.forecast_period'];

/** The graph of every message reachable from the resources, metrics and segments of a Discovery `document`. */
export function gaqlFieldTable(document, version) {
  const prefix = 'GoogleAdsGoogleads' + version.toUpperCase(),
    schemas = document?.schemas;
  if (!schemas || typeof schemas !== 'object') throw Error('The Discovery document has no schemas.');
  const found = [];
  for (const name of Object.keys(schemas))
    if (name.startsWith(prefix + 'Resources__')) {
      const plain = snake(lowerFirst(name.slice((prefix + 'Resources__').length)));
      found.push([resourceSpelling[plain] ?? plain, name]);
    }
  if (found.length < 100) throw Error('The Discovery document lists ' + found.length + ' Google Ads resources.');
  for (const [root, schema] of Object.entries(sharedRoots)) {
    if (!schemas[prefix + schema]) throw Error('The Discovery document has no ' + schema + ' schema.');
    found.push([root, prefix + schema]);
  }
  found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const ids = new Map(),
    messages = [],
    spelled = new Set();
  const visit = name => {
    if (ids.has(name)) return ids.get(name);
    const schema = schemas[name];
    if (!schema) throw Error('The Discovery document references a missing schema: ' + name);
    const id = messages.length + 1,
      fields = {};
    ids.set(name, id);
    messages.push(fields);
    const named = [];
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      const plain = snake(key);
      if (Object.hasOwn(underscoreBeforeDigit, plain)) spelled.add(plain);
      named.push([underscoreBeforeDigit[plain] ?? plain, property, key]);
    }
    named.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [field, property, key] of named) {
      if (Object.hasOwn(fields, field)) throw Error(name + ' names ' + field + ' twice (' + key + ').');
      fields[field] = property.$ref ? visit(property.$ref) : property.items?.$ref ? -visit(property.items.$ref) : 0;
    }
    return id;
  };
  const roots = {};
  for (const [root, name] of found) roots[root] = visit(name);
  for (const plain of Object.keys(underscoreBeforeDigit))
    if (!spelled.has(plain))
      throw Error('The Discovery document has no field ' + plain + ' (see underscoreBeforeDigit).');
  return {roots, messages};
}

export function googleGaqlFieldsArtifact(root = '.') {
  const version = pinnedGoogleAdsVersion(root),
    source = '.mirror/VENDOR/google-ads-' + version + '.json',
    raw = fs.readFileSync(path.join(root, source), 'utf8'),
    {roots, messages} = gaqlFieldTable(JSON.parse(raw).document, version);
  for (const field of selectableMessages) {
    const [resource, ...names] = field.split('.');
    let id = roots[resource];
    for (const name of names) id = messages[id - 1]?.[name];
    if (!(id > 0))
      throw Error('selectableMessages names ' + field + ', which the document does not give as one message.');
  }
  const header = {
    generated_by: 'tools/google-gaql-fields.mjs',
    api_version: version,
    source,
    source_sha256: createHash('sha256').update(raw).digest('hex'),
    about:
      'GAQL field table: roots maps a resource, metrics or segments to a message index; messages[n - 1] maps each snake_case field of message n to its message index, negative for a list of messages, 0 for a value; selectable_messages lists the messages that hold a value and that Google selects as they are.',
    selectable_messages: selectableMessages,
  };
  // One message per line keeps the file small and its diffs reviewable.
  return (
    [
      '{',
      ...Object.entries(header).map(([k, v]) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v) + ','),
      '  "roots": ' + JSON.stringify(roots) + ',',
      '  "messages": [',
      ...messages.map((m, i) => '    ' + JSON.stringify(m) + (i < messages.length - 1 ? ',' : '')),
      '  ]',
      '}',
    ].join('\n') + '\n'
  );
}

export const output = 'generated/google-ads-gaql-fields.json';
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = googleGaqlFieldsArtifact();
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== text)
      throw Error('The Google Ads GAQL field table is stale; run node tools/google-gaql-fields.mjs.');
  } else fs.writeFileSync(output, text);
  const parsed = JSON.parse(text);
  console.log(
    JSON.stringify({roots: Object.keys(parsed.roots).length, messages: parsed.messages.length, bytes: text.length}),
  );
}
