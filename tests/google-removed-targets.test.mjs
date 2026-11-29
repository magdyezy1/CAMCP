// R2.5 r25-fr-gleft L2: a Google Ads removal whose every target the review's state read shows as REMOVED is "no change" at prepare, as a
// listing-group build whose targets already have the tree is (g3): nothing prepared, nothing sent, no review, workflow state "complete".
// Rebuilt offline with synthetic IDs and a synthetic Google that answers the state read with the fields the query selects.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {account, at, google} from './fixtures/google-shopping-build.mjs';

const actor = {tenantId: 'gleft', userId: 'writer', role: 'operator'},
  admin = {...actor, role: 'admin'};
// resource: [collection in the resource name, row key of the search answer, mutate action]
const kinds = {
  budget: ['campaignBudgets', 'campaignBudget', 'google_ads_v23_campaign_budget_mutate_campaign_budgets'],
  campaign: ['campaigns', 'campaign', 'google_ads_v23_campaign_mutate_campaigns'],
  adGroup: ['adGroups', 'adGroup', 'google_ads_v23_ad_group_mutate_ad_groups'],
};
function customer(kind, rows) {
  const [collection, key, action] = kinds[kind];
  const store = new Store(':memory:', Buffer.alloc(32, 63).toString('base64'));
  store.putConnection(
    admin,
    {
      id: 'c',
      tenantId: actor.tenantId,
      gateway: google,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  store.rememberResource({id: 'c', tenantId: actor.tenantId, gateway: google}, account, '111');
  const mutates = [];
  const s = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init = {}) => {
      const path = new URL(String(url)).pathname,
        body = JSON.parse(String(init.body ?? '{}'));
      if (!path.endsWith('/googleAds:search')) {
        mutates.push(body);
        return Response.json({results: (body.operations ?? []).map(o => ({resourceName: o.remove}))});
      }
      if (/FROM customer/.test(body.query))
        return Response.json({results: [{customer: {id: account, currencyCode: 'USD', timeZone: 'UTC'}}]});
      const wanted = [...String(body.query).matchAll(/'(customers\/[^']+)'/g)].map(m => m[1]),
        snake = key.replace(/[A-Z]/g, c => '_' + c.toLowerCase()),
        selected = new Set(
          [...String(body.query).matchAll(new RegExp(snake + '\\.([a-z_]+)', 'g'))].map(m =>
            m[1].replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
          ),
        );
      return Response.json({
        results: rows
          .filter(r => wanted.includes(r.resourceName))
          .map(r => ({[key]: Object.fromEntries(Object.entries(r).filter(([k]) => selected.has(k)))})),
      });
    }),
    undefined,
    {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  );
  return {
    store,
    mutates,
    prepare: names =>
      s.call(
        'amcp_write',
        {
          action: 'prepare',
          gateway: google,
          connection_id: 'c',
          arguments: {
            account_id: account,
            action,
            payload: {operations: names.map(n => ({remove: at(collection, n)}))},
          },
        },
        actor,
      ),
  };
}
const row = (kind, n, status, extra = {}) => ({
  resourceName: at(kinds[kind][0], n),
  name: kind + ' ' + n,
  ...(status === undefined ? {} : {status}),
  ...(kind === 'budget' ? {amountMicros: '1000000', deliveryMethod: 'STANDARD', referenceCount: '0'} : {}),
  ...(kind === 'campaign' ? {campaignBudget: at('campaignBudgets', '9'), advertisingChannelType: 'SHOPPING'} : {}),
  ...(kind === 'adGroup' ? {campaign: at('campaigns', '40'), cpcBidMicros: '1000000'} : {}),
  ...extra,
});

test('L2: a budget, a campaign and an ad group already REMOVED each answer no_change at prepare: no review, nothing sent, state complete', async t => {
  for (const kind of Object.keys(kinds)) {
    const x = customer(kind, [row(kind, '7', 'REMOVED'), row(kind, '8', 'REMOVED')]);
    t.after(() => x.store.close());
    for (const names of [['7'], ['7', '8']]) {
      const r = await x.prepare(names);
      assert.equal(r.success, true, kind + ': ' + JSON.stringify(r).slice(0, 500));
      assert.equal(r.data.no_change, true, kind);
      assert.equal(r.data.executed, false, kind);
      assert.equal(r.data.review_id, undefined, kind);
      assert.match(r.data.summary, /already removed/i, kind);
      assert.equal(r.meta.workflow.state, 'complete', kind);
      assert.equal(r.meta.workflow.next_call, undefined, kind);
      assert.equal(r.meta.workflow.review_id, undefined, kind);
    }
    assert.equal(x.mutates.length, 0, kind + ': nothing sent');
  }
});

test('L2 negative: a live target, a mixed batch, a status that is not REMOVED and a row without status keep their review (destructive, irreversible, review_id)', async t => {
  const cases = {
    'a live target': ['budget', [row('budget', '7', 'ENABLED')], ['7']],
    'a paused target': ['campaign', [row('campaign', '7', 'PAUSED')], ['7']],
    'a live ad group': ['adGroup', [row('adGroup', '7', 'ENABLED')], ['7']],
    'a mixed batch': ['campaign', [row('campaign', '7', 'REMOVED'), row('campaign', '8', 'ENABLED')], ['7', '8']],
    'a mixed batch, live first': ['budget', [row('budget', '7', 'ENABLED'), row('budget', '8', 'REMOVED')], ['7', '8']],
    'a row without status': ['campaign', [row('campaign', '7', undefined)], ['7']],
    'a status in another case': ['adGroup', [row('adGroup', '7', 'removed')], ['7']],
    'a status that is no string': ['budget', [row('budget', '7', 4)], ['7']],
  };
  for (const [name, [kind, rows, names]] of Object.entries(cases)) {
    const x = customer(kind, rows);
    t.after(() => x.store.close());
    const r = await x.prepare(names);
    assert.equal(r.success, true, name + ': ' + JSON.stringify(r).slice(0, 400));
    assert.equal(r.data.no_change, undefined, name);
    assert.equal(typeof r.data.review_id, 'string', name);
    assert.equal(r.data.effects.destructive, true, name);
    assert.equal(r.data.effects.irreversible, true, name);
    assert.equal(r.meta.workflow.state, 'review_required', name);
    assert.equal(x.mutates.length, 0, name + ': prepare sends nothing');
  }
});

test('L2 negative: a target the read does not return never answers no_change', async t => {
  // One of two targets is REMOVED and the other is missing from the read: whatever Google's state read and the review make of it,
  // it is not "nothing to change" (today it is refused as a state that is not complete).
  const x = customer('campaign', [row('campaign', '7', 'REMOVED')]);
  t.after(() => x.store.close());
  const r = await x.prepare(['7', '8']);
  assert.notEqual(r.data?.no_change, true, JSON.stringify(r).slice(0, 400));
  assert.equal(x.mutates.length, 0);
});
