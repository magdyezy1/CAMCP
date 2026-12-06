// r25-toolhelp-enum (owner decision D17: amcp_tool_help's captured schema stays byte-identical): AMCP never hands out a
// call that a client checking tools/list would refuse. Every {tool, arguments} object in the help and refusal outputs
// below is validated against that tool's published input schema, on the same surface.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Ajv} from 'ajv';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {offerParkedProviders} from './helpers/parked-providers.mjs';

offerParkedProviders('criteo', 'woocommerce', 'amazon');
const actor = {tenantId: 'tool-help-calls', userId: 'owner', role: 'admin'};
const microsoft = 'microsoft_ads_native_action';

function surface(t, allowWrites) {
  const store = new Store(':memory:', Buffer.alloc(32, 72).toString('base64'));
  t.after(() => store.close());
  store.ensureTenant(actor.tenantId);
  const service = new MirrorService(
      new Registry(),
      store,
      new NativeTransport(async () => {
        throw Error('No provider request is expected');
      }),
      undefined,
      {allowWrites, requireBeforeState: true, maxBudgetChange: 0},
    ),
    listed = new Map(service.listTools().map(tool => [tool.name, tool])),
    ajv = new Ajv({strict: false}),
    validators = new Map();
  /** Every {tool, arguments} object of a result, with the path it was found at. */
  const calls = (value, path = '$', out = []) => {
    if (Array.isArray(value)) value.forEach((v, i) => calls(v, path + '[' + i + ']', out));
    else if (value && typeof value === 'object') {
      if (typeof value.tool === 'string' && value.arguments && typeof value.arguments === 'object')
        out.push({path, call: value});
      for (const [k, v] of Object.entries(value)) calls(v, path + '.' + k, out);
    }
    return out;
  };
  /** The calls of a result that the published schema of the tool they name refuses. */
  const refused = (label, result) =>
    calls(result).flatMap(({path, call}) => {
      // A template ("<gateway>") is a shape to fill in, not a call.
      if (/"<[^"]*>"/.test(JSON.stringify(call.arguments))) return [];
      const tool = listed.get(call.tool);
      if (!tool) return [label + ' ' + path + ': ' + call.tool + ' is not listed'];
      if (!validators.has(call.tool)) validators.set(call.tool, ajv.compile(tool.inputSchema));
      const validate = validators.get(call.tool);
      return validate(call.arguments)
        ? []
        : [label + ' ' + path + ': ' + JSON.stringify(call) + ' ' + JSON.stringify(validate.errors?.[0])];
    });
  return {service, listed, refused, ask: (tool, args) => service.call(tool, args, actor)};
}

for (const [name, allowWrites] of [
  ['writes', true],
  ['read-only', false],
])
  test('every call AMCP hands out in help and refusals is one the published schemas accept: ' + name, async t => {
    const f = surface(t, allowWrites),
      frozen = f.listed.get('amcp_tool_help').inputSchema.properties.gateway.enum,
      problems = [];
    // D17: the frozen schema is untouched.
    assert.equal(frozen.includes(microsoft), false);
    assert.equal(frozen.includes('amcp_campaign'), false);
    const asks = [['amcp_tool_help', {}]];
    // Every listed tool: its gateway help, one real operation's help and a name it does not have (the lenient help
    // answers all of them; the calls in its answers are what a strict client must be able to send).
    for (const [gateway, tool] of f.listed) {
      if (gateway === 'amcp_tool_help') continue;
      const operation =
        f.service.registry.catalogs.get(gateway)?.actions[0]?.name ??
        tool.operations?.[0]?.operation ??
        tool.inputSchema.properties?.action?.enum?.find(a => a !== 'help');
      asks.push(['amcp_tool_help', {gateway}], ['amcp_tool_help', {gateway, operation: 'no_such_operation'}]);
      if (operation) asks.push(['amcp_tool_help', {gateway, operation}]);
    }
    asks.push(
      [microsoft, {action: 'LIST_ACTIONS'}],
      [microsoft, {action: 'DESCRIBE_ACTION', target_action: 'no_such_action'}],
      [microsoft, {action: 'no_such_action'}],
      ['amcp_campaign', {action: 'help'}],
      ['amcp_campaign', {action: 'help', topic: 'create'}],
      ['amcp_workspace', {action: 'help'}],
      ['amcp_write', {action: 'help'}],
    );
    for (const [tool, args] of asks) {
      const answer = await f.ask(tool, args);
      problems.push(...f.refused(tool + ' ' + JSON.stringify(args), answer));
    }
    assert.deepEqual(problems, []);
  });

test('Microsoft’s own DESCRIBE_ACTION returns the same provider contract as the lenient amcp_tool_help', async t => {
  const f = surface(t, true),
    own = await f.ask(microsoft, {action: 'DESCRIBE_ACTION', target_action: 'amcp_contract'}),
    lenient = await f.ask('amcp_tool_help', {gateway: microsoft, operation: 'amcp_contract'});
  assert.equal(own.success, true, JSON.stringify(own.error));
  assert.equal(lenient.success, true, JSON.stringify(lenient.error));
  assert.ok(own.data.amcp_contract.contract_digest, 'the provider contract carries its digest');
  assert.deepEqual(own.data.amcp_contract, lenient.data.amcp_contract);
  // The call the review hands out is that DESCRIBE_ACTION.
  const review = (await f.ask('amcp_tool_help', {gateway: microsoft})).data.amcp_contract.full_contract;
  assert.deepEqual(review, {tool: microsoft, arguments: {action: 'DESCRIBE_ACTION', target_action: 'amcp_contract'}});
});

test('the meta-test finds a forbidden call: amcp_tool_help for Microsoft is refused by the frozen schema', t => {
  const f = surface(t, true);
  const bad = {see: {tool: 'amcp_tool_help', arguments: {gateway: microsoft}}};
  assert.equal(f.refused('probe', bad).length, 1);
  const good = {see: {tool: microsoft, arguments: {action: 'LIST_ACTIONS'}}};
  assert.deepEqual(f.refused('probe', good), []);
});
