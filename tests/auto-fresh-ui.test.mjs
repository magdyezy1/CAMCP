// r25-auto-fresh (owner 2026-12-01), website side: a login's row says when its assets were last refreshed, and an account a
// background refresh found, which no one has selected yet, shows as new. Runs web/app.js in the small fake DOM of the
// connection management tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';

function fixture() {
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector))
      nodes.set(selector, {
        innerHTML: '',
        textContent: '',
        value: '',
        checked: false,
        dataset: {},
        isConnected: true,
        classList: {add() {}, remove() {}, toggle() {}},
        getAttribute() {
          return null;
        },
        setAttribute() {},
        listeners: {},
        addEventListener(event, fn) {
          this.listeners[event] = fn;
        },
        querySelector: node,
        querySelectorAll: () => [],
        append() {},
        after() {},
        focus() {},
        insertAdjacentHTML(_position, html) {
          this.innerHTML += html;
        },
        close() {
          this.open = false;
        },
        showModal() {
          this.open = true;
        },
      });
    return nodes.get(selector);
  };
  const context = createContext({
    Intl,
    Date,
    URL,
    URLSearchParams,
    location: {pathname: '/connections', search: '', hash: '', assign() {}},
    history: {replaceState() {}, pushState() {}},
    window: {addEventListener() {}, scrollTo() {}},
    document: {
      querySelector: node,
      getElementById: id => node('#' + id),
      querySelectorAll: () => [],
      createElement: () => node('section'),
      body: {classList: {toggle() {}}},
      addEventListener() {},
    },
    setTimeout: () => 1,
    clearTimeout() {},
    authBind() {},
    pretty: value => String(value).replaceAll('_', ' '),
  });
  const run = code => new Script(code).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  const app = readFileSync('web/app.js', 'utf8'),
    start = app.indexOf('(async () => {'),
    end = app.indexOf('})();', start) + 5;
  run(app.slice(0, start) + app.slice(end));
  run(
    "session={authenticated:true,administrator:true,workspaceRole:'owner',writesEnabled:false,origin:'https://amcp.invalid'};",
  );
  context.api = async () => ({});
  context.refresh = async () => {};
  context.publicAssetUrl = path => path;
  return {run, context, node};
}

const platform = (connection = {}) => ({
  id: 'meta',
  name: 'Meta',
  kind: 'Facebook & Instagram',
  configured: true,
  selectionKind: 'ad_accounts',
  selectableKinds: ['ad_accounts'],
  assetKinds: ['ad_accounts'],
  gateway: 'meta_native_action',
  connections: [
    {
      id: 'login-001',
      name: 'Meta login',
      identity: null,
      gateway: 'meta_native_action',
      enabled: true,
      isDefault: true,
      accounts: ['111'],
      writeAccounts: [],
      defaultWriteAccess: false,
      selected: ['ad_accounts:111'],
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          assets: [
            {id: '111', kind: 'ad_accounts', name: 'Selected account', source: 'vendor'},
            {id: '222', kind: 'ad_accounts', name: 'Known account', source: 'vendor'},
            {
              id: '333',
              kind: 'ad_accounts',
              name: 'Account found by a refresh',
              source: 'vendor',
              foundAt: 1764547200000,
            },
            {id: '444', kind: 'ad_accounts', name: 'Selected and found', source: 'vendor', foundAt: 1764547200000},
          ],
        },
      ],
      credentialHealth: {state: 'healthy'},
      ...connection,
    },
  ],
});
const manage = (connection, selected = ['ad_accounts:111', 'ad_accounts:444']) => {
  const f = fixture();
  f.context.platform = platform({...connection, selected});
  f.run(
    "platforms=[platform];currentPlatform=platform.id;currentConnection='login-001';assetKind='ad_accounts';selected=new Set(platform.connections[0].selected);renderManage()",
  );
  return f.node('#manage-content').innerHTML;
};

test('a login’s row says when its assets were last refreshed, and says nothing when that is not known', () => {
  const at = Date.UTC(2026, 11, 1, 10, 30);
  const f = fixture();
  f.context.platform = platform({refreshedAt: at});
  f.run(
    "platforms=[platform];currentPlatform=platform.id;currentConnection='login-001';assetKind='ad_accounts';selected=new Set(platform.connections[0].selected);renderManage()",
  );
  const row = f.node('#manage-content').innerHTML.match(/<div class="oauth-login">.*?<\/small>/s)[0];
  assert.match(row, /Refreshed /);
  assert.ok(row.includes(f.run('date(platform.connections[0].refreshedAt)')), 'with the date the page shows elsewhere');
  assert.doesNotMatch(manage({refreshedAt: null}).match(/<div class="oauth-login">.*?<\/small>/s)[0], /Refreshed/);
});

test('an account a refresh found shows as new until it is selected; every other account keeps its status', () => {
  const html = manage({});
  const row = id => html.match(new RegExp('data-asset-key="ad_accounts:' + id + '".*?</tr>', 's'))[0];
  assert.match(row('333'), /class="status attention">New</);
  assert.doesNotMatch(row('333'), /Available|Selected/);
  assert.match(row('222'), /class="status offline">Available</);
  assert.match(row('111'), /class="status online">Selected</);
  // Selecting it (it was found by a refresh, and an administrator has now chosen it) is a normal selected account.
  assert.match(row('444'), /class="status online">Selected</);
  assert.doesNotMatch(row('444'), /New/);
});
