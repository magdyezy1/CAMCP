// R2.5 M5 (r25-m5-google, S4-4 of the lead's review of r25-m3-live): the receipt of a reconciled listing group tree edit lists every node the edit
// created, a node that took the ID of a node the same edit removed included (the live check LV-15: Google gives a new node of the same dimension
// the removed node's criterion ID). Everything is synthetic; nothing reaches Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Compiler} from '../dist/src/compiler.js';
import {applyExecutionRisk} from '../dist/src/execution-risk.js';
import {findCreated} from '../dist/src/write-reconciliation.js';
import {account, at, gateway} from './helpers/google-reconcile-fixture.mjs';

const compiler = new Compiler(new Registry()),
  options = {mode: 'strict', flags: {}};
const compile = (action, payload) =>
  applyExecutionRisk(compiler.compile(gateway, {action, account_id: account, payload, dry_run: true}, options));
const claimed = Date.parse('2026-10-10T10:00:00Z');
const treeAction = 'google_ads_v23_asset_group_listing_group_filter_mutate_asset_group_listing_group_filters';
const node = (group, id) => at('assetGroupListingGroupFilters', group + '~' + id);
const create = (group, fields) => ({
  create: {assetGroup: at('assetGroups', group), listingSource: 'SHOPPING', ...fields},
});
const asset = group => ({
  asset_group: {resource_name: at('assetGroups', group), status: 'PAUSED', campaign: at('campaigns', '100')},
  campaign: {},
});
const listed = (group, nodes) => ({
  status: 200,
  data: {
    results: nodes.map(n => ({
      assetGroupListingGroupFilter: {
        resourceName: node(group, n.id),
        assetGroup: at('assetGroups', group),
        type: n.type,
        listingSource: 'SHOPPING',
        ...(n.parent ? {parentListingGroupFilter: node(group, n.parent)} : {}),
        ...(n.value !== undefined ? {caseValue: {productBrand: n.value ? {value: n.value} : {}}} : {}),
      },
    })),
  },
});
const rootRow = (group, id) => ({
  resource_name: node(group, id),
  type: 'UNIT_INCLUDED',
  listing_source: 'SHOPPING',
  parent: null,
  case_value: null,
});

test('the receipt of a reconciled tree edit lists the node that reused the ID of a node the edit removed, beside the nodes with new IDs', () => {
  // Replace the lone root unit (node 10) by a subdivision with two units: the edit removes node 10 and creates three nodes.
  const edit = {
    operations: [
      {remove: node('103', '10')},
      create('103', {resourceName: node('103', '-1'), type: 'SUBDIVISION'}),
      create('103', {
        type: 'UNIT_INCLUDED',
        parentListingGroupFilter: node('103', '-1'),
        caseValue: {productBrand: {value: 'Acme'}},
      }),
      create('103', {
        type: 'UNIT_EXCLUDED',
        parentListingGroupFilter: node('103', '-1'),
        caseValue: {productBrand: {}},
      }),
    ],
  };
  const lookup = findCreated(compile(treeAction, edit), {
    state: [asset('103'), {nodes: [rootRow('103', '10')]}],
    claimedAt: claimed,
  });
  assert.ok(lookup, 'the edit has a lookup');
  // Google gave the new subdivision the ID of the removed root (as the live check LV-15 saw it) and new IDs to the units.
  const now = listed('103', [
    {id: '10', type: 'SUBDIVISION'},
    {id: '11', type: 'UNIT_INCLUDED', parent: '10', value: 'Acme'},
    {id: '12', type: 'UNIT_EXCLUDED', parent: '10', value: ''},
  ]);
  const applied = lookup.match([now], claimed);
  assert.equal(applied.complete, true);
  assert.equal(applied.found.length, 1, 'the edit is found applied');
  assert.deepEqual(
    lookup.receipt(applied.found).results.map(r => r.resourceName),
    [node('103', '10'), node('103', '11'), node('103', '12')],
    'every node the edit created, the one with the reused ID too',
  );
});
