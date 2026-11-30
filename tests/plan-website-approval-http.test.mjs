import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256} from '../dist/src/security.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {createWebsite} from '../dist/server/website.js';
import {createHttpApp} from '../dist/server/http-app.js';
import {listenForFetch} from '../dist/tests/http-listener.js';
import {
  actor as operator,
  admin,
  createPlan,
  fixture as snapchatPlan,
  squadPlan,
} from '../dist/tests/snapchat-plan-fixture.js';

/**
 * r25-m5-planapproval (lead review S3-6, S3-7): the website route of the plan approval proves a recent sign-in per request. A stale session is answered
 * with a 403 REAUTH_REQUIRED (the answer the page meets with its "Confirm it's you" step and one retry, web/app.js api) and records nothing.
 */
const password = 'a-long-test-passphrase';
test('POST /api/workspace/campaign approve with a stale session: 403 REAUTH_REQUIRED, nothing recorded; after reauthenticating, recorded', async t => {
  const f = snapchatPlan();
  let app;
  const listener = await listenForFetch((req, res) => app(req, res));
  t.after(async () => {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
    f.close();
  });
  const origin = 'http://127.0.0.1:' + listener.address().port,
    options = {
      origin,
      masterKey: Buffer.alloc(32, 91).toString('base64'),
      tenantId: operator.tenantId,
      authEnv: {},
      fetcher: async () => new Response('{}'),
    },
    {web, accounts} = createWebsite(f.store, options, false, f.service);
  app = createHttpApp(f.service, f.store, {website: options});
  saveSpendPolicy(f.store, admin, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', approval_mode: 'website_approval'},
  });
  const {hashUserPassword} = await import('../dist/server/user-accounts.js');
  const user = accounts.newUser('Synthetic owner', 'owner@example.test', await hashUserPassword(password), true);
  f.store.db
    .prepare('INSERT INTO workspace_memberships(tenant_id,user_id,role,created_at) VALUES(?,?,?,?)')
    .run(operator.tenantId, user.id, 'owner', Date.now());
  const session = accounts.session(user, operator.tenantId),
    headers = {
      'content-type': 'application/json',
      origin,
      'x-amcp-csrf': session.csrf,
      cookie: web.cookieName + '=' + session.id,
    },
    post = (path, body) => fetch(origin + path, {method: 'POST', headers, body: JSON.stringify(body)});
  const id = (await createPlan(f, squadPlan(3))).data.id;
  // The AI client's own approval first, as an MCP client gives it.
  const preview = (await f.call('amcp_campaign', {action: 'approve', id})).data;
  await f.call('amcp_campaign', {...preview.next_call.arguments, ...preview.next_call.add_after_user_approval});
  const approve = () =>
    post('/api/workspace/campaign', {
      action: 'approve',
      id,
      plan_hash: preview.approval.plan_hash,
      summary_hash: preview.approval.summary_hash,
      confirmed: true,
      spend_change_confirmed: true,
    });
  const stored = () => f.store.document(operator.tenantId, 'campaign_run', id);
  // The session signed in 16 minutes ago.
  f.store.db
    .prepare("UPDATE amcp_web_sessions SET actor=json_set(actor,'$.signedInAt',?) WHERE hash=?")
    .run(Date.now() - 16 * 60000, sha256(session.id));
  const stale = await approve();
  assert.equal(stale.status, 403);
  assert.equal((await stale.json()).error.code, 'REAUTH_REQUIRED');
  assert.equal(stored().website_approval, undefined);
  const confirmed = await post('/api/account/reauthenticate', {password});
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const fresh = await approve();
  assert.equal(fresh.status, 200, await fresh.clone().text());
  assert.equal((await fresh.json()).success, true);
  assert.ok(stored().website_approval, 'recorded once the person has confirmed it is them');
});
