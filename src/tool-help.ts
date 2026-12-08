import type {Registry} from './catalog.js';
import type {CallOptions, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {violationSet} from './violation-set.js';
import {guardInput, sha256, stable} from './security.js';
import {providerHooks, registeredProviderHooks} from './provider-hooks.js';
import {mediaDiscovery} from './media-routing.js';
import {conditionalProgramDescription} from './conditional-programs.js';
import {contractAnswer, contractOperation, providerContractSummary} from './contract-evidence.js';
import {guidanceDiscovery, guideTopic} from './guidance.js';
import type {ContractProfile} from './contract-profile.js';
import {contractProfileTopic} from './mcp-profile-help.js';
import {firstPartyHelp} from './tool-summaries.js';
import {nameCandidates} from './name-candidates.js';
import {amcpDescribed, amcpExecution} from './execution-status.js';
import {unavailableOperations} from './unavailable-operations.js';
import {contextOperation, contextOperationHelp} from './context-operations.js';
import {firstPartyContract, toolActions} from './first-party-contracts.js';
import {helpCall} from './help-route.js';
import {planExample, planShapeLine, writeShapeLine} from './campaign-step-help.js';
import {capturePresetHelp} from './report-presets.js';
import {previewLinkAccessHelp} from './ad-previews.js';
import {
  CUSTOM_VARIANT_MAX_SIDE,
  MEDIA_BATCH_MAX,
  variantPresetMinimums,
  variantPresetRatios,
  variantPresets,
} from './media-variants.js';

/** The patch of a Meta ad set update, in one line (R2.5 M9, MT12): amcp_write prepare's help says it, as the ad set update's DESCRIBE_ACTION notes do in full. */
const targetingPatchLine =
  'A Meta ad set update takes payload.targeting_patch instead of a whole payload.targeting: {set: {key: value}, unset: [key], add: {key: [values]}, remove: {key: [values]}} on publisher_platforms, the four position lists, device_platforms, geo_locations.countries, age_min, age_max, genders, locales, custom_audiences, excluded_custom_audiences and interests (by ID). prepare merges it onto the targeting it reads, freezes the full merged targeting and shows targeting_diff; execute needs spend_change_confirmed. DESCRIBE_ACTION of the ad set update lists the rules.';

/**
 * What the help of one first-party action adds to its contract, by tool and action (R25 M0, owner 2026-11-15), kept out of
 * tools/list. amcp_reporting capture_preset's worked calls are the platforms' own, a function of the day it is asked. A key
 * of a tool alone is what its root help adds: amcp_ad_previews says which links need a sign-in, which its description,
 * pinned by the tool surface golden, cannot. amcp_campaign create's worked example (T4: the shape of a plan's steps was
 * learned only by failing) is here too, as `worked_example` (one plan; capture_preset's `worked_examples` are several
 * calls), so `amcp_campaign help topic:"create"` and, for a client that does not check tools/list, `amcp_tool_help
 * {gateway: "amcp_campaign", operation: "create"}` answer with the same one (merge task 2, r25-m0-review's S4-6), each a copy no caller can change. `other_tool_shape` (R2.5 field fix,
 * call shape, 2026-11-19) is the one line that amcp_write prepare and amcp_campaign create each say of the other's shape, since the
 * gateway, the connection and the account stand in different places in the two calls.
 */
const helpAdditions: Readonly<Record<string, () => JsonObject>> = {
  // amcp_media plan works on an upload already in AMCP (r25-media-drive-large, item 5, lead 2026-11-19): the help says so, and
  // where a source_id comes from, since a link or a Drive file is not planned and the tool description cannot say it.
  'amcp_media plan': () => ({
    needs:
      'plan needs an upload first: pass the source_id of a file that is already in AMCP. It takes no source_url or drive_url, and it downloads nothing.',
    source_id_from: [
      'The AMCP website: upload the file there, or import it from a public link or a Google Drive link. AMCP keeps it for 30 minutes.',
      'amcp_media list returns the current uploads and imports under sources, each with its source_id (next_call).',
    ],
    without_a_plan:
      'To send one file to one account now, call prepare with source_url or drive_url and that account: prepare downloads the file itself.',
    next_call: {tool: 'amcp_media', arguments: {action: 'list', include_assets: false}},
  }),
  // r25-media-frictions F7c, owner 2026-11-30: the variant help names every preset with its exact size, which only `list` did.
  'amcp_media variant': () => ({
    presets: Object.entries(variantPresets).map(([preset, [width, height]]) => ({
      preset,
      width,
      height,
      ratio: variantPresetRatios[preset] ?? null,
      ...(variantPresetMinimums[preset]
        ? {minimum_source: variantPresetMinimums[preset]![0] + '×' + variantPresetMinimums[preset]![1]}
        : {}),
    })),
    custom_crop:
      'Instead of a preset, pass aspect_ratio ("1.91:1", between 1:5 and 5:1) for the largest crop of that shape at the source resolution, aspect_ratio with width for that shape at an exact width, or width and height (even, 2 to ' +
      CUSTOM_VARIANT_MAX_SIDE +
      ' pixels) for an exact size. fit is crop (center crop) or contain (black padding). A preset and a custom crop are not given together.',
    previews:
      'A preview holds its own small pool (3 per workspace), never an upload review slot. Free one at once with cancel and its variant_id.',
    sources:
      'Google’s landscape marketing image, 1.91:1: 1200×628 recommended, 600×314 minimum (support.google.com/google-ads/answer/17091269).',
  }),
  'amcp_media prepare_batch': () => ({
    batch:
      'files is 1 to ' +
      MEDIA_BATCH_MAX +
      ' items, each {source_id | source_url | drive_url | variant_id, name?}; platform, account_id and the other arguments are shared. Each file is its own review (review_id, receipt, read-back); a file that is refused is reported on its own line. execute_batch takes the review_ids; queue:true queues each one.',
  }),
  'amcp_campaign create': () => ({worked_example: structuredClone(planExample), other_tool_shape: writeShapeLine}),
  // R2.5 M9 (MT12): a Meta ad set update changes parts of the targeting with a patch; the rules are in the ad set update's DESCRIBE_ACTION notes too.
  'amcp_write prepare': () => ({other_tool_shape: planShapeLine, targeting_patch: targetingPatchLine}),
  'amcp_reporting capture_preset': () => capturePresetHelp(),
  amcp_ad_previews: () => previewLinkAccessHelp(),
};
const helpAddition = (tool: string, action: string | undefined): JsonObject =>
  helpAdditions[action === undefined ? tool : tool + ' ' + action]?.() ?? {};

export interface ListedTool {
  name: string;
  description: string;
  inputSchema: JsonObject;
}
/** A first-party tool's own read-only help; the captured help schema remains unchanged (D17-bis). */
export function ownToolHelp(tool: ListedTool, topic?: string, profile?: ContractProfile): JsonObject {
  if (topic !== undefined && (typeof topic !== 'string' || !topic || topic.length > 300))
    throw new MirrorError('INVALID_ARGUMENT', 'Use a name of at most 300 characters.', {field: 'topic'});
  if (tool.name === 'amcp_workspace' && (topic === 'guides' || topic?.startsWith('guides/')))
    return guideTopic(topic, profile);
  // The contract profile of this connection and what the other one changes (V2-MCP-06), announced here, not in tools/list.
  if (tool.name === 'amcp_workspace' && topic === 'mcp_profile') return contractProfileTopic(profile);
  const actions = toolActions(tool);
  if (topic !== undefined && !actions.includes(topic))
    throw new MirrorError('UNKNOWN_OPERATION', 'Unknown action of this AMCP tool.', {
      field: 'topic',
      ...nameCandidates(
        topic,
        actions.filter((a): a is string => a !== null),
      ),
      list_call: {tool: tool.name, arguments: {action: 'help'}},
    });
  const help = firstPartyHelp(tool, '', topic),
    examples = (topic === undefined ? actions : [topic]).map(action => {
      const contract = firstPartyContract(tool, action)!,
        args: JsonObject = action === null ? {} : {action};
      for (const name of contract.argumentsSchema.required)
        if (name !== 'action') args[name] = name === 'confirmed' ? true : '<' + name + '>';
      return {tool: tool.name, arguments: args};
    });
  // The full description and examples already explain every action. Avoid repeating the routing/action summaries
  // on this new endpoint so the workspace help still fits one 40 KB call. Legacy gateway help keeps those fields.
  if (topic === undefined) {
    delete help.summary;
    delete help.action_summaries;
  }
  // The topics of amcp_workspace help that are not actions (guides, and the contract profile of V2-MCP-06).
  return {
    ...help,
    // What the help of this action adds: its worked example or calls, the same through amcp_tool_help below.
    ...helpAddition(tool.name, topic),
    ...(tool.name === 'amcp_workspace' && topic === undefined ? {other_topics: ['guides', 'mcp_profile']} : {}),
    examples,
  };
}
export interface HelpContext {
  registry: Registry;
  options: CallOptions;
  /** What tools/list shows, in this deployment's mode. */
  listed: () => ListedTool[];
  /** The AMCP-authored tools with their full descriptions. */
  firstParty: () => ListedTool[];
  /** This build's identity (dist/release-identity.json), when it can be read. */
  release?: () => JsonObject;
  /** The contract profile of the client asking (V2-MCP-06); legacy when absent. */
  profile?: ContractProfile;
}
/** A short hash of what tools/list shows: it changes when any listed name, description or schema changes (MCP-05). */
export const surfaceRevision = (listed: ListedTool[]) => sha256(stable(listed)).slice(0, 16);
/**
 * The surface this connection lists now (MCP-05), computed from tools/list. The captured discovery block beside it
 * keeps its recorded tool_count and gateways for compatibility (owner decision D17); this block is the live one.
 */
export function surfaceBlock(ctx: HelpContext): JsonObject {
  const listed = ctx.listed(),
    own = new Set(ctx.firstParty().map(t => t.name)),
    tools = listed.map(t => {
      const kind = t.name === 'amcp_tool_help' ? 'help' : own.has(t.name) ? 'amcp_workflow' : 'native_gateway';
      return {
        name: t.name,
        kind,
        selector:
          kind === 'help' ? null : ctx.registry.tools.get(t.name)?.mode === 'delegated' ? 'operation' : 'action',
      };
    });
  return {
    tool_count: tools.length,
    tools,
    surface_revision: surfaceRevision(listed),
    help_call: {tool: 'amcp_tool_help', arguments: {}},
    meaning:
      'The tools this connection lists now. The captured tool_count and gateways above are the compatibility catalog. A different surface_revision means tool definitions changed: list the tools again. Help of one tool: its own {action:"help"} for an amcp_workflow, amcp_tool_help {gateway} for a native_gateway its schema lists, else its own LIST_ACTIONS.',
  };
}
const helpArguments = ['gateway', 'operation', 'topic', 'include_guidance', 'include_contract'];
/**
 * The extension gateways: providers whose tool and catalog are AMCP's own contracts rather than captured ones (their
 * catalog hooks, ARC-01 phase B: Microsoft Advertising), in the provider hooks registry's order.
 */
const extensionGateways: readonly string[] = Object.freeze(
  registeredProviderHooks.filter(hooks => hooks.catalog?.own).map(hooks => hooks.gateway),
);
/** Operation help names an operation of a media gateway that moves a file: the media import route applies to it. */
const mediaOperation = /upload|image|video|media|asset/i;
/**
 * `amcp_tool_help` (MCP-01). Root help carries the discovery-wide keys (guides, extensions, the contracts ledger);
 * gateway help carries that gateway's provider contract and media import route; operation help carries only what
 * concerns the operation and a `see` call for the rest, so the gateway-level text is not repeated on every call.
 * `include_guidance:true` adds the discovery-wide keys anywhere. The captured schema stays byte-identical (owner
 * decision D17): the AMCP tools, `topic` and `include_guidance` are accepted by this special case, as Microsoft is, for
 * a lenient client. AMCP itself hands out only calls the published schemas accept (src/help-route.ts): the tool's own
 * help for an AMCP tool or Microsoft, amcp_tool_help for a gateway the frozen schema lists.
 */
export function toolHelp(ctx: HelpContext, input: JsonObject): JsonObject {
  guardInput(input);
  // r25-violations-waves-3d: every broken rule at once, each naming its field.
  const set = violationSet('INVALID_ARGUMENT', [], true);
  for (const key of Object.keys(input))
    set.rule(key, () => {
      if (!helpArguments.includes(key))
        throw new MirrorError('INVALID_ARGUMENT', 'Unknown amcp_tool_help argument.', {
          field: key,
          allowed: helpArguments,
        });
    });
  for (const key of ['gateway', 'operation', 'topic'])
    set.rule(key, () => {
      if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key] || input[key].length > 300))
        throw new MirrorError('INVALID_ARGUMENT', 'Use a name of at most 300 characters.', {field: key});
    });
  set.rule('include_guidance', () => {
    if (input.include_guidance !== undefined && typeof input.include_guidance !== 'boolean')
      throw new MirrorError('INVALID_ARGUMENT', 'include_guidance is true or false.', {field: 'include_guidance'});
  });
  set.rule('include_contract', () => {
    if (input.include_contract !== undefined && typeof input.include_contract !== 'boolean')
      throw new MirrorError('INVALID_ARGUMENT', 'include_contract is true or false.', {field: 'include_contract'});
    if (
      input.include_contract === true &&
      (input.gateway === undefined || (input.operation !== undefined && input.operation !== contractOperation))
    )
      throw new MirrorError(
        'INVALID_ARGUMENT',
        'include_contract belongs to gateway help: name a gateway, and no operation but "' + contractOperation + '".',
        {field: 'include_contract'},
      );
  });
  set.rule('topic', () => {
    if (input.topic !== undefined && (input.gateway !== undefined || input.operation !== undefined))
      throw new MirrorError('INVALID_ARGUMENT', 'Ask for a topic or a gateway, not both.', {field: 'topic'});
  });
  set.rule('operation', () => {
    if (input.topic === undefined && input.operation !== undefined && input.gateway === undefined)
      throw new MirrorError('INVALID_ARGUMENT', 'Name the gateway whose operation you want described.', {
        field: 'operation',
      });
  });
  set.done();
  if (input.topic !== undefined) return guideTopic(input.topic, ctx.profile);
  const global = {
    amcp_action_contracts: {
      tool: 'amcp_workspace',
      arguments: {action: 'contracts', ...(input.gateway ? {gateway: input.gateway} : {})},
      meaning: 'Action-level route coverage; exact-payload inspect remains mandatory.',
    },
    amcp_guidance: guidanceDiscovery,
    amcp_extensions: {gateways: [...extensionGateways]},
  };
  if (input.gateway === undefined)
    return {
      ...structuredClone(ctx.registry.data.discovery),
      amcp_surface: surfaceBlock(ctx),
      ...(ctx.release ? {amcp_release: ctx.release()} : {}),
      ...global,
    };
  const extras =
    input.include_guidance === true
      ? {amcp_guidance: global.amcp_guidance, amcp_extensions: global.amcp_extensions}
      : {};
  // The whole provider contract: operation "amcp_contract" (a listed argument, so a client that checks tools/list accepts it) or its alias include_contract.
  const wantsContract = input.include_contract === true || input.operation === contractOperation;
  const noContract = (field: string) =>
    new MirrorError('INVALID_ARGUMENT', 'This gateway has no provider contract.', {field});
  const listed = ctx.listed(),
    own = ctx.firstParty().find(t => t.name === input.gateway);
  if (own) {
    if (wantsContract) throw noContract(input.operation === undefined ? 'include_contract' : 'operation');
    const actions: string[] = own.inputSchema.properties?.action?.enum ?? [];
    if (input.operation !== undefined && !actions.includes(input.operation))
      throw new MirrorError('UNKNOWN_OPERATION', 'Unknown action of this AMCP tool.', {
        field: 'operation',
        gateway: own.name,
        ...nameCandidates(input.operation, actions),
        list_call: {tool: own.name, arguments: {action: 'help'}},
      });
    return {
      ...firstPartyHelp(own, listed.find(t => t.name === own.name)!.description, input.operation),
      ...helpAddition(own.name, input.operation),
      ...extras,
    };
  }
  if (input.gateway === 'amcp_tool_help') {
    if (wantsContract) throw noContract(input.operation === undefined ? 'include_contract' : 'operation');
    if (input.operation !== undefined)
      throw new MirrorError('UNKNOWN_OPERATION', 'amcp_tool_help has no operations.', {field: 'operation'});
    const self = listed.find(t => t.name === 'amcp_tool_help')!;
    return {
      gateway: 'amcp_tool_help',
      mode: 'help',
      description: self.description,
      inputSchema: self.inputSchema,
      amcp_arguments: {
        gateway:
          'A gateway of this tool’s schema. Accepted beyond it, for a client that does not check tools/list: the AMCP tools and ' +
          extensionGateways.join(', ') +
          '; a client that checks asks an AMCP tool for {action:"help"} and an extension gateway for LIST_ACTIONS.',
        operation: 'An action or operation of that gateway.',
        topic: '"guides", "guides/<name>" (a section index) or "guides/<name>/<section id>" (one section).',
        include_guidance: 'true adds the guide list and extension gateways to gateway or operation help.',
        'operation "amcp_contract"':
          'With a gateway that has a provider contract, returns only that contract (amcp_contract), every write-scope clause in full. include_contract: true is an alias. Default gateway help names the write-scope families by neutral labels only.',
        meaning:
          'The captured input schema is kept unchanged for compatibility; these arguments are accepted beyond it.',
      },
      ...extras,
    };
  }
  if (!ctx.registry.tools.has(input.gateway) || !listed.some(t => t.name === input.gateway))
    throw new MirrorError('UNKNOWN_GATEWAY', 'Unknown gateway.', {
      field: 'gateway',
      ...nameCandidates(
        input.gateway,
        listed.map(t => t.name),
      ),
      list_call: {tool: 'amcp_tool_help', arguments: {}},
      surface_revision: surfaceRevision(listed),
    });
  if (wantsContract) {
    const answer = contractAnswer(input.gateway);
    if (!answer) throw noContract(input.operation === undefined ? 'include_contract' : 'operation');
    return {...answer, ...extras};
  }
  const help = ctx.registry.help({gateway: input.gateway, operation: input.operation}, ctx.options),
    media = mediaDiscovery(input.gateway, ctx.profile),
    program = conditionalProgramDescription(ctx.registry, input.gateway, input.operation);
  const contract = providerContractSummary(input.gateway);
  if (input.operation !== undefined) {
    const operationNotes = providerHooks(input.gateway)?.listing?.operationNotes?.(input.operation);
    // Whether AMCP runs it, from the contracts ledger; a direct gateway's action reads as DESCRIBE_ACTION answers it,
    // and the two context operations AMCP implements itself are described as implemented (MCP-10).
    const delegated = ctx.registry.tools.get(input.gateway)?.mode === 'delegated',
      execution = delegated ? amcpExecution(ctx.registry, input.gateway, input.operation) : undefined,
      described = delegated
        ? {
            ...(contextOperation(input.gateway, input.operation) ? contextOperationHelp(ctx.registry, help) : help),
            ...(execution ? {amcp_execution: execution} : {}),
          }
        : amcpDescribed(ctx.registry, input.gateway, input.operation, help);
    return {
      ...described,
      ...(program ? {amcp_conditional_program: program} : {}),
      ...(operationNotes?.length ? {amcp_notes: [...operationNotes]} : {}),
      ...(media && mediaOperation.test(input.operation) ? {amcp_media_import: media} : {}),
      ...extras,
      see: {
        // A gateway the frozen schema does not list (Microsoft) is seen through its own discovery (D17).
        ...(helpCall(input.gateway) ?? {tool: 'amcp_tool_help', arguments: {}}),
        meaning: 'The gateway’s schema, provider contract and media import route.',
      },
    };
  }
  const unavailable = Object.entries(unavailableOperations[input.gateway] ?? {});
  return {
    ...help,
    // The operations listed for catalog compatibility that AMCP cannot run, and why (MCP-10).
    ...(unavailable.length
      ? {
          amcp_unavailable_operations: unavailable.map(([operation, entry]) => ({
            operation,
            ...(entry.actions ? {actions: entry.actions} : {}),
            reason: entry.reason,
          })),
        }
      : {}),
    ...(contract ? {amcp_contract: contract} : {}),
    amcp_action_contracts: global.amcp_action_contracts,
    ...(media ? {amcp_media_import: media} : {}),
    ...extras,
  };
}
