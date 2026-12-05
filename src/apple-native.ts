import type {Action, CompiledRequest, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {appleEntityKind, assertAppleEntityWrite} from './apple-entity-writes.js';
import {violationSet} from './violation-set.js';

// AMCP extensions derived from Apple's own Platform API SDK, not captured AMCP actions.
// https://github.com/apple/apple-ads-platform-api-node/blob/main/src/api/apple-ads-api.ts
// Native request/response model definitions live in the same repository's src/model directory.
export const appleOrigin = 'https://api.ads.apple.com';
const gateway = 'apple_ads_native_action';
const evidence = 'INDEPENDENT_APPLE_V1_EXTENSION';
const entities = [
  ['campaign', 'campaigns'],
  ['adgroup', 'adgroups'],
  ['ad', 'ads'],
  ['creative', 'creatives'],
  ['keyword', 'keywords'],
  ['negative_keyword', 'negative-keywords'],
  ['shared_budget', 'shared-budgets'],
] as const;
function route(name: string, method: string, path: string, kind: string): Action {
  const action = 'apple_ads_v1_' + name;
  return {
    gateway,
    name: action,
    canonical_name: action,
    aliases: [],
    method,
    path: appleOrigin + '/v1/' + path,
    read_only: kind !== 'write',
    destructive: method === 'DELETE',
    required: [],
    path_parameters: path.includes('{id}') ? ['id'] : [],
    evidence,
    raw: {
      name: action,
      method,
      path: '/v1/' + path,
      read_only: kind !== 'write',
      kind,
      source: 'https://github.com/apple/apple-ads-platform-api-node',
      native_fields: [],
    },
  };
}
export const appleActions: Action[] = [
  ...entities.flatMap(([singular, plural]) => [
    route(plural.replaceAll('-', '_') + '_query', 'POST', plural + '/query', 'query'),
    route(singular + '_get', 'GET', plural + '/{id}', 'get'),
  ]),
  route('ad_account_get', 'GET', 'ad-accounts/{id}', 'get'),
  ...['campaigns', 'adgroups', 'ads', 'keywords', 'searchterms'].map(entity =>
    route('reports_apps_' + entity, 'POST', 'reports/apps/' + entity + '/query', 'report'),
  ),
  ...entities.flatMap(([singular, plural]) => [
    route(singular + '_create', 'POST', plural, 'write'),
    route(singular + '_update', 'PUT', plural + '/{id}', 'write'),
    route(singular + '_delete', 'DELETE', plural + '/{id}', 'write'),
  ]),
  // PRV-07 B: planning reads of the same pinned SDK revision (generated/apple-platform-v1-models.json `methods`:
  // searchApps, getAppDetailsByAdamId, eligibilitiesAppsQueryPost, queryProductPages, impressionShareQuery,
  // searchTermPopularityQuery, queryKeywordSuggestions), each under the X-AP-Context ad account. Change history is not
  // added: its records name the people who made changes, and the pinned SDK gives no model to project them out.
  route('apps_search', 'GET', 'search/apps', 'search'),
  route('app_get', 'GET', 'apps/{id}', 'get'),
  route('app_eligibilities_query', 'POST', 'eligibilities/apps/query', 'insight'),
  route('product_pages_query', 'POST', 'product-pages/query', 'insight'),
  route('impression_share_query', 'POST', 'insights/apps/impression-share/query', 'insight'),
  route('search_term_popularity_query', 'POST', 'insights/apps/search-term-popularity/query', 'insight'),
  route('keyword_suggestions_query', 'POST', 'suggestions/keywords/query', 'insight'),
];
/** The pinned SDK method each PRV-07 read route mirrors; tests compare them with the generated evidence. */
export const applePlanningReadMethods: Readonly<Record<string, string>> = Object.freeze({
  apple_ads_v1_apps_search: 'searchApps',
  apple_ads_v1_app_get: 'getAppDetailsByAdamId',
  apple_ads_v1_app_eligibilities_query: 'eligibilitiesAppsQueryPost',
  apple_ads_v1_product_pages_query: 'queryProductPages',
  apple_ads_v1_impression_share_query: 'impressionShareQuery',
  apple_ads_v1_search_term_popularity_query: 'searchTermPopularityQuery',
  apple_ads_v1_keyword_suggestions_query: 'queryKeywordSuggestions',
});
const actions = new Map(appleActions.map(action => [action.name, action]));
const object = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);
function invalid(message: string): never {
  throw new MirrorError('INVALID_APPLE_REQUEST', message);
}
function keys(value: JsonObject, allowed: string[], label: string) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      invalid('Unsupported ' + label + ' field: ' + key + '. Use Apple Platform API v1 request fields.');
}
function numericId(value: unknown, label: string) {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    !/^\d+$/.test(String(value)) ||
    (typeof value === 'number' && !Number.isSafeInteger(value))
  )
    invalid(label + ' must be a positive decimal identifier; use strings for large IDs.');
  if (/^0+$/.test(String(value))) invalid(label + ' must be positive.');
}
const queryOperators = [
  'IS_NOT_NULL',
  'EQUALS',
  'STARTS_WITH',
  'IN',
  'NOT_CONTAINS_ANY',
  'NOT_EQUALS',
  'LESS_THAN_OR_EQUAL_TO',
  'BETWEEN',
  'NOT_IN',
  'LESS_THAN',
  'GREATER_THAN_OR_EQUAL_TO',
  'CONTAINS_ALL',
  'NOT_CONTAINS_ALL',
  'LIKE',
  'IS_NULL',
  'GREATER_THAN',
  'ENDS_WITH',
  'CONTAINS_ANY',
  'NOT_LIKE',
];
const reportOperators = [
  'EQUALS',
  'GREATER_THAN',
  'LESS_THAN',
  'IN',
  'LIKE',
  'STARTS_WITH',
  'CONTAINS',
  'ENDS_WITH',
  'CONTAINS_ANY',
  'CONTAINS_ALL',
  'BETWEEN',
  'GREATER_THAN_OR_EQUAL_TO',
  'LESS_THAN_OR_EQUAL_TO',
  'NOT_EQUALS',
];
// r25-violations-waves-3c: the query, report and search rules of an Apple request together. A shape (a pagination, a list, a time range) is a
// guard for the rules that read it, and each rule that reads another's value runs only when that one held.
function queryBody(body: JsonObject, report: boolean) {
  const set = violationSet('INVALID_APPLE_REQUEST', [], true);
  set.rule('body', () =>
    keys(
      body,
      report
        ? ['pagination', 'sorting', 'filters', 'fields', 'groupBy', 'timeRange', 'options']
        : ['pagination', 'sorting', 'filters'],
      'query',
    ),
  );
  const shaped = set.rule('pagination', () => {
    if (body.pagination !== undefined && !object(body.pagination)) invalid('pagination must be an object.');
  });
  if (shaped) {
    const pagination = body.pagination ?? {};
    const own = set.rule('pagination', () =>
      keys(pagination, report ? ['offset', 'pageSize'] : ['offset', 'pageSize', 'fetchTotalCount'], 'pagination'),
    );
    const offset = pagination.offset ?? 0,
      pageSize = pagination.pageSize ?? 100;
    const sized = set.rule('pagination', () => {
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 5000
      )
        invalid('pagination requires offset >= 0 and pageSize between 1 and 5000.');
    });
    const counted = set.rule('pagination.fetchTotalCount', () => {
      if (pagination.fetchTotalCount !== undefined && typeof pagination.fetchTotalCount !== 'boolean')
        invalid('fetchTotalCount must be boolean.');
    });
    // The defaults are written back only into a pagination that held: the request that is sent carries them.
    if (own && sized && counted)
      body.pagination = {
        ...pagination,
        offset,
        pageSize,
        ...(!report && pagination.fetchTotalCount === undefined ? {fetchTotalCount: true} : {}),
      };
  }
  for (const name of ['filters', 'sorting'])
    if (body[name] !== undefined && body[name] !== null) {
      // The list is a guard: its entries are read only when it is a list within the limit.
      if (
        !set.rule(name, () => {
          if (!Array.isArray(body[name]) || body[name].length > 100)
            invalid(name + ' must be an array with at most 100 entries.');
        })
      )
        continue;
      (body[name] as unknown[]).forEach((item, i) => {
        const at = name + '[' + i + ']';
        if (
          !set.rule(at, () => {
            if (!object(item) || typeof item.field !== 'string' || !item.field.trim() || item.field.length > 256)
              invalid(name + ' entries require a field name.');
          }) ||
          !object(item)
        )
          return;
        set.rule(at, () =>
          keys(
            item,
            name === 'sorting'
              ? ['field', 'order']
              : ['field', 'operator', 'value', ...(!report ? ['ignoreCase'] : [])],
            name,
          ),
        );
        if (name === 'sorting')
          set.rule(at + '.order', () => {
            if (!['ASC', 'DESC'].includes(item.order)) invalid('sorting.order must be ASC or DESC.');
          });
        if (name === 'filters')
          set.rule(at + '.operator', () => {
            if (!(report ? reportOperators : queryOperators).includes(item.operator))
              invalid('Unsupported filter operator.');
          });
        // Only the filters of a query take ignoreCase; elsewhere the key is already refused.
        if (name === 'filters' && !report)
          set.rule(at + '.ignoreCase', () => {
            if (item.ignoreCase !== undefined && typeof item.ignoreCase !== 'boolean')
              invalid('ignoreCase must be boolean.');
          });
      });
    }
  set.done();
}
function reportBody(plan: CompiledRequest, body: JsonObject) {
  const set = violationSet('INVALID_APPLE_REQUEST', [], true);
  set.rule('body', () => queryBody(body, true));
  const time = body.timeRange;
  // The time range is a guard: its dates, zone and granularity are read only from an object.
  if (
    !set.rule('timeRange', () => {
      if (!object(time)) invalid('Reports require an explicit timeRange with start and end dates.');
    }) ||
    !object(time)
  )
    return set.done();
  set.rule('timeRange', () => keys(time, ['start', 'end', 'timeZone', 'granularity'], 'timeRange'));
  let dated = true;
  for (const key of ['start', 'end'])
    dated =
      set.rule('timeRange.' + key, () => {
        if (
          typeof time[key] !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(time[key]) ||
          !Number.isFinite(Date.parse(time[key])) ||
          new Date(time[key]).toISOString().slice(0, 10) !== time[key]
        )
          invalid('timeRange.' + key + ' must be a real YYYY-MM-DD date.');
      }) && dated;
  // The order reads both dates: it runs only when both held.
  if (dated)
    set.rule('timeRange.start', () => {
      if (time.start > time.end) invalid('timeRange.start cannot follow end.');
    });
  const zoned = set.rule('timeRange.timeZone', () => {
    if (time.timeZone !== undefined && !['UTC', 'ORTZ'].includes(time.timeZone))
      invalid('timeZone must be UTC or ORTZ.');
  });
  const grained = set.rule('timeRange.granularity', () => {
    if (time.granularity !== undefined && !['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY'].includes(time.granularity))
      invalid('Unsupported report granularity.');
  });
  const entity = plan.path.split('/').at(-2),
    hourly = time.granularity === 'HOURLY';
  // The entity rules read the zone and the granularity: each runs only when its input held.
  if (zoned)
    set.rule('timeRange.timeZone', () => {
      if (entity === 'searchterms' && time.timeZone === 'UTC') invalid('Search term reports require ORTZ.');
    });
  if (grained)
    set.rule('timeRange.granularity', () => {
      if (hourly && ['searchterms', 'ads'].includes(entity!))
        invalid('HOURLY granularity is unavailable for ads and search terms.');
    });
  set.rule('fields', () => {
    if (
      body.fields !== undefined &&
      (!Array.isArray(body.fields) || body.fields.some((v: unknown) => typeof v !== 'string' || !v))
    )
      invalid('fields must be an array of native metric names.');
  });
  if (body.groupBy !== undefined && grained)
    set.rule('groupBy', () => {
      const excluded =
        hourly || ['keywords', 'searchterms'].includes(entity!)
          ? ['ageRange', 'gender', 'countryCode', 'adminArea', 'locality']
          : entity === 'ads'
            ? ['deviceClass']
            : [];
      if (
        !Array.isArray(body.groupBy) ||
        body.groupBy.some(
          (v: unknown) =>
            ![
              'deviceClass',
              'ageRange',
              'gender',
              'countryCode',
              'adminArea',
              'locality',
              'storefront',
              'countryOrRegion',
            ].includes(String(v)) || excluded.includes(String(v)),
        )
      )
        invalid('Unsupported groupBy for this report entity or granularity.');
    });
  if (body.options !== undefined) {
    const options = body.options;
    if (
      set.rule('options', () => {
        if (!object(options)) invalid('options must be an object.');
      }) &&
      object(options)
    ) {
      set.rule('options', () => keys(options, ['includeRows'], 'options'));
      set.rule('options.includeRows', () => {
        if (
          options.includeRows !== undefined &&
          (!Array.isArray(options.includeRows) ||
            options.includeRows.some((v: unknown) => !['GRAND_TOTAL', 'EMPTY_METRICS'].includes(String(v))) ||
            (entity === 'searchterms' && options.includeRows.length > 0))
        )
          invalid('Unsupported includeRows option for this report.');
      });
    }
  }
  set.done();
}
/** App search (GET search/apps) takes only its documented URL selectors, bounded. */
function searchQuery(query: JsonObject) {
  const set = violationSet('INVALID_APPLE_REQUEST', [], true);
  set.rule('query', () => keys(query, ['query', 'returnOwnedApps', 'limit', 'offset'], 'app search'));
  set.rule('query.query', () => {
    if (
      query.query !== undefined &&
      (typeof query.query !== 'string' || !query.query.trim() || query.query.length > 100)
    )
      invalid('query must be a nonempty app name or ID of at most 100 characters.');
  });
  set.rule('query.returnOwnedApps', () => {
    if (query.returnOwnedApps !== undefined && !['true', 'false', true, false].includes(query.returnOwnedApps))
      invalid('returnOwnedApps must be true or false.');
  });
  const integer = (value: unknown, minimum: number, maximum: number) =>
    value === undefined || (/^\d{1,7}$/.test(String(value)) && Number(value) >= minimum && Number(value) <= maximum);
  set.rule('query.limit', () => {
    if (!integer(query.limit, 1, 1000)) invalid('limit must be an integer from 1 to 1000.');
  });
  set.rule('query.offset', () => {
    if (!integer(query.offset, 0, 1000000)) invalid('offset must be an integer from 0 to 1000000.');
  });
  set.done();
}
/** Final validation happens after generic alias merging so hidden scope changes cannot slip through. */
export function validateApplePlan(plan: CompiledRequest): CompiledRequest {
  if (plan.gateway !== gateway || !actions.has(plan.action)) return plan;
  numericId(plan.accountId, 'account_id');
  for (const segment of plan.path.split('/'))
    if (!/^[a-z-]+$/.test(segment) && segment && segment !== 'v1') numericId(segment, 'resource ID');
  if (plan.path.startsWith('/v1/ad-accounts/') && plan.path.split('/').at(-1) !== plan.accountId)
    throw new MirrorError('ACCOUNT_SCOPE_MISMATCH', 'The ad account resource must match account_id.', {}, 403);
  const query = {...plan.query};
  const body = plan.body === undefined ? undefined : structuredClone(plan.body);
  for (const bag of [query, object(body) ? body : {}])
    for (const key of ['account_id', 'ad_account_id', 'org_id']) delete bag[key];
  const kind = actions.get(plan.action)!.raw.kind;
  if (kind === 'search') searchQuery(query);
  else if (Object.keys(query).length)
    invalid('These Apple v1 routes do not accept URL query parameters. Put native query selectors in payload.');
  if (kind === 'insight') {
    if (!object(body)) invalid('Insight and suggestion payloads must be objects.');
    if (JSON.stringify(body).length > 65536) invalid('Insight and suggestion payloads are limited to 64 KiB.');
  } else if (kind === 'query' || kind === 'report') {
    if (!object(body)) invalid('Query and report payloads must be objects.');
    if (kind === 'report') reportBody(plan, body);
    else queryBody(body, false);
  } else if (kind === 'write' && appleEntityKind(plan)) {
    assertAppleEntityWrite({...plan, query, body});
  } else if (kind === 'write' && plan.method !== 'DELETE') {
    if (!object(body) || !Object.keys(body).length) invalid('Campaign writes require a nonempty native payload.');
    const create = plan.method === 'POST';
    keys(
      body,
      [
        'name',
        'startTime',
        'endTime',
        'status',
        'dailyBudget',
        'sharedBudgets',
        'targeting',
        'bidStrategy',
        'invoiceDetail',
        'regulationResponses',
        ...(create ? ['adAccountId', 'billingEvent', 'promotedObjectType', 'promotedObjectId'] : []),
      ],
      'campaign',
    );
    if (create) {
      for (const key of [
        'adAccountId',
        'name',
        'billingEvent',
        'promotedObjectType',
        'promotedObjectId',
        'dailyBudget',
        'targeting',
      ])
        if (body[key] === undefined) invalid('Campaign creation requires ' + key + '.');
      numericId(body.adAccountId, 'adAccountId');
      if (String(body.adAccountId) !== plan.accountId)
        throw new MirrorError('ACCOUNT_SCOPE_MISMATCH', 'Campaign adAccountId must match account_id.', {}, 403);
    }
  }
  return {
    ...plan,
    query,
    ...(body === undefined ? {} : {body}),
    headers: {...plan.headers, 'X-AP-Context': 'adAccountId=' + plan.accountId + ';'},
    warnings: [...plan.warnings, 'Independent Apple Platform API v1 extension; native vendor rules still apply.'],
  };
}
export function validateAppleResponse(plan: CompiledRequest, value: unknown) {
  if (plan.gateway !== gateway || !actions.has(plan.action) || !plan.readOnly) return;
  const fail = () => {
    throw new MirrorError(
      'UPSTREAM_RESPONSE_INVALID',
      'Apple v1 response does not contain the expected result envelope.',
      {},
      502,
    );
  };
  if (!object(value) || value.result === undefined || value.result === null) fail();
  const data = value as JsonObject,
    kind = actions.get(plan.action)!.raw.kind,
    // An app is keyed by its App Store adamId, not an Apple Ads resource id (PRV-07 B).
    key = plan.action === 'apple_ads_v1_app_get' ? 'adamId' : 'id';
  // Any returned resource of another ad account is refused first, whatever else is wrong with the envelope.
  const scoped = Array.isArray(data.result)
    ? data.result
    : kind !== 'report' && object(data.result)
      ? [data.result]
      : [];
  for (const row of scoped)
    if (object(row) && row.adAccountId !== undefined && String(row.adAccountId) !== plan.accountId)
      throw new MirrorError('ACCOUNT_SCOPE_MISMATCH', 'Apple returned a resource for another ad account.', {}, 502);
  if (
    ((kind === 'query' || kind === 'search') && !Array.isArray(data.result)) ||
    (kind === 'report' && (!object(data.result) || !Array.isArray(data.result.rows))) ||
    (kind === 'get' && (!object(data.result) || data.result[key] === undefined)) ||
    (kind === 'insight' && !object(data.result) && !Array.isArray(data.result))
  )
    fail();
  if (kind === 'search' || kind === 'insight') {
    if (Array.isArray(data.result) && data.result.some((row: unknown) => !object(row))) fail();
    return;
  }
  const rows = kind === 'query' ? data.result : kind === 'get' ? [data.result] : [];
  for (const row of rows) if (!object(row) || row[key] === undefined) fail();
  if (kind === 'get' && String(data.result[key]) !== plan.path.split('/').at(-1)) fail();
}
