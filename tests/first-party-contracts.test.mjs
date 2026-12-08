import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {withoutParkedProviders} from './helpers/parked-providers.mjs';
import {Ajv} from 'ajv';
import {Client} from '@modelcontextprotocol/client';
import {InMemoryTransport} from '@modelcontextprotocol/client';
import {Store} from '../dist/src/store.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {createMcpServer} from '../dist/server/mcp.js';
import {
  authoredArguments,
  authoredContractActions,
  firstPartyContract,
  firstPartyContractTools,
  toolActions,
} from '../dist/src/first-party-contracts.js';
import {outcomeSchema, outcomeStates} from '../dist/src/workflow-outcomes.js';
import {repositoryFixtures} from '../tools/first-party-fixtures.mjs';

/**
 * MCP-07: every action of AMCP's own tools has a typed contract row, served by help; an argument of another action is
 * reported (and, under the enforce flag, refused) instead of accepted silently; and every AMCP tool publishes the
 * meta.workflow outcome schema, which a real MCP SDK client validates, including amcp_write's states.
 */
const registry = new Registry(),
  writes = {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  gateway = 'meta_native_action',
  action = 'meta_ad_account_id_create';
const actor = {tenantId: 'first-party-contracts', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'};
/** A synthetic Meta account whose rename can succeed, fail, or be lost in transport after it was sent. */
function fixture({mode = '', flags = {}, allowWrites = true} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64')),
    calls = [];
  store.putConnection(
    owner,
    {
      id: 'm',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_management'],
    },
    {accessToken: 'synthetic'},
  );
  const account = {name: 'Brand'};
  const transport = new NativeTransport(
    async (url, init) => {
      const u = new URL(String(url)),
        method = init.method;
      calls.push({path: u.pathname, method});
      if (method === 'GET' && u.pathname === '/v26.0/act_123') return Response.json({id: 'act_123', ...account});
      if (method === 'POST' && u.pathname === '/v26.0/act_123') {
        if (mode === 'lost') throw new TypeError('fetch failed');
        // The provider answered and reported that the change did not apply.
        if (mode === 'error') return Response.json({success: false});
        Object.assign(account, Object.fromEntries(new URLSearchParams(String(init.body ?? ''))));
        return Response.json({success: true});
      }
      throw new Error('Unexpected ' + method + ' ' + u.pathname);
    },
    async () => {},
    30000,
    8 * 1024 * 1024,
    100,
  );
  const service = new MirrorService(
    registry,
    store,
    transport,
    {mode: 'strict', flags},
    allowWrites ? writes : undefined,
  );
  const call = (tool, args) => service.call(tool, args, actor);
  const prepare = () =>
    call('amcp_write', {
      action: 'prepare',
      gateway,
      arguments: {action, account_id: '123', params: {ad_account_id: 'act_123'}, payload: {name: 'Renamed'}},
    });
  const execute = p => call('amcp_write', {action: 'execute', review_id: p.data.review_id, confirmed: true});
  return {store, service, calls, call, prepare, execute, close: () => store.close()};
}
async function sdkClient(service) {
  const server = createMcpServer(service, actor),
    client = new Client({name: 'first-party-contracts', version: '1'}),
    [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/**
 * What an action's contract may do to the flat schema property its tool lists: narrow minimum, maximum and maxLength,
 * add notes, and add a default. It may not change a listed default, and a default (listed or added) must satisfy both the
 * listed schema and the narrowed one. The default is the part a client reads in tools/list and acts on without calling
 * help, so a contract that disagreed with it would tell the client two things (F-L8-11).
 */
const defaultValidator = new Ajv({strict: false});
function assertNarrowing(label, listedWhole, ownWhole) {
  const {description: _note, ...listed} = listedWhole;
  const {description: _own, ...own} = ownWhole;
  const bounds = new Set(['minimum', 'maximum', 'maxLength', 'default']);
  for (const field of Object.keys(own))
    assert.ok(Object.hasOwn(listed, field) || bounds.has(field), label + ' extra ' + field);
  for (const [field, value] of Object.entries(listed))
    if (!bounds.has(field)) assert.deepEqual(own[field], value, label + ' ' + field);
  for (const field of ['minimum', 'maximum', 'maxLength']) {
    if (listed[field] !== undefined) assert.equal(typeof own[field], 'number', label + ' ' + field);
    if (own[field] !== undefined && listed[field] !== undefined)
      assert.ok(
        field === 'minimum' ? own[field] >= listed[field] : own[field] <= listed[field],
        label + ' narrows ' + field,
      );
  }
  if (listed.default !== undefined && own.default !== undefined)
    assert.deepEqual(own.default, listed.default, label + ' default differs from the listed default');
  if (own.default !== undefined)
    for (const [which, schema] of [
      ['listed', listed],
      ['narrowed', own],
    ]) {
      const {default: _default, ...without} = schema;
      assert.equal(
        defaultValidator.validate(without, own.default),
        true,
        label + ' default ' + JSON.stringify(own.default) + ' is outside the ' + which + ' schema',
      );
    }
}
test('an action contract may add a default and narrow a bound, but not change a listed default or leave its bounds', () => {
  const listed = {type: 'integer', minimum: 1, maximum: 100, default: 5, description: 'listed'};
  assertNarrowing('same', listed, {...listed, maximum: 25, description: 'own'});
  assertNarrowing(
    'added',
    {type: 'integer', minimum: 1, maximum: 100},
    {type: 'integer', minimum: 1, maximum: 100, default: 50},
  );
  assert.throws(() => assertNarrowing('changed', listed, {...listed, default: 6}), /default differs/);
  assert.throws(
    () =>
      assertNarrowing(
        'above the listed maximum',
        {type: 'integer', minimum: 1, maximum: 100},
        {type: 'integer', minimum: 1, maximum: 100, default: 101},
      ),
    /outside the listed schema/,
  );
  assert.throws(
    () =>
      assertNarrowing(
        'above the narrowed maximum',
        {type: 'integer', minimum: 1, maximum: 100},
        {type: 'integer', minimum: 1, maximum: 25, default: 50},
      ),
    /outside the (listed|narrowed) schema/,
  );
  assert.throws(
    () =>
      assertNarrowing(
        'not in the enum',
        {type: 'array', items: {type: 'string', enum: ['active', 'paused']}},
        {type: 'array', items: {type: 'string', enum: ['active', 'paused']}, default: ['archived']},
      ),
    /outside the listed schema/,
  );
});

test('every action of every AMCP tool has a contract row, and every row names arguments of its tool', () => {
  const f = fixture(),
    r = fixture({allowWrites: false});
  try {
    for (const tools of [f.service.firstPartyTools(), r.service.firstPartyTools()])
      for (const tool of tools) {
        assert.ok(firstPartyContractTools.includes(tool.name), tool.name);
        for (const name of toolActions(tool)) {
          const c = firstPartyContract(tool, name);
          assert.ok(c, tool.name + ' ' + name + ' has no contract row');
          assert.ok(c.summary.length > 10 && c.summary.length <= 200, tool.name + ' ' + name);
          assert.equal(c.argumentsSchema.additionalProperties, false);
          assert.ok(['reader', 'operator', 'admin', 'owner'].includes(c.requires_role));
          assert.ok(['none', 'read_only', 'reviewed_write'].includes(c.effects.provider_requests));
          // Action schemas may narrow a flat bound and add defaults/notes, while keeping its type and other fields.
          for (const [key, schema] of Object.entries(c.argumentsSchema.properties))
            if (key !== 'action')
              assertNarrowing(tool.name + ' ' + name + ' ' + key, tool.inputSchema.properties[key], schema);
          for (const next of c.next) assert.ok(firstPartyContractTools.includes(next.tool), JSON.stringify(next));
          new Ajv({strict: false}).compile(c.argumentsSchema);
        }
      }
    // No authored row names an action its tool does not have, nor an argument the full listing lacks.
    for (const tool of f.service.firstPartyTools()) {
      const actions = toolActions(tool);
      for (const name of authoredContractActions(tool.name)) {
        assert.ok(actions.includes(name), tool.name + ' row ' + name + ' names no action');
        for (const key of authoredArguments(tool.name, name))
          assert.ok(Object.hasOwn(tool.inputSchema.properties, key), tool.name + ' ' + name + ' names ' + key);
      }
    }
  } finally {
    f.close();
    r.close();
  }
});

// Deliberately wrong literal calls in tests that assert the refusal; each names the argument it adds.
const negativeFixtures = [
  // response-budget S4-2 (m5-hygiene) sends one stray argument on purpose to size the page with its argument warning.
  {file: 'tests/response-budget.test.mjs', tool: 'amcp_workspace', action: 'capabilities', field: 'topic'},
  // execute takes the frozen review; arguments sent with it are refused.
  {file: 'tests/google-recommendation-dismissal.test.ts', tool: 'amcp_write', action: 'execute', field: 'arguments'},
  // account_ids applies to check and matrix only (CON-05, r25-m11-matrix-lookup); the dashboard call asserts that refusal.
  {file: 'tests/connection-management.test.mjs', tool: 'amcp_workspace', action: 'dashboard', field: 'account_ids'},
  // plan takes no drive_url (r25-media-drive-large); the refusals plan always had are asserted with one beside bad destinations, to show
  // that the destinations are still checked first (tests/media-plan-source.test.ts). Registered in the M3 merge, where this suite first ran
  // with that package's tests.
  {file: 'tests/media-plan-source.test.ts', tool: 'amcp_media', action: 'plan', field: 'drive_url'},
  // This file's own report-only and enforce cases.
  ...[
    ['amcp_workspace', 'contracts', 'live'],
    ['amcp_write', 'inspect', 'review_id'],
    ['amcp_media', 'list', 'asset_id'],
    ['amcp_workspace', 'check', 'max_pages'],
  ].map(([tool, action, field]) => ({file: 'tests/first-party-contracts.test.mjs', tool, action, field})),
];
// The scan reads argument names only (tools/first-party-fixtures.mjs does not evaluate values); values are checked when
// a call runs, by the action itself and by the report-mode ARGUMENT_VALUE_INVALID findings.
test('every literal call of the AMCP tools in the tests, the website and the guides names only arguments of its action contract (names, not values)', () => {
  const f = fixture();
  try {
    const tools = new Map(f.service.firstPartyTools().map(t => [t.name, t])),
      calls = repositoryFixtures(),
      misfits = [];
    assert.ok(calls.length > 1000, 'the fixture scan found ' + calls.length + ' calls');
    for (const c of calls) {
      const tool = tools.get(c.tool),
        actions = toolActions(tool),
        name = actions[0] === null ? null : c.action;
      if (actions[0] !== null && (typeof name !== 'string' || !actions.includes(name))) continue;
      const accepted = Object.keys(firstPartyContract(tool, name).argumentsSchema.properties);
      for (const field of c.keys.filter(k => !accepted.includes(k)))
        if (
          !negativeFixtures.some(n => n.file === c.file && n.tool === c.tool && n.action === name && n.field === field)
        )
          misfits.push(c.tool + ' ' + name + ' ' + field + ' (' + c.file + ':' + c.line + ')');
    }
    assert.deepEqual(misfits, []);
  } finally {
    f.close();
  }
});

test('an argument of another action draws a report-only warning; it was accepted silently before', async () => {
  const f = fixture();
  try {
    const plain = await f.call('amcp_workspace', {action: 'contracts', gateway, limit: 1}),
      extra = await f.call('amcp_workspace', {action: 'contracts', gateway, limit: 1, live: true});
    assert.equal(plain.success, true);
    assert.equal(plain.meta.argument_warnings, undefined);
    assert.equal(extra.success, true, 'report-only: the call still runs');
    assert.deepEqual(extra.data, plain.data);
    assert.equal(extra.meta.argument_warnings.length, 1);
    assert.equal(extra.meta.argument_warnings[0].code, 'ARGUMENT_NOT_USED_BY_ACTION');
    assert.equal(extra.meta.argument_warnings[0].field, 'live');
    assert.deepEqual(extra.meta.argument_warnings[0].help_call, {
      tool: 'amcp_workspace',
      arguments: {action: 'help', topic: 'contracts'},
    });
    // amcp_write and amcp_media are checked the same way.
    const inspect = await f.call('amcp_write', {
      action: 'inspect',
      gateway,
      arguments: {action, account_id: '123', params: {ad_account_id: 'act_123'}, payload: {name: 'x'}},
      review_id: 'not-read-by-inspect',
    });
    assert.equal(inspect.meta.argument_warnings?.[0]?.field, 'review_id');
    const media = await f.call('amcp_media', {action: 'list', asset_id: 'x'});
    assert.equal(media.meta.argument_warnings?.[0]?.field, 'asset_id');
    // A call the action refuses keeps the warning too (regression: only successful calls carried it).
    const refused = await f.call('amcp_workspace', {
      action: 'check',
      connection_id: 'no-such-login',
      account_id: '123',
      max_pages: 2,
    });
    assert.equal(refused.success, false);
    assert.equal(refused.meta.argument_warnings?.[0]?.field, 'max_pages');
    assert.equal(refused.meta.argument_warnings[0].code, 'ARGUMENT_NOT_USED_BY_ACTION');
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});

// r25-fr-meta-reads, D3 (friction report 2026-11-26): `evidence` was an argument of inspect and prepare only, so execute drew
// ARGUMENT_NOT_USED_BY_ACTION ("a later release refuses it") and status refused it. Every action of a review lists it.
test('evidence is an argument of every amcp_write action that works on a review, and sending it draws no warning and no refusal', async () => {
  for (const enforce of [false, true]) {
    const f = fixture({flags: enforce ? {actionArguments: 'enforce'} : {}});
    try {
      const tool = f.service.firstPartyTools().find(t => t.name === 'amcp_write');
      for (const action of ['inspect', 'prepare', 'execute', 'status', 'reconcile'])
        assert.ok(
          Object.hasOwn(firstPartyContract(tool, action).argumentsSchema.properties, 'evidence'),
          action + ' lists evidence',
        );
      for (const action of ['execute', 'status', 'reconcile']) {
        const out = await f.call('amcp_write', {
          action,
          review_id: 'missing',
          evidence: 'ref',
          ...(action === 'execute' ? {confirmed: true} : {}),
        });
        assertRefused(out, 'NOT_FOUND');
        assert.equal(out.meta.argument_warnings, undefined, action + ' warns of evidence');
      }
      // The form is still checked, and an argument that belongs to no review action is still found out.
      for (const action of ['execute', 'status', 'reconcile'])
        assertRefused(
          await f.call('amcp_write', {action, review_id: 'missing', evidence: 'nonsense'}),
          'INVALID_ARGUMENT',
        );
      assert.equal(f.calls.length, 0);
    } finally {
      f.close();
    }
  }
});

test('under MIRROR_FLAGS actionArguments:"enforce" the argument is refused with INVALID_ARGUMENT naming it, before the action runs', async () => {
  const f = fixture({flags: {actionArguments: 'enforce'}});
  try {
    const refused = await f.call('amcp_workspace', {
      action: 'check',
      connection_id: 'm',
      account_id: '123',
      live: true,
      max_pages: 2,
    });
    assert.equal(refused.success, false);
    assert.equal(refused.error.code, 'INVALID_ARGUMENT');
    assert.equal(refused.error.details.field, 'max_pages');
    assert.equal(refused.error.details.action, 'check');
    assert.ok(refused.error.details.accepted.includes('live'));
    assert.match(refused.error.message, /max_pages is not an argument of amcp_workspace check/);
    assert.equal(f.calls.length, 0, 'the live read never started');
    // A call within its contract runs as before.
    assert.equal((await f.call('amcp_workspace', {action: 'contracts', gateway, limit: 1})).success, true);
  } finally {
    f.close();
  }
});

test('amcp_tool_help serves the contract of an AMCP action: arguments as JSON Schema, effects, role and next calls', async () => {
  const f = fixture();
  try {
    const help = await f.call('amcp_tool_help', {gateway: 'amcp_workspace', operation: 'program_check'}),
      contract = help.data.contract;
    assert.equal(help.success, true);
    assert.match(help.data.summary, /conditional program/);
    assert.deepEqual(contract.arguments_schema.required, ['action', 'workflow_id', 'connection_id', 'account_id']);
    assert.ok(contract.arguments_schema.properties.requirements);
    assert.ok(contract.arguments_schema.properties.live);
    assert.equal(contract.arguments_schema.additionalProperties, false);
    assert.equal(contract.effects.provider_requests, 'read_only');
    assert.deepEqual(contract.effects.saves, ['conditional_program_observation']);
    assert.equal(contract.effects.advertising_writes, false);
    assert.equal(contract.requires_role, 'reader');
    assert.ok(help.data.arguments.requirements.description, 'the moved argument note rides along');
    const write = await f.call('amcp_tool_help', {gateway: 'amcp_write', operation: 'execute'});
    assert.equal(write.data.contract.effects.advertising_writes, true);
    assert.equal(write.data.contract.requires_role, 'operator');
    assert.match(write.data.arguments.cap_override_confirmed.description, /spending cap/);
    const tool = await f.call('amcp_tool_help', {gateway: 'amcp_campaign'});
    assert.equal(Object.keys(tool.data.action_summaries).length, tool.data.actions.length);
    const previews = await f.call('amcp_tool_help', {gateway: 'amcp_ad_previews'});
    assert.deepEqual(previews.data.contract.arguments_schema.required, ['platform', 'account_id']);
  } finally {
    f.close();
  }
});

test('the outcome schema is published for the AMCP tools and a real SDK client validates their results', async () => {
  const f = fixture();
  const c = await sdkClient(f.service);
  try {
    const {tools} = await c.client.listTools(),
      byName = new Map(tools.map(t => [t.name, t]));
    for (const name of [...firstPartyContractTools.filter(n => n !== 'amcp_ad_previews')])
      assert.deepEqual(byName.get(name).outputSchema.properties.meta.properties.workflow, outcomeSchema, name);
    assert.equal(byName.get('meta_native_action').outputSchema.properties.meta.properties, undefined);
    assert.deepEqual(outcomeSchema.properties.state.enum, [...outcomeStates]);
    // The SDK client validates structuredContent against the listed outputSchema; a mismatch throws.
    const call = async (name, args) => (await c.client.callTool({name, arguments: args})).structuredContent;
    const results = [
      await call('amcp_workspace', {action: 'operations'}),
      await call('amcp_workspace', {action: 'capabilities', limit: 1}),
      await call('amcp_workspace', {action: 'check', connection_id: 'm', account_id: '123'}),
      await call('amcp_campaign', {action: 'list'}),
      await call('amcp_campaign', {action: 'get', id: 'missing'}),
      await call('amcp_reporting', {action: 'capture_presets'}),
      await call('amcp_reporting', {action: 'list'}),
      await call('amcp_reporting_overview', {action: 'list'}),
      await call('amcp_media', {action: 'list'}),
      await call('amcp_ad_previews', {platform: 'criteo', account_id: '123'}),
      await call('amcp_write', {action: 'inspect', gateway, arguments: {action, account_id: '123', payload: {}}}),
    ];
    const prepared = await call('amcp_write', {
      action: 'prepare',
      gateway,
      arguments: {action, account_id: '123', params: {ad_account_id: 'act_123'}, payload: {name: 'Renamed'}},
    });
    results.push(prepared);
    results.push(await call('amcp_write', {action: 'execute', review_id: prepared.data.review_id, confirmed: true}));
    results.push(await call('amcp_write', {action: 'execute', review_id: 'no-such-review', confirmed: true}));
    const validate = new Ajv({strict: false}).compile(outcomeSchema);
    for (const r of results) {
      assert.equal(typeof r.success, 'boolean');
      if (r.meta?.workflow) {
        assert.ok(validate(r.meta.workflow), JSON.stringify(r.meta.workflow));
        assert.equal(r.meta.workflow.automatic_retry_of_mutation, false);
      }
    }
  } finally {
    await c.close();
    f.close();
  }
});

// The one limit on the size of tools/list. Owner, 2026-11-23: "Raise the size limit to 256kb too" (it was 95 KiB, 97,280
// bytes; the owner's decision changes the limit only, the listing is byte-identical).
const toolListLimit = 256 * 1024;
test('tools/list of a writes deployment (strict) stays within 256 KiB with every output schema', async t => {
  // MCP-07 acceptance: the outcome schemas are published without growing the listing past its limit (it was 143,745
  // bytes before MCP-01; MCP-10's AMCP-owned descriptions brought it under the former 95 KiB line). The budget is that
  // of a deployment that sets no AMCP_PROVIDERS, whatever AMCP_PROVIDERS this suite runs with: each parked gateway an
  // operator offers adds its own tool to the listing (ARC-01).
  withoutParkedProviders(t);
  const store = new Store(':memory:');
  const service = new MirrorService(new Registry(), store, undefined, undefined, writes);
  const c = await sdkClient(service);
  try {
    const listed = await c.client.listTools(),
      bytes = Buffer.byteLength(JSON.stringify(listed));
    assert.ok(
      listed.tools.some(t => t.name === 'amcp_write' && t.outputSchema),
      'writes mode lists amcp_write',
    );
    assert.ok(bytes <= toolListLimit, String(bytes));
  } finally {
    await c.close();
    store.close();
  }
});

test('amcp_write outcomes: inspect, review_required, running then complete, attention_required when uncertain, blocked when not sent', async () => {
  const f = fixture();
  try {
    // r25-approval-modes: this test is about the every_change gate; the default is never.
    saveSpendPolicy(f.store, owner, {scope: 'workspace', confirmed: true, policy: {ask_mode: 'every_change'}});
    const inspected = await f.call('amcp_write', {
      action: 'inspect',
      gateway,
      arguments: {action, account_id: '123', params: {ad_account_id: 'act_123'}, payload: {name: 'Renamed'}},
    });
    assert.equal(inspected.meta.workflow.state, 'inspect');
    const prepared = await f.prepare();
    assert.equal(prepared.success, true, JSON.stringify(prepared).slice(0, 400));
    assert.equal(prepared.meta.workflow.state, 'review_required');
    assert.ok(Array.isArray(prepared.meta.workflow.required_acknowledgements));
    // The next call is the review's execute with every acknowledgement left to the user (WRT-08): its arguments carry
    // no confirmation, so following it unchanged is refused below.
    assert.deepEqual(prepared.meta.workflow.next_call.arguments, {
      action: 'execute',
      review_id: prepared.data.review_id,
    });
    assert.equal(prepared.meta.workflow.next_call.add_after_user_approval.confirmed, true);
    assert.equal(prepared.meta.workflow.website_path, '/operations?write_id=' + prepared.data.review_id);
    // Refused before anything was sent: blocked, nothing claimed.
    const unconfirmed = await f.call('amcp_write', {action: 'execute', review_id: prepared.data.review_id});
    assertRefused(unconfirmed, 'CONFIRMATION_REQUIRED');
    assert.equal(unconfirmed.meta.workflow.state, 'blocked');
    assert.equal(unconfirmed.meta.workflow.source_state, 'not_sent');
    const executed = await f.execute(prepared);
    assert.equal(executed.success, true, JSON.stringify(executed).slice(0, 400));
    assert.equal(executed.meta.workflow.state, 'running');
    assert.deepEqual(executed.meta.workflow.next_call, {
      tool: 'amcp_campaign',
      arguments: {action: 'verify', review_id: prepared.data.review_id},
    });
    const verified = await f.call('amcp_campaign', {action: 'verify', review_id: prepared.data.review_id});
    assert.equal(verified.data.status, 'verified');
    assert.equal(verified.meta.workflow.state, 'complete');
  } finally {
    f.close();
  }
  const failed = fixture({mode: 'error'});
  try {
    const out = await failed.execute(await failed.prepare());
    assertRefused(out, 'WRITE_PARTIAL_OR_FAILED');
    assert.equal(out.meta.workflow.state, 'attention_required');
    assert.equal(out.meta.workflow.source_state, 'failed');
    assert.equal(out.meta.workflow.next_call.tool, 'amcp_workspace');
  } finally {
    failed.close();
  }
  const lost = fixture({mode: 'lost'});
  try {
    const prepared = await lost.prepare(),
      out = await lost.execute(prepared);
    assertRefused(out, 'WRITE_OUTCOME_UNCERTAIN');
    assert.equal(out.meta.workflow.state, 'attention_required');
    assert.equal(out.meta.workflow.source_state, 'uncertain');
    assert.equal(out.meta.workflow.automatic_retry_of_mutation, false);
    // Its next call reads the retained review's status: no provider request (WRT-08).
    assert.deepEqual(out.meta.workflow.next_call, {
      tool: 'amcp_write',
      arguments: {action: 'status', review_id: prepared.data.review_id},
    });
    // The same review is never sent again, and its outcome stays uncertain.
    const posts = lost.calls.filter(c => c.method === 'POST').length,
      again = await lost.execute(prepared);
    assert.equal(again.error.code, 'WRITE_OUTCOME_UNCERTAIN');
    assert.equal(again.meta.workflow.state, 'attention_required');
    assert.equal(lost.calls.filter(c => c.method === 'POST').length, posts);
    const status = await lost.call('amcp_write', again.meta.workflow.next_call.arguments);
    assert.equal(status.success, true, JSON.stringify(status).slice(0, 600));
    assert.equal(status.data.state, 'uncertain');
    assert.equal(lost.calls.filter(c => c.method === 'POST').length, posts, 'status sends nothing');
  } finally {
    lost.close();
  }
});
