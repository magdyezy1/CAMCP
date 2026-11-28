// WEB-05: shell identifiers were not isolated, so an account name or a numeric ID written in another script reordered inside
// the text around it (accountText joined name + ' (' + id + '); Activity joined gateway, account and connection IDs),
// the default workspace name stayed a template, and audit, session and token times named no time zone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Script, createContext} from 'node:vm';

const app = fs.readFileSync('web/app.js', 'utf8');
function shell(extra = {}) {
  const context = createContext({Intl, Map, Set, document: {addEventListener() {}}, ...extra});
  const run = source => new Script(source).runInContext(context);
  run(fs.readFileSync('web/localization.js', 'utf8'));
  run(fs.readFileSync('web/routes.js', 'utf8'));
  return {run, context};
}

test('uiBidi isolates escaped values and uiMarkup fills a message with markup slots', () => {
  const page = shell();
  assert.equal(page.run("uiBidi('Acme <b>')"), '<bdi>Acme &lt;b&gt;</bdi>');
  assert.equal(page.run("uiBidi('act_100', 'ltr')"), '<bdi dir="ltr">act_100</bdi>');
  assert.equal(page.run('uiBidi(undefined)'), '<bdi></bdi>');
  assert.equal(
    page.run("uiMarkup('Via manager {id}', {id: uiBidi('123-456-7890', 'ltr')})"),
    'Via manager <bdi dir="ltr">123-456-7890</bdi>',
  );
  assert.equal(
    page.run("uiMarkup('Your current verified address is {email}.', {email: uiBidi('a<b@example.com', 'ltr')})"),
    'Your current verified address is <bdi dir="ltr">a&lt;b@example.com</bdi>.',
  );
  // An unknown slot stays visible rather than disappearing.
  assert.equal(page.run("uiMarkup('A <b> {missing}')"), 'A &lt;b&gt; {missing}');
});

test('account labels in markup isolate the name, the ID and the login; plain labels are unchanged', () => {
  const platforms = [
    {
      id: 'meta',
      name: 'Meta',
      gateway: 'meta_native_action',
      connections: [
        {
          id: 'login-1',
          name: 'Agency <login>',
          enabled: true,
          accounts: ['act_100'],
          groups: [{assets: [{id: 'act_100', name: 'Acme Store'}]}],
        },
        {id: 'login-2', name: 'Second', enabled: true, accounts: ['200'], groups: []},
      ],
    },
  ];
  const page = shell({platforms});
  page.run(app.slice(app.indexOf("/** An account's own name"), app.indexOf('function renderConnections()')));
  page.context.p = platforms[0];
  page.context.c = platforms[0].connections[0];
  assert.equal(page.run("accountText(p, c, 'act_100')"), 'Acme Store (act_100) · Agency <login>');
  assert.equal(
    page.run("accountHtml(p, c, 'act_100')"),
    '<bdi><bdi>Acme Store</bdi> (<bdi dir="ltr">act_100</bdi>) · <bdi>Agency &lt;login&gt;</bdi></bdi>',
  );
  assert.equal(
    page.run("accountLabelHtml(p, c, 'act_100')"),
    '<bdi><bdi>Meta</bdi> · <bdi><bdi>Acme Store</bdi> (<bdi dir="ltr">act_100</bdi>) · <bdi>Agency &lt;login&gt;</bdi></bdi></bdi>',
  );
  assert.equal(
    page.run("recordAccountLabelHtml('meta', 'login-1', 'act_100')"),
    page.run("accountLabelHtml(p, c, 'act_100')"),
  );
  assert.equal(
    page.run("recordAccountLabel('meta', 'login-1', 'act_100')"),
    'Meta · Acme Store (act_100) · Agency <login>',
  );
  // A record whose login is gone still isolates what it names.
  assert.equal(
    page.run("recordAccountLabelHtml('tiktok', 'gone', '<7>')"),
    '<bdi><bdi>tiktok</bdi> · <bdi dir="ltr">&lt;7&gt;</bdi></bdi>',
  );
});

test('Activity isolates gateway, account and connection IDs and shows times with their zone', async () => {
  const nodes = new Map(),
    node = key => {
      if (!nodes.has(key))
        nodes.set(key, {
          innerHTML: '',
          isConnected: true,
          elements: {search: {value: ''}, account_id: {value: ''}},
          setAttribute() {},
          focus() {},
          addEventListener() {},
        });
      return nodes.get(key);
    };
  const page = shell({
    session: {authenticated: true},
    content: node('content'),
    navigationGeneration: 1,
    identityGeneration: 1,
    URLSearchParams,
    header: (a, b) => a + b,
    $: node,
    esc: value =>
      String(value ?? '').replace(
        /[&<>"']/g,
        c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c],
      ),
    workspaceBind() {},
    renderSourceDiagnostic: () => '',
    api: async () => ({
      events: [
        {
          id: 1,
          at: Date.UTC(2026, 9, 10, 9, 5),
          event: {event: 'native_read', gateway: 'meta_native_action', account_id: '100', connection_id: 'login-1'},
        },
      ],
    }),
  });
  page.run(app.slice(app.indexOf('async function renderActivity()'), app.indexOf('async function renderCallback()')));
  await page.run('renderActivity()');
  const html = node('content').innerHTML + node('#activity-results').innerHTML;
  assert.match(
    html,
    /<small><bdi dir="ltr">meta_native_action<\/bdi> · <bdi dir="ltr">100<\/bdi> · <bdi dir="ltr">login-1<\/bdi><\/small>/,
  );
  const time = /<span class="muted">([^<]+)<\/span>/.exec(html)?.[1];
  assert.ok(time, 'The event time is shown');
  assert.match(time, /2026/, 'Latin digits');
  assert.match(time, /UTC|GMT|[+-]\d/, 'The time names its zone: ' + time);
});

test('audit times name their zone', () => {
  const page = shell(),
    zoned = page.run("uiDateZoned('2026-10-10T09:05:00Z')");
  assert.match(zoned, /2026/);
  assert.match(zoned, /(?:UTC|GMT)/, zoned);
  assert.equal(page.run("uiDateZoned('not a date')"), 'Date unavailable');
});

test('the default workspace name reads as a name; a chosen name is kept as written', () => {
  const page = shell();
  assert.equal(page.run("uiWorkspaceName('Lina’s workspace', 'Lina')"), 'Lina’s workspace');
  assert.equal(page.run("uiWorkspaceName('Growth team', 'Lina')"), 'Growth team');
  assert.equal(page.run('uiWorkspaceName(undefined, "Lina")'), 'AMCP workspace');
  // The server's default template is what the shell recognizes.
  assert.match(fs.readFileSync('server/user-accounts.ts', 'utf8'), /’s workspace/);
});
