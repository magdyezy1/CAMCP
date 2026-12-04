// r25-bulk-edits: every read, every scan read and every part a table builds COMPILES against the provider's real catalog and compiler (field names,
// path parameters, payload keys). The tables are data; this is what stops a misspelt action or a payload key the compiler refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {bulkTables} from './helpers/bulk-tables.mjs';
import {bulkPer, bulkShellArguments, parseBulkSet} from '../dist/src/bulk-edits.js';

const store = new Store(':memory:', Buffer.alloc(32, 12).toString('base64')),
  registry = new Registry(),
  service = new MirrorService(registry, store, new NativeTransport(async () => Response.json({})), undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
const account = '12345';
const compile = (gateway, args) =>
  registry.tools.get(gateway)?.mode === 'delegated'
    ? service.delegatedCompiler.compile(gateway, args)
    : service.compiler.compile(gateway, args, service.options);
/** A value each field of a level takes. */
const sample = {
  status: undefined,
  name: 'Renamed',
  call_to_action_id: '123',
  tracking_pixel_id: '999',
  utm_params: [{key: 'a', value: 'b'}],
  landing_page_url_list: [{landing_page_url: 'https://example.com'}],
};

for (const [gateway, table] of Object.entries(bulkTables))
  for (const [levelName, level] of Object.entries(table))
    for (const field of Object.keys(level.fields))
      test('bulk_set compiles: ' + gateway + ' ' + levelName + ' ' + field, async () => {
        const raw =
            field === 'status'
              ? gateway.startsWith('microsoft')
                ? 'Paused'
                : gateway.startsWith('criteo')
                  ? 'paused'
                  : gateway.startsWith('dv360')
                    ? 'PAUSED'
                    : gateway.startsWith('google')
                      ? 'PAUSED'
                      : gateway.startsWith('apple')
                        ? 'PAUSED'
                        : gateway.startsWith('tiktok')
                          ? 'DISABLE'
                          : 'PAUSED'
              : (sample[field] ?? 'Renamed'),
          value = level.fields[field].check(raw),
          parent = level.parent ? (level.placeholder ?? '1') : undefined,
          compiled = [];
        if (level.locate) {
          // The scan: each read it makes is compiled, and answered empty.
          await level.locate({account, ids: ['11', '12'], parent: undefined}, async args => {
            compiled.push(compile(gateway, args));
            return {
              status: 200,
              headers: {},
              data: {Campaigns: [{Id: '1'}], AdGroups: [{Id: '2'}], Ads: [], Keywords: []},
            };
          });
        } else compiled.push(compile(gateway, level.read(account, ['11', '12'].slice(0, level.readSize), parent)));
        const ids = ['11', '12'].slice(0, bulkPer(level, field) === 1 ? 1 : 2);
        compiled.push(
          compile(
            gateway,
            (level.shell ?? level.part)(
              account,
              ids,
              field,
              value,
              parent,
              ids.map(() => ({Type: 'ResponsiveSearch', adgroup_id: '7'})),
            ),
          ),
        );
        compiled.push(
          compile(
            gateway,
            level.part(
              account,
              ids,
              field,
              value,
              parent,
              ids.map(() => ({Type: 'ResponsiveSearch', adgroup_id: '7'})),
            ),
          ),
        );
        assert.ok(compiled.length >= 2);
        // Reads are reads and the part is a write.
        const part = compiled.at(-1);
        assert.equal(part.readOnly, false, 'the part is a write');
        for (const read of compiled.slice(0, -2))
          assert.equal(read.readOnly, true, 'a read is read-only: ' + read.action);
      });

test('a parent_id naming an ad group, or campaign/ad group, still gives a shell the Microsoft compiler takes (review S3-3)', () => {
  const table = bulkTables.microsoft_ads_native_action;
  for (const [level, parent] of [
    ['ad', '5'],
    ['ad', '4/5'],
    ['keyword', '5'],
    ['keyword', '4/5'],
    ['ad_group', '4'],
  ]) {
    const call = parseBulkSet(
        {
          gateway: 'microsoft_ads_native_action',
          arguments: {
            action: 'bulk_set',
            account_id: account,
            payload: {level, ids: ['9'], field: 'status', value: 'Paused', parent_id: parent},
          },
        },
        table,
      ),
      shell = compile('microsoft_ads_native_action', bulkShellArguments(call, table));
    assert.equal(shell.readOnly, false, level + ' ' + parent);
  }
});
