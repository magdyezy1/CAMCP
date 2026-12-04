// r25-bulk-edits, full coverage (lead 2026-12-04): every provider's table uses the provider's real update route. For each level these tests build the
// read and the parts of TWO OR MORE entities, check that every native action it names is in the catalog, that a read answer is understood (ids, current
// value), that the entities already at the value are left out, and that the parts are the provider's own shape (Google's mutate of 25, X's batch of 20,
// Microsoft's records, one PATCH an entity for Snapchat, LinkedIn, Reddit, DV360 and Apple).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {bulkTables} from '../dist/src/bulk-edit-registry.js';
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
      assert.equal(parts[1].arguments.adset_id, '92');
    },
  ],
  [
    'google_ads_native_action',
    'campaign',
    undefined,
    ['11', '12', '13'],
    'PAUSED',
    'ENABLED',
    (ids, held) => ({results: ids.map(id => ({campaign: {resourceName: 'customers/' + account + '/campaigns/' + id, status: held, name: 'N' + id}}))}),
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
    (ids, held) => ({results: ids.map(id => ({adGroupAd: {resourceName: 'customers/' + account + '/adGroupAds/' + id, status: held}}))}),
    parts => assert.equal(parts[0].arguments.payload.operations[0].update.resource_name, 'customers/' + account + '/adGroupAds/5~1'),
  ],
  [
    'microsoft_ads_native_action',
    'campaign',
    undefined,
    ['21', '22'],
    'Paused',
    'Active',
    (ids, held) => ({Campaigns: ids.map(id => ({Id: id, Status: held, Name: 'N' + id}))}),
    parts => assert.deepEqual(parts[0].arguments.payload.Campaigns, [
      {Id: '21', Status: 'Paused'},
      {Id: '22', Status: 'Paused'},
    ]),
  ],
  [
    'microsoft_ads_native_action',
    'ad_group',
    '77',
    ['31', '32'],
    'Paused',
    'Active',
    (ids, held) => ({AdGroups: ids.map(id => ({Id: id, Status: held}))}),
    parts => assert.equal(parts[0].arguments.payload.CampaignId, '77'),
  ],
  [
    'x_ads_native_action',
    'campaign',
    undefined,
    ['a1', 'a2'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({data: {id: ids[0], entity_status: held, name: 'N'}}),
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
    'camp1',
    ['61', '62'],
    'PAUSED',
    'ACTIVE',
    (ids, held) => ({adsquads: [{adsquad: {id: ids[0], status: held, name: 'N'}}]}),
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
      assert.deepEqual(parts[1].arguments.params, {advertiserId: account, lineItemId: '72', updateMask: 'entityStatus'});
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
  test(gateway + ' ' + level + ': two or more entities become the provider’s own parts; those already at the value are left out', async () => {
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
    assert.equal(built.group.parts.reduce((n, p) => n + p.records, 0), ids.length);
    // Every entity already holds the wanted value: nothing is built.
    const none = await expandBulkSet(parsed, table, read(value));
    assert.equal(none.group, undefined);
    assert.equal(none.skipped.length, ids.length);
    // Every native action the table names is in the provider's catalog (a delegated gateway names its operation's actions inside).
    const tool = registry.tools.get(gateway);
    if (tool?.mode !== 'delegated')
      for (const action of [reads[0].action, built.group.parts[0].arguments.action])
        assert.ok(registry.action(gateway, action), action + ' is a catalog action of ' + gateway);
  });

test('every table has a status field, and no table can delete or touch money', () => {
  for (const [gateway, table] of Object.entries(bulkTables))
    for (const [level, l] of Object.entries(table)) {
      assert.ok(l.fields.status, gateway + ' ' + level + ' has status');
      assert.deepEqual(Object.keys(l.fields).filter(f => /budget|bid|target|delete/i.test(f)), [], gateway + ' ' + level);
      assert.throws(() => l.fields.status.check('DELETE'), /./);
      assert.throws(() => l.fields.status.check('DELETED'), /./);
      assert.throws(() => l.fields.status.check('REMOVED'), /./);
    }
});

test('a level with a parent needs payload.parent_id, and one without refuses it', () => {
  const ms = bulkTables.microsoft_ads_native_action;
  assert.throws(
    () => parseBulkSet(call('microsoft_ads_native_action', 'ad_group', undefined, ['1'], 'status', 'Paused'), ms),
    e => e.details.field === 'payload.parent_id',
  );
  assert.throws(
    () => parseBulkSet(call('microsoft_ads_native_action', 'campaign', '9', ['1'], 'status', 'Paused'), ms),
    e => e.details.field === 'payload.parent_id',
  );
});
