// r25-auto-finish (item 7): Reddit answers a page.size above the maximum its route allows with its own 400 (the profile list of an ad account is capped at 100: the
// read that confirmed a filled post author asked for 1000 and failed live). The pinned OpenAPI (.mirror/VENDOR/reddit-v3.json) gives the maximum of every route, so this
// reads, from the source, every page size AMCP writes into a Reddit read as a number, and holds it to the maximum of the route it reads. A new number must be added to the
// table below with its route, which is where someone looks the maximum up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ownEntries} from '../dist/tests/temp.js';

const api = JSON.parse(fs.readFileSync('.mirror/VENDOR/reddit-v3.json', 'utf8')).document,
  shared = api.components.parameters;
/** The maximum of `page.size` of each route that has one, as `GET /ad_accounts/{ad_account_id}/profiles`, with a shared parameter followed to its definition. */
const maxima = new Map();
for (const [path, item] of Object.entries(api.paths))
  for (const [method, operation] of Object.entries(item))
    for (const raw of operation?.parameters ?? []) {
      const parameter = raw.$ref ? shared[raw.$ref.split('/').pop()] : raw;
      if (parameter?.name === 'page.size' && parameter.schema?.maximum !== undefined)
        maxima.set(method.toUpperCase() + ' ' + path, parameter.schema.maximum);
    }

/** Every number written as a `page.size` in the Reddit modules of src/, with the routes its read can name. */
const sites = [
  {file: 'src/reddit-attached.ts', size: 100, routes: ['GET /ad_accounts/{ad_account_id}/profiles']},
  {
    file: 'src/reddit-report-source.ts',
    size: 200,
    routes: ['GET /ad_accounts/{ad_account_id}/ad_groups', 'GET /ad_accounts/{ad_account_id}/ads'],
  },
  // r25-tracking-gaps: the tracking read lists the account's campaigns and ad groups, 500 a page (the maximum of each route is 1000).
  {
    file: 'src/reddit-tracking-gaps.ts',
    size: 500,
    routes: ['GET /ad_accounts/{ad_account_id}/ad_groups', 'GET /ad_accounts/{ad_account_id}/campaigns'],
  },
  {file: 'src/reddit-writes.ts', size: 1000, routes: ['GET /ad_accounts/{ad_account_id}/pixels']},
  // r25-m8-reddit-catalog-writes: the review's reads of a catalog's product sets and of its products by ID (100 IDs a read), each up to the route's maximum.
  {file: 'src/reddit-catalog-writes.ts', size: 1000, routes: ['GET /product_catalogs/{catalog_id}/product_sets']},
  {file: 'src/reddit-catalog-writes.ts', size: 1000, routes: ['GET /product_catalogs/{catalog_id}/products']},
];
const byFile = (a, b) => a.file.localeCompare(b.file) || a.size - b.size;

test('the pinned OpenAPI gives page.size maxima per route, and the profile list of an ad account is capped at 100', () => {
  assert.ok(maxima.size > 20, 'the maxima were read: ' + maxima.size);
  assert.equal(maxima.get('GET /ad_accounts/{ad_account_id}/profiles'), 100);
  assert.equal(maxima.get('GET /ad_accounts/{ad_account_id}/pixels'), 1000);
});

test('the numbers the source writes as a page.size are exactly the ones the table of this test names', () => {
  const found = [];
  for (const name of ownEntries('src', /^reddit.*\.ts$/))
    for (const match of fs.readFileSync('src/' + name, 'utf8').matchAll(/['"]page\.size['"]\s*:\s*(\d+)/g))
      found.push({file: 'src/' + name, size: Number(match[1])});
  assert.deepEqual(found.sort(byFile), sites.map(({file, size}) => ({file, size})).sort(byFile));
});

test('every page size AMCP writes into a Reddit read is within the maximum of the route it reads', () => {
  for (const {file, size, routes} of sites)
    for (const route of routes) {
      assert.ok(maxima.has(route), route + ' has a page.size maximum in the pinned OpenAPI');
      assert.ok(
        size <= maxima.get(route),
        file + ': page.size ' + size + ' is above ' + maxima.get(route) + ' on ' + route,
      );
    }
});
