import type {CompiledRequest, JsonObject, ToolDefinition} from './types.js';
import {MirrorError} from './errors.js';
import {familyCodeError, type OneCodeRefusal} from './family-kit.js';
import {nameCandidates, searchTerm} from './name-candidates.js';
import {guardInput} from './security.js';
import {violationSet} from './violation-set.js';
import {
  merchantEvidence,
  merchantGateway,
  merchantMethod,
  merchantMethods,
  merchantOrigin,
  merchantRefusals,
  type MerchantField,
  type MerchantMethod,
  type MerchantParameter,
} from './google-merchant-actions.js';

/**
 * Google Merchant Center's tool and request compiler (R2.5 M15, read only): AMCP's own contract, outside the captured
 * denominator, over the actions of src/google-merchant-actions.ts. A read compiles to its versioned route on
 * merchantapi.googleapis.com. Every other action is refused here, before any plan exists, so that prepare, a dry run, a
 * direct execute and an inspect refuse it alike and nothing is saved or sent (owner question 7: writes wait for a separate
 * yes). The one OAuth scope of the API covers reads and writes, so this refusal, not the scope, keeps the gateway read only.
 */
export const merchantTool: ToolDefinition = {
  name: merchantGateway,
  mode: 'direct',
  schema_evidence: merchantEvidence,
  description:
    'Google Merchant Center (Merchant API v1), read only: products and their statuses, data sources, account and product issues, programs, regions, shipping and return settings, and reports. LIST_ACTIONS / DESCRIBE_ACTION list every action; account_id fills the account name of path_params. accounts_reports_search runs a Merchant Query Language query (FROM product_view reads product status and issues). Write actions are listed but refused with MERCHANT_WRITES_NOT_ENABLED. Independent AMCP extension.',
  inputSchema: {
    type: 'object',
    required: ['action'],
    properties: {
      action: {type: 'string'},
      account_id: {type: 'string', pattern: '^[1-9][0-9]*$'},
      connection_id: {type: 'string'},
      path_params: {
        type: 'object',
        description: 'The resource names of the path, by name (accounts/{id}/products/{id}).',
      },
      query: {type: 'object', description: 'Query parameters such as pageSize and pageToken.'},
      payload: {type: 'object', description: 'The request body of a report query or an issue renderer.'},
      aggregate_pages: {type: 'boolean', description: 'Follow nextPageToken and merge the pages, up to max_pages.'},
      max_pages: {type: 'integer', minimum: 1, maximum: 100},
      search: {type: 'string'},
      target_action: {type: 'string'},
      limit: {type: 'integer', minimum: 1, maximum: 100},
      offset: {type: 'integer', minimum: 0},
      read_only: {type: 'boolean'},
    },
    additionalProperties: false,
  },
  help: {
    qualification:
      'Independent Merchant API implementation; local contract tests do not establish vendor approval, and Google may require a Merchant API developer registration of the Cloud project.',
    guidance_uri: 'amcp://guides/dv360-and-measurement',
  },
};

const fail: OneCodeRefusal = familyCodeError('INVALID_MERCHANT_REQUEST');
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const int32 = 2147483647;
/** The listing controls of LIST_ACTIONS and DESCRIBE_ACTION, which no action call takes. */
const listingControls = ['search', 'target_action', 'limit', 'offset', 'read_only'];

/** The names an action may be called by, for a refusal's suggestions. */
const actionNames = () => merchantMethods().map(m => m.name);
function unknownAction(value: unknown): never {
  const name = typeof value === 'string' ? value : undefined;
  throw new MirrorError('UNKNOWN_ACTION', 'Unknown Merchant Center action. Use LIST_ACTIONS.', {
    field: 'action',
    gateway: merchantGateway,
    ...(name ? nameCandidates(name, actionNames()) : {}),
    list_call: {
      tool: merchantGateway,
      arguments: {action: 'LIST_ACTIONS', ...(name ? {search: searchTerm(name)} : {}), limit: 20},
    },
  });
}

function accountId(v: unknown): void {
  if (typeof v !== 'string' || !/^[1-9][0-9]*$/.test(v) || v.length > 19 || BigInt(v) > 9223372036854775807n)
    fail('account_id must be a positive Merchant Center account ID, supplied as a string of digits.');
}

/** A resource name's shape as the documented pattern says it: accounts/{id}/products/{id}. */
export const merchantShape = (pattern?: string) => (pattern ?? '').replace(/^\^|\$$/g, '').replaceAll('[^/]+', '{id}');
/** The pattern of a name that holds nothing but the account (^accounts/[^/]+/businessInfo$): AMCP fills it from account_id. */
const accountOnly = /^\^accounts\/\[\^\/\]\+((?:\/[A-Za-z]+)*)\$$/;
/** Whether account_id alone fills this path parameter. */
export const merchantFilled = (p: MerchantParameter) => accountOnly.test(p.pattern ?? '');
function filledName(p: MerchantParameter, account: unknown): string | undefined {
  const tail = accountOnly.exec(p.pattern ?? '')?.[1];
  return typeof account === 'string' && tail !== undefined ? 'accounts/' + account + tail : undefined;
}
/** What a name's segment may not hold: a control character, a backslash, a query or fragment mark, a percent sign (no encoded dots or slashes). */
const unsafeSegment = /[\u0000-\u001f\u007f\\?#%]/;

function pathValue(p: MerchantParameter, given: unknown, account: unknown): string {
  const value = given ?? filledName(p, account),
    shape = merchantShape(p.pattern);
  if (value === undefined)
    fail(
      p.name +
        ' is required: the resource name ' +
        shape +
        (p.pattern?.startsWith('^accounts/')
          ? ' (account_id fills the account part of a name that holds nothing else).'
          : '.'),
      {parameter: p.name, shape},
    );
  if (typeof value !== 'string' || value.length > 1024 || (p.pattern && !new RegExp(p.pattern).test(value)))
    fail(p.name + ' must be a resource name shaped ' + shape + '.', {parameter: p.name, shape});
  if (value.split('/').some(s => !s || s === '.' || s === '..' || unsafeSegment.test(s)))
    fail(
      p.name +
        ' holds a segment AMCP does not send: empty, a dot segment, or a control, backslash, ?, # or % character.',
      {
        parameter: p.name,
      },
    );
  return value;
}

function queryValue(p: MerchantParameter, value: unknown): void {
  const name = 'query.' + p.name;
  if (p.values) {
    if (typeof value !== 'string' || !p.values.includes(value))
      fail(name + ' must be one of the documented values.', {parameter: p.name, allowed: p.values});
  } else if (p.type === 'integer') {
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > int32)
      fail(name + ' must be a whole number from 0 to ' + int32 + '.', {parameter: p.name});
  } else if (p.type === 'boolean') {
    if (typeof value !== 'boolean') fail(name + ' must be true or false.', {parameter: p.name});
  } else if (p.format === 'int64') {
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value))
      fail(name + ' must be an ID supplied as a string of digits.', {parameter: p.name});
  } else if (typeof value !== 'string' || !value || value.length > 4096)
    fail(name + ' must be a non-empty string of at most 4096 characters.', {parameter: p.name});
}

/** The request body of a read that takes one, judged by its documented fields. */
function bodyField(m: MerchantMethod, field: MerchantField, value: unknown): void {
  const name = 'payload.' + field.name;
  if (field.values) {
    if (typeof value !== 'string' || !field.values.includes(value))
      fail(name + ' must be one of the documented values.', {parameter: field.name, allowed: field.values});
  } else if (field.type === 'integer') {
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > int32)
      fail(name + ' must be a whole number from 1 to ' + int32 + '.', {parameter: field.name});
  } else if (field.type === 'string') {
    if (typeof value !== 'string' || !value || value.length > 20000)
      fail(name + ' must be a non-empty string of at most 20000 characters.', {parameter: field.name});
  } else fail(name + ' is not a field AMCP sends for ' + m.name + '.', {parameter: field.name});
}

function expand(template: string, resolved: Record<string, string>): string {
  return template.replace(/\{(\+?)([^{}]+)\}/g, (_all, plus: string, name: string) => {
    const value = resolved[name] as string;
    return plus ? value.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(value);
  });
}

export function compileMerchant(input: JsonObject): CompiledRequest {
  guardInput(input);
  const m = merchantMethod(input.action);
  if (!m) unknownAction(input.action);
  if (m.kind === 'write' || m.kind === 'generative')
    throw new MirrorError(
      'MERCHANT_WRITES_NOT_ENABLED',
      merchantRefusals[m.kind],
      {gateway: merchantGateway, action: m.name, method: m.method, class: m.kind},
      403,
    );
  if (m.kind === 'discovery')
    throw new MirrorError(
      'MERCHANT_DISCOVERY_ONLY',
      merchantRefusals.discovery,
      {gateway: merchantGateway, action: m.name, class: m.kind},
      403,
    );
  // The account selection is the access boundary: it stays first and alone, as the other families judge it.
  if (input.account_id !== undefined) accountId(input.account_id);
  const set = violationSet('INVALID_MERCHANT_REQUEST', [], true);
  for (const key of listingControls)
    if (input[key] !== undefined)
      set.rule(key, () =>
        fail(
          key + ' belongs to LIST_ACTIONS and DESCRIBE_ACTION; page a list with query.pageSize and query.pageToken.',
        ),
      );
  const bags = {path_params: input.path_params ?? {}, query: input.query ?? {}, payload: input.payload ?? {}};
  for (const [bag, value] of Object.entries(bags))
    if (!object(value)) set.rule(bag, () => fail(bag + ' must be a JSON object.'));
  if (!object(bags.path_params) || !object(bags.query) || !object(bags.payload)) return set.done() as never;
  const pathParams = bags.path_params,
    queryBag = bags.query,
    payload = bags.payload;
  // The path: each resource name of the template, judged against its documented pattern.
  const declared = m.parameters.filter(p => p.location === 'path'),
    resolved: Record<string, string> = {};
  for (const key of Object.keys(pathParams))
    if (!declared.some(p => p.name === key))
      set.rule('path_params.' + key, () =>
        fail('Unsupported path parameter: ' + key, {allowed: declared.map(p => p.name)}),
      );
  for (const p of declared)
    set.rule('path_params.' + p.name, () => {
      resolved[p.name] = pathValue(
        p,
        Object.hasOwn(pathParams, p.name) ? pathParams[p.name] : undefined,
        input.account_id,
      );
    });
  // The query: only the parameters the method documents.
  const queryParams = m.parameters.filter(p => p.location === 'query'),
    query: JsonObject = {};
  for (const key of Object.keys(queryBag))
    set.rule('query.' + key, () => {
      const p = queryParams.find(q => q.name === key);
      if (!p) fail('Unsupported query parameter: ' + key, {allowed: queryParams.map(q => q.name)});
      queryValue(p, queryBag[key]);
      query[key] = queryBag[key];
    });
  for (const p of queryParams)
    if (p.required && queryBag[p.name] === undefined)
      set.rule('query.' + p.name, () => fail('Missing query.' + p.name, {parameter: p.name}));
  // The body: a read that takes one (a report query, an issue renderer) is judged by its documented fields.
  let body: JsonObject | undefined;
  if (!m.body) {
    if (Object.keys(payload).length) set.rule('payload', () => fail(m.name + ' takes no payload.'));
  } else {
    body = {};
    for (const key of Object.keys(payload))
      set.rule('payload.' + key, () => {
        const field = m.body!.fields.find(f => f.name === key);
        if (!field) fail('Unsupported payload field: ' + key, {allowed: m.body!.fields.map(f => f.name)});
        bodyField(m, field, payload[key]);
        body![key] = payload[key];
      });
    for (const f of m.body.fields)
      if (f.required && payload[f.name] === undefined)
        set.rule('payload.' + f.name, () => fail('Missing payload.' + f.name, {parameter: f.name}));
  }
  set.done();
  return {
    gateway: merchantGateway,
    action: m.name,
    method: m.method,
    path: expand(m.template, resolved),
    pathTemplate: m.template,
    origin: merchantOrigin,
    query,
    ...(body ? {body} : {}),
    headers: {},
    readOnly: true,
    destructive: false,
    requiresConfirmation: false,
    accountId: input.account_id,
    evidence: merchantEvidence,
    warnings: [],
  };
}

const templateShapes = new Map<string, RegExp>();
/** Whether a path is the template's, with any non-empty value in place of each resource name (the ledger's concrete plans use 123). */
function onTemplate(template: string, path: string): boolean {
  let shape = templateShapes.get(template);
  if (!shape) {
    const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    shape = new RegExp(
      '^' +
        template
          .split(/\{\+?[^{}]+\}/)
          .map(literal)
          .join('[^?#]+') +
        '$',
    );
    templateShapes.set(template, shape);
  }
  return shape.test(path);
}
/** Read classification comes from the independent method + path contract: a read-class action on its exact versioned route. */
export function merchantRead(plan: CompiledRequest): boolean {
  const m = merchantMethod(plan.action);
  return (
    !!m &&
    m.kind === 'read' &&
    plan.method === m.method &&
    plan.origin === merchantOrigin &&
    onTemplate(m.template, plan.path)
  );
}
/** A read that names no account (the terms of service): ScopeGuard has no account to compare, so the route itself is the scope. */
export function merchantGlobalRead(plan: CompiledRequest): boolean {
  const m = merchantMethod(plan.action);
  return !!m && !m.scoped && merchantRead(plan);
}
