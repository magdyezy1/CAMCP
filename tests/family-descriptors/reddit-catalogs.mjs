// reddit_catalogs: PATCH /api/v3/product_sets/{id} (Reddit Ads API v3). The decisive field is the product set's current
// `name`, which the update overwrites; the review reads it from the catalog's own set list and the record.
const business = 'b-111';
const lists = state => ({
  ['/api/v3/businesses/' + business + '/product_catalogs']: [state['/api/v3/product_catalogs/cat1']],
  '/api/v3/product_catalogs/cat1/product_sets': [state['/api/v3/product_sets/set1']],
});
export default {
  family: 'reddit_catalogs',
  risk: 'settings',
  gateway: 'reddit_native_action',
  account: 'a2_111',
  connection: {scopes: ['adsread', 'adsedit'], userAgent: 'server:amcp-tests:0.1.0 (local mock)'},
  owned: ['businesses/' + business, 'product_catalogs/cat1', 'product_sets/set1'],
  arguments: {
    operation: 'reddit_catalog_ops',
    arguments: {
      action: 'UPDATE_PRODUCT_SET',
      account_id: 'a2_111',
      params: {product_set_id: 'set1'},
      payload: {data: {name: 'Boots'}},
    },
  },
  seed: () => ({
    '/api/v3/product_catalogs/cat1': {
      id: 'cat1',
      business_id: business,
      name: 'Shop',
      default_currency: 'USD',
      default_language: 'en',
      event_sources: [],
    },
    '/api/v3/product_sets/set1': {id: 'set1', catalog_id: 'cat1', name: 'Shoes', filter: '{}'},
  }),
  isWrite: ({method}) => method !== 'GET',
  provider({method, path, body, state, mode}) {
    if (method === 'GET') {
      if (path === '/api/v3/ad_accounts/a2_111')
        return {json: {data: {id: 'a2_111', name: 'Account', business_id: business}}};
      const list = lists(state)[path];
      // Another page: Reddit names it with pagination.next_url (the same one every time here, which the list read refuses as a repeated cursor).
      if (list)
        return {
          json: {
            data: structuredClone(list),
            pagination: {next_url: mode.paginate ? 'https://ads-api.reddit.com' + path + '?page.token=x' : null},
          },
        };
      if (!state[path]) return undefined;
      return {
        json: {
          data: structuredClone(state[path]),
          ...(mode.paginate ? {pagination: {next_url: 'https://ads-api.reddit.com' + path + '?page.token=x'}} : {}),
        },
      };
    }
    if (method === 'PATCH' && state[path]) {
      // A partial answer: the receipt does not show the name that was sent.
      if (mode.partial) return {json: {data: {...state[path], ...body.data, name: 'Other'}}};
      state[path] = {...state[path], ...body.data};
      return {json: {data: structuredClone(state[path])}};
    }
  },
  paginatedCodes: ['STATE_READ_FAILED'],
  decisive: {change: state => (state['/api/v3/product_sets/set1'].name = 'Sandals'), field: /name/},
};
