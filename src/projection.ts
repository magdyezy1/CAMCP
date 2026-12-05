import {MirrorError} from './errors.js';
import type {Action, JsonObject} from './types.js';
import {nativeFields, assertSameAlias} from './parameters.js';
import {violationSet} from './violation-set.js';
export interface ResponseControls {
  fields?: string[];
  maxItems?: number;
  /** Leave out nulls, empty strings and empty objects: always (true), or only from a response that is a list ('lists', v2). */
  compact?: boolean | 'lists';
  /**
   * How the rows of a response are found. Unset, by the names of the keys that hold them (baseContainers, the gateway's own set):
   * a row with a child named like a container (a Google Ads row's campaign beside its metrics) is then taken for a wrapper,
   * and a list under another name (DV360's lineItems) for a record. structural (the v2 contract profile, V2-MCP-06) finds
   * them by shape: a container holds a list or an envelope, and a response that holds lists and has no identity of its own is
   * an envelope. Gateways with their own container set keep it.
   */
  shape?: 'structural';
}
const metadata =
  /^(?:.*[Ee]rror.*|.*[Ff]ail.*|warnings?|paging|pagination|page_info|pageInfo|page|page_size|pageSize|total_pages|links|metadata|meta|summary|request_id|requestId|request_status|status|code|message|success|truncated|total|total_count|totalCount|totalResults|has_more|hasMore|count|offset|limit|start|cursor|next.*|previous.*)$/;
const baseContainers = new Set([
  'data',
  'results',
  'result',
  'rows',
  'list',
  'items',
  'elements',
  'campaigns',
  'campaign',
  'adaccounts',
  'adaccount',
  'adsets',
  'adset',
  'ads',
  'ad',
  'creatives',
  'creative',
  'organizations',
  'stats',
  'timeseries_stats',
  'total_stats',
]);
// Snapchat wraps every record as {<plural>:[{sub_request_status,<singular>:{…}}]}. Unlisted wrappers made a
// whole ad squad list look like one record, so result_fields dropped every ad squad.
const gatewayContainers: Record<string, Set<string>> = {
  snapchat_native_action: new Set([
    ...baseContainers,
    'adsquads',
    'adsquad',
    'media',
    'pixels',
    'pixel',
    'segments',
    'segment',
    'organization',
    'fundingsources',
    'fundingsource',
    'billingcenters',
    'billingcenter',
    'members',
    'member',
    'roles',
    'role',
    'catalogs',
    'catalog',
    'product_sets',
    'product_set',
    'product_feeds',
    'product_feed',
    'lead_generation_forms',
    'lead_generation_form',
  ]),
};
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
export function responseControls(gateway: string, action: Action, input: JsonObject): ResponseControls | undefined {
  const alias = !nativeFields(gateway, action) ? input.fields : undefined;
  assertSameAlias(input.result_fields, alias, 'result_fields/fields');
  const fields = input.result_fields ?? alias;
  // A list of paths is an array of text; anything else is told so, by example (a client that cannot type the argument sends it as text).
  // r25-violations-waves-3d: every broken rule at once; the path rule reads the list the first rule accepted.
  const set = violationSet('INVALID_PARAMETER', [], true);
  if (
    set.rule('result_fields', () => {
      if (fields !== undefined && !Array.isArray(fields))
        throw new MirrorError(
          'INVALID_PARAMETER',
          'result_fields must be an array of field paths, for example [\"campaign.name\"].',
        );
    })
  )
    set.rule('result_fields', () => {
      if (
        fields !== undefined &&
        fields.some(
          (f: unknown) =>
            typeof f !== 'string' ||
            !f ||
            f.split('.').some((p: string) => !p || ['__proto__', 'prototype', 'constructor'].includes(p)),
        )
      )
        throw new MirrorError('INVALID_PARAMETER', 'result_fields must contain nonempty field paths.');
    });
  set.rule('max_items', () => {
    if (
      input.max_items !== undefined &&
      (!Number.isInteger(input.max_items) || input.max_items < 1 || input.max_items > 10000)
    )
      throw new MirrorError('INVALID_PARAMETER', 'max_items must be an integer from 1 to 10000.');
  });
  set.rule('compact', () => {
    if (input.compact !== undefined && typeof input.compact !== 'boolean')
      throw new MirrorError('INVALID_PARAMETER', 'compact must be boolean.');
  });
  set.done();
  return fields?.length || input.max_items !== undefined || input.compact
    ? {
        ...(fields?.length ? {fields} : {}),
        ...(input.max_items !== undefined ? {maxItems: input.max_items} : {}),
        compact: input.compact === true,
      }
    : undefined;
}
function failure(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(failure);
  if (!object(value)) return false;
  return Object.entries(value).some(
    ([k, v]) =>
      (/error|fail/i.test(k) && v !== null && v !== false && v !== '' && (!Array.isArray(v) || v.length > 0)) ||
      (/^(?:is_)?success$/.test(k) && v === false) ||
      (/status$/i.test(k) && typeof v === 'string' && /error|fail|partial/i.test(v)) ||
      (typeof v === 'object' && failure(v)),
  );
}
function hasField(value: JsonObject, fields: string[]): boolean {
  return fields.some(path => {
    let source: unknown = value;
    for (const key of path.split('.')) {
      if (!object(source) || !Object.hasOwn(source, key)) return false;
      source = source[key];
    }
    return true;
  });
}
function select(value: JsonObject, fields: string[]): JsonObject {
  const out: JsonObject = {};
  for (const path of fields) {
    const parts = path.split('.');
    let source: any = value,
      target = out;
    for (let i = 0; i < parts.length; i++) {
      const key = parts[i]!;
      if (!object(source) || !Object.hasOwn(source, key)) break;
      if (i === parts.length - 1) {
        target[key] = source[key];
        break;
      }
      source = source[key];
      if (!object(source)) break;
      target = target[key] ??= {};
    }
  }
  for (const [key, v] of Object.entries(value)) if (metadata.test(key) || failure(v)) out[key] = v;
  return out;
}
/** Shapes successful records after pagination/ownership checks. Diagnostic subtrees are immutable. */
export function projectResponse(
  data: unknown,
  controls?: ResponseControls,
  gateway?: string,
): {data: unknown; truncated: boolean} {
  if (!controls) return {data, truncated: false};
  let truncated = false;
  const containers = gatewayContainers[gateway ?? ''] ?? baseContainers,
    structural = controls.shape === 'structural' && !gatewayContainers[gateway ?? ''];
  // By shape (v2): a container holds a list or an envelope; the root of a response that holds lists of objects and names no
  // identity of its own (a record has an id, a name, a resource name) is an envelope, whatever its lists are called.
  const holdsList = (v: JsonObject): boolean => Object.values(v).some(x => Array.isArray(x) && x.some(object)),
    holdsRows = (v: unknown): boolean => Array.isArray(v) || (object(v) && isEnvelope(v, false)),
    identity = ['id', 'name', 'resourceName', 'resource_name', 'urn'],
    isEnvelope = (value: JsonObject, root: boolean): boolean =>
      structural
        ? Object.keys(value).some(
            // `data` holding a list under a name we do not know ({data:{pixels:[…]}}) still holds the rows.
            k =>
              containers.has(k) && (holdsRows(value[k]) || (k === 'data' && object(value[k]) && holdsList(value[k]))),
          ) ||
          (root &&
            !identity.some(k => k in value) &&
            Object.values(value).some(v => Array.isArray(v) && v.some(x => object(x) || Array.isArray(x))))
        : Object.keys(value).some(k => containers.has(k) && typeof value[k] === 'object');
  // 'lists' (the v2 default) compacts a response that is a list of rows and leaves a single record as it is.
  const compactOn =
    controls.compact === true ||
    (controls.compact === 'lists' && (Array.isArray(data) || (object(data) && isEnvelope(data, true))));
  function visit(value: unknown, record = false, projectRecords = true, root = false): unknown {
    if (Array.isArray(value)) {
      const rows = value.filter((v, i) => {
        if (controls!.maxItems === undefined || i < controls!.maxItems || failure(v)) return true;
        truncated = true;
        return false;
      });
      return rows.map(v => (failure(v) ? v : visit(v, true, projectRecords)));
    }
    if (!object(value)) return value;
    // A container with some failed children still allows shaping its successful siblings.
    // An object that has none of the requested fields but holds lists of objects under names we do not know (TikTok's
    // pixel list: {pixels:[…], page_info}) is an envelope: its lists are the rows. Projecting it as one record dropped them all.
    const unknownRows =
      projectRecords && !!controls!.fields && record && !isEnvelope(value, root) && !hasField(value, controls!.fields)
        ? Object.keys(value).filter(
            k => !metadata.test(k) && Array.isArray(value[k]) && (value[k] as unknown[]).some(object),
          )
        : [];
    const envelope = isEnvelope(value, root) || unknownRows.length > 0;
    if (!envelope && failure(value)) return value;
    const didProject = projectRecords && !!controls!.fields && record && !envelope;
    const selected = didProject ? select(value, controls!.fields!) : value;
    const out: JsonObject = {};
    for (const [key, v] of Object.entries(selected)) {
      if (metadata.test(key) || (failure(v) && !containers.has(key) && !unknownRows.includes(key))) {
        out[key] = v;
        continue;
      }
      const shaped = visit(v, containers.has(key) || unknownRows.includes(key), projectRecords && !didProject);
      if (compactOn && (shaped === null || shaped === '' || (object(shaped) && !Object.keys(shaped).length))) continue;
      out[key] = shaped;
    }
    return out;
  }
  return {data: visit(data, true, true, true), truncated};
}
