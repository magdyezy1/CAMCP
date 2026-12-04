// r25-bulk-edits, full coverage (lead 2026-12-04): every provider's table uses the provider's real update route. For each level these tests build the
// read and the parts of TWO OR MORE entities, check that every native action it names is in the catalog, that a read answer is understood (ids, current
// value), that the entities already at the value are left out, and that the parts are the provider's own shape (Google's mutate of 25, X's batch of 20,
// Microsoft's records, one PATCH an entity for Snapchat, LinkedIn, Reddit, DV360 and Apple).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {bulkTables} from './helpers/bulk-tables.mjs';
import {expandBulkSet, parseBulkSet} from '../dist/src/bulk-edits.js';

const registry = new Registry(),
  account = '12345';
const cases = [
  // [gateway, level, parent, ids, value, held (what the entities hold), reply(ids, held) -> read answer, per-part check]
  [
    'meta_native_action',
    'adset',
    undefined,
    ['91', '92'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({id: ids[0], name: 'N', status: held}),
    parts => {
      assert.equal(parts.length, 2, 'one POST an entity');
      assert.deepEqual(parts[1].arguments.payload, {status: 'PAUSED'});
      assert.equal(parts[1].arguments.ad_set_id, '92');
    },
  ],
  [
    'google_ads_native_action',
    'campaign',
    undefined,
    ['11', '12', '13'],
    'PAUSED',
    'ENABLED',
    (ids, held) => ({
      results: ids.map(id => ({
        campaign: {resourceName: 'customers/' + account + '/campaigns/' + id, status: held, name: 'N' + id},
      })),
    }),
    parts => {
      assert.equal(parts.length, 1, 'one mutate of up to 25');
      assert.equal(parts[0].arguments.payload.operations.length, 3);
      assert.deepEqual(parts[0].arguments.payload.operations[1], {
        update: {resource_name: 'customers/' + account + '/campaigns/12', status: 'PAUSED'},
        update_mask: 'status',
      });
    },
  ],
  [
    'google_ads_native_action',
    'ad_group_ad',
    undefined,
    ['5~1', '5~2'],
    'PAUSED',
    'ENABLED',
    (ids, held) => ({
      results: ids.map(id => ({adGroupAd: {resourceName: 'customers/' + account + '/adGroupAds/' + id, status: held}})),
    }),
    parts =>
      assert.equal(
        parts[0].arguments.payload.operations[0].update.resource_name,
        'customers/' + account + '/adGroupAds/5~1',
      ),
  ],
  [
    'microsoft_ads_native_action',
    'campaign',
    undefined,
    ['21', '22'],
    'Paused',
    'Active',
    (ids, held) => ({Campaigns: ids.map(id => ({Id: id, Status: held, Name: 'N' + id}))}),
    parts =>
      assert.deepEqual(parts[0].arguments.payload.Campaigns, [
        {Id: '21', Status: 'Paused'},
        {Id: '22', Status: 'Paused'},
      ]),
  ],
  [
    'criteo_native_action',
    'line_item',
    undefined,
    ['101', '102'],
    'paused',
    'active',
    (ids, held) => ({
      data: ids.map(id => ({id, type: 'RetailMediaLineItem', attributes: {name: 'L' + id, status: held}})),
    }),
    parts => {
      assert.equal(parts.length, 2, 'one complete PUT an entity, which the review fills from the live read');
      assert.deepEqual(parts[1].arguments.arguments.payload, {
        data: {type: 'SponsoredProductsLineItem', attributes: {status: 'paused'}},
      });
      assert.deepEqual(parts[1].arguments.arguments.params, {lineItemId: '102'});
    },
  ],
  [
    'linkedin_native_action',
    'campaign_group',
    undefined,
    ['111', '112'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({id: Number(ids[0]), status: held, name: 'G'}),
    parts => assert.equal(parts[1].arguments.path_params.campaign_group_id, '112'),
  ],
  [
    'x_ads_native_action',
    'campaign',
    undefined,
    ['a1', 'a2'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({data: ids.map(id => ({id, entity_status: held, name: 'N'}))}),
    parts =>
      assert.deepEqual(parts[0].arguments.payload, [
        {operation_type: 'Update', params: {campaign_id: 'a1', entity_status: 'PAUSED'}},
        {operation_type: 'Update', params: {campaign_id: 'a2', entity_status: 'PAUSED'}},
      ]),
  ],
  [
    'linkedin_native_action',
    'campaign',
    undefined,
    ['41', '42'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({id: Number(ids[0]), status: held, name: 'N'}),
    parts => {
      assert.equal(parts.length, 2, 'one PARTIAL_UPDATE an entity');
      assert.deepEqual(parts[1].arguments.payload, {patch: {$set: {status: 'PAUSED'}}});
      assert.equal(parts[1].arguments.path_params.campaign_id, '42');
    },
  ],
  [
    'reddit_native_action',
    'ad_group',
    undefined,
    ['51', '52'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({data: {id: ids[0], configured_status: held, name: 'N'}}),
    parts => {
      assert.equal(parts.length, 2);
      assert.equal(parts[0].arguments.arguments.action, 'UPDATE_AD_GROUP');
      assert.deepEqual(parts[1].arguments.arguments.payload, {data: {configured_status: 'PAUSED'}});
    },
  ],
  [
    'snapchat_native_action',
    'adsquad',
    undefined,
    ['61', '62'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({adsquads: [{adsquad: {id: ids[0], campaign_id: 'camp1', status: held, name: 'N'}}]}),
    parts => {
      assert.equal(parts.length, 2);
      assert.deepEqual(parts[0].arguments.path_params, {campaign_id: 'camp1', ad_squad_id: '61'});
      assert.deepEqual(parts[0].arguments.payload, [{op: 'replace', path: '/status', value: 'PAUSED'}]);
    },
  ],
  [
    'dv360_native_action',
    'line_item',
    undefined,
    ['71', '72'],
    'ENTITY_STATUS_PAUSED',
    'ENTITY_STATUS_ACTIVE',
    (ids, held) => ({lineItemId: ids[0], entityStatus: held, displayName: 'N'}),
    parts => {
      assert.equal(parts.length, 2);
      assert.deepEqual(parts[1].arguments.params, {
        advertiserId: account,
        lineItemId: '72',
        updateMask: 'entityStatus',
      });
      assert.deepEqual(parts[1].arguments.body, {entityStatus: 'ENTITY_STATUS_PAUSED'});
    },
  ],
  [
    'apple_ads_native_action',
    'adgroup',
    undefined,
    ['81', '82'],
    'PAUSED',
    'ENABLED',
    (ids, held) => ({result: {id: ids[0], status: held, name: 'N'}}),
    parts => {
      assert.equal(parts.length, 2);
      assert.deepEqual(parts[0].arguments.payload, {status: 'PAUSED'});
      assert.deepEqual(parts[1].arguments.path_params, {id: '82'});
    },
  ],
];

const call = (gateway, level, parent, ids, field, value) => ({
  gateway,
  arguments: {
    action: 'bulk_set',
    account_id: account,
    payload: {level, ids, field, value, ...(parent ? {parent_id: parent} : {})},
  },
});

for (const [gateway, level, parent, ids, value, held, reply, check] of cases)
  test(
    gateway +
      ' ' +
      level +
      ': two or more entities become the provider’s own parts; those already at the value are left out',
    async () => {
      const table = bulkTables[gateway],
        parsed = parseBulkSet(call(gateway, level, parent, ids, 'status', value), table),
        reads = [];
      // Every entity holds `held`: all become parts, and the parts have the provider's shape.
      const read = held_ => async args => {
        reads.push(args);
        // A one-entity read answers for the id it names; a list read for all.
        const named = ids.filter(id => JSON.stringify(args).includes(JSON.stringify(id)));
        return {status: 200, headers: {}, data: reply(named.length ? named : ids, held_)};
      };
      const built = await expandBulkSet(parsed, table, read(held));
      assert.ok(built.group, 'a group is built');
      check(built.group.parts);
      // A bulk part is an ordinary update: it carries no mark of built operations, so the 500-operation limit of a hand-sent review stays (invariant 9).
      assert.ok(built.group.parts.every(p => p.mark === undefined));
      assert.equal(
        built.group.parts.reduce((n, p) => n + p.records, 0),
        ids.length,
      );
      // Every entity already holds the wanted value: nothing is built.
      const none = await expandBulkSet(parsed, table, read(value));
      assert.equal(none.group, undefined);
      assert.equal(none.skipped.length, ids.length);
      // Every native action the table names is in the provider's catalog (a delegated gateway names its operation's actions inside).
      const tool = registry.tools.get(gateway);
      if (tool?.mode !== 'delegated')
        for (const action of [reads[0].action, built.group.parts[0].arguments.action])
          assert.ok(registry.action(gateway, action), action + ' is a catalog action of ' + gateway);
    },
  );

test('every table has a status field, and no table can delete or touch money', () => {
  for (const [gateway, table] of Object.entries(bulkTables))
    for (const [level, l] of Object.entries(table)) {
      assert.ok(l.fields.status, gateway + ' ' + level + ' has status');
      assert.deepEqual(
        Object.keys(l.fields).filter(f => /budget|bid|target|delete/i.test(f)),
        [],
        gateway + ' ' + level,
      );
      assert.throws(() => l.fields.status.check('DELETE'), /./);
      assert.throws(() => l.fields.status.check('DELETED'), /./);
      assert.throws(() => l.fields.status.check('REMOVED'), /./);
    }
});

test('a level without a parent refuses payload.parent_id; one with a parent takes it as optional', () => {
  const ms = bulkTables.microsoft_ads_native_action;
  assert.throws(
    () => parseBulkSet(call('microsoft_ads_native_action', 'campaign', '9', ['1'], 'status', 'Paused'), ms),
    e => e.details.field === 'payload.parent_id',
  );
  assert.doesNotThrow(() =>
    parseBulkSet(call('microsoft_ads_native_action', 'ad_group', undefined, ['1'], 'status', 'Paused'), ms),
  );
  assert.doesNotThrow(() =>
    parseBulkSet(call('microsoft_ads_native_action', 'ad_group', '9', ['1'], 'status', 'Paused'), ms),
  );
});

/** A synthetic Microsoft account: campaign -> ad groups -> ads and keywords, answered by the action a read names. */
const microsoftAccount = {
  c1: {g1: {ads: ['a1', 'a2'], keywords: ['k1']}, g2: {ads: ['a3'], keywords: []}},
  c2: {g3: {ads: ['a4'], keywords: ['k2']}},
};
const adTypes = {a1: 'ResponsiveSearch', a2: 'ResponsiveSearch', a3: 'ExpandedText', a4: 'ResponsiveSearch'};
const microsoftRead = reads => async args => {
  reads.push(args);
  const p = args.payload,
    row = (Id, Status = 'Active') => ({Id, Status, Name: 'N' + Id});
  const data =
    args.action === 'GetCampaignsByAccountId'
      ? {Campaigns: Object.keys(microsoftAccount).map(id => row(id))}
      : args.action === 'GetAdGroupsByCampaignId'
        ? {AdGroups: Object.keys(microsoftAccount[p.CampaignId] ?? {}).map(id => row(id))}
        : args.action === 'GetAdsByAdGroupId'
          ? {
              Ads: Object.values(microsoftAccount)
                .flatMap(c => c[p.AdGroupId]?.ads ?? [])
                .map(id => ({...row(id), Type: adTypes[id]})),
            }
          : {
              Keywords: Object.values(microsoftAccount)
                .flatMap(c => c[p.AdGroupId]?.keywords ?? [])
                .map(id => row(id)),
            };
  return {status: 200, headers: {}, data};
};

test('Microsoft ad groups of two campaigns, with no parent_id, make one part for each campaign (the parent is found by reading down)', async () => {
  const table = bulkTables.microsoft_ads_native_action,
    reads = [],
    parsed = parseBulkSet(
      call('microsoft_ads_native_action', 'ad_group', undefined, ['g1', 'g2', 'g3'], 'status', 'Paused'),
      table,
    ),
    built = await expandBulkSet(parsed, table, microsoftRead(reads));
  assert.deepEqual(
    built.group.parts.map(p => [p.arguments.payload.CampaignId, p.arguments.payload.AdGroups.map(r => r.Id)]),
    [
      ['c1', ['g1', 'g2']],
      ['c2', ['g3']],
    ],
  );
  assert.ok(reads.length <= 40, 'the scan is bounded');
});

test('Microsoft ads and keywords carry their ad group and their campaign, both found from the reads', async () => {
  const table = bulkTables.microsoft_ads_native_action;
  const ads = await expandBulkSet(
    parseBulkSet(call('microsoft_ads_native_action', 'ad', undefined, ['a1', 'a2', 'a4'], 'status', 'Paused'), table),
    table,
    microsoftRead([]),
  );
  assert.deepEqual(
    ads.group.parts.map(p => [
      p.arguments.campaign_id,
      p.arguments.payload.AdGroupId,
      p.arguments.payload.Ads.map(r => r.Id),
    ]),
    [
      ['c1', 'g1', ['a1', 'a2']],
      ['c2', 'g3', ['a4']],
    ],
  );
  assert.deepEqual(
    ads.group.parts[0].arguments.payload.Ads.map(r => r.Type),
    ['ResponsiveSearch', 'ResponsiveSearch'],
    'the type is the read’s',
  );
  // Two ad types: the ad whose type the update does not take is refused by id with its type named, beside the id that is not found at all.
  await assert.rejects(
    () =>
      expandBulkSet(
        parseBulkSet(
          call('microsoft_ads_native_action', 'ad', undefined, ['a1', 'a3', 'a9'], 'status', 'Paused'),
          table,
        ),
        table,
        microsoftRead([]),
      ),
    e =>
      e.code === 'BULK_EDIT_REFUSED' &&
      e.details.violations_count === 2 &&
      e.details.violations[0].kind === 'fixable' &&
      e.details.violations[0].code === 'not_qualified' &&
      e.details.violations[0].id === 'a3' &&
      /ExpandedText/.test(e.details.violations[0].message) &&
      e.details.violations[1].id === 'a9',
  );
  const keywords = await expandBulkSet(
    parseBulkSet(call('microsoft_ads_native_action', 'keyword', undefined, ['k1', 'k2'], 'status', 'Paused'), table),
    table,
    microsoftRead([]),
  );
  assert.deepEqual(
    keywords.group.parts.map(p => [p.arguments.campaign_id, p.arguments.payload.AdGroupId]),
    [
      ['c1', 'g1'],
      ['c2', 'g3'],
    ],
  );
});

test('a parent_id that is not the one the read found is refused as parent_conflict, with every such entity named', async () => {
  const table = bulkTables.microsoft_ads_native_action,
    // g1 is under c1, g3 under c2: asking for both under c1 finds g1 only; the scan of c1 does not hold g3.
    parsed = parseBulkSet(
      call('microsoft_ads_native_action', 'ad_group', 'c1', ['g1', 'g3'], 'status', 'Paused'),
      table,
    );
  await assert.rejects(
    () => expandBulkSet(parsed, table, microsoftRead([])),
    e => e.code === 'BULK_EDIT_REFUSED' && /parent_conflict/.test(e.message) && e.details.field === 'payload.ids',
  );
  // Snapchat: the ad squad names its campaign in its own read, and a named one that differs is a conflict.
  const snap = bulkTables.snapchat_native_action,
    read = async () => ({
      status: 200,
      headers: {},
      data: {adsquads: [{adsquad: {id: '61', campaign_id: 'campA', status: 'ACTIVE'}}]},
    });
  await assert.rejects(
    () =>
      expandBulkSet(
        parseBulkSet(call('snapchat_native_action', 'adsquad', 'campB', ['61'], 'status', 'PAUSED'), snap),
        snap,
        read,
      ),
    e =>
      e.code === 'BULK_EDIT_REFUSED' &&
      e.details.violations === undefined &&
      e.details.field === 'payload.parent_id' &&
      /parent_conflict/.test(e.message),
  );
});

test('an entity whose read names no parent is refused (parent_unknown), never written under a guess', async () => {
  const snap = bulkTables.snapchat_native_action,
    read = async () => ({status: 200, headers: {}, data: {adsquads: [{adsquad: {id: '61', status: 'ACTIVE'}}]}});
  await assert.rejects(
    () =>
      expandBulkSet(
        parseBulkSet(call('snapchat_native_action', 'adsquad', undefined, ['61'], 'status', 'PAUSED'), snap),
        snap,
        read,
      ),
    e =>
      e.code === 'BULK_EDIT_REFUSED' &&
      e.details.code === 'parent_unknown' &&
      /did not name its campaign_id/.test(e.message),
  );
});

test('duplicate ids and unknown payload keys are refused before anything is read', () => {
  const t = bulkTables.tiktok_native_action,
    parse = payload => () =>
      parseBulkSet({gateway: 'tiktok_native_action', arguments: {action: 'bulk_set', account_id: '1', payload}}, t);
  assert.throws(
    parse({level: 'campaign', ids: ['1', '1'], field: 'status', value: 'DISABLE'}),
    e => e.details.field === 'payload.ids',
  );
  assert.throws(
    parse({level: 'campaign', ids: ['1'], field: 'status', value: 'DISABLE', budget: 5}),
    e => e.details.field === 'payload.budget',
  );
});

test('Snapchat ad squads of two campaigns, with no parent_id, are patched under their own campaigns', async () => {
  const snap = bulkTables.snapchat_native_action,
    parentOf = {61: 'campA', 62: 'campB'},
    read = async args => {
      const id = args.ad_squad_id;
      return {
        status: 200,
        headers: {},
        data: {adsquads: [{adsquad: {id, campaign_id: parentOf[id], status: 'ACTIVE'}}]},
      };
    },
    built = await expandBulkSet(
      parseBulkSet(call('snapchat_native_action', 'adsquad', undefined, ['61', '62'], 'status', 'PAUSED'), snap),
      snap,
      read,
    );
  assert.deepEqual(
    built.group.parts.map(p => p.arguments.path_params),
    [
      {campaign_id: 'campA', ad_squad_id: '61'},
      {campaign_id: 'campB', ad_squad_id: '62'},
    ],
  );
});

test('X reads its entities in the list form: one request for up to 200 ids, not one an entity (review S3-6)', async () => {
  const x = bulkTables.x_ads_native_action,
    ids = Array.from({length: 45}, (_, i) => 'x' + i),
    reads = [];
  const read = async args => {
    reads.push(args);
    return {status: 200, headers: {}, data: {data: ids.map(id => ({id, entity_status: 'ACTIVE', name: 'N'}))}};
  };
  const built = await expandBulkSet(
    parseBulkSet(call('x_ads_native_action', 'campaign', undefined, ids, 'status', 'PAUSED'), x),
    x,
    read,
  );
  assert.equal(reads.length, 1);
  assert.equal(reads[0].action, 'x_accounts_account_id_campaigns_get');
  assert.equal(reads[0].query.campaign_ids.split(',').length, 45);
  assert.deepEqual(
    built.group.parts.map(p => p.arguments.payload.length),
    [20, 20, 5],
  );
});

test('one name on several entities is refused before any read where names are unique, with the reason (review S2-2)', () => {
  const refuse = (gateway, level) => () =>
    parseBulkSet(call(gateway, level, undefined, ['1', '2'], 'name', 'Same'), bulkTables[gateway]);
  // Documented by the provider: impossible, with the one-at-a-time route.
  for (const [gateway, level] of [
    ['microsoft_ads_native_action', 'campaign'],
    ['google_ads_native_action', 'campaign'],
  ])
    assert.throws(
      refuse(gateway, level),
      e =>
        e.details.field === 'payload.ids' &&
        e.details.kind === 'impossible' &&
        e.details.alternatives?.length === 1 &&
        /unique/.test(e.message),
      gateway + ' ' + level,
    );
  // Where the scope is the entity's own campaign, the parse refuses nothing: the reads say which ids share one (next test).
  for (const [gateway, level] of [
    ['microsoft_ads_native_action', 'ad_group'],
    ['google_ads_native_action', 'ad_group'],
    ['criteo_native_action', 'line_item'],
  ])
    assert.doesNotThrow(refuse(gateway, level), gateway + ' ' + level);
  // One id, or a status, or a provider whose names may repeat, is not refused.
  const ok = (gateway, level, ids, field) => () =>
    parseBulkSet(
      call(gateway, level, undefined, ids, field, field === 'name' ? 'Same' : 'PAUSED'),
      bulkTables[gateway],
    );
  assert.doesNotThrow(ok('criteo_native_action', 'line_item', ['1'], 'name'));
  assert.doesNotThrow(ok('microsoft_ads_native_action', 'campaign', ['1', '2'], 'status'));
  assert.doesNotThrow(ok('meta_native_action', 'campaign', ['1', '2'], 'name'));
});

test('names unique within a campaign: the same name in two campaigns prepares, the same name in one campaign is refused (lead S3-A)', async () => {
  const same = (gateway, level, ids) =>
    parseBulkSet(call(gateway, level, undefined, ids, 'name', 'Same'), bulkTables[gateway]);
  const run = (gateway, level, ids, read) => expandBulkSet(same(gateway, level, ids), bulkTables[gateway], read);
  const refused = e =>
    e.code === 'BULK_EDIT_REFUSED' &&
    /same scope/.test(e.message) &&
    e.details.field === 'payload.ids' &&
    /names are unique/.test(e.message);
  // Google ad groups: the campaign is read beside each ad group.
  const googleRead = async () => ({
    status: 200,
    headers: {},
    data: {
      results: [
        {
          adGroup: {
            resourceName: 'customers/12345/adGroups/1',
            status: 'ENABLED',
            name: 'A',
            campaign: 'customers/12345/campaigns/10',
          },
        },
        {
          adGroup: {
            resourceName: 'customers/12345/adGroups/2',
            status: 'ENABLED',
            name: 'B',
            campaign: 'customers/12345/campaigns/20',
          },
        },
        {
          adGroup: {
            resourceName: 'customers/12345/adGroups/3',
            status: 'ENABLED',
            name: 'C',
            campaign: 'customers/12345/campaigns/10',
          },
        },
      ],
    },
  });
  const g = await run('google_ads_native_action', 'ad_group', ['1', '2'], googleRead);
  assert.equal(g.group.parts[0].arguments.payload.operations.length, 2, 'two campaigns: prepared');
  await assert.rejects(
    () => run('google_ads_native_action', 'ad_group', ['1', '3'], googleRead),
    e => refused(e) && e.details.kind === 'impossible',
  );
  // Microsoft ad groups: the campaign the scan found each under (g1 and g2 are in c1, g3 in c2).
  const m = await run('microsoft_ads_native_action', 'ad_group', ['g1', 'g3'], microsoftRead([]));
  assert.deepEqual(
    m.group.parts.map(p => p.arguments.payload.CampaignId),
    ['c1', 'c2'],
  );
  await assert.rejects(() => run('microsoft_ads_native_action', 'ad_group', ['g1', 'g2'], microsoftRead([])), refused);
  // Criteo line items: AMCP's own rule, so fixable, never impossible; the campaign is in each row.
  const criteoRead = async () => ({
    status: 200,
    headers: {},
    data: {
      data: [
        {id: '101', attributes: {name: 'a', status: 'active', campaignId: '7'}},
        {id: '102', attributes: {name: 'b', status: 'active', campaignId: '8'}},
        {id: '103', attributes: {name: 'c', status: 'active', campaignId: '7'}},
      ],
    },
  });
  assert.ok((await run('criteo_native_action', 'line_item', ['101', '102'], criteoRead)).group);
  await assert.rejects(
    () => run('criteo_native_action', 'line_item', ['101', '103'], criteoRead),
    e => refused(e) && e.details.kind === 'fixable' && !e.details.alternatives,
  );
});
