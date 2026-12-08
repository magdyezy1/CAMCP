import {pinnedJson} from './pinned-json.js';
import type {Action} from './types.js';

/**
 * Google Merchant Center's actions (R2.5 M15): every method of the 14 pinned Merchant API Discovery documents
 * (.mirror/VENDOR/merchant-<api>-<version>.json: twelve v1 sub-APIs and the v1alpha reviews and product studio),
 * turned into one action each by this module alone. A leaf: it imports no provider module, so the compiler, the
 * adapter and the tests all read one table. AMCP's gateway is read-only for this provider (owner question 7: writes
 * wait for a separate yes), so each method has a class that says what AMCP does with it:
 * - read: a GET, or one of the three POSTs that only read (a report query and the two issue renderers);
 * - discovery: a read that lists accounts across the login (accounts.list, accounts.listSubaccounts and the GCP
 *   registration lookup), which the website's Connections page runs and no one bound account may;
 * - write: every other POST, PATCH and DELETE, listed and described but never run;
 * - generative: the product studio's text and image generation, decided together with writes.
 */
export const merchantGateway = 'google_merchant_native_action';
/** One host serves every sub-API; the sub-API and its version are the first two path segments. */
export const merchantOrigin = 'https://merchantapi.googleapis.com';
export const merchantEvidence = 'INDEPENDENT_MERCHANT_API_EXTENSION';

export type MerchantClass = 'read' | 'discovery' | 'write' | 'generative';

export interface MerchantParameter {
  readonly name: string;
  readonly location: 'path' | 'query';
  readonly type: string;
  readonly format?: string;
  readonly required: boolean;
  /** A path parameter's documented pattern, which the whole resource name must match. */
  readonly pattern?: string;
  readonly values?: readonly string[];
}
export interface MerchantField {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly values?: readonly string[];
}
export interface MerchantMethod {
  /** AMCP's action name: Google's method id without `merchantapi.`, its dots as underscores. */
  readonly name: string;
  /** Google's method id without `merchantapi.` (accounts.products.get). */
  readonly id: string;
  readonly api: string;
  readonly version: string;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** The path template with its leading slash, a `{+name}` for each resource name: /products/v1/{+name}. */
  readonly template: string;
  readonly summary: string;
  readonly parameters: readonly MerchantParameter[];
  /** The request message's name and its top-level fields, for a method that takes a body. */
  readonly body?: {readonly schema: string; readonly fields: readonly MerchantField[]};
  readonly kind: MerchantClass;
  /** Whether the path names an account (accounts/{id}); false for the two terms of service reads. */
  readonly scoped: boolean;
}

interface DiscoveryParameter {
  type?: string;
  format?: string;
  location?: string;
  required?: boolean;
  pattern?: string;
  enum?: string[];
  description?: string;
}
interface DiscoveryProperty {
  type?: string;
  format?: string;
  enum?: string[];
  description?: string;
  $ref?: string;
}
interface DiscoveryMethod {
  id: string;
  path: string;
  httpMethod: string;
  description?: string;
  parameters?: Record<string, DiscoveryParameter>;
  request?: {$ref?: string};
}
interface DiscoveryResource {
  methods?: Record<string, DiscoveryMethod>;
  resources?: Record<string, DiscoveryResource>;
}
interface MerchantDocument {
  document: {
    resources?: Record<string, DiscoveryResource>;
    schemas?: Record<string, {properties?: Record<string, DiscoveryProperty>}>;
  };
}

/**
 * The pinned documents, each read where it is named (tests/runtime-image-files.test.mjs finds a literal path only, and
 * holds each one in the runtime image). Read lazily: the registry loads this module for every process.
 */
const documents: readonly (readonly [string, string, () => MerchantDocument])[] = [
  ['accounts', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-accounts-v1.json')],
  ['conversions', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-conversions-v1.json')],
  ['datasources', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-datasources-v1.json')],
  ['inventories', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-inventories-v1.json')],
  ['issueresolution', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-issueresolution-v1.json')],
  ['lfp', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-lfp-v1.json')],
  ['notifications', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-notifications-v1.json')],
  ['ordertracking', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-ordertracking-v1.json')],
  ['products', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-products-v1.json')],
  [
    'productstudio',
    'v1alpha',
    () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-productstudio-v1alpha.json'),
  ],
  ['promotions', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-promotions-v1.json')],
  ['quota', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-quota-v1.json')],
  ['reports', 'v1', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-reports-v1.json')],
  ['reviews', 'v1alpha', () => pinnedJson<MerchantDocument>('.mirror/VENDOR/merchant-reviews-v1alpha.json')],
];
/** The reads that list accounts across the login, which the website's discovery runs (by Google's method id). */
const discoveryOnly: ReadonlySet<string> = new Set([
  'accounts.list',
  'accounts.listSubaccounts',
  'accounts.developerRegistration.getAccountForGcpRegistration',
]);
/**
 * The POSTs that only read. A report query (Google's documented way to read product statuses and performance), and the
 * two renderers that turn an account's or a product's issues into the text Merchant Center shows; neither changes the
 * account (their request bodies hold only rendering options).
 */
const postReads: ReadonlySet<string> = new Set([
  'accounts.reports.search',
  'issueresolution.renderaccountissues',
  'issueresolution.renderproductissues',
]);

const link = /\[([^\]]*)\]\([^)]*\)/g;
/** The first sentence of Google's description, its links as their text. */
function summarize(text: string | undefined, id: string): string {
  const plain = (text ?? '').replace(link, '$1').replace(/\s+/g, ' ').trim();
  return ((plain.split(/(?<=[.!?])\s/)[0] ?? '') || id).slice(0, 220);
}
const requiredText = (description: string | undefined) => /^Required\b/.test(description ?? '');
function fieldsOf(document: MerchantDocument['document'], schema: string): MerchantField[] {
  return Object.entries(document.schemas?.[schema]?.properties ?? {}).map(([name, p]) => ({
    name,
    type: p.type ?? (p.$ref ? 'object' : 'string'),
    required: requiredText(p.description),
    ...(p.enum ? {values: [...p.enum]} : {}),
  }));
}
function kindOf(api: string, id: string, method: string): MerchantClass {
  if (api === 'productstudio') return 'generative';
  if (discoveryOnly.has(id)) return 'discovery';
  return method === 'GET' || postReads.has(id) ? 'read' : 'write';
}

function load(): readonly MerchantMethod[] {
  const methods: MerchantMethod[] = [];
  for (const [api, version, read] of documents) {
    const {document} = read(),
      walk = (resources: Record<string, DiscoveryResource> | undefined): void => {
        for (const resource of Object.values(resources ?? {})) {
          for (const found of Object.values(resource.methods ?? {})) {
            const id = found.id.replace(/^merchantapi\./, ''),
              http = found.httpMethod;
            if (http !== 'GET' && http !== 'POST' && http !== 'PATCH' && http !== 'DELETE')
              throw new Error('Merchant method ' + id + ' has an unexpected HTTP method.');
            if (!found.path.startsWith(api + '/' + version + '/'))
              throw new Error('Merchant method ' + id + ' is not under ' + api + '/' + version + '.');
            const parameters = Object.entries(found.parameters ?? {})
              .map(([name, p]): MerchantParameter => {
                if (p.location !== 'path' && p.location !== 'query')
                  throw new Error('Merchant method ' + id + ' has a parameter outside the path and query.');
                return {
                  name,
                  location: p.location,
                  type: p.type ?? 'string',
                  ...(p.format ? {format: p.format} : {}),
                  required: p.required === true || requiredText(p.description),
                  ...(p.pattern ? {pattern: p.pattern} : {}),
                  ...(p.enum ? {values: [...p.enum]} : {}),
                };
              })
              .sort(
                (a, b) => Number(b.location === 'path') - Number(a.location === 'path') || a.name.localeCompare(b.name),
              );
            for (const [, name] of found.path.matchAll(/\{\+?([^{}]+)\}/g))
              if (!parameters.some(p => p.location === 'path' && p.name === name))
                throw new Error('Merchant method ' + id + ' has a path name {' + name + '} with no parameter.');
            const schema = found.request?.$ref;
            methods.push({
              name: id.replaceAll('.', '_'),
              id,
              api,
              version,
              method: http,
              template: '/' + found.path,
              summary: summarize(found.description, id),
              parameters,
              ...(schema ? {body: {schema, fields: fieldsOf(document, schema)}} : {}),
              kind: kindOf(api, id, http),
              scoped: parameters.some(p => p.location === 'path' && p.pattern?.startsWith('^accounts/') === true),
            });
          }
          walk(resource.resources);
        }
      };
    walk(document.resources);
  }
  checkMerchantMethods(methods);
  return Object.freeze(methods);
}
/** The load-time checks, as the registries make: one action per name, and each id this module classifies exists. */
export function checkMerchantMethods(methods: readonly MerchantMethod[]): void {
  const names = new Set<string>();
  for (const m of methods) {
    if (names.has(m.name)) throw new Error('Two Merchant methods are named ' + m.name + '.');
    names.add(m.name);
  }
  for (const id of discoveryOnly)
    if (!methods.some(m => m.id === id && m.method === 'GET')) throw new Error('No Merchant GET method ' + id + '.');
  for (const id of postReads)
    if (!methods.some(m => m.id === id && m.method === 'POST')) throw new Error('No Merchant POST method ' + id + '.');
}
let loaded: readonly MerchantMethod[] | undefined;
/** Every Merchant API method, in the order of the pinned documents. */
export function merchantMethods(): readonly MerchantMethod[] {
  return (loaded ??= load());
}
let byName: ReadonlyMap<string, MerchantMethod> | undefined;
/** The method an action name stands for, or undefined. */
export function merchantMethod(name: unknown): MerchantMethod | undefined {
  byName ??= new Map<string, MerchantMethod>(merchantMethods().map(m => [m.name, m]));
  return typeof name === 'string' ? byName.get(name) : undefined;
}

/** Why AMCP does not run a class of method, as the refusal and DESCRIBE_ACTION say it. */
export const merchantRefusals: Readonly<Record<'write' | 'generative' | 'discovery', string>> = Object.freeze({
  write:
    "AMCP's Merchant Center gateway reads only: writes wait for the owner's separate approval, so this action is listed and described but never run.",
  generative:
    'Generative (the product studio creates text and images): decided together with writes, so this action is listed and described but never run.',
  discovery:
    'Discovery only: this lists accounts across the login, which one bound account cannot reach. The AMCP website (Connections) runs it and binds the accounts the person selects; list_accounts shows the bound ones.',
});

/** The method's row of the catalog: its route and class, with the parameters a caller supplies. */
export function merchantAction(m: MerchantMethod): Action {
  const runs = m.kind === 'read';
  return {
    name: m.name,
    canonical_name: m.name,
    aliases: [],
    method: m.method,
    path: merchantOrigin + m.template,
    // A discovery read is a GET and says so; whether AMCP runs it is the ledger's judgment (an unqualified read).
    read_only: m.kind === 'read' || m.kind === 'discovery',
    destructive: m.method === 'DELETE',
    required: [
      ...m.parameters.filter(p => p.required).map(p => p.name),
      ...(m.body?.fields.filter(f => f.required).map(f => 'payload.' + f.name) ?? []),
    ],
    path_parameters: m.parameters.filter(p => p.location === 'path').map(p => p.name),
    gateway: merchantGateway,
    evidence: merchantEvidence,
    raw: {
      name: m.name,
      method: m.method,
      path: m.template,
      api: m.api,
      api_version: m.version,
      read_only: m.kind === 'read' || m.kind === 'discovery',
      class: m.kind,
      runs,
      ...(m.body ? {request: m.body.schema} : {}),
      summary: m.summary,
    },
  };
}
let actions: Action[] | undefined;
/** The 136 actions, one per method of the pinned documents. */
export function merchantActions(): Action[] {
  return (actions ??= merchantMethods().map(merchantAction));
}
