import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';

function fixture() {
  const root = {lang: 'en', dir: 'ltr'},
    labels = [],
    privacyLinks = [];
  const context = createContext({
    document: {
      documentElement: root,
      querySelectorAll: selector =>
        selector === '[data-ui-text]' ? labels : selector.includes('a[href="/privacy"]') ? privacyLinks : [],
      querySelector: () => null,
      addEventListener() {},
    },
    localStorage: {getItem: () => null, setItem() {}},
    navigationGeneration: 1,
    identityGeneration: 1,
    fetch: () => new Promise(() => {}),
    render: async () => {},
    toast() {},
    confirmAction: () => new Promise(() => {}),
    Intl,
    Date,
    AbortController,
    TextDecoder,
    performance,
    setTimeout,
    clearTimeout,
  });
  new Script(readFileSync('web/localization.js', 'utf8')).runInContext(context);
  const run = code => new Script(code).runInContext(context);
  return {context, run, root, labels, privacyLinks};
}

// R25 en-only (owner, 2026-11-23): a policy link names no language; the locale pass leaves a native destination as it is.
test('the locale pass keeps policy links as written without translating native destinations', () => {
  const f = fixture(),
    link = {
      href: '/privacy',
      getAttribute: key => (key === 'href' ? link.href : null),
      setAttribute: () => assert.fail('The locale pass never rewrites a policy link'),
    };
  f.privacyLinks.push(link);
  f.run('applyUILocale()');
  assert.equal(link.href, '/privacy');
});

// WEB-02: Terms and Data deletion were workspace views that needed JavaScript, a session and healthy APIs, and whose
// Terms copy depended on the session's write mode. They are now static pages (tests/public-pages.test.mjs states both
// modes); a workspace view that still reaches one opens the static page.
test('the workspace opens the static legal pages, and the shared account notice links them', () => {
  const source = readFileSync('web/app.js', 'utf8'),
    start = source.indexOf('function renderLegal() {'),
    end = source.indexOf('\nasync function ', start + 10);
  assert.ok(start >= 0 && end > start);
  for (const route of ['/privacy', '/terms', '/data-deletion']) {
    const f = fixture(),
      replaced = [];
    Object.assign(f.context, {
      content: {innerHTML: ''},
      esc: value =>
        String(value ?? '')
          .replaceAll('&', '&amp;')
          .replaceAll('"', '&quot;')
          .replaceAll('<', '&lt;'),
      location: {pathname: route, search: '', replace: url => replaced.push(url)},
    });
    f.run(source.slice(start, end));
    f.run('renderLegal()');
    assert.deepEqual(replaced, [route + '?lang=en']);
    assert.equal(f.context.content.innerHTML, '', 'No workspace copy of the legal text remains');
    // Already at the static address (a stale shell): no reload loop, and a link to the page rather than nothing.
    f.context.location.search = '?lang=en';
    f.run('renderLegal()');
    assert.equal(replaced.length, 1);
    assert.ok(f.context.content.innerHTML.includes('href="' + route + '?lang=en" target="_self"'));
    assert.ok(f.context.content.innerHTML.includes('Open this page'));
    const notice = f.run('authLegalNotice()');
    assert.match(notice, /href="\/terms"/);
    assert.match(notice, /href="\/privacy"/);
    assert.doesNotMatch(notice, /\?lang=/);
    assert.match(notice, /AMCP/);
    assert.match(notice, /By continuing/);
  }
});

test('the footer states the access mode of the current session', () => {
  const source = readFileSync('web/app.js', 'utf8'),
    start = source.includes('  const footerAccess =')
      ? source.indexOf('  const footerAccess =')
      : source.indexOf("  $('.page-footer').lastElementChild.textContent = uiText("),
    end = source.indexOf("  document.querySelectorAll('[data-route]')", start);
  assert.ok(start >= 0 && end > start);
  for (const enabled of [false, true]) {
    const f = fixture(),
      attributes = new Map([['data-ui-text', 'Encrypted connections · Reviewed access']]),
      footer = {textContent: '', getAttribute: k => attributes.get(k), setAttribute: (k, v) => attributes.set(k, v)};
    f.labels.push(footer);
    f.context.$ = () => ({lastElementChild: footer});
    f.context.session = {writesEnabled: enabled};
    new Script(source.slice(start, end)).runInContext(f.context);
    const key = enabled ? 'Encrypted connections · Reviewed write access' : 'Encrypted connections · Read-only access';
    assert.equal(footer.textContent, key);
  }
});

test('uiText fills its slots with the values as given and leaves provider text and long decimals untouched', () => {
  const f = fixture();
  assert.equal(
    f.run("uiText('Hello, {name}', {name:'<img onerror=bad> & Account 001'})"),
    'Hello, <img onerror=bad> & Account 001',
  );
  assert.equal(f.run("uiText('Hello, {name}', {name:'Member'})"), 'Hello, Member');
  assert.equal(f.run("uiText('provider_CANARY_001')"), 'provider_CANARY_001');
  assert.equal(f.run("uiNumber('100000000000000000.01')"), '100000000000000000.01');
  assert.equal(f.run('uiNumber(1234)'), new Intl.NumberFormat('en').format(1234));
  assert.equal(
    f.run("uiDate(0, {timeZone:'UTC',year:'numeric',month:'long',day:'numeric'})"),
    new Intl.DateTimeFormat('en', {timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric'}).format(0),
  );
});

test('the sign-in and MFA screens submit the endpoints and original field values', async () => {
  const f = fixture();
  const nodes = new Map(),
    bindings = new Map(),
    calls = [];
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {innerHTML: '', textContent: '', addEventListener() {}, focus() {}});
    return nodes.get(selector);
  };
  Object.assign(f.context, {
    URLSearchParams,
    location: {pathname: '/login', search: '', hash: ''},
    history: {replaceState() {}},
    FormData: class {
      constructor(form) {
        return new Map(Object.entries(form.values));
      }
    },
    renderAccountPage: async () => {},
    renderAuthPage: async () => {},
    formField() {},
    socialButtons() {},
    authOptions: null,
    authErrors: {},
    verificationLink: null,
    session: {authenticated: false},
    platforms: [],
    content: node('#content'),
    $: node,
    esc: value =>
      String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;'),
    glyph: () => '',
    brandLink: () => '<a>AMCP</a>',
    afterSignIn() {},
    authBind: (selector, handler) => bindings.set(selector, handler),
    api: async (url, args) => {
      if (args) calls.push({url, method: args.method, body: JSON.parse(args.body)});
      if (url === '/api/account/options') return {providers: [], emailEnabled: true, signupEnabled: true};
      if (url === '/api/account/login') return {mfaRequired: true, ticket: 'original-MFA-ticket'};
      if (url === '/api/platforms') return {platforms: []};
      return {};
    },
  });
  // account-security.js registers its part of /account with the route registry's extension points (WEB-07).
  f.run(readFileSync('web/routes.js', 'utf8'));
  f.run(readFileSync('web/account-security.js', 'utf8'));
  await f.context.renderAuthPage();
  assert.match(node('#content').innerHTML, /name="email"/);
  assert.match(node('#content').innerHTML, /name="password"/);
  await bindings.get('#member-form')({
    values: {email: 'native+001@example.test', password: 'Synthetic private phrase 123'},
  });
  assert.match(node('#content').innerHTML, /name="code"/);
  await bindings.get('#mfa-login')({values: {code: '001234'}});
  assert.deepEqual(calls, [
    {
      url: '/api/account/login',
      method: 'POST',
      body: {email: 'native+001@example.test', password: 'Synthetic private phrase 123'},
    },
    {url: '/api/account/mfa/login', method: 'POST', body: {ticket: 'original-MFA-ticket', code: '001234'}},
  ]);
});

test('Home preserves and escapes campaign names and IDs', () => {
  const f = fixture();
  f.run(readFileSync('web/routes.js', 'utf8'));
  Object.assign(f.context, {
    session: {name: 'Home'},
    esc: value =>
      String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;'),
    header: (title, description, action) => `<h1>${title}</h1><p>${description}</p>${action}`,
    glyph: () => '',
    date: () => '',
    badge: value => value,
  });
  f.run(readFileSync('web/work-center.js', 'utf8'));
  f.context.data = {
    campaigns: [
      {id: 'native/001', name: 'Home', state: 'draft', updated_at: 1},
      {id: 'native/002', name: '<img onerror=bad>', state: 'draft', updated_at: 2},
    ],
    writes_paused: null,
  };
  const html = f.run('workHome(data,[{}])');
  assert.match(html, /<h1>Home<\/h1>/);
  // The plan's name is the person's own text: isolated and literal (WEB-05, design review 2026-10).
  assert.match(html, /<strong dir="auto" data-native>Home<\/strong>/);
  assert.match(html, /campaigns\?id=native%2F001/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});
