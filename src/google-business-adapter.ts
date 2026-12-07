import type {
  DelegatedAccount,
  DelegatedHooks,
  DelegatedScopeContext,
  ProviderHooks,
  ReportResourceScope,
  ScopeContext,
} from './provider-adapter.js';
import type {CompiledRequest, Connection, JsonObject} from './types.js';
import {googleBusinessReviewVolatile} from './google-review-volatile.js';
import {MirrorError} from './errors.js';
import {createsOnPost} from './family-kit.js';
import {errorObject} from './provider-error-core.js';
import {googleInvalidArgument, googleRpcTokens} from './google-rpc-errors.js';
import type {ProviderErrorClass, ProviderErrorContext, ProviderErrorInput} from './provider-error-taxonomy.js';
import {authorizePlaceActionDiscovery, placeActionReadKind} from './google-place-action-discovery.js';
// Wave 4c round 6 (w4c-arc6-tables).
import {deepFrozen} from './frozen-facts.js';
// Writes and campaigns (wave 4c).
import {placeActionSafe} from './google-place-action-links.js';
import {assertBusinessAccessPolicy} from './google-business-access.js';
import {extendGoogleBusinessTool} from './google-business-extensions.js';
import {usageNotExposed} from './provider-usage.js';
import {fieldsObject, maskPaths} from './plain-update.js';
import type {VendorRoute} from './delegated-native.js';

/** The PATCH families whose updateMask names top-level fields, each replaced whole (r25-update-shapes). */
const businessTopLevelMasks = [
  'gmb_location_ops/PATCH_LOCATION',
  'gmb_account_ops/PATCH_ACCOUNT',
  'gmb_account_ops/PATCH_ACCOUNT_ADMIN',
  'gmb_account_ops/PATCH_LOCATION_ADMIN',
  'gmb_notification_ops/UPDATE_NOTIFICATION_SETTING',
  'gmb_engagement_ops/PATCH_PLACE_ACTION_LINK',
];
const givenMask = (given: JsonObject, name: string) =>
  Object.keys(given).some(k => k.replaceAll('_', '').toLowerCase() === name);
/**
 * Wave 4c (transport and catalog): Business Profile's part of the delegated compiler (src/delegated-native.ts). Its
 * location and lodging reads need an explicit read mask; a request inside the account may be scoped by a location,
 * and the place-action type metadata by exactly one account or one location, the location given as its filter.
 */
const businessDelegated: DelegatedHooks = Object.freeze({
  // An edit sent as the fields it changes names them in its updateMask, "a comma-separated list of fully qualified names of fields"
  // (https://developers.google.com/my-business/reference/businessinformation/rest/v1/locations/patch, read 2026-12-03; r25-update-shapes). The
  // lodging contract names dotted leaf paths (src/google-business-lodging.ts); every other PATCH of its families names top-level fields, each replaced whole
  // (location edits, account rename, admin role, notification settings, place action links). A mask the caller named is never replaced. The attribute
  // update takes an `attributeMask` of attribute names, not a field mask, so it is not here.
  plainUpdate(route: VendorRoute, body: JsonObject, given: JsonObject) {
    const kind = route.operation + '/' + route.action,
      deep = kind === 'gmb_lodging_ops/UPDATE_LODGING';
    // The attribute update takes an `attributeMask` of attribute names, "Attribute name of attributes that you'd like to update"; attributes in the body
    // but not in the mask are ignored, and one in the mask without an entry is deleted
    // (https://developers.google.com/my-business/reference/businessinformation/rest/v1/locations/updateAttributes, read 2026-12-03). The mask built from the
    // body names exactly the attributes it sends, so it deletes none; a deletion needs the caller's own mask.
    if (kind === 'gmb_location_ops/UPDATE_LOCATION_ATTRIBUTES') {
      const names = Array.isArray(body.attributes) ? body.attributes.map((a: JsonObject) => a?.name) : [];
      return route.method === 'PATCH' &&
        !givenMask(given, 'attributemask') &&
        names.length &&
        names.every((n: unknown) => typeof n === 'string' && /^attributes\/[A-Za-z0-9_.-]+$/.test(n))
        ? {
            query: {attributeMask: names.join(',')},
            note: 'Plain attributes sent with an attributeMask naming exactly those attributes: each is replaced whole, and none is deleted.',
          }
        : undefined;
    }
    if (
      route.method !== 'PATCH' ||
      !(deep || businessTopLevelMasks.includes(kind)) ||
      givenMask(given, 'updatemask') ||
      !fieldsObject(body)
    )
      return undefined;
    const fields = Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'name'));
    return Object.keys(fields).length
      ? {
          query: {updateMask: maskPaths(fields, deep).join(',')},
          note: deep
            ? 'Plain fields sent with an update mask of leaf paths: only the named leaves change, never their siblings.'
            : 'Plain fields sent with a top-level update mask: each named field is replaced whole, a nested object included.',
        }
      : undefined;
  },
  // These discovery query descriptions and current provider docs require an explicit field selection.
  // Discovery omits the required flag; do not default to all fields or change other routes.
  requiredQuery(operation: string, action: string, key: string) {
    if (
      key !== 'readMask' ||
      !(
        (operation === 'gmb_location_ops' && action === 'GET_LOCATION') ||
        (operation === 'gmb_lodging_ops' && action === 'GET_LODGING')
      )
    )
      return undefined;
    return (value: unknown) => {
      if (typeof value === 'string' && !value.trim())
        throw new MirrorError('INVALID_PARAMETER', 'Choose an explicit nonempty readMask for this resource.', {
          parameter: key,
        });
    };
  },
  scope: Object.freeze({
    refine({route, args, path, query, resourceId}: DelegatedScopeContext, {account, id, match}: DelegatedAccount) {
      const location = resourceId(args.location_id, 'locations'),
        found = path.match(/\/locations\/([^/:]+)/);
      if (location && found && decodeURIComponent(found[1]!) !== location)
        throw new MirrorError(
          'ACCOUNT_SCOPE_MISMATCH',
          'The request resource belongs to a different location.',
          {},
          403,
        );
      if (route.operation === 'gmb_engagement_ops' && route.action === 'LIST_PLACE_ACTION_TYPE_METADATA') {
        if (
          args.location_id !== undefined &&
          (typeof args.location_id !== 'string' || !/^(?:locations\/)?[1-9][0-9]*$/.test(args.location_id))
        )
          throw new MirrorError('INVALID_RESOURCE_NAME', 'Use the exact numeric location ID or locations/{id}.');
        if (account !== undefined && (typeof account !== 'string' || !/^(?:accounts\/)?[1-9][0-9]*$/.test(account)))
          throw new MirrorError('INVALID_RESOURCE_NAME', 'Use the exact numeric account ID or accounts/{id}.');
        const filter =
          typeof query.filter === 'string' ? /^location=(locations\/[1-9][0-9]*)$/.exec(query.filter)?.[1] : undefined;
        if (filter && (id || (location && filter !== 'locations/' + location)))
          throw new MirrorError(
            'ACCOUNT_SCOPE_MISMATCH',
            'Use the exact selected location for location-filtered metadata; do not substitute a broader account.',
            {},
            403,
          );
        if (location && id)
          throw new MirrorError(
            'ACCOUNT_SCOPE_MISMATCH',
            'Choose an account or a location context, not both.',
            {},
            403,
          );
        if (location && query.filter === undefined) query.filter = 'location=locations/' + location;
        return location ? 'locations/' + location : (filter ?? id);
      }
      return (
        id ??
        (match ? decodeURIComponent(match[1]!) : undefined) ??
        (found ? 'locations/' + decodeURIComponent(found[1]!) : undefined)
      );
    },
  }),
});

/**
 * Business Profile's resource scope, after the account path: a business account's path names it, and a location's
 * path names a location the selected location grant is.
 */
function businessResourceScope(_plan: CompiledRequest, _c: Connection, id: string, {decoded, compare}: ScopeContext) {
  const account = /\/accounts\/([^/:]+)/.exec(decoded)?.[1];
  if (account) {
    compare(account, 'path');
    return true;
  }
  const location = /\/locations\/([^/:]+)/.exec(decoded)?.[1];
  if (location && id.startsWith('locations/')) {
    compare('locations/' + location, 'path');
    return true;
  }
  return false;
}

/**
 * Workbook reporting (ARC-01, reporting; src/report-resource-scope.ts): a saved query names its business account by
 * an account selector (an account ID or accounts/{id}, or a bare locations/{id}), its location by a location selector,
 * or either by a resource name under it.
 */
const businessReportScope: ReportResourceScope = Object.freeze({
  account(kind: unknown, value: string) {
    if (kind === 'account') {
      if (/^locations\/[A-Za-z0-9_-]{1,200}$/.test(value)) return value;
      return /^(?:accounts\/)?([A-Za-z0-9_-]{1,200})$/.exec(value)?.[1];
    }
    if (kind === 'location') {
      const match = /^(?:locations\/)?([A-Za-z0-9_-]{1,200})$/.exec(value);
      return match ? 'locations/' + match[1] : undefined;
    }
    if (kind !== 'resource' || value.split('/').some(part => part === '.' || part === '..')) return undefined;
    const account = /^accounts\/([A-Za-z0-9_-]{1,200})(?:\/[^/\x00-\x20\\?#%]+)*$/.exec(value);
    if (account) return account[1];
    const location = /^locations\/([A-Za-z0-9_-]{1,200})(?:\/[^/\x00-\x20\\?#%]+)*$/.exec(value);
    return location ? 'locations/' + location[1] : undefined;
  },
  anchorKind: (anchor: string) => (anchor.startsWith('accounts/') ? 'account' : undefined),
  /**
   * A location selector only checks the consistency of the account parent present beside it; a bare location selector
   * can establish locations/{id} only when no existing account context is supplied.
   */
  accounts(rows: JsonObject[], existing: unknown[], account: (row: JsonObject) => string) {
    const locationRows = rows.filter(row => row.kind === 'location'),
      otherRows = rows.filter(row => row.kind !== 'location'),
      accounts = otherRows.map(row => account(row)),
      locations = locationRows.map(row => account(row));
    if (locations.length) {
      const referenced = [
        ...accounts.filter(id => id.startsWith('locations/')),
        ...existing.filter(id => typeof id === 'string' && id.startsWith('locations/')),
        ...otherRows
          .filter(row => row.kind === 'resource')
          .flatMap(row => {
            const match = /(?:^|\/)locations\/([A-Za-z0-9_-]{1,200})(?:\/|$)/.exec(row.value);
            return match ? ['locations/' + match[1]] : [];
          }),
      ];
      if (new Set([...locations, ...referenced]).size > 1) return undefined;
    }
    return accounts.length || existing.length ? accounts : locations;
  },
  // Wave 4c round 6 (w4c-arc6-reporting): the selectors src/workbook-repository.ts projects: a name, parent, account
  // ID or location ID field of the arguments, their params or path_params; the payload is the body.
  selectors: Object.freeze({
    order: 4,
    groups: Object.freeze([
      Object.freeze({
        paths: Object.freeze(['$', '$.params', '$."path_params"']),
        keys: Object.freeze(['name', 'parent', 'accountid', 'locationid']),
      }),
    ]),
    kinds: Object.freeze({accountid: 'account', locationid: 'location'}),
    otherwise: 'resource',
    body: 'payload',
  }),
});

/**
 * Business Profile's provider hooks (ARC-01 phase B; registered in src/provider-hooks.ts). Read classification: the
 * Google location search and a location's verification options are POST reads, each on its own API origin. Readiness
 * (CON-06) reads a selected location with a fixed mask and a selected business account by itself (any other ID is no
 * resource it reads, which readiness refuses); a location is named by its title and an account by accountName (`name`
 * is the resource name).
 */
export const googleBusinessHooks: ProviderHooks = Object.freeze({
  gateway: 'google_business_native_action',
  // Wave 4c (transport and catalog): its tool takes the operations AMCP adds to the captured definition.
  catalog: Object.freeze({tools: Object.freeze({google_business_native_action: extendGoogleBusinessTool})}),
  delegated: businessDelegated,
  // Its resources are flat (a record's `updateTime` is `update_time`): the flat-resource names change by themselves.
  review: Object.freeze({volatile: googleBusinessReviewVolatile}),
  scope: Object.freeze({
    authorizers: Object.freeze([
      Object.freeze({
        name: 'google_business_place_action_discovery',
        stage: 'before_families' as const,
        claims: (p: CompiledRequest) => !!placeActionReadKind(p),
        authorize: authorizePlaceActionDiscovery,
      }),
    ]),
    resource: businessResourceScope,
  }),
  reads: Object.freeze({
    postRead: (plan: CompiledRequest, pathname: string) =>
      (plan.origin === 'https://mybusinessbusinessinformation.googleapis.com' &&
        pathname === '/v1/googleLocations:search') ||
      (plan.origin === 'https://mybusinessverifications.googleapis.com' &&
        /^\/v1\/locations\/[^/:]+:fetchVerificationOptions$/.test(pathname)),
  }),
  accountRead: Object.freeze({
    readiness(id: string, read: (path: string, origin: string) => CompiledRequest) {
      if (/^locations\/[1-9][0-9]{0,39}$/.test(id))
        return {
          ...read('/v1/' + id, 'https://mybusinessbusinessinformation.googleapis.com'),
          query: {readMask: 'name,title,storeCode'},
        };
      if (/^[1-9][0-9]{0,39}$/.test(id))
        return read('/v1/accounts/' + id, 'https://mybusinessaccountmanagement.googleapis.com');
      return undefined;
    },
    names: (id: string, data: JsonObject) => data.name === (id.startsWith('locations/') ? id : 'accounts/' + id),
    account(data: JsonObject) {
      const title = data.title ?? data.accountName;
      return typeof title === 'string' ? {name: title} : {};
    },
  }),
  wire: Object.freeze({
    // Its APIs send no usage header: the rate governor’s view says "not exposed" (R2.5 M2, MT3; src/provider-usage.ts).
    usage: usageNotExposed,
    // A business asset sync read carries the sync's deadline.
    deadline: (plan: CompiledRequest) =>
      plan.action === 'AMCP_BUSINESS_ASSET_SYNC' && plan.readOnly && plan.method === 'GET'
        ? plan.measurementSyncDeadline
        : undefined,
    // Google answers a Cloud project it has not approved for the Business Profile APIs with a quota of 0 requests per
    // minute (google.rpc.ErrorInfo metadata quota_limit_value "0"), and one without the APIs enabled with
    // SERVICE_DISABLED (developers.google.com/my-business/content/prereqs, read 2026-10-08). Retrying or reconnecting
    // cannot help; the deployment owner must act (CON-06).
    errors: Object.freeze({
      request: googleInvalidArgument,
      tokens: googleRpcTokens,
      classify(input: ProviderErrorInput, {base}: ProviderErrorContext): ProviderErrorClass | undefined {
        const {status} = input;
        if (input.inBody || ![403, 429].includes(status)) return undefined;
        const error = errorObject(errorObject(input.body).error);
        for (const detail of Array.isArray(error.details) ? error.details.slice(0, 10) : []) {
          const d = errorObject(detail),
            quota = errorObject(d.metadata).quota_limit_value;
          if ((status === 429 && quota === '0') || (status === 403 && d.reason === 'SERVICE_DISABLED'))
            return {
              ...base,
              code: 'BUSINESS_PROFILE_API_NOT_APPROVED',
              layer: 'app_eligibility',
              retryable: false,
              providerCode: status === 429 ? 'RESOURCE_EXHAUSTED' : 'SERVICE_DISABLED',
              documented: true,
            };
        }
        return undefined;
      },
    }),
  }),
  reportScope: businessReportScope,
  // Writes and campaigns (wave 4c): a review shows and returns a place action's request with its links made safe
  // (src/write-review.ts).
  writes: Object.freeze({
    shownRequest: placeActionSafe,
    // A place action link is live for everyone once written (src/write-effects.ts).
    publishesLive: (plan: CompiledRequest) =>
      ['POST', 'PATCH'].includes(plan.method) && /\/placeActionLinks(?:\/[^/]+)?$/.test(plan.path),
    // The owner's spending policy (src/spend-policy.ts): its switches over the administrator access a write grants.
    accessPolicy: assertBusinessAccessPolicy,
    // Its reviewed POSTs create an administrator or a place action link; its updates are PATCHes (R2.5 S2-2).
    operation: createsOnPost,
  }),
  // Wave 4c round 6 (w4c-arc6-versions): what tools/list and amcp_tool_help say of its gateway (src/tool-notes.ts); its
  // catalog has write actions, which its gateway previews or refuses.
  notes: Object.freeze({
    description:
      'Google Business Profile gateway for accounts, locations, catalogs, verification, engagement, performance, notifications and lodging.',
    connectedOnWebsite: true as const,
    delegatedWrites: true as const,
  }),
  // Wave 4c round 6 (w4c-arc6-tables): its rows of the shared tables (src/provider-hooks.ts orders them). Its connection
  // operation, whose OAuth steps run on the website, and its retired Q&A operation, whose status the diagnostics answer
  // locally (src/unavailable-operations.ts, src/connection-diagnostics.ts).
  connection: Object.freeze({operation: 'gmb_connection_ops', provider: 'Business Profile', qanda: 'gmb_qanda_ops'}),
  // AMCP sends no request to the retired v4 API; the operation's other actions run.
  unavailable: deepFrozen({
    gmb_engagement_ops: {
      actions: ['LEGACY_V4_REQUEST'],
      reason: 'AMCP sends no request to the retired Business Profile v4 API.',
      alternatives: [
        {
          tool: 'google_business_native_action',
          arguments: {operation: 'gmb_engagement_ops', arguments: {action: 'LIST_PLACE_ACTION_LINKS'}},
          meaning: 'The place-action links of a location; the other actions of this operation run.',
        },
      ],
    },
  }),
  // Its wire contract (src/wire-contracts.ts): each route's request schema in its pinned Google Discovery document.
  wireContract: Object.freeze({routes: Object.freeze({label: 'Google'})}),
});
