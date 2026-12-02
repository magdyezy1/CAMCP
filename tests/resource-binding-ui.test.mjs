import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';
import {parsers} from 'prettier/plugins/babel';

function fixture(locale = 'en', {authenticated = true} = {}) {
  const nodes = new Map(),
    listeners = new Map(),
    calls = [],
    workspaceCalls = [],
    confirmations = [];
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
      addEventListener: (event, fn) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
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
    `session={authenticated:${authenticated},administrator:${authenticated},workspaceRole:'owner',writesEnabled:true,origin:'https://amcp.invalid'};`,
  );
  context.api = async (url, args) => {
    if (args) calls.push({url, method: args.method, body: args.body ? JSON.parse(args.body) : undefined});
    return {};
  };
  context.refresh = async () => {};
  context.confirmAction = async value => {
    confirmations.push(value);
    return context.confirmAnswer ?? true;
  };
  // workspace.js helpers the asset manager uses for Save and check access.
  context.workspaceCall = async (tool, args) => {
    workspaceCalls.push({tool, args});
    return {
      record_kind: 'readiness_batch',
      results: args.account_ids.map(id => ({
        account_id: id,
        ready: id !== '005678',
        checks: id === '005678' ? [{key: 'provider_read', status: 'blocked', message: 'Connection disabled.'}] : [],
      })),
    };
  };
  context.readinessBadge = r => (r.ready ? '[ready]' : '[blocked]');
  context.publicAssetUrl = path => path;
  const click = async dataset => {
    const el = {dataset, isConnected: true, tagName: 'BUTTON', getAttribute: () => null};
    for (const fn of listeners.get('click') ?? []) await fn({target: {closest: () => el}, preventDefault() {}});
  };
  return {run, context, node, calls, workspaceCalls, confirmations, click};
}

const platform = () => ({
  id: 'tiktok',
  name: 'TikTok',
  kind: 'Advertising',
  configured: true,
  accountRead: true,
  selectionKind: 'ad_accounts',
  selectableKinds: ['ad_accounts'],
  assetKinds: ['ad_accounts'],
  gateway: 'tiktok_native_action',
  connections: [
    {
      id: 'login-001',
      name: 'TikTok login',
      identity: null,
      gateway: 'tiktok_native_action',
      enabled: true,
      isDefault: true,
      accounts: ['123'],
      writeAccounts: [],
      defaultWriteAccess: false,
      resourceBindings: true,
      selected: ['ad_accounts:123'],
      groups: [{kind: 'ad_accounts', complete: true, assets: [{id: '123', name: '123'}]}],
      credentialHealth: {state: 'healthy'},
    },
  ],
});
const manage = (f, bindings, p = platform()) => {
  f.context.platform = p;
  f.context.bindings = bindings;
  f.run(
    "platforms=[platform];currentPlatform=platform.id;currentConnection='login-001';assetKind='ad_accounts';selected=new Set(platform.connections[0].selected);resourceBindings['login-001']=bindings;renderManage()",
  );
  return f.node('#manage-content').innerHTML;
};

/**
 * r25-m4b-catalogs, stage A (QUESTIONS L5), website side: the Business Center and catalog access panel of a TikTok login.
 * Runs web/app.js in the small fake DOM of the connection management tests.
 */
test('the panel appears only for a login that can bind resources, lists the bindings and says who made each', () => {
  const f = fixture(),
    html = manage(f, [
      {account_id: '123', bc_id: '9001', catalog_id: '', origin: 'administrator'},
      {account_id: '123', bc_id: '9001', catalog_id: '5001', origin: 'receipt'},
    ]);
  assert.match(html, /Business Center and catalog access/);
  assert.match(html, /Whole Business Center/);
  assert.match(html, /Created by AMCP/);
  assert.match(html, /data-remove-binding="123\|9001\|5001"/);
  const p = platform();
  p.connections[0].resourceBindings = false;
  assert.doesNotMatch(manage(fixture(), [], p), /Business Center and catalog access/);
});

test('Bind sends the advertiser, the Business Center and an optional catalog; an empty Business Center is not sent', async () => {
  const f = fixture();
  manage(f, []);
  f.node('#binding-account').value = '123';
  f.node('#binding-bc').value = '  ';
  await f.click({saveBinding: '1'});
  assert.equal(f.calls.length, 0);
  f.node('#binding-bc').value = ' 9001 ';
  f.node('#binding-catalog').value = '5001';
  await f.click({saveBinding: '1'});
  const put = f.calls.find(c => c.method === 'PUT');
  assert.deepEqual(put, {
    url: '/api/connections/login-001/resource-bindings',
    method: 'PUT',
    body: {account_id: '123', bc_id: '9001', catalog_id: '5001'},
  });
});

test('Remove asks first, then deletes exactly that binding', async () => {
  const f = fixture();
  manage(f, [{account_id: '123', bc_id: '9001', catalog_id: '5001', origin: 'administrator'}]);
  f.context.confirmAnswer = false;
  await f.click({removeBinding: '123|9001|5001'});
  assert.equal(f.calls.length, 0);
  assert.equal(f.confirmations.length, 1);
  f.context.confirmAnswer = true;
  await f.click({removeBinding: '123|9001|5001'});
  assert.deepEqual(
    f.calls.find(c => c.method === 'DELETE'),
    {
      url: '/api/connections/login-001/resource-bindings',
      method: 'DELETE',
      body: {account_id: '123', bc_id: '9001', catalog_id: '5001'},
    },
  );
});

test('a member who is not an administrator sees the bindings without Bind or Remove; a failed load says so; Remove names its row (review S4)', () => {
  const f = fixture(),
    rows = [{account_id: '123', bc_id: '9001', catalog_id: '5001', origin: 'administrator'}];
  const admin = manage(f, rows);
  assert.match(admin, /aria-label="Remove the binding of 123 \/ 9001 \/ 5001"/);
  assert.match(admin, /data-save-binding/);
  const g = fixture();
  // r25-auto-attach: the role test is the page's own (owner or admin); a member who is neither sees the list only.
  g.run("session.administrator=false;session.workspaceRole='operator'");
  const member = manage(g, rows);
  assert.match(member, /9001/);
  assert.doesNotMatch(member, /data-save-binding|data-remove-binding/);
  assert.match(manage(fixture(), null), /The bindings could not be loaded/);
});

test('a workspace owner or admin who is not the deployment administrator sees the binding form (server/user-accounts.ts reports every real account as administrator false)', () => {
  const rows = [{account_id: '123', bc_id: '9001', catalog_id: '5001', origin: 'administrator'}];
  for (const role of ['owner', 'admin']) {
    const f = fixture();
    f.run("session.administrator=false;session.workspaceRole='" + role + "'");
    const html = manage(f, rows);
    assert.match(html, /data-save-binding/, role);
    assert.match(html, /data-remove-binding="123\|9001\|5001"/, role);
  }
  for (const role of ['viewer', 'operator', undefined]) {
    const f = fixture();
    f.run('session.administrator=false;session.workspaceRole=' + JSON.stringify(role ?? null));
    assert.doesNotMatch(manage(f, rows), /data-save-binding|data-remove-binding/, String(role));
  }
});

test('a catalog TikTok assigns is listed as such, and the attached assets of another kind name their account', () => {
  const f = fixture(),
    p = platform();
  p.assetKinds = ['ad_accounts', 'pixels'];
  p.connections[0].groups.push({
    kind: 'pixels',
    complete: true,
    assets: [{id: 'px1', kind: 'pixels', name: 'Pixel one', parentId: '123', source: 'vendor'}],
  });
  const html = manage(f, [{account_id: '123', bc_id: '9001', catalog_id: '5001', origin: 'provider_assignment'}], p);
  assert.match(html, /Assigned in TikTok/);
  assert.match(html, /<span class="asset-count">1<\/span>/);
  f.run("assetKind='pixels';renderManage()");
  const pixels = f.node('#manage-content').innerHTML;
  assert.match(pixels, /Pixel one/);
  assert.match(pixels, /Account <bdi dir="ltr">123<\/bdi>/);
});

test('r25-catalog-live-fixes finding 7: the administrator loads the login’s Business Centers, picks one into the field, and Bind still sends only what is in the field', async () => {
  const f = fixture();
  manage(f, []);
  f.context.api = async (url, args) => {
    f.calls.push({url, method: args?.method});
    return {centers: [{id: '9001', name: 'Shop BC'}]};
  };
  // The real page redraws the panel, and its fields with it.
  Object.defineProperty(f.node('#manage-content'), 'innerHTML', {
    configurable: true,
    get: () => f.drawn ?? '',
    set(v) {
      f.drawn = v;
      for (const id of ['#binding-account', '#binding-bc', '#binding-catalog']) f.node(id).value = '';
    },
  });
  f.node('#binding-account').value = '456';
  await f.click({loadCenters: '1'});
  assert.equal(f.node('#binding-account').value, '456', 'the advertiser typed before stays');
  assert.equal(f.calls.at(-1).url, '/api/connections/login-001/resource-bindings/centers');
  const html = f.node('#manage-content').innerHTML;
  assert.match(html, /data-pick-center="9001"/);
  assert.match(html, /Shop BC/);
  await f.click({pickCenter: '9001'});
  assert.equal(f.node('#binding-bc').value, '9001');
  assert.equal(f.calls.filter(c => c.method === 'PUT').length, 0, 'choosing binds nothing');
  // Typing an ID stays possible, and a member sees no way to list.
  assert.match(html, /id="binding-bc"/);
  const g = fixture();
  g.run("session.administrator=false;session.workspaceRole='operator'");
  assert.doesNotMatch(manage(g, []), /data-load-centers/);
});

// r25-bind-panel: LinkedIn's Pages and media. The server names the panel (`resourceBindings: 'exact_paths'`); the Page is picked from the login's own list,
// and the media URN is the one thing typed, because LinkedIn lists no account's media.
const linkedinPlatform = () => ({
  id: 'linkedin',
  name: 'LinkedIn',
  kind: 'Advertising',
  configured: true,
  accountRead: true,
  selectionKind: 'ad_accounts',
  selectableKinds: ['ad_accounts'],
  assetKinds: ['ad_accounts'],
  gateway: 'linkedin_native_action',
  connections: [
    {
      id: 'login-001',
      name: 'LinkedIn login',
      identity: null,
      gateway: 'linkedin_native_action',
      enabled: true,
      isDefault: true,
      accounts: ['123', '456'],
      writeAccounts: [],
      defaultWriteAccess: false,
      resourceBindings: 'exact_paths',
      selected: ['ad_accounts:123', 'ad_accounts:456'],
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          assets: [
            {id: '123', name: 'First account'},
            {id: '456', name: 'Second account'},
          ],
        },
      ],
      credentialHealth: {state: 'healthy'},
    },
  ],
});
const pathRows = [
  {account_id: '123', kind: 'page', id: '5550000000001', origin: 'administrator'},
  {account_id: '456', kind: 'media', id: 'urn:li:image:C4E22AA0000000001', origin: 'administrator'},
];

test('r25-bind-panel: the LinkedIn panel lists Pages and media, offers a Page picker and one typed field with its reason, and the TikTok panel does not appear', () => {
  const f = fixture(),
    html = manage(f, pathRows, linkedinPlatform());
  assert.match(html, /Pages and media access/);
  assert.doesNotMatch(html, /Business Center and catalog access/);
  assert.match(html, /data-remove-path-binding="123\|page\|5550000000001"/);
  assert.match(html, /data-remove-path-binding="456\|media\|urn:li:image:C4E22AA0000000001"/);
  assert.match(html, /First account/);
  assert.match(html, /<select id="binding-account">/);
  assert.match(html, /data-load-centers/);
  assert.match(html, /id="binding-media"/);
  // The panel says why the media URN is typed.
  assert.match(
    html,
    /LinkedIn lists no ad account’s existing images or videos, so this is the one place where you type something/,
  );
  assert.doesNotMatch(html, /id="binding-bc"|id="binding-catalog"|data-save-binding/);
  // The TikTok login still gets its own panel from `true`.
  assert.match(manage(fixture(), []), /Business Center and catalog access/);
});

test('r25-bind-panel: a member who is not an administrator sees the LinkedIn bindings without a way to bind or remove', () => {
  const g = fixture();
  g.run("session.administrator=false;session.workspaceRole='operator'");
  const html = manage(g, pathRows, linkedinPlatform());
  assert.match(html, /5550000000001/);
  assert.doesNotMatch(html, /data-remove-path-binding|data-bind-media|data-load-centers|binding-account/);
  assert.match(manage(fixture(), null, linkedinPlatform()), /The bindings could not be loaded/);
  assert.match(manage(fixture(), [], linkedinPlatform()), /Nothing is bound yet/);
});

test('r25-bind-panel: Show my Pages lists the login’s Pages without binding, and a Page button binds exactly that Page to the chosen ad account', async () => {
  const f = fixture();
  manage(f, [], linkedinPlatform());
  f.context.api = async (url, args) => {
    f.calls.push({url, method: args?.method, body: args?.body ? JSON.parse(args.body) : undefined});
    return url.endsWith('/centers')
      ? {centers: [{id: '5550000000001', name: 'Organization 5550000000001'}]}
      : {bindings: []};
  };
  Object.defineProperty(f.node('#manage-content'), 'innerHTML', {
    configurable: true,
    get: () => f.drawn ?? '',
    set(v) {
      f.drawn = v;
      for (const id of ['#binding-account', '#binding-media']) f.node(id).value = '';
    },
  });
  f.node('#binding-account').value = '456';
  f.node('#binding-media').value = 'urn:li:image:ABC';
  await f.click({loadCenters: '1'});
  assert.equal(f.calls.at(-1).url, '/api/connections/login-001/resource-bindings/centers');
  assert.equal(f.node('#binding-account').value, '456', 'what was chosen and typed before stays');
  assert.equal(f.node('#binding-media').value, 'urn:li:image:ABC');
  const html = f.node('#manage-content').innerHTML;
  assert.match(html, /data-bind-page="5550000000001"/);
  assert.match(html, /aria-label="Bind Organization 5550000000001 to the ad account chosen above"/);
  assert.equal(f.calls.filter(c => c.method === 'PUT').length, 0, 'listing binds nothing');
  await f.click({bindPage: '5550000000001'});
  assert.deepEqual(
    f.calls.find(c => c.method === 'PUT'),
    {
      url: '/api/connections/login-001/resource-bindings',
      method: 'PUT',
      body: {account_id: '456', kind: 'page', id: '5550000000001'},
    },
  );
});

test('r25-bind-panel: a failed or empty Page list says so in a status message', async () => {
  for (const [answer, text] of [
    [null, /The Pages could not be listed\. synthetic refusal sentence/],
    [
      [],
      /LinkedIn lists no Page on which this member holds a sponsoring role\. The Pages the ad accounts’ own records name are already used with no binding\./,
    ],
  ]) {
    const f = fixture();
    manage(f, [], linkedinPlatform());
    f.context.api = async () => {
      if (answer === null) throw new Error('synthetic refusal sentence');
      return {centers: answer};
    };
    await f.click({loadCenters: '1'});
    const html = f.node('#manage-content').innerHTML;
    assert.match(html, text);
    assert.match(html, /role="status"/);
  }
});

test('r25-bind-live-fixes: the Page buttons show the names the server sent, and the one line of why a number is bare', async () => {
  const f = fixture();
  manage(f, [], linkedinPlatform());
  f.context.api = async () => ({
    centers: [
      {id: '5550000000001', name: 'Synthetic Page One'},
      {id: '5550000000002', name: 'Organization 5550000000002'},
    ],
    note: 'LinkedIn gave no name for some Pages, so they show their number.',
  });
  await f.click({loadCenters: '1'});
  const html = f.node('#manage-content').innerHTML;
  assert.match(html, /Bind Synthetic Page One/);
  assert.match(html, /Bind Organization 5550000000002/);
  assert.match(html, /data-bind-page="5550000000001"/, 'the button still carries the number');
  assert.match(html, /LinkedIn gave no name for some Pages, so they show their number\./);
});

// r25-bind-live-fixes (owner 2026-12-02): a failed list shows the refusal's own sentence, and nothing tells anyone to reconnect.
test('r25-bind-live-fixes: a failed list shows the server’s own sentence; one that gave none asks for a retry; neither says to reconnect', async () => {
  for (const [platform, thrown, shown] of [
    [
      linkedinPlatform(),
      'INSUFFICIENT_SCOPE: add the permission, then Reauthorize.',
      /add the permission, then Reauthorize/,
    ],
    [linkedinPlatform(), '', /AMCP could not read the answer\. Try again in a minute\./],
    [undefined, 'PROVIDER_ACCESS_DENIED — TikTok said no.', /PROVIDER_ACCESS_DENIED — TikTok said no\./],
  ]) {
    const f = fixture();
    manage(f, [], platform);
    f.context.api = async () => {
      throw new Error(thrown);
    };
    await f.click({loadCenters: '1'});
    const html = f.node('#manage-content').innerHTML;
    assert.match(html, shown);
    assert.doesNotMatch(html, /reconnect/i);
    if (!platform) assert.match(html, /You can still type the ID instead\./);
  }
});

test('r25-bind-panel: Bind media sends the typed URN and the chosen ad account; an empty field is not sent; Remove asks first and sends the exact binding', async () => {
  const f = fixture();
  manage(f, pathRows, linkedinPlatform());
  f.node('#binding-account').value = '123';
  f.node('#binding-media').value = '   ';
  await f.click({bindMedia: '1'});
  assert.equal(f.calls.length, 0);
  f.node('#binding-media').value = ' urn:li:video:D5Z33BB0000000002 ';
  await f.click({bindMedia: '1'});
  assert.deepEqual(
    f.calls.find(c => c.method === 'PUT'),
    {
      url: '/api/connections/login-001/resource-bindings',
      method: 'PUT',
      body: {account_id: '123', kind: 'media', id: 'urn:li:video:D5Z33BB0000000002'},
    },
  );
  f.calls.length = 0;
  f.context.confirmAnswer = false;
  await f.click({removePathBinding: '456|media|urn:li:image:C4E22AA0000000001'});
  assert.equal(f.calls.length, 0);
  assert.equal(f.confirmations.length, 1);
  f.context.confirmAnswer = true;
  await f.click({removePathBinding: '456|media|urn:li:image:C4E22AA0000000001'});
  assert.deepEqual(
    f.calls.find(c => c.method === 'DELETE'),
    {
      url: '/api/connections/login-001/resource-bindings',
      method: 'DELETE',
      body: {account_id: '456', kind: 'media', id: 'urn:li:image:C4E22AA0000000001'},
    },
  );
});

test('r25-catalog-live-fixes finding 8: a real owner (administrator false, workspace role owner) sees the binding form and the Business Center picker; a viewer does not', () => {
  const owner = fixture();
  owner.run("session.administrator=false;session.workspaceRole='owner'");
  const html = manage(owner, []);
  assert.match(html, /data-save-binding/);
  assert.match(html, /data-load-centers/);
  const viewer = fixture();
  viewer.run("session.administrator=false;session.workspaceRole='viewer'");
  assert.doesNotMatch(manage(viewer, []), /data-save-binding|data-load-centers/);
});
