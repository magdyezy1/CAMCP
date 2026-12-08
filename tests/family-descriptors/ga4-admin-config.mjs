// ga4_admin_config: PATCH https://analyticsadmin.googleapis.com/v1beta/properties/{id}/keyEvents/{id}?updateMask=defaultValue
// (Google Analytics Admin API v1beta, properties.keyEvents.patch) changing a key event's default value, which feeds the
// value reported for every purchase. The decisive field is the key event's own row in keyEvents.list: a default value
// changed in Google Analytics after the review changes the row the edit produces.
const property = 'properties/123',
  name = property + '/keyEvents/1',
  list = '/v1beta/' + property + '/keyEvents';

export default {
  family: 'ga4_admin_config',
  risk: 'budget',
  gateway: 'ga4_native_action',
  account: '123',
  connection: {scopes: ['https://www.googleapis.com/auth/analytics.edit']},
  arguments: {
    operation: 'ga4_metadata_ops',
    arguments: {
      action: 'admin_update_key_event',
      property: '123',
      name,
      updateMask: 'defaultValue',
      request: {defaultValue: {numericValue: 9, currencyCode: 'SAR'}},
    },
  },
  seed: () => ({
    keyEvents: [
      {
        name,
        eventName: 'purchase',
        countingMethod: 'ONCE_PER_EVENT',
        defaultValue: {numericValue: 5, currencyCode: 'SAR'},
        custom: true,
        deletable: true,
      },
    ],
  }),
  isWrite: ({method}) => method !== 'GET',
  provider({method, url, path, body, state, mode}) {
    if (method === 'GET' && path === list) {
      // Every page after the first names the cursor it was read with again: a list that never ends.
      if (mode.paginate && url.searchParams.has('pageToken'))
        return {json: {nextPageToken: url.searchParams.get('pageToken')}};
      return {json: {keyEvents: structuredClone(state.keyEvents), ...(mode.paginate ? {nextPageToken: 'more'} : {})}};
    }
    if (method === 'PATCH' && path === '/v1beta/' + name) {
      // A partial receipt: Google accepts the request but names no key event.
      if (mode.partial) return {json: {}};
      state.keyEvents[0] = {...state.keyEvents[0], ...body};
      return {json: state.keyEvents[0]};
    }
  },
  decisive: {
    change: state => (state.keyEvents[0].defaultValue = {numericValue: 7, currencyCode: 'SAR'}),
    field: /defaultValue/,
  },
};
