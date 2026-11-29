import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {approvalView, approveReview, askModeFill, reviewApprovalPolicy} from '../dist/src/write-approval.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-approval-modes (owner 2026-11-21 and 2026-11-29): `ask_mode`, "When AMCP asks for approval", in the spending policy.
 * `never` is the default: a prepared review executes with no acknowledgement AMCP demands. The floors hold in every mode: no
 * duplicate writes, read-back, the audit, the owner's caps (and the owner-only rule beyond a cap), the activation switch and the
 * deletion-confirmation switch. Synthetic TikTok only.
 */
const TIKTOK = '14141414-1414-4141-8141-141414141414',
  gateway = 'tiktok_native_action',
  account = '123',
  tenant = 'ask-mode';
const operator = {tenantId: tenant, userId: 'operator', role: 'operator'},
  colleague = {tenantId: tenant, userId: 'colleague', role: 'operator'},
  owner = {tenantId: tenant, userId: 'owner', role: 'admin'},
  key = Buffer.alloc(32, 58).toString('base64');

function tiktok() {
  const store = new Store(':memory:', key);
  store.putConnection(
    owner,
    {
      id: TIKTOK,
      tenantId: tenant,
      gateway,
      accounts: [account],
      writeAccounts: [account],
      enabled: true,
      label: 'Synthetic TikTok',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const group = {
      adgroup_id: '700',
      campaign_id: '70',
      advertiser_id: account,
      adgroup_name: 'Lifetime A',
      budget_mode: 'BUDGET_MODE_TOTAL',
      budget: 1000,
      scheduled_budget: 0,
      campaign_automation_type: 'MANUAL',
      operation_status: 'DISABLE',
    },
    writes = [];
  let n = 0;
  const transport = new NativeTransport(async (raw, init = {}) => {
    const url = new URL(String(raw)),
      method = init.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/open_api/v1.3/adgroup/get/')
      return Response.json({
        code: 0,
        message: 'OK',
        request_id: 'r' + ++n,
        data: {list: [{...group}], page_info: {page: 1, page_size: 100, total_number: 1, total_page: 1}},
      });
    if (method === 'POST' && url.pathname === '/open_api/v1.3/adgroup/budget/update/') {
      writes.push(JSON.parse(init.body));
      group.budget = JSON.parse(init.body).budget[0].budget;
      return Response.json({code: 0, message: 'OK', request_id: 'r' + ++n, data: {}});
    }
    throw new Error('Unexpected TikTok request ' + method + ' ' + url.pathname);
  });
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
  });
  const prepare = (budget, as = operator) =>
    service.call(
      'amcp_write',
      {
        action: 'prepare',
        gateway,
        connection_id: TIKTOK,
        arguments: {
          action: 'tiktok_adgroup_budget_update',
          account_id: account,
          payload: {budget: [{adgroup_id: '700', budget}]},
        },
      },
      as,
    );
  // The execute a client sends with nothing but the review: no confirmed, no acknowledgement.
  const bare = (id, extra = {}, as = operator) =>
    service.call('amcp_write', {action: 'execute', review_id: id, ...extra}, as);
  const workspacePolicy = policy => saveSpendPolicy(store, owner, {scope: 'workspace', confirmed: true, policy});
  const accountPolicy = policy =>
    saveSpendPolicy(store, owner, {gateway, account_id: account, confirmed: true, policy});
  const audit = () => store.audit(tenant, 1000).map(row => JSON.parse(row.event));
  return {store, service, writes, prepare, bare, workspacePolicy, accountPolicy, audit};
}

test('default (no ask_mode anywhere): never. A spend change executes with no confirmed and no flag; the floors still run', async () => {
  const f = tiktok();
  try {
    f.accountPolicy({max_budget_native: 5000});
    assert.equal(reviewApprovalPolicy(f.store, tenant, gateway, account).ask_mode, 'never');
    const r = await f.prepare(1100);
    assert.equal(r.success, true, JSON.stringify(r.error));
    const need = r.data.execute_requirements;
    assert.equal(need.ask_mode, 'never');
    assert.equal(need.confirmed, false, 'AMCP asks for no confirmed');
    assert.equal(need.spend_change_confirmed, false);
    assert.doesNotMatch(need.user_approval, /Show the user|after the user approves/i);
    assert.equal(r.data.approval, undefined);
    const done = await f.bare(r.data.review_id);
    assert.equal(done.success, true, JSON.stringify(done.error));
    assert.equal(done.data.ask_mode, 'never', 'the answer states the mode that applied');
    assert.equal(f.writes.length, 1);
    // Floors: the audit row names the mode, and a second execute replays instead of sending again.
    assert.ok(f.audit().some(e => e.event === 'write_started' && e.ask_mode === 'never'));
    assert.equal((await f.bare(r.data.review_id)).data.replayed, true);
    assert.equal(f.writes.length, 1, 'nothing is sent twice');
  } finally {
    f.store.close();
  }
});

test('old call shape: confirmed and spend_change_confirmed sent under never are accepted', async () => {
  const f = tiktok();
  try {
    f.accountPolicy({max_budget_native: 5000});
    const r = await f.prepare(1100);
    const done = await f.bare(r.data.review_id, {confirmed: true, spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done.error));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('spending: a budget increase still needs confirmed and spend_change_confirmed; nothing is sent without them', async () => {
  const f = tiktok();
  try {
    f.accountPolicy({max_budget_native: 5000, ask_mode: 'spending'});
    const r = await f.prepare(1100);
    const need = r.data.execute_requirements;
    assert.equal(need.ask_mode, 'spending');
    assert.equal(need.confirmed, true);
    assert.equal(need.spend_change_confirmed, true);
    assertRefused(await f.bare(r.data.review_id), 'CONFIRMATION_REQUIRED');
    assertRefused(await f.bare(r.data.review_id, {confirmed: true}), 'SPEND_CONFIRMATION_REQUIRED');
    assert.equal(f.writes.length, 0);
    const done = await f.bare(r.data.review_id, {confirmed: true, spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done.error));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('every_change: confirmed is demanded of every review, and the "who approves" rule covers it', async () => {
  const f = tiktok();
  try {
    f.accountPolicy({max_budget_native: 5000, ask_mode: 'every_change', approval_mode: 'website_approval'});
    const r = await f.prepare(1100);
    assert.equal(r.data.execute_requirements.confirmed, true);
    assert.ok(r.data.approval.classes.includes('every_change'));
    assert.equal(r.data.approval.ask_mode, 'every_change');
    assertRefused(await f.bare(r.data.review_id, {spend_change_confirmed: true}), 'CONFIRMATION_REQUIRED');
    const view = approvalView(f.store, colleague, r.data.review_id);
    approveReview(f.store, colleague, r.data.review_id, {fingerprint: view.fingerprint, confirmed: true});
    const done = await f.bare(r.data.review_id, {confirmed: true, spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done.error));
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('floors under never: beyond a cap only the owner executes, and a duplicate execute is refused', async () => {
  const f = tiktok();
  try {
    f.accountPolicy({max_budget_native: 950});
    const r = await f.prepare(1200);
    assert.equal(r.data.execute_requirements.cap_override_confirmed, true, 'a cap acknowledgement is not waived');
    assertRefused(await f.bare(r.data.review_id), 'CAP_CONFIRMATION_REQUIRED');
    assertRefused(await f.bare(r.data.review_id, {cap_override_confirmed: true}), 'CAP_OVERRIDE_OWNER_REQUIRED');
    assert.equal(f.writes.length, 0);
    const done = await f.bare(r.data.review_id, {cap_override_confirmed: true}, owner);
    assert.equal(done.success, true, JSON.stringify(done.error));
    assert.equal(f.writes.length, 1);
    assert.equal((await f.bare(r.data.review_id, {cap_override_confirmed: true}, owner)).data.replayed, true);
    assert.equal(f.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('the approval_mode has no effect under never, and is kept as spending when ask_mode is not stated', async () => {
  const f = tiktok();
  try {
    f.accountPolicy({max_budget_native: 5000, approval_mode: 'website_approval', ask_mode: 'never'});
    let r = await f.prepare(1100);
    assert.equal(r.data.approval, undefined);
    assert.equal((await f.bare(r.data.review_id)).success, true);
    // Explicit stricter approval_mode, no ask_mode: behaves as spending for its spend changes, not never.
    f.accountPolicy({max_budget_native: 5000, approval_mode: 'website_approval'});
    assert.equal(reviewApprovalPolicy(f.store, tenant, gateway, account).ask_mode, 'spending');
    r = await f.prepare(1300);
    assert.equal(r.data.execute_requirements.confirmed, true);
    assertRefused(
      await f.bare(r.data.review_id, {confirmed: true, spend_change_confirmed: true}),
      'HUMAN_APPROVAL_REQUIRED',
    );
  } finally {
    f.store.close();
  }
});

test('strictest wins between the workspace default and the account', () => {
  const f = tiktok(),
    mode = () => reviewApprovalPolicy(f.store, tenant, gateway, account).ask_mode;
  try {
    f.workspacePolicy({ask_mode: 'never'});
    f.accountPolicy({max_budget_native: 5000, ask_mode: 'every_change'});
    assert.equal(mode(), 'every_change');
    f.workspacePolicy({ask_mode: 'spending'});
    f.accountPolicy({max_budget_native: 5000, ask_mode: 'never'});
    assert.equal(mode(), 'spending');
    // An account without its own ask_mode follows the workspace default.
    f.accountPolicy({max_budget_native: 5000});
    assert.equal(mode(), 'spending');
    f.workspacePolicy({ask_mode: 'every_change'});
    assert.equal(mode(), 'every_change');
  } finally {
    f.store.close();
  }
});

test('an unknown ask_mode is refused, naming the three values', () => {
  const f = tiktok();
  try {
    for (const save of [f.workspacePolicy, f.accountPolicy])
      assert.throws(
        () => save({ask_mode: 'sometimes'}),
        e =>
          e.code === 'INVALID_POLICY' &&
          /never/.test(e.message) &&
          /spending/.test(e.message) &&
          /every_change/.test(e.message),
      );
    assert.equal(f.workspacePolicy({ask_mode: 'every_change'}).ask_mode, 'every_change');
  } finally {
    f.store.close();
  }
});

test('creative_edit_confirmed: waived under never (when the review holds it), asked under spending and every_change', () => {
  const f = tiktok(),
    fill = (creative, input = {}) => askModeFill(f.store, tenant, gateway, account, [], input, creative);
  try {
    assert.equal(fill(true).creative_edit_confirmed, true, 'never supplies it for a review prepared as acknowledging');
    assert.equal(
      fill(false).creative_edit_confirmed,
      undefined,
      'never adds it to no review that lacks it (that would be REVIEW_CHANGED)',
    );
    f.workspacePolicy({ask_mode: 'spending'});
    assert.equal(fill(true).creative_edit_confirmed, undefined, 'spending keeps asking');
    f.workspacePolicy({ask_mode: 'every_change'});
    assert.equal(fill(true).creative_edit_confirmed, undefined, 'every_change keeps asking');
  } finally {
    f.store.close();
  }
});

test('askModeFill waives exactly what each mode waives', () => {
  const f = tiktok(),
    fill = (required, input = {}) => askModeFill(f.store, tenant, gateway, account, required, input);
  try {
    // never: confirmed and the spend flag; nothing else.
    assert.deepEqual(fill([]), {confirmed: true, spend_change_confirmed: true});
    assert.equal(
      fill(['cap_override_confirmed']).cap_override_confirmed,
      undefined,
      'a cap acknowledgement stays the client’s',
    );
    assert.equal(
      fill(['destructive_confirmed']).destructive_confirmed,
      undefined,
      'the owner’s deletion switch stays the client’s',
    );
    f.workspacePolicy({ask_mode: 'spending'});
    // spending: a rename (no spend, no cap) needs no confirmed; a spend or cap review keeps it.
    assert.equal(fill([]).confirmed, true);
    assert.equal(fill([]).spend_change_confirmed, undefined);
    assert.equal(fill(['spend_change_confirmed']).confirmed, undefined);
    assert.equal(fill(['cap_override_confirmed']).confirmed, undefined);
    f.workspacePolicy({ask_mode: 'every_change'});
    assert.deepEqual(fill([]), {});
  } finally {
    f.store.close();
  }
});
