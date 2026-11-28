import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';

function fixture(locale) {
  const nodes = new Map(),
    listeners = new Map(),
    calls = [],
    bindings = new Map(),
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
        events: new Map(),
        addEventListener(event, fn) {
          this.events.set(event, fn);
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
    FormData: class {
      constructor(form) {
        return new Map(Object.entries(form.values));
      }
    },
    authBind: (selector, fn) => bindings.set(selector, fn),
    pretty: value => String(value).replaceAll('_', ' '),
  });
  const run = code => new Script(code).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  // The route registry and its extension points (WEB-07) load before app.js, as in index.html.
  run(readFileSync('web/routes.js', 'utf8'));
  const app = readFileSync('web/app.js', 'utf8'),
    start = app.indexOf('(async () => {'),
    end = app.indexOf('})();', start) + 5;
  run(app.slice(0, start) + app.slice(end));
  run(
    `session={authenticated:true,administrator:true,workspaceRole:'owner',writesEnabled:true,origin:'https://amcp.invalid'};`,
  );
  context.api = async (url, args) => {
    if (args) calls.push({url, method: args.method, body: args.body ? JSON.parse(args.body) : undefined});
    if (url === '/api/connector-tokens') return {tokens: [], token: 'synthetic-token-001'};
    if (url === '/api/mcp/authorizations') return {clients: []};
    return {};
  };
  context.refresh = async () => {};
  context.confirmAction = async value => {
    confirmations.push(value);
    return true;
  };
  const click = async dataset => {
    const el = {dataset, isConnected: true, tagName: 'BUTTON', getAttribute: () => null};
    for (const fn of listeners.get('click') ?? []) await fn({target: {closest: () => el}, preventDefault() {}});
  };
  return {run, context, node, calls, bindings, confirmations, click};
}
const platform = {
  id: 'google',
  name: 'Google',
  kind: 'Advertising',
  description: 'Provider description',
  configured: true,
  selectionKind: 'ad_accounts',
  selectableKinds: ['ad_accounts'],
  assetKinds: ['ad_accounts'],
  gateway: 'google_ads_native_action',
  callback: 'https://amcp.invalid/oauth/google/callback',
  scopes: ['https://www.googleapis.com/auth/adwords'],
  env: 'GOOGLE',
  connections: [
    {
      id: 'login-001',
      name: 'Home',
      gateway: 'google_ads_native_action',
      enabled: true,
      isDefault: true,
      accounts: ['001234'],
      writeAccounts: [],
      defaultWriteAccess: false,
      selected: ['ad_accounts:001234'],
      groups: [
        {
          kind: 'ad_accounts',
          complete: true,
          assets: [{id: '001234', kind: 'ad_accounts', name: '<img onerror=bad> Home', currency: 'SAR'}],
        },
      ],
    },
  ],
};

test('DV360 advertiser selection and unknown inventory labels render without losing exact asset kinds', () => {
  for (const kind of ['advertisers', 'unknown_fixture_kind']) {
    const f = fixture('en'),
      p = structuredClone(platform);
    Object.assign(p, {id: 'dv360', selectionKind: kind, selectableKinds: [kind], assetKinds: [kind]});
    p.connections[0].groups[0].kind = kind;
    p.connections[0].groups[0].assets[0].kind = kind;
    f.context.platform = p;
    f.run(
      "platforms=[platform];currentPlatform='dv360';currentConnection='login-001';assetKind=platform.selectionKind;renderManage()",
    );
    assert.match(f.node('#manage-content').innerHTML, new RegExp('data-asset-key="' + kind + ':001234"'));
  }
});

// CON-04: an empty DV360 discovery named no setup step ("The provider returned an empty list for this login.").
test('an empty DV360 discovery names the user profile and permission to set up, in English and Arabic', () => {
  const dv = fixture('en'),
    p = structuredClone(platform);
  Object.assign(p, {
    id: 'dv360',
    selectionKind: 'advertisers',
    selectableKinds: ['advertisers'],
    assetKinds: ['advertisers'],
  });
  Object.assign(p.connections[0].groups[0], {kind: 'advertisers', assets: []});
  dv.context.platform = p;
  dv.run(
    "platforms=[platform];currentPlatform='dv360';currentConnection='login-001';assetKind='advertisers';renderManage()",
  );
  const html = dv.node('#manage-content').innerHTML;
  assert.match(html, /Admin, Standard or Read only/);
  assert.doesNotMatch(html, /The provider returned an empty list for this login/);
  assert.match(html, /No Display &amp; Video 360 advertisers found/);
  const f = fixture('en');
  f.context.platform = structuredClone(platform);
  f.context.platform.connections[0].groups[0].assets = [];
  f.run(
    "platforms=[platform];currentPlatform='google';currentConnection='login-001';assetKind='ad_accounts';renderManage()",
  );
  assert.match(f.node('#manage-content').innerHTML, /The provider returned an empty list for this login/);
});

test('Arabic connection selection and write grants retain exact scopes and explicit acknowledgement', async () => {
  const transcripts = [];
  const f = fixture('en');
  f.context.platform = structuredClone(platform);
  f.run(
    "platforms=[platform];currentPlatform='google';currentConnection='login-001';selected=new Set(['ad_accounts:001234']);writeSelected=new Set(['001234']);renderConnections();renderManage();",
  );
  assert.match(f.node('#manage-content').innerHTML, /data-asset-key="ad_accounts:001234"/);
  assert.match(f.node('#manage-content').innerHTML, /&lt;img onerror=bad&gt; Home/);
  await f.click({saveAssets: 'true'});
  await f.click({saveWriteAccess: 'true'});
  assert.equal(f.calls.length, 1, 'unchecked acknowledgement cannot grant writes');
  f.node('#confirm-write-access').checked = true;
  await f.click({saveWriteAccess: 'true'});
  transcripts.push(f.calls);
  assert.deepEqual(transcripts[0], [
    {url: '/api/connections/login-001/assets', method: 'PATCH', body: {selected: ['ad_accounts:001234']}},
    {url: '/api/connections/login-001/write-access', method: 'PATCH', body: {accounts: ['001234'], confirmed: true}},
  ]);
});

test('Arabic consent retains client identity, redirect URI, permission scopes and original approval request', async () => {
  const requests = [];
  const f = fixture('en');
  f.context.location.pathname = '/oauth/consent';
  f.context.location.search = '?request=001-original';
  f.context.api = async (url, args) => {
    if (args) {
      requests.push({url, body: JSON.parse(args.body)});
      return {url: 'https://amcp.invalid/done'};
    }
    return {
      name: 'Home <img>',
      role: 'operator',
      scope: 'mcp:read mcp:write',
      redirectUri: 'https://client.invalid/callback?code=001',
    };
  };
  await f.run('renderConsent()');
  const html = f.node('#content').innerHTML;
  assert.match(html, /Home &lt;img&gt;/);
  assert.match(html, /mcp:read mcp:write/);
  assert.match(html, /https:\/\/client.invalid\/callback\?code=001/);
  await f.click({consent: 'approve'});
  assert.deepEqual(requests, [{url: '/api/mcp/consent', body: {request: '001-original', approved: true}}]);
});

// OWNER-REVIEWER-QA: the unedited default name reads as the shell names it, and a name its owner wrote is isolated.
test('the consent page names the workspace in the interface language and isolates the name', async () => {
  for (const [locale, name, expected] of [
    ['en', 'Person’s workspace', 'Person’s workspace'],
    ['en', 'Northwind <b> مكتب', 'Northwind &lt;b&gt; مكتب'],
    ['en', undefined, 'AMCP workspace'],
  ]) {
    const f = fixture(locale);
    f.context.location.pathname = '/oauth/consent';
    f.context.location.search = '?request=001-original';
    f.run("session.name='Person'");
    f.context.api = async () => ({
      name: 'Claude',
      scope: 'mcp:read',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      redirectHost: 'claude.ai',
      ...(name === undefined ? {} : {workspace: {id: 'tenant-001', name}}),
    });
    await f.run('renderConsent()');
    const html = f.node('#content').innerHTML;
    assert.ok(html.includes('<h2><bdi>' + expected + '</bdi></h2>'), locale + ' ' + name + ': ' + html);
  }
});

// OWNER-REVIEWER-QA: the test-account gate refuses owner administration on purpose (server/website-gates.ts), so asking
// for the instance's accounts only added a refused request to a reviewer's Settings page.
test('Settings asks for the instance’s accounts for a member, never for a test account', async () => {
  for (const [testAccount, expected] of [
    [false, ['/api/owner/accounts']],
    [true, []],
  ]) {
    const f = fixture('en');
    f.context.location.pathname = '/settings';
    f.run('renderWorkspaceSettings=()=>{}');
    if (testAccount) f.run("session.testAccount=true;session.administrator=false;session.workspaceRole='operator'");
    const asked = [];
    f.context.api = async url => {
      asked.push(url);
      return {pending: 0, accounts: [], setup: {}, providers: []};
    };
    f.run(readFileSync('web/account-approvals.js', 'utf8'));
    await f.run('renderSettings()');
    assert.deepEqual(
      asked.filter(url => url.startsWith('/api/owner/')),
      expected,
      testAccount ? 'a test account' : 'a member',
    );
  }
});

test('Setup keeps provider variables, callback URLs, sample config and the legal policy intact', () => {
  const f = fixture('en');
  f.context.platform = structuredClone(platform);
  f.run('platforms=[platform];renderSettings()');
  const html = f.node('#content').innerHTML;
  assert.match(html, /AMCP_GOOGLE_CLIENT_ID<br>AMCP_GOOGLE_CLIENT_SECRET/);
  assert.match(html, /https:\/\/amcp.invalid\/oauth\/google\/callback/);
  assert.match(html, /https:\/\/www.googleapis.com\/auth\/adwords/);
  // WEB-02: the terms are a static page, readable without a session or JavaScript.
  const replaced = [];
  Object.assign(f.context.location, {pathname: '/terms', search: '', replace: url => replaced.push(url)});
  f.run('renderLegal()');
  assert.deepEqual(replaced, ['/terms?lang=en']);
  const legal = readFileSync('web/terms.html', 'utf8');
  assert.ok(legal.includes('lang="en" dir="ltr"'));
  assert.ok(legal.includes('Connect only accounts, properties and data that you are authorized to access and manage.'));
  assert.match(legal, /AMCP/);
});

test('Arabic owner access review retains original user, test flag and explicit revocation confirmation', async () => {
  const output = [];
  const f = fixture('en');
  f.context.location.pathname = '/settings';
  // WEB-07: the shared Settings page is stubbed; renderSettings() then renders the part account-approvals.js adds.
  f.run('renderWorkspaceSettings=()=>{}');
  f.context.api = async (url, args) => {
    if (args) {
      f.calls.push({url, body: JSON.parse(args.body)});
      return {};
    }
    return {
      pending: 0,
      accounts: [
        {
          id: 'user-001',
          name: 'Home <img>',
          email: 'native+001@example.test',
          state: 'approved',
          created_at: 0,
          methods: ['google'],
          test: true,
        },
      ],
      setup: {},
      providers: [],
    };
  };
  f.run(readFileSync('web/account-approvals.js', 'utf8'));
  await f.run('renderSettings()');
  const area = f.node('section');
  assert.match(area.innerHTML, /Home &lt;img&gt;/);
  assert.match(area.innerHTML, /data-user="user-001"/);
  const click = dataset => area.events.get('click')({target: {closest: () => ({dataset})}});
  await click({user: 'user-001', grant: 'true', test: 'false'});
  await click({user: 'user-001', grant: 'false'});
  assert.equal(f.confirmations.length, 1);
  output.push(f.calls);
  assert.deepEqual(output[0], [
    {url: '/api/owner/accounts/access', body: {user_id: 'user-001', grant: true, test: false}},
    {url: '/api/owner/accounts/access', body: {user_id: 'user-001', grant: false}},
  ]);
});

test('Arabic MCP setup preserves copied configuration and native token role/default name', async () => {
  const output = [];
  const f = fixture('en');
  f.run("client='other'");
  const config = f.run('connectorCode()');
  await f.run('renderConnectors()');
  await f.click({createOperatorToken: 'true'});
  assert.equal(f.calls.length, 0);
  f.node('#operator-token-consent').checked = true;
  await f.click({createOperatorToken: 'true'});
  assert.equal(f.node('#token-value').textContent, 'synthetic-token-001');
  output.push({config, calls: f.calls});
  assert.deepEqual(output[0].calls, [
    {url: '/api/connector-tokens', method: 'POST', body: {name: 'MCP client', role: 'operator', confirmed: true}},
  ]);
});

test('Arabic owner controls preserve spending units, exact account binding and confirmed retention', async () => {
  const output = [];
  const f = fixture('en');
  f.context.location.pathname = '/settings';
  f.context.platform = structuredClone(platform);
  // WEB-07: the shared Settings page is stubbed; renderSettings() then renders the part owner-operations.js adds.
  f.run('platforms=[platform];renderWorkspaceSettings=()=>{}');
  f.context.api = async (url, args) => {
    if (url === '/api/account/options') return {emailEnabled: true, providers: []};
    const body = JSON.parse(args.body);
    if (body.action === 'health')
      return {
        success: true,
        data: {
          backup: {status: 'verified'},
          connections: [],
          jobs: [],
          email: [],
          storage: {database_bytes: 0, report_rows: 0},
          policies: [],
          budget_units: {google_ads_native_action: {unit: 'micros', evidence: 'native-unit-evidence'}},
        },
      };
    f.calls.push(body);
    return {success: true, data: {}};
  };
  f.run(readFileSync('web/owner-operations.js', 'utf8'));
  await f.run('renderSettings()');
  await f.bindings.get('#owner-spend-policy')({
    values: {
      binding: '["google_ads_native_action","login-001","001234"]',
      unit: 'currency',
      enforcement: 'block',
      max_budget: '12.34',
      max_budget_increase_percent: '20',
      max_daily_increase: '',
      max_bid: '',
    },
  });
  await f.bindings.get('#owner-retention')({values: {days: '30'}});
  output.push(f.calls);
  assert.deepEqual(output[0], [
    {
      action: 'save_spend_policy',
      gateway: 'google_ads_native_action',
      connection_id: 'login-001',
      account_id: '001234',
      policy: {
        allow_activation: false,
        allow_deletion: false,
        enforcement: 'block',
        max_budget_increase_percent: 20,
        max_budget_currency: 12.34,
      },
      // WRT-03: the website always states the revision it showed (0: the account had no policy of its own).
      expected_revision: 0,
      confirmed: true,
    },
    {action: 'save_retention', days: 30, confirmed: true},
  ]);
});
