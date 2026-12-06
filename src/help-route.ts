import type {JsonObject} from './types.js';
import {pinnedJson} from './pinned-json.js';
import {providerHooks} from './provider-hooks.js';

/**
 * r25-toolhelp-enum (owner decision D17: amcp_tool_help's captured schema stays byte-identical). The gateway enum of that
 * schema lists the captured gateways only, and a client that checks calls against tools/list refuses any other. So a call
 * AMCP hands out (list_call, see, next_call, full_contract) names amcp_tool_help only for a gateway the frozen enum
 * lists, and otherwise the help route the gateway's own published schema accepts.
 */
const frozenGateways = new Set<string>(
  (pinnedJson<{tools: {name: string; inputSchema: JsonObject}[]}>('generated/registry.json').tools.find(
    t => t.name === 'amcp_tool_help',
  )?.inputSchema.properties?.gateway?.enum as string[] | undefined) ?? [],
);

/**
 * The call that returns a gateway's help (its operation's, with `operation`), as that surface's published schemas accept
 * it: amcp_tool_help for a captured gateway, the provider's own call where its catalog hooks name one (Microsoft's
 * LIST_ACTIONS and DESCRIBE_ACTION), an AMCP tool's own {action:"help", topic}. Undefined where no such route exists.
 */
export function helpCall(gateway: string, operation?: string): JsonObject | undefined {
  if (frozenGateways.has(gateway))
    return {tool: 'amcp_tool_help', arguments: {gateway, ...(operation === undefined ? {} : {operation})}};
  const own = providerHooks(gateway)?.catalog?.helpCall;
  if (own) return own(operation);
  if (gateway.startsWith('amcp_') && gateway !== 'amcp_tool_help')
    return {tool: gateway, arguments: {action: 'help', ...(operation === undefined ? {} : {topic: operation})}};
  return undefined;
}
/** `{list_call}` for a refusal's details, empty where the gateway has no help route. */
export const listCall = (gateway: string, operation?: string): JsonObject => {
  const call = helpCall(gateway, operation);
  return call ? {list_call: call} : {};
};
