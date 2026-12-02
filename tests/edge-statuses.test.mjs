// r25-bind-live-fixes (owner 2026-12-02): Cloudflare replaces the body of every 502 and 504, so a refusal that left AMCP with one lost its code,
// its message and its next step (a live "Show my Pages" answered a Cloudflare page, not AMCP's refusal). An upstream or provider failure leaves
// AMCP as 424 with the same code and message, and the original status in details.upstream_status. /healthz and /readyz keep their 503, which
// monitors need. This test fails when any API error can leave AMCP as 502 or 504.
// always-run: reads every server/ source for a response written with a 502 or 504, and for a status that bypasses the shared error handler
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {edgeSafeStatus, createHttpApp} from '../dist/server/http-app.js';
import {MirrorError} from '../dist/src/errors.js';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {readOnlyPolicy} from '../dist/src/preflight.js';
import {listenForFetch} from '../dist/tests/http-listener.js';

const root = fileURLToPath(new URL('..', import.meta.url)),
  directory = path.join(root, 'server'),
  files = fs.readdirSync(directory).filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')),
  code = file =>
    fs
      .readFileSync(path.join(directory, file), 'utf8')
      .split('\n')
      .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');

test('the edge-safe status maps exactly 502 and 504 to 424, and leaves every other status alone', () => {
  assert.equal(edgeSafeStatus(502), 424);
  assert.equal(edgeSafeStatus(504), 424);
  // The health probes and AMCP's own setup states keep 503; other 5xx and every 4xx are unchanged.
  for (const status of [200, 400, 401, 403, 404, 409, 413, 424, 429, 500, 501, 503])
    assert.equal(edgeSafeStatus(status), status);
});

test('no server source writes a 502 or a 504 response itself, and no error response takes its status from the error unmapped', () => {
  for (const file of files) {
    const source = code(file);
    assert.doesNotMatch(
      source,
      /\.status\(\s*50[24]\s*\)|statusCode\s*=\s*50[24]\b|writeHead\(\s*50[24]\b|sendStatus\(\s*50[24]\s*\)/,
      file,
    );
    // A response status taken from an error object skips the shared mapping.
    assert.doesNotMatch(
      source,
      /\.status\(\s*(?:e|err|error)\.status\s*\)/,
      file + ' answers with an error’s own status',
    );
  }
  // The shared error handler maps through edgeSafeStatus in both of its answers (the website's JSON and the MCP endpoint's JSON-RPC).
  const app = code('http-app.ts');
  assert.equal([...app.matchAll(/res\.status\(status\)\.json\(/g)].length, 2);
  assert.match(app, /const status = edgeSafeStatus\(error\.status\)/);
  // The probes keep 503.
  assert.match(app, /status: failed \? 503 : 200/);
  assert.match(app, /result\.status === 'matches_build' \? 200 : 503/);
});

/** Runs the app's shared error handler (its last layer) on one error, and returns what it sent. */
function answer(error, path) {
  const store = new Store(':memory:', Buffer.alloc(32, 43).toString('base64')),
    app = createHttpApp(new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy), store),
    layers = app.router.stack,
    sent = {};
  const res = {
    headersSent: false,
    locals: {requestId: 'req-1'},
    setHeader() {},
    status(code) {
      sent.status = code;
      return this;
    },
    json(body) {
      sent.body = body;
      return this;
    },
  };
  layers.at(-1).handleError(error, {baseUrl: '', path, headers: {}, body: {id: 1}}, res, () => {});
  store.close();
  return sent;
}

test('the MCP answer of a limit or modern refusal that is also a 502 keeps its own details and adds upstream_status', () => {
  const limit = answer(new MirrorError('RATE_LIMITED', 'slow down', {retry_after_seconds: 3}, 502), '/mcp'),
    modern = answer(new MirrorError('MCP_PROTOCOL_UNSUPPORTED', 'no', {supported: ['a'], requested: 'b'}, 504), '/mcp');
  assert.equal(limit.status, 424);
  assert.deepEqual(limit.body.error.data.details, {retry_after_seconds: 3, upstream_status: 502});
  assert.equal(modern.status, 424);
  assert.deepEqual(modern.body.error.data.supported, ['a']);
  assert.equal(modern.body.error.data.details.upstream_status, 504);
  // A refusal that was never 502 or 504 is unchanged: no upstream_status.
  const plain = answer(new MirrorError('RATE_LIMITED', 'slow down', {retry_after_seconds: 3}, 429), '/mcp');
  assert.equal(plain.status, 429);
  assert.deepEqual(plain.body.error.data.details, {retry_after_seconds: 3});
});

test('the website answer of a 502 carries only the allow-listed provider facts and upstream_status, never other details', () => {
  const sent = answer(
    new MirrorError(
      'UPSTREAM_ERROR',
      'The provider failed.',
      {
        http_status: 500,
        request_id: 'abc-123',
        access_token: 'planted-secret-token',
        client_secret: 'planted-secret',
        upstream: {error: 'planted body'},
      },
      502,
    ),
    '/api/connections/x',
  );
  assert.equal(sent.status, 424);
  assert.deepEqual(sent.body.error.details, {http_status: 500, request_id: 'abc-123', upstream_status: 502});
  assert.doesNotMatch(JSON.stringify(sent.body), /planted/);
  // An ordinary refusal still carries no details at all.
  assert.equal(
    answer(new MirrorError('NOPE', 'no', {access_token: 'planted'}, 409), '/api/x').body.error.details,
    undefined,
  );
});

test('a 502 or 504 error of any route, website or MCP, answers 424 with its code, its message and its original status', async () => {
  const key = Buffer.alloc(32, 41).toString('base64'),
    origin = 'https://amcp.shop',
    password = 'synthetic-edge-statuses-owner',
    admin = {tenantId: 'local', userId: 'workspace-admin', role: 'admin'},
    store = new Store(':memory:', key);
  store.putConnection(
    admin,
    {
      id: 'login-1',
      tenantId: 'local',
      gateway: 'tiktok_native_action',
      accounts: ['123'],
      enabled: true,
      label: 'S',
      scopes: [],
    },
    {accessToken: 'synthetic-edge-token'},
  );
  // TikTok answers 200 with a refusal in its body: the route throws its own 502, which must leave as 424.
  const options = {
      origin,
      masterKey: key,
      adminPassword: password,
      fetcher: async () =>
        new Response(JSON.stringify({code: 40001, message: 'synthetic refusal'}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        }),
    },
    service = new MirrorService(new Registry(), store, undefined, undefined, readOnlyPolicy),
    listener = await listenForFetch(createHttpApp(service, store, {website: options})),
    base = 'http://127.0.0.1:' + listener.address().port;
  try {
    const signed = await fetch(base + '/api/session', {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json'},
      body: JSON.stringify({password}),
    });
    const cookie = signed.headers.get('set-cookie').split(';')[0];
    await signed.json();
    const r = await fetch(base + '/api/connections/login-1/resource-bindings/centers', {
      headers: {Origin: origin, Cookie: cookie},
    });
    assert.equal(r.status, 424, 'a provider refusal leaves AMCP as 424, never 502');
    const body = await r.json();
    assert.ok(body.error.code && body.error.message, 'the code and the message arrive');
    assert.equal(body.error.details.upstream_status, 502);
    // The MCP endpoint answers its JSON-RPC refusal the same way: a thrown 504 is not reachable from outside, so the unit above and the
    // static check hold it; here only that the endpoint still refuses a bad request with its own 4xx.
    const mcp = await fetch(base + '/mcp', {method: 'GET', headers: {Origin: origin}});
    assert.ok(mcp.status < 500 || mcp.status === 503, 'MCP answers: ' + mcp.status);
    assert.ok(![502, 504].includes(mcp.status));
  } finally {
    const end = new Promise(r => listener.close(() => r()));
    listener.closeAllConnections();
    await end;
    store.close();
  }
});
