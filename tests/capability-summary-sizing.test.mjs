import test from 'node:test';
import assert from 'node:assert/strict';
import {surfaceFixture} from '../tools/measure-tool-list.mjs';
import {capabilitySummaryBytes} from '../dist/src/capability-graph.js';

// R2.5 M5 S4-1: the record around a page's list is sized with `returned` at its largest, so a page of 10 or more workflows never passes the budget by the
// one digit an empty list's `returned: 0` leaves out. Account IDs of every length move the page ends across every byte boundary, so one of these
// fixtures lands a page exactly one byte over the budget on a build that sizes the record with `returned: 0`.
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const withAccounts = (pad, count) => {
  const f = surfaceFixture({large: true});
  f.store.putConnection(
    f.actor,
    {
      id: 'cpad',
      tenantId: f.actor.tenantId,
      gateway: 'meta_native_action',
      accounts: Array.from({length: count}, (_, i) => '7' + String(i).padStart(2, '0') + 'x'.repeat(pad)),
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic padded',
      scopes: [],
    },
    {accessToken: 'synthetic-pad'},
  );
  return f;
};
test('a summary page of 10 or more workflows stays within capabilitySummaryBytes plus the envelope, whatever the byte lengths of its entries', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1800000000000});
  let tenOrMore = 0,
    pages = 0;
  for (let count = 1; count <= 2; count++)
    for (let pad = 0; pad < 40; pad++) {
      const f = withAccounts(pad, count);
      try {
        for (const limit of [25]) {
          let page = await f.service.call('amcp_workspace', {action: 'capabilities', limit}, f.actor);
          for (;;) {
            assert.equal(page.success, true, JSON.stringify(page.error));
            const d = page.data;
            pages++;
            if (d.returned >= 10) tenOrMore++;
            assert.ok(
              bytes(d) <= capabilitySummaryBytes || d.returned === 1,
              `pad ${pad} accounts ${count} limit ${limit}: ${d.returned} workflows, ${bytes(d)} bytes of ${capabilitySummaryBytes}`,
            );
            if (!d.next_cursor) break;
            page = await f.service.call(
              'amcp_workspace',
              {action: 'capabilities', limit, cursor: d.next_cursor},
              f.actor,
            );
          }
        }
      } finally {
        f.close();
      }
    }
  assert.ok(tenOrMore > 100, 'pages of 10 or more were exercised: ' + tenOrMore + ' of ' + pages);
});
