// r25-m5-planapproval (lead review S3-7): the plan's website approval is posted to /api/workspace/campaign, whose route answers a stale session with a 403
// REAUTH_REQUIRED. The page meets it with its "Confirm it's you" step and posts the same approval exactly once more; a second 403 is shown, never looped.
// The real web/app.js api and web/workspace.js workspaceCall run in a VM with a minimal DOM (the harness of tests/reauth-dialog-ui.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';
const source = readFileSync('web/app.js', 'utf8'),
  workspaceSource = readFileSync('web/workspace.js', 'utf8');
const slice = (from, to, text = source) => {
  const start = text.indexOf(from),
    end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, 'the web source still defines ' + from);
  return text.slice(start, end);
};

function fixture(responses, sessionState = {}) {
  const nodes = new Map(),
    calls = [];
  const node = id => {
    if (!nodes.has(id)) {
      const listeners = new Map();
      nodes.set(id, {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        disabled: false,
        open: false,
        opened: 0,
        listeners,
        addEventListener(event, fn) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(fn);
        },
        removeEventListener(event, fn) {
          listeners.get(event)?.delete(fn);
        },
        dispatch(event, data = {}) {
          for (const fn of [...(listeners.get(event) ?? [])]) fn({preventDefault() {}, ...data});
        },
        showModal() {
          this.open = true;
          this.opened++;
        },
        close() {
          this.open = false;
          this.dispatch('close');
        },
        focus() {},
        querySelector: () => null,
      });
    }
    return nodes.get(id);
  };
  const context = createContext({
    $: node,
    session: {authenticated: true, csrf: 'csrf-token', hasPassword: true, identities: [], ...sessionState},
    navigationGeneration: 1,
    identityGeneration: 1,
    uiText: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? ''),
    esc: String,
    resetPrivateState() {},
    showLogin() {},
    identityKey: () => '',
    sessionStorage: {setItem() {}},
    location: {pathname: '/connectors', search: '', assign() {}},
    fetch: async (url, init) => {
      calls.push({url, init, body: init.body});
      const [status, data] = responses.shift() ?? [500, {error: {code: 'UNEXPECTED'}}];
      return {ok: status < 400, status, json: async () => data};
    },
  });
  new Script(
    slice('function requestError(', 'const content = $(') +
      slice('function confirmIdentity(', 'function showLogin(') +
      slice('async function workspaceCall(', 'const recordDetails', workspaceSource) +
      ';globalThis.api = api;globalThis.workspaceCall = workspaceCall;',
  ).runInContext(context);
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  };
  return {context, node, calls, settle, run: code => new Script(code).runInContext(context)};
}
const refused = [403, {success: false, error: {code: 'REAUTH_REQUIRED', message: 'Confirm it’s you to continue.'}}],
  approval = JSON.stringify({
    action: 'approve',
    id: 'plan-1',
    plan_hash: 'h',
    summary_hash: 's',
    confirmed: true,
    spend_change_confirmed: true,
  }),
  call = `workspaceCall('campaign', ${approval})`;

test('a plan approval answered 403 REAUTH_REQUIRED shows the Confirm it’s you step and is posted once more with the same body', async () => {
  const f = fixture([refused, [200, {reauthenticated: true}], [200, {success: true, data: {approved: {by: 'owner'}}}]]);
  const pending = f.run(call);
  await f.settle();
  assert.equal(f.node('#reauth-dialog').open, true, 'the Confirm it’s you step is shown');
  f.node('#reauth-password').value = 'the password';
  f.node('#reauth-form').dispatch('submit');
  assert.deepEqual(await pending, {approved: {by: 'owner'}});
  assert.deepEqual(
    f.calls.map(c => c.url),
    ['/api/workspace/campaign', '/api/account/reauthenticate', '/api/workspace/campaign'],
  );
  assert.equal(f.calls[2].body, f.calls[0].body, 'the same approval, unchanged, exactly once more');
  assert.equal(f.node('#reauth-dialog').opened, 1);
});

test('a second 403 REAUTH_REQUIRED is shown as the error and does not loop', async () => {
  const f = fixture([refused, [200, {reauthenticated: true}], refused]);
  const pending = f.run(call);
  await f.settle();
  f.node('#reauth-password').value = 'the password';
  f.node('#reauth-form').dispatch('submit');
  await assert.rejects(pending, {code: 'REAUTH_REQUIRED'});
  assert.equal(f.calls.length, 3, 'one post, one confirmation, one retry, and nothing more');
  assert.equal(f.node('#reauth-dialog').opened, 1);
});
