// r25-bulk-edits through the real service on a synthetic Microsoft Advertising: ad groups of two campaigns, with no parent_id, are found by the scan
// down from the account (ScopeGuard authorizes every scan read), become one part for each campaign, and are sent once, each under its own campaign.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {microsoftGateway as gateway, microsoftScope} from '../dist/src/microsoft-native.js';

const admin = {tenantId: 'ms-bulk', userId: 'u', role: 'admin'},
  operator = {...admin, role: 'operator'},
  connection = {
    id: 'ms',
    tenantId: 'ms-bulk',
    label: 'Synthetic Microsoft',
    gateway,
    accounts: ['123'],
    writeAccounts: ['123'],
    accountCustomers: {123: '456'},
    scopes: [microsoftScope],
    enabled: true,
  };

test('Microsoft ad groups of two campaigns: scanned from the account, one PUT for each campaign, sent once', async () => {
  const store = new Store(':memory:', Buffer.alloc(32, 57).toString('base64')),
    adGroups = {
      100: [
        {Id: '1', Name: 'G1', Status: 'Active'},
        {Id: '2', Name: 'G2', Status: 'Active'},
      ],
      200: [{Id: '3', Name: 'G3', Status: 'Active'}],
    },
    campaigns = ['100', '200'].map(Id => ({
      Id,
      Name: 'C' + Id,
      Status: 'Active',
      CampaignType: 'Search',
      DailyBudget: 10,
    })),
    seen = [],
    puts = [];
  store.putConnection(admin, connection, {accessToken: 'synthetic', developerToken: 'synthetic'});
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init = {}) => {
      const path = new URL(String(url)).pathname,
        body = init.body ? JSON.parse(String(init.body)) : {};
      seen.push((init.method ?? 'GET') + ' ' + path);
      if (path.endsWith('/Campaigns/QueryByAccountId')) return Response.json({Campaigns: campaigns});
      if (path.endsWith('/Campaigns/QueryByIds'))
        return Response.json({Campaigns: campaigns.filter(c => body.CampaignIds.includes(c.Id))});
      if (path.endsWith('/AdGroups/QueryByCampaignId'))
        return Response.json({AdGroups: adGroups[body.CampaignId] ?? []});
      if (path.endsWith('/AdGroups/QueryByIds'))
        return Response.json({AdGroups: (adGroups[body.CampaignId] ?? []).filter(g => body.AdGroupIds.includes(g.Id))});
      if ((init.method ?? 'GET') === 'PUT' && path.endsWith('/AdGroups')) {
        puts.push(body);
        for (const r of body.AdGroups) {
          const g = adGroups[body.CampaignId].find(x => x.Id === r.Id);
          Object.assign(g, r, {Id: g.Id});
        }
        return Response.json({PartialErrors: []});
      }
      if (/GetAccount|Account/.test(path))
        return Response.json({Account: {Id: '123', ParentCustomerId: '456', CurrencyCode: 'USD'}});
      throw new Error('Unexpected Microsoft request ' + path);
    }),
    undefined,
    {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  );
  try {
    const login = {id: 'ms', tenantId: 'ms-bulk', gateway};
    for (const id of ['campaigns/100', 'campaigns/200', 'adgroups/1', 'adgroups/2', 'adgroups/3'])
      store.rememberResource(login, '123', id);
    const r = await service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        connection_id: 'ms',
        arguments: {
          action: 'bulk_set',
          account_id: '123',
          payload: {level: 'ad_group', ids: ['1', '2', '3'], field: 'status', value: 'Paused'},
        },
      },
      operator,
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 1800) + JSON.stringify(seen));
    assert.deepEqual(
      r.data.parts.map(p => p.ids),
      [['1', '2'], ['3']],
    );
    assert.equal(puts.length, 0);
    const done = await service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: r.data.review_id,
        idempotency_key: r.data.review_id,
        confirmed: true,
        spend_change_confirmed: true,
      },
      operator,
    );
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 1800));
    assert.deepEqual(
      puts.map(p => [p.CampaignId, p.AdGroups.map(g => g.Id)]),
      [
        ['100', ['1', '2']],
        ['200', ['3']],
      ],
    );
  } finally {
    store.close();
  }
});

test('a bulk rename gets each part’s name check: a name another campaign holds is NAME_ALREADY_USED, a free one carries its name_check (name-uniqueness agrees with the same-scope rule)', async () => {
  const store = new Store(':memory:', Buffer.alloc(32, 58).toString('base64')),
    campaigns = ['100', '200'].map(Id => ({
      Id,
      Name: 'C' + Id,
      Status: 'Active',
      CampaignType: 'Search',
      DailyBudget: 10,
    }));
  store.putConnection(admin, connection, {accessToken: 'synthetic', developerToken: 'synthetic'});
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init = {}) => {
      const path = new URL(String(url)).pathname,
        body = init.body ? JSON.parse(String(init.body)) : {};
      if (path.endsWith('/Campaigns/QueryByAccountId')) return Response.json({Campaigns: campaigns});
      if (path.endsWith('/Campaigns/QueryByIds'))
        return Response.json({Campaigns: campaigns.filter(c => body.CampaignIds.includes(c.Id))});
      if (/GetAccount|Account/.test(path))
        return Response.json({Account: {Id: '123', ParentCustomerId: '456', CurrencyCode: 'USD'}});
      throw new Error('Unexpected Microsoft request ' + path);
    }),
    undefined,
    {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  );
  try {
    const login = {id: 'ms', tenantId: 'ms-bulk', gateway};
    for (const id of ['campaigns/100', 'campaigns/200']) store.rememberResource(login, '123', id);
    const rename = name =>
      service.call(
        'amcp_write',
        {
          action: 'prepare',
          gateway,
          connection_id: 'ms',
          arguments: {
            action: 'bulk_set',
            account_id: '123',
            payload: {level: 'campaign', ids: ['100'], field: 'name', value: name},
          },
        },
        operator,
      );
    const taken = await rename('C200');
    assert.equal(taken.success, false);
    assert.equal(taken.error.code, 'NAME_ALREADY_USED', JSON.stringify(taken.error).slice(0, 600));
    const free = await rename('Fresh name');
    assert.equal(free.success, true, JSON.stringify(free.error ?? free.data).slice(0, 800));
    assert.ok(free.data.parts[0].name_check, 'the part shows its name_check');
    // Two ids on one name: the same-scope rule refuses first, before any read, and agrees with the provider's rule.
    const two = await service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        connection_id: 'ms',
        arguments: {
          action: 'bulk_set',
          account_id: '123',
          payload: {level: 'campaign', ids: ['100', '200'], field: 'name', value: 'Same'},
        },
      },
      operator,
    );
    assert.equal(two.error.code, 'INVALID_ARGUMENT');
    assert.equal(two.error.details.kind, 'impossible');
  } finally {
    store.close();
  }
});
