import type {CatalogHooks, ProviderHooks} from './provider-adapter.js';
import type {Action, Catalog, CompiledRequest, JsonObject, ToolDefinition} from './types.js';
import {MirrorError} from './errors.js';
import {nameCandidates, searchTerm} from './name-candidates.js';
import {usageNotExposed} from './provider-usage.js';
import {googleInvalidArgument, googleRpcTokens} from './google-rpc-errors.js';
import {errorObject} from './provider-error-core.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';
import {
  merchantActions,
  merchantGateway,
  merchantMethod,
  merchantOrigin,
  merchantRefusals,
  type MerchantMethod,
} from './google-merchant-actions.js';
import {
  compileMerchant,
  merchantFilled,
  merchantGlobalRead,
  merchantRead,
  merchantShape,
  merchantTool,
} from './google-merchant-native.js';

/**
 * Google Merchant Center's provider hooks (R2.5 M15; registered in src/provider-hooks.ts). Read only: its tool and catalog
 * are AMCP's own contracts over the pinned Merchant API documents (src/google-merchant-actions.ts), so its help is those
 * contracts, and amcp_tool_help takes only its gateway and an operation name for it. Its requests are compiled by
 * src/google-merchant-native.ts, which refuses every write before a plan exists.
 */
const merchantCatalog: CatalogHooks = Object.freeze({
  own: (): {tool: ToolDefinition; catalog: Catalog} => ({
    tool: merchantTool,
    catalog: {
      gateway: merchantGateway,
      mode: 'direct',
      api_version: 'v1',
      reported_total: null,
      captured: 0,
      complete: false,
      denominator_kind: 'LIST_ACTIONS',
      actions: merchantActions(),
      gaps: ['Independent extension; not part of the captured AMCP denominator.'],
    },
  }),
  helpArguments(input: JsonObject) {
    if (
      Object.keys(input).some(k => !['gateway', 'operation'].includes(k)) ||
      (input.operation !== undefined && typeof input.operation !== 'string')
    )
      throw new MirrorError('INVALID_ARGUMENT', 'Invalid Merchant Center help arguments.');
  },
  // r25-toolhelp-enum: the frozen amcp_tool_help schema does not list this gateway, so its help is its own discovery.
  helpCall: (operation?: string) => ({
    tool: merchantGateway,
    arguments:
      operation === undefined ? {action: 'LIST_ACTIONS'} : {action: 'DESCRIBE_ACTION', target_action: operation},
  }),
  help(input: JsonObject, tool: ToolDefinition, schema: () => JsonObject) {
    const actions = merchantActions();
    if (input.operation) {
      const action = actions.find(a => a.name === input.operation);
      if (!action)
        throw new MirrorError('UNKNOWN_OPERATION', 'Unknown Merchant Center operation. Use LIST_ACTIONS.', {
          field: 'operation',
          gateway: merchantGateway,
          ...nameCandidates(
            input.operation,
            actions.map(a => a.name),
          ),
          list_call: {
            tool: merchantGateway,
            arguments: {action: 'LIST_ACTIONS', search: searchTerm(input.operation)},
          },
        });
      return structuredClone(action);
    }
    return {
      ...structuredClone(tool.help),
      inputSchema: schema(),
      amcp_actions: actions.map(a => ({
        action: a.name,
        method: a.method,
        path: a.path,
        read_only: a.read_only,
        class: a.raw.class,
      })),
    };
  },
});

/**
 * The one worked report query (owner brief): product status and issues from product_view, which is where Merchant Center keeps
 * them. Its shape comes from Google's Merchant Query Language guide and the pinned reports document's ProductView fields (tests
 * hold every selected field there); it has not been run against a live account, and says so.
 */
const productViewQuery =
  "SELECT id, offer_id, title, aggregated_reporting_context_status, item_issues FROM product_view WHERE aggregated_reporting_context_status = 'NOT_ELIGIBLE_OR_DISAPPROVED'";
export const merchantReportExample = Object.freeze({
  action: 'accounts_reports_search',
  account_id: '1234567890',
  payload: Object.freeze({query: productViewQuery, pageSize: 100}),
});

/** A call of the action as AMCP takes it, with placeholders where a value is the caller's: never a live account's ID. */
function exampleCall(m: MerchantMethod): JsonObject {
  const names = m.parameters
    .filter(p => p.location === 'path' && !merchantFilled(p))
    .map((p): [string, string] => {
      const shape = merchantShape(p.pattern);
      return [
        p.name,
        shape.startsWith('accounts/') ? shape.replace('{id}', '1234567890').replaceAll('{id}', '<id>') : shape,
      ];
    });
  return {
    action: m.name,
    ...(m.scoped ? {account_id: '1234567890'} : {}),
    ...(names.length ? {path_params: Object.fromEntries(names)} : {}),
    ...(m.parameters.some(p => p.location === 'query' && p.name === 'pageSize') ? {query: {pageSize: 100}} : {}),
  };
}

/** DESCRIBE_ACTION's answer for a Merchant action: its route and class, what it takes, and why it is refused when it is. */
function describeMerchant(action: Action): JsonObject | undefined {
  const m = merchantMethod(action.name);
  if (!m) return undefined;
  const path = m.parameters.filter(p => p.location === 'path'),
    query = m.parameters.filter(p => p.location === 'query'),
    refusal =
      m.kind === 'read'
        ? undefined
        : {
            code: m.kind === 'discovery' ? 'MERCHANT_DISCOVERY_ONLY' : 'MERCHANT_WRITES_NOT_ENABLED',
            reason: merchantRefusals[m.kind],
          };
  return {
    success: true,
    ...structuredClone(action.raw),
    path_params: path.map(p => ({
      name: p.name,
      required: p.required,
      shape: merchantShape(p.pattern),
      ...(merchantFilled(p) ? {filled_from_account_id: true} : {}),
    })),
    ...(query.length
      ? {
          query: query.map(p => ({
            name: p.name,
            type: p.type,
            required: p.required,
            ...(p.values ? {allowed: p.values} : {}),
          })),
        }
      : {}),
    ...(m.body
      ? {
          payload: {
            request: m.body.schema,
            fields: m.body.fields.map(f => ({
              name: f.name,
              type: f.type,
              required: f.required,
              ...(f.values ? {allowed: f.values} : {}),
            })),
          },
        }
      : {}),
    ...(refusal
      ? {refused: refusal}
      : {
          example: m.name === merchantReportExample.action ? structuredClone(merchantReportExample) : exampleCall(m),
          ...(m.name === merchantReportExample.action
            ? {
                notes: [
                  'The query language reads one report table per query; product_view holds each product with its status and item_issues.',
                  'The example is shaped from Google’s Merchant Query Language guide and has not been run against a live account.',
                  'Page a long report with payload.pageToken from the previous answer’s nextPageToken, or aggregate_pages.',
                ],
              }
            : {}),
        }),
    mirror_evidence:
      'Independent AMCP extension from the pinned Merchant API Discovery document, read only; not verified against the live API.',
  };
}

/**
 * Google answers a v1alpha method that its caller's Cloud project may not use with PERMISSION_DENIED and an ErrorInfo that names
 * the service and the v1alpha method (google.rpc.ErrorInfo metadata). The answer is Google's limit on the project, not a fault of
 * the request, so it is its own code and is never retried. The shape is unverified against a live answer (the pinned documents do
 * not show errors): an answer that does not match falls through to the generic classification.
 */
function alphaNotAllowlisted(input: ProviderErrorInput, {base}: ProviderErrorContext): ProviderErrorClass | undefined {
  if (input.inBody || input.status !== 403) return undefined;
  const error = errorObject(errorObject(input.body).error);
  if (error.status !== 'PERMISSION_DENIED') return undefined;
  for (const detail of Array.isArray(error.details) ? error.details.slice(0, 10) : []) {
    const metadata = errorObject(errorObject(detail).metadata);
    if (
      metadata.service === 'merchantapi.googleapis.com' &&
      typeof metadata.method === 'string' &&
      /\.v1alpha\./.test(metadata.method)
    )
      return {
        ...base,
        code: 'MERCHANT_ALPHA_NOT_ALLOWLISTED',
        layer: 'app_eligibility',
        retryable: false,
        providerCode: 'PERMISSION_DENIED',
        documented: false,
      };
  }
  return undefined;
}

export const googleMerchantHooks: ProviderHooks = Object.freeze({
  gateway: merchantGateway,
  // Its requests are compiled from its own contracts, not the catalog compiler's.
  compile: Object.freeze({own: compileMerchant}),
  catalog: merchantCatalog,
  // Its contracts decide alone: a read-class action on its exact versioned route is a read, and nothing else is.
  reads: Object.freeze({readOnly: merchantRead}),
  // A read that names no account (the terms of service) has no account to compare: its exact route is its scope. Every
  // other read names its account in its path, which the account model compares with the bound account.
  scope: Object.freeze({resource: (plan: CompiledRequest) => merchantGlobalRead(plan)}),
  // Readiness reads the selected account (accounts.get), which names exactly it. Any other ID is no account: the shared
  // refusal for an ID with no read words it for Business Profile, so Merchant Center words its own.
  accountRead: Object.freeze({
    readiness(id: string, read: (path: string, origin: string) => CompiledRequest) {
      if (!/^[1-9][0-9]{0,18}$/.test(id))
        throw new MirrorError('ASSET_ID_INVALID', 'Select a Merchant Center account by its number.', {}, 400);
      return read('/accounts/v1/accounts/' + id, merchantOrigin);
    },
    names: (id: string, data: JsonObject) => data.name === 'accounts/' + id,
    account(data: JsonObject) {
      const zone = errorObject(data.timeZone).id;
      return {
        ...(typeof data.accountName === 'string' ? {name: data.accountName} : {}),
        ...(typeof zone === 'string' ? {timezone: zone} : {}),
      };
    },
  }),
  wire: Object.freeze({
    // Its API sends no usage header: the rate governor's view says "not exposed" (R2.5 M2, MT3; src/provider-usage.ts).
    usage: usageNotExposed,
    errors: Object.freeze({request: googleInvalidArgument, tokens: googleRpcTokens, classify: alphaNotAllowlisted}),
  }),
  listing: Object.freeze({describe: describeMerchant}),
});
