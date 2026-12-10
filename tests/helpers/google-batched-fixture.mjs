import assert from 'node:assert/strict';
import {Store} from '../../dist/src/store.js';
import {Registry} from '../../dist/src/catalog.js';
import {MirrorService} from '../../dist/src/service.js';
import {NativeTransport} from '../../dist/src/transport.js';
import {gaqlRefusal} from '../../dist/tests/helpers/google-gaql-guard.js';

/** The Google ad group fixture of tests/google-batched-readback.test.mjs and tests/verification-batched.test.mjs (r25-m5-readbacks): synthetic, nothing contacts Google. */
export const gateway = 'google_ads_native_action',
  actor = {tenantId: 'google-batched-readback', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  action = 'google_ads_v23_ad_group_mutate_ad_groups';
export const name = i => 'customers/123/adGroups/' + (1000 + i);

export function fixture(count = 25) {
  const store = new Store(':memory:', Buffer.alloc(32, 73).toString('base64'));
  store.putConnection(
    owner,
    {
      id: 'g',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  // The ad groups as Google holds them: each a paused ad group of one paused campaign, with a name and a bid.
  const groups = new Map(
    Array.from({length: count}, (_, i) => [
      name(i),
      {
        resourceName: name(i),
        name: 'Group ' + i,
        status: 'PAUSED',
        campaign: 'customers/123/campaigns/9',
        cpcBidMicros: '1000000',
      },
    ]),
  );
  const queries = [],
    left = new Set(),
    differs = new Map();
  let wrote = false;
  const transport = new NativeTransport(async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')),
      path = new URL(String(url)).pathname;
    if (path.endsWith('googleAds:search')) {
      const query = String(body.query),
        names = [...query.matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]),
        // Google refuses a query that names a field v25 does not have (r25-google-rmf-fixes, RMF M.96/M.97): so does this fixture.
        invalid = gaqlRefusal(query);
      if (invalid) return invalid;
      if (/ FROM customer /.test(query + ' '))
        return Response.json({results: [{customer: {id: '123', currencyCode: 'USD', timeZone: 'UTC'}}]});
      if (!/ FROM ad_group /.test(query + ' ')) throw new Error('Unexpected query ' + query);
      queries.push({query, afterWrite: wrote, names});
      return Response.json({
        results: names
          .filter(n => groups.has(n) && !(wrote && left.has(n)))
          .map(n => ({
            adGroup: {...groups.get(n), ...(wrote ? (differs.get(n) ?? {}) : {})},
            campaign: {status: 'PAUSED'},
          })),
      });
    }
    if (path.endsWith('/adGroups:mutate')) {
      wrote = true;
      return Response.json({
        results: body.operations.map(op => {
          if (op.remove) {
            groups.delete(op.remove);
            return {resourceName: op.remove};
          }
          groups.set(op.update.resourceName ?? op.update.resource_name, {
            ...groups.get(op.update.resourceName ?? op.update.resource_name),
            ...camel(op.update),
          });
          return {resourceName: op.update.resourceName ?? op.update.resource_name};
        }),
      });
    }
    throw new Error('Unexpected write ' + path);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const call = (tool, input) => service.call(tool, input, actor);
  /** Prepare, execute and verify one review of the operations; the receipt of the verification. */
  async function change(operations) {
    const p = await call('amcp_write', {
      action: 'prepare',
      gateway,
      arguments: {action, account_id: '123', payload: {operations}},
    });
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 700));
    const e = await call('amcp_write', {
      action: 'execute',
      review_id: p.data.review_id,
      idempotency_key: p.data.review_id,
      confirmed: true,
      spend_change_confirmed: true,
    });
    assert.equal(e.success, true, JSON.stringify(e).slice(0, 700));
    const v = await call('amcp_campaign', {action: 'verify', review_id: p.data.review_id});
    assert.equal(v.success, true, JSON.stringify(v).slice(0, 700));
    return v.data;
  }
  const readBacks = () => queries.filter(q => q.afterWrite);
  return {store, queries, left, differs, change, readBacks, groups, transport, actor};
}
const camel = update => {
  const {resource_name: _r, resourceName: _n, update_mask: _m, ...rest} = update;
  return Object.fromEntries(
    Object.entries(rest).map(([k, v]) => [k.replace(/_([a-z])/g, (_x, c) => c.toUpperCase()), v]),
  );
};

export const rename = i => ({update: {resource_name: name(i), name: 'Renamed ' + i}, update_mask: 'name'});
