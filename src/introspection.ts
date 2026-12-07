import type {CallOptions, JsonObject, Action} from './types.js';
import {Registry, listsActions} from './catalog.js';
import {MirrorError} from './errors.js';
import {currentCapture} from './catalog-versions.js';
import {echoableName} from './name-candidates.js';
import {briefRecord, searchActions, searchPageDefault, searchPageMaximum} from './action-search.js';
import {actionContracts} from './action-contracts.js';
import {providerHooks} from './provider-hooks.js';
/**
 * LIST_ACTIONS and DESCRIBE_ACTION. A provider's part (its adapter's CatalogListing: its own description of an action,
 * its page size and cursor envelope, its catalog totals) is asked for where the listing named the provider before.
 */
export class Introspection {
  constructor(private registry: Registry) {}
  describe(gateway: string, input: JsonObject): JsonObject {
    const answer = this.describeCaptured(gateway, input),
      given = input.target_action,
      action =
        typeof given === 'string'
          ? this.registry.action(gateway, this.registry.resolveAction(gateway, given).alias?.canonical ?? given)
          : undefined,
      notes = action && providerHooks(gateway)?.listing?.notes?.(action);
    return notes?.length ? {...answer, amcp_notes: [...notes]} : answer;
  }
  private describeCaptured(gateway: string, input: JsonObject): JsonObject {
    // A near-miss name (T7) is described as the action it stands for: the captured description is kept under that name.
    const given = input.target_action,
      name =
        typeof given === 'string' ? (this.registry.resolveAction(gateway, given).alias?.canonical ?? given) : given;
    if (!name) throw new MirrorError('INVALID_ARGUMENT', 'target_action is required for DESCRIBE_ACTION.');
    const effective = this.registry.action(gateway, name);
    // An action its provider describes itself (Meta's account ad label read), before the captured descriptions.
    const own = effective && providerHooks(gateway)?.listing?.describe?.(effective);
    if (own) return own;
    const exact = this.registry.data.descriptions[gateway + '/' + name];
    if (exact) return structuredClone(currentCapture(gateway, exact));
    const action = this.registry.action(gateway, name);
    if (!action) {
      const details = this.registry.unknownAction(gateway, String(name), 'target_action').details;
      if (echoableName(name))
        throw new MirrorError(
          'UNKNOWN_ACTION',
          'No action named {action} is in the captured catalog.',
          details,
          400,
          false,
          {action: name},
        );
      throw new MirrorError('UNKNOWN_ACTION', 'Action is absent from the captured catalog.', details);
    }
    return {
      success: true,
      api_version: this.registry.catalogs.get(gateway)?.api_version,
      ...structuredClone(action.raw),
      mirror_evidence: 'Catalog metadata only; extended DESCRIBE_ACTION response is unverified.',
    };
  }
  list(gateway: string, input: JsonObject, options: CallOptions): JsonObject {
    const catalog = this.registry.catalogs.get(gateway);
    if (!catalog) throw new MirrorError('UNKNOWN_GATEWAY', 'Unknown gateway.');
    if (catalog.denominator_kind !== 'LIST_ACTIONS')
      throw new MirrorError('CATALOG_UNAVAILABLE', 'This gateway does not expose a verified LIST_ACTIONS contract.');
    const enhanced = options.mode === 'enhanced';
    const uniform = enhanced && options.flags.catalogPagination;
    const definition = this.registry.tools.get(gateway)!;
    const schema = definition.inputSchema.properties;
    const listing = providerHooks(gateway)?.listing;
    const nativeCap = schema.limit?.maximum ?? 100;
    // A page of a search is brief and bounded (r25-fr-meta-reads D4): 20 records unless more are asked for, 50 at most.
    const searching = !!input.search;
    const limit = Math.min(
      searching ? searchPageMaximum : uniform ? 500 : nativeCap,
      Math.max(
        1,
        Number(input.limit ?? (searching ? searchPageDefault : (schema.limit?.default ?? listing?.defaultLimit ?? 50))),
      ),
    );
    const offset = Number(
      uniform ? (input.offset ?? input.cursor ?? 0) : listing?.cursorPages ? (input.cursor ?? 0) : (input.offset ?? 0),
    );
    // The listing is the capture, which a strict listing replays to the byte (tests/catalog.test.ts); a search also finds what its
    // provider documents beyond it (CatalogListing.extra), which is how the owner looks for an action.
    let all: readonly Action[] = catalog.actions;
    if (searching) all = searchActions(listing?.extra?.length ? [...all, ...listing.extra] : all, String(input.search));
    if (input.category)
      all = all.filter(a =>
        String(a.raw.category ?? '')
          .toLowerCase()
          .includes(String(input.category).toLowerCase()),
      );
    if (typeof input.read_only === 'boolean') all = all.filter(a => a.read_only === input.read_only);
    if (input.service)
      all = all.filter(a => String(a.raw.service ?? '').toLowerCase() === String(input.service).toLowerCase());
    if (input.surface && input.surface !== 'all') all = all.filter(a => a.raw.surface === input.surface);
    const actions = all.slice(offset, offset + limit).map(a => {
      const record = this.record(a, options);
      return searching ? briefRecord(record) : record;
    });
    if (listing?.cursorPages && !(enhanced && options.flags.catalogEnvelope))
      return {
        actions,
        total: all.length,
        returned: actions.length,
        ...(offset + limit < all.length ? {next_cursor: offset + limit} : {}),
      };
    const result: JsonObject = {
      success: true,
      api_version: catalog.api_version,
      total_actions: all.length,
      offset,
      limit,
      has_more: offset + limit < all.length,
      actions,
    };
    // What the provider's listing says of its whole catalog (Google Ads: its RPC and legacy action counts).
    if (listing?.totals) Object.assign(result, listing.totals(catalog.actions));
    return result;
  }
  /**
   * LIST_ACTIONS and DESCRIBE_ACTION for a gateway whose captured schema has neither (DV360, MCP-05). The page lists the
   * catalog AMCP validates against, with the same paging fields as the other gateways; it claims no native listing.
   */
  catalogRequest(gateway: string, input: JsonObject): JsonObject {
    const catalog = this.registry.catalogs.get(gateway);
    if (!catalog || !listsActions.has(gateway))
      throw new MirrorError('CATALOG_UNAVAILABLE', 'This gateway does not expose a verified LIST_ACTIONS contract.');
    const allowed =
      input.action === 'DESCRIBE_ACTION'
        ? ['action', 'target_action']
        : ['action', 'search', 'limit', 'offset', 'read_only'];
    for (const key of Object.keys(input))
      if (!allowed.includes(key))
        throw new MirrorError('INVALID_ARGUMENT', 'Unknown catalog listing argument.', {field: key, allowed});
    if (input.action === 'DESCRIBE_ACTION') {
      if (typeof input.target_action !== 'string' || !input.target_action || input.target_action.length > 300)
        throw new MirrorError('INVALID_ARGUMENT', 'target_action is required for DESCRIBE_ACTION.', {
          field: 'target_action',
        });
      const {success: _captured, ...described} = this.describe(gateway, input),
        action = this.registry.action(gateway, input.target_action)!;
      return {
        ...described,
        action: action.name,
        canonical_action: action.canonical_name,
        aliases: action.aliases,
        method: action.method,
        path: action.path,
        read_only: action.read_only,
        destructive: action.destructive,
        required: action.required,
        path_parameters: action.path_parameters,
      };
    }
    const integer = (key: string, min: number, max: number, fallback: number) => {
      const value = input[key] ?? fallback;
      if (!Number.isSafeInteger(value) || value < min || value > max)
        throw new MirrorError('INVALID_ARGUMENT', 'Use a whole number in the allowed range.', {field: key, min, max});
      return value as number;
    };
    const limit = integer('limit', 1, 100, 50),
      offset = integer('offset', 0, 100000, 0);
    if (input.search !== undefined && (typeof input.search !== 'string' || input.search.length > 200))
      throw new MirrorError('INVALID_ARGUMENT', 'Use a search of at most 200 characters.', {field: 'search'});
    if (input.read_only !== undefined && typeof input.read_only !== 'boolean')
      throw new MirrorError('INVALID_ARGUMENT', 'read_only is true or false.', {field: 'read_only'});
    const searched = input.search ? searchActions(catalog.actions, String(input.search)) : catalog.actions,
      all = searched.filter(a => input.read_only === undefined || a.read_only === input.read_only),
      contracts = new Map(
        actionContracts(this.registry)
          .filter(c => c.gateway === gateway)
          .map(c => [c.action, c.status]),
      ),
      actions = all.slice(offset, offset + limit).map(a => ({
        action: a.name,
        ...(a.aliases.length ? {aliases: a.aliases} : {}),
        ...(a.method ? {method: a.method, path: a.path} : {}),
        ...(a.read_only !== null ? {read_only: a.read_only} : {}),
        contract_status: contracts.get(a.name) ?? 'unmapped',
      })),
      more = offset + actions.length < all.length;
    return {
      api_version: catalog.api_version,
      total_actions: all.length,
      offset,
      limit,
      has_more: more,
      actions,
      mirror_evidence:
        'AMCP catalog listing: the actions this gateway validates. Catalog presence is not live qualification.',
    };
  }
  private record(action: Action, options: CallOptions) {
    let record = structuredClone(action.raw);
    if (options.mode !== 'enhanced') return record;
    if (options.flags.catalogFields) {
      record = {...record, name: action.name, canonical_action: action.canonical_name, path: action.path};
      delete record.action;
      delete record.endpoint;
    }
    if (options.flags.scopeMetadata) record.oauth_scopes ??= null;
    if (options.flags.confirmationMetadata) record.requires_confirmation ??= null;
    return record;
  }
}
