import {accountReadKey, sharedAccountRead} from './account-read-memo.js';
import {prepareRequest, withPrepareReadMemo} from './prepare-read-memo.js';
import {readRole} from './review-state-core.js';
import {allowlistMeaning} from './allowlist-notes.js';
import {unsupportedProviderAlias} from './retired-provider-actions.js';
import {checkSpendPolicy, describeExceeded, exceededCaps, workspaceOwner} from './spend-policy.js';
import {randomUUID} from 'node:crypto';
import {
  MirrorError,
  connectorReadOnly,
  errorRemedy,
  preciseMessage,
  readOnlyDeployment,
  refusedBeforeSending,
} from './errors.js';
import {writeImpact} from './write-impact.js';
import {compactState, compactStateMeaning, shortImpact} from './compact-state.js';
import {evidenceForm, executionEvidence, type EvidenceForm} from './contract-evidence.js';
import {Registry} from './catalog.js';
import {Compiler} from './compiler.js';
import {Store} from './store.js';
import {CredentialProvider} from './auth.js';
import {NativeTransport, type TransportResult} from './transport.js';
import {ScopeGuard, normalizeAccount} from './scope.js';
import {applyExecutionRisk} from './execution-risk.js';
import {authorizeExecution, switchedProviderJob, type ExecutionPolicy} from './preflight.js';
import {effectClass, reviewedProviderJob} from './effect-class.js';
import {admitProviderJob, assertProviderJobAccount, beginProviderJob, settleProviderJob} from './provider-jobs.js';
import {
  approvalNotice,
  askModeFill,
  assertCapOverrideOwner,
  assertExecutionApproval,
  destructiveRequest,
  listedFlagsOnly,
  reviewApprovalPolicy,
  type AskMode,
} from './write-approval.js';
import {guardInput, redactCredentialShapesWithPaths, sha256, stable} from './security.js';
import type {Actor, CallOptions, CompiledRequest, Connection, Credentials, JsonObject} from './types.js';
import {nativeAuthority} from './native-authority.js';
import {DelegatedNativeCompiler} from './delegated-native.js';
import {normalizeSnapshot, reviewStateHash, changedStateFields, reviewVolatile} from './review-state.js';
import {materialFields, surfacedMaterial} from './review-diff.js';
import {recurringStatePaths} from './review-friction.js';
import {accountWriteGranted, assertAccountWrite} from './write-access.js';
import {pausedParentFollowUp, validatePausedParents} from './paused-parents.js';
import {familyOf, readThroughFamilies, reviewedFamilies} from './reviewed-families.js';
import {builtInputs, builtMark} from './built-requests.js';
import {groupRenewer, reviewWindowMs} from './review-window.js';
import {assertWritesNotPaused} from './owner-operations.js';
import {planPolicy} from './campaign-inventory.js';
import {approvalMoney, approvalSummary} from './plan-approval.js';
import {
  object,
  fail,
  notSent,
  optionalMissingState,
  releaseUnsentClaims,
  retiredRefusal,
  serializeTargets,
  targetWaitMs,
  uncertainNext,
} from './write-common.js';
import {
  endedSeal,
  liftSupersede,
  planRefusalCall,
  preparedByPlan,
  retainedReview,
  writeStatus,
  type WriteOrigin,
} from './write-records.js';
import {planStepNaming} from './write-record-repository.js';
import {writeClaimed} from './job-repository.js';
import {optional} from './workspace-core.js';
import {actionHandler, type ActionTable, type ToolContext} from './tool-actions.js';
import {WriteReconciler, findCreated} from './write-reconciliation.js';
import {queueReconcile, unwatchWrite, watchWrite} from './write-reconcile-job.js';
import {
  assertCreateNotRepeated,
  createsObjects,
  earlierCreates,
  identityOf,
  refuseRepeatedCreate,
  repeatedCreateWarning,
  requestIdentity,
} from './write-duplicates.js';
import {principalOf} from './actor-identity.js';
import {setTimeout as pause} from 'node:timers/promises';
import {writeOutcome} from './write-outcome.js';
import {nonAppliedRejection, rejectedError} from './write-rejection.js';
import {validateState} from './write-state.js';
import {assertWriteShape} from './write-shape.js';
import {wireContractCheck} from './wire-contracts.js';
import {snapshotPlans, stateRead} from './write-snapshots.js';
import {checkPrerequisite, prerequisiteUndecidedReason} from './undecided-prerequisite.js';
import {
  confirmations,
  hashPeople,
  scrubError,
  scrubPeople,
  sentIdentifiers,
  type PersonalDataRecord,
} from './personal-data.js';
import {assertPersonalDataAllowed} from './personal-data-access.js';
import {refuseHiddenValueMark, scrubSecretError, scrubSecrets, secretDigest, secretSpellings} from './secret-fields.js';
import {providerRefusal} from './provider-error-taxonomy.js';
import {offlineUploadRehearsal} from './offline-upload-rehearsal.js';
import {loginStamp} from './connection-authority.js';
import {
  checkRefusedForAccess,
  defaultCheckUnavailable,
  providerCheckUnavailable,
  providerRejection,
  providerValidatesByDefault,
  providerValidationRequest,
  providerValidationScope,
  runProviderValidation,
  type ProviderCheck,
} from './provider-validation.js';
import {withholdTriggers} from './provider-error-core.js';
import {effectNames, effectReasons, writeEffects} from './write-effects.js';
import {reviewSummary} from './review-summary.js';
import {storedAccountOf} from './account-metadata.js';
// Each provider's parts of the review (ARC-01 phase B, wave 4c): its adapter's `writes` hooks, asked where the review
// named the provider before; the review imports no provider module.
import {providerHooks} from './provider-hooks.js';
import {providerById} from './provider-adapters.js';
import {
  nameCheckOf,
  nameRefusal,
  nameTakenDetails,
  nameUnknownReason,
  nameWarningReason,
  readNames,
  refusingHolders,
} from './name-uniqueness.js';
import {attachedCandidates, type AttachedFor} from './attached-candidates.js';
import type {WriteReviewHooks} from './provider-adapter.js';

/**
 * The maker-checker of a direct execute (CMP-05): while the owner requires a distinct approver, a review that a plan's step holds, a write group that
 * a plan's step holds and a part of that group execute only through their plan (execute_next or run), which checks another person's current approval
 * of the exact plan. A direct execute of such a review is refused before anything is claimed or sent, and the review stays valid. The policy governs a
 * plan that activates a launch or sets a money field (`approvalMoney`), never by the spend effects its approval names (`approvalSpends`:
 * r25-field-plan, S4-1). A plan's write group is the step's review and its parts are reviews of their own that no step names, so the step is also
 * found through the part's group (r25-field3-errors, the lead's item 8): a direct execute of the group, or of one part of it, no longer goes past
 * the check `execute_next` applies. Whatever the policy, a review a plan prepared that no step holds any longer (the step went on from it, or no plan
 * names it) is refused as a retired one (the fourth check F1): nothing may send it outside the plan, and the plan will not.
 */
export function assertExecutesThroughItsPlan(store: Store, actor: Actor, reviewId: string): void {
  const named = planStepNaming(store, actor.tenantId, reviewId);
  if (!named?.held) refuseWhenLeftByItsPlan(store, actor, reviewId, named);
  if (planPolicy(store, actor.tenantId).require_distinct_approver !== true) return;
  const held = named?.held ? {plan: named.plan, step: named.step} : undefined,
    run = held ? optional(store, actor.tenantId, 'campaign_run', held.plan) : undefined;
  if (held && run && (run.activation_of || approvalMoney(approvalSummary(run))))
    fail(
      'DISTINCT_APPROVER_REQUIRED',
      'This review is a step of a campaign plan that changes spending or activates a launch, and this workspace requires another person’s approval of such a plan. It is executed through its plan, which checks that approval: read its step in the plan (details.next_call), which names the call that executes it, or says what is left when it can no longer be executed.',
      {
        policy: 'require_distinct_approver',
        plan_id: held.plan,
        step_id: held.step,
        next_call: {tool: 'amcp_campaign', arguments: {action: 'get', id: held.plan, step_id: held.step}},
      },
    );
}
/**
 * The refusal of a review a campaign plan prepared that no step holds (the fourth check F1): the step went on from it (prepare_next replaced it, a plan
 * continued as another), or no plan names it (the plan is gone, or never kept it), and nothing sent it. The plan will not execute it and the status names
 * no execute, so a direct execute would make a change outside the plan: it is refused before anything is claimed, as a retired review is, by whoever asks
 * and with the owner's policy on or off. The refusal names the step when a plan names one. An expired review keeps the expired review's refusal (and its
 * call), which an execute raises next; a review no plan prepared is a standalone one and passes.
 */
function refuseWhenLeftByItsPlan(
  store: Store,
  actor: Actor,
  reviewId: string,
  named: {plan: string; step: string} | undefined,
): void {
  const review =
    optional(store, actor.tenantId, 'write_review', reviewId) ??
    optional(store, actor.tenantId, 'write_review_group', reviewId);
  if (
    !review ||
    !(Number(review.expires_at) > Date.now()) ||
    !(named || preparedByPlan(store, actor.tenantId, reviewId, review))
  )
    return;
  retiredRefusal({reason: 'detached', ...(named ? {plan_id: named.plan, step_id: named.step} : {})}, reviewId);
}
/** The review hooks of a gateway's provider. */
const reviewHooks = (gateway: unknown): WriteReviewHooks | undefined => providerHooks(gateway)?.writes;
/**
 * What an audit row keeps of a plan whose operations the server built (r25-fr-listings): the plan without them, which its mark (their count and
 * their SHA-256) stands for. Three events of one review each carry the plan, and 3,000 operations are a 700 KB row in a hash chain. Any other
 * plan is kept whole, as it was.
 */
const auditedPlan = (plan: CompiledRequest): CompiledRequest => {
  const kept: CompiledRequest = plan.treeBuild
    ? {
        ...plan,
        body: {operations: plan.treeBuild.operations + ' operations, SHA-256 ' + plan.treeBuild.operations_sha256},
      }
    : plan;
  // A provider that shows its request with a value hidden or made safe (a business phone number, a place action link) keeps it so in the audit row too.
  return (reviewHooks(plan.gateway)?.shownRequest?.(kept) ?? kept) as CompiledRequest;
};
/** The state a review read, as its audit row keeps it: whole, but for a built plan's, which a size and a hash stand for. */
const auditedState = (plan: CompiledRequest, state: unknown): unknown => {
  if (!plan.treeBuild) return state;
  const text = stable(state);
  return {state_bytes: text.length, state_sha256: sha256(text)};
};
/** The impact an answer shows: short for a request that touches no creative, unless the caller asked for evidence "full" (r25-compact-prepare). */
const shortenImpact = (
  plan: CompiledRequest,
  impact: JsonObject | undefined,
  creativeGiven: boolean,
  form: EvidenceForm,
) => (form === 'full' ? impact : shortImpact(plan, impact, creativeGiven));
/** The request as a review shows and returns it: its provider's view (place-action links made safe), or itself. */
const shownRequest = (plan: CompiledRequest): unknown => {
  const shown = reviewHooks(plan.gateway)?.shownRequest,
    request = shown ? shown(plan) : plan;
  // The digests of a held secret-like field are the review's: a reader who sees one could test guesses of a short secret offline.
  if (request && typeof request === 'object' && !Array.isArray(request) && 'heldSecrets' in request) {
    const {heldSecrets: _held, ...rest} = request as CompiledRequest;
    void _held;
    return rest;
  }
  return request;
};
/**
 * The arguments of a prepare without the secret-like values a review holds only by their digest (src/secret-fields.ts): every entry
 * that is such a value is left out wherever the caller put it (`payload`, or `params`, which a native action also reads body fields
 * from), at any depth, so that the stored `prepare_input` has none.
 */
export const withoutSecrets = (value: unknown, secrets: ReadonlySet<string>): unknown =>
  Array.isArray(value)
    ? value.filter(v => !(typeof v === 'string' && secrets.has(v))).map(v => withoutSecrets(v, secrets))
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value as JsonObject)
            .filter(([, v]) => !(typeof v === 'string' && secrets.has(v)))
            .map(([k, v]) => [k, withoutSecrets(v, secrets)]),
        )
      : value;
/** The most records the locator checks one by one (R2.5 M3, L5-10): one shape check each. */
const locatorMaxRecords = 100;
/**
 * A refusal's message with the numbers of its paths left out (`operations[11]`, `/operations/11/create`): a record refused alone
 * reads its own place in the one-record list (`operations[0]`) where the whole list read its own, and nothing else differs.
 */
const withoutPlaces = (message: string): string => message.replace(/\[\d+\]|(?<=\/)\d+(?!\d)/g, '[#]');
/**
 * The generic locator (R2.5 M3, L5-10): a refusal of a request that lists several records and names none of them (no
 * `details.operation`) is for one of them, and 19 records cost the agent a guess. When the provider's record list
 * (`writes.batch`: Google Ads' operations, a Snapchat record list) holds 2 to 100 records, the shape check is run on each
 * record alone, in order, and the first that is refused with the same code and the same message (round 2, S4-4: not the code
 * alone, which would blame a record refused for another reason; the message is compared with the numbers of its paths left
 * out, `withoutPlaces`) gives the refusal its `details.operation`. Nothing
 * else of the refusal changes: not its code, its message or its status. Only the list is kept in a record's request, so a
 * refusal of the request itself (a body field, the length of the list) is reproduced by no record and names none, as does a
 * refusal that needs several records at once (a target named twice). A request that temporary names link, and a build, have
 * no record list. Inspect and prepare only: an execute checks the stored request as a whole and never slices it. `check` is the
 * shape check (a parameter so that a test can give a record a refusal of its own).
 */
export function locateRefusedRecord(
  plan: CompiledRequest,
  refusal: unknown,
  check: (plan: CompiledRequest) => void = assertWriteShape,
): void {
  if (!(refusal instanceof MirrorError) || refusal.details.operation !== undefined) return;
  const body =
      plan.body && typeof plan.body === 'object' && !Array.isArray(plan.body) ? (plan.body as JsonObject) : undefined,
    batch = body ? reviewHooks(plan.gateway)?.batch?.(body) : undefined;
  if (!batch || batch.items.length < 2 || batch.items.length > locatorMaxRecords) return;
  for (const [index, record] of batch.items.entries()) {
    try {
      check({...plan, body: {[batch.key]: [record]}});
    } catch (e) {
      if (
        e instanceof MirrorError &&
        e.code === refusal.code &&
        withoutPlaces(e.message) === withoutPlaces(refusal.message)
      ) {
        refusal.details = {...refusal.details, operation: index};
        return;
      }
    }
  }
}
const asRecord = (v: unknown): JsonObject | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : undefined;
/**
 * The caller's arguments with one more value, for the call that prepares the same request with a choice made (`ResolveStage.callWith`): a
 * parameter of the call, or, for `payload.<field>`, that field of the payload as the caller sent it (`payload`, or `body`), replaced whole, or,
 * for `payload`, the whole payload (a body that is a list: a batch of operations, r25-auto-xrg).
 */
export function argumentsWith(given: JsonObject, field: string, value: unknown): JsonObject {
  const inside = field.startsWith('payload.') ? field.slice('payload.'.length) : undefined;
  // shortcut: a payload the caller sent inside `params` (params.payload) is not replaced in place, so such a call keeps both; upgrade when a caller does.
  const sent = given.payload === undefined && given.body !== undefined ? 'body' : 'payload';
  if (field === 'payload') return {...given, [sent]: value};
  if (inside === undefined) return {...given, params: {...object(given.params), [field]: value}};
  return {...given, [sent]: {...object(given[sent]), [inside]: value}};
}
/** The read an automatic completion makes is a read-only GET, as the service's own (src/service.ts completedRead); anything else sends nothing. */
export function assertAutomaticRead(request: CompiledRequest): void {
  if (!request.readOnly || request.method !== 'GET')
    throw new MirrorError('STATE_READ_UNSAFE', 'The read of an automatic resource must be a read-only GET.', {}, 500);
}
/** The shape check of inspect and prepare, which also names the record a refusal of a record list is for. */
function assertLocatedShape(plan: CompiledRequest): void {
  try {
    assertWriteShape(plan);
  } catch (e) {
    locateRefusedRecord(plan, e);
    throw e;
  }
}
/**
 * The `request` of an inspect or prepare answer, for the AI client to show the person who approves it (P2A-02). The text
 * of an ad is whatever its preparer wrote, and the frozen plan sends all of it, so it is shown through the credential
 * view of Ruling 10, not through redact(): `Cookie: visit https://evil.example/landing now` is read whole, and only a
 * credential-shaped value is hidden. When one is, `redacted` lists its path and nothing else of it (Ruling 13: no hash
 * either, which would let a reader reverse a short secret offline), so the reader knows that something was hidden and where.
 * The audit row and the job records are written from the plan by redact().
 */
const reviewedRequest = (plan: CompiledRequest) => {
  const {value, redacted} = redactCredentialShapesWithPaths(shownRequest(plan));
  return {request: value, ...(redacted.length ? {redacted} : {}), ...strippedFields(plan)};
};
/**
 * The fields the compile left out of the request because its provider sets them itself (r25-m13-x-linkedin, L4-22: LinkedIn's read-only fields), listed
 * beside the request that omits them and the warning that names them, so that the body the person approves is the body sent. Nothing for a request that lost none.
 */
const strippedFields = (plan: CompiledRequest) =>
  plan.strippedFields?.length ? {stripped_fields: plan.strippedFields} : {};
/**
 * The `request` and the `before_state` of a prepare answer, shown the same way (P2B-05): the before-state is the provider's
 * current state, and an ad whose current text begins `Cookie:` or `password:` was shown hidden beside a request shown whole,
 * with nothing to say that a value was hidden. `redacted` lists the hidden values of both: the request's paths as they were
 * (from the root of the request) and the before-state's under a `before_state` root, so the reader can tell them apart.
 */
const reviewedPrepare = (plan: CompiledRequest, state: unknown[], form: EvidenceForm) => {
  const own = familyOf(plan)?.shownState?.(plan, state),
    // r25-compact-prepare: the answer shows the compact view unless the caller asked for evidence "full"; the stored state is whole.
    // A family that shows its own view (shownState) has already chosen what the approver sees: that view is not cut again.
    request = redactCredentialShapesWithPaths(shownRequest(plan)),
    before = redactCredentialShapesWithPaths({
      before_state: own ?? (form === 'full' ? state : compactState(plan, state)),
    }),
    redacted = [...request.redacted, ...before.redacted];
  return {
    request: request.value,
    before_state: before.value.before_state,
    ...(form === 'ref' && !own ? {before_state_form: compactStateMeaning} : {}),
    ...(redacted.length ? {redacted} : {}),
    ...strippedFields(plan),
  };
};

/**
 * What a prepare answer's `request` block says of confirmation (R2.5 M5, H-LIVE-1): the compiled plan marks every change `requiresConfirmation: true` (it is
 * frozen and fingerprinted so, and the native tool's own preview keeps it), which under ask_mode `never` read as an ask while `execute_requirements` asked for
 * nothing. The shown block follows the same resolved answer as `confirmation_required` (the ask_mode's `confirmed` or a listed acknowledgement floor), so what
 * an AI client is told to act on agrees everywhere. The plan, its fingerprint and the stored review are untouched.
 */
const askAware = <T extends {request: unknown}>(shown: T, asked: boolean): T => {
  const request = shown.request as Record<string, unknown> | null;
  return request && typeof request === 'object' && 'requiresConfirmation' in request
    ? {...shown, request: {...request, requiresConfirmation: asked}}
    : shown;
};
export const writeTool = {
  name: 'amcp_write',
  description:
    'Use this for any single advertising or measurement change; use amcp_campaign when later steps need IDs that earlier steps create. Inspect, prepare and execute a reviewed native mutation. inspect checks local write-contract support without credentials or network calls; for an offline conversion upload it also returns a local rehearsal (provider time limits, request hashes, the provider no-execution flag) that is never sent or executed. Preparation reads account/resource state and returns a five-minute, actor-bound frozen request, with execute_requirements naming every acknowledgement execute will need. Execution requires its review_id, and confirmed=true when execute_requirements lists it; idempotency_key defaults to the review_id. Operator role and administrator account write grants are required. A Google Ads mutation or Snapchat batch of more than 25 records is prepared as one review of parts of 25 (group: true) and approved and executed once; execution stops at the first part that does not succeed. status {review_id} reads a retained review back without a provider request: its claim, receipt, read-back and next call. reconcile {review_id} checks an uncertain write with read-only provider lookups and never sends it again; with accept_applied=true and its reconciliation_id it records the observed result as the receipt. This is an AMCP extension, not a captured AMCP tool.',
  inputSchema: {
    type: 'object',
    required: ['action'],
    properties: {
      action: {type: 'string', enum: ['help', 'inspect', 'prepare', 'execute', 'status', 'reconcile']},
      topic: {type: 'string', maxLength: 300},
      gateway: {type: 'string'},
      arguments: {type: 'object'},
      connection_id: {type: 'string'},
      review_id: {type: 'string'},
      idempotency_key: {
        type: 'string',
      },
      confirmed: {type: 'boolean'},
      // The flags below record a person's explicit approval; tools/list keeps one line on each (wave 2 review), and
      // each says the client never sets it on its own: only when execute_requirements lists it (wave 3a review).
      spend_change_confirmed: {
        type: 'boolean',
        description: 'Only if execute_requirements lists it: user approved this spend change.',
      },
      cap_override_confirmed: {
        type: 'boolean',
        description: 'Only if execute_requirements lists it: user approved exceeding an owner cap.',
      },
      creative_edit_confirmed: {
        type: 'boolean',
        description: 'User accepted that this X card or Tweet change may disrupt promoted ads; prepare and execute.',
      },
      // WRT-09 (P5): the owner's opt-in tier.
      destructive_confirmed: {
        type: 'boolean',
        description: 'Only if execute_requirements lists it: user approved this deletion.',
      },
      people: {
        type: 'object',
      },
      // prepare only, when adding people: its note is in src/first-party-contracts.ts (amcp_tool_help), not in tools/list.
      personal_data: {
        type: 'object',
      },
      provider_check: {
        type: 'boolean',
      },
      evidence: {
        type: 'string',
        enum: ['full', 'ref'],
      },
      accept_applied: {type: 'boolean'},
      reconciliation_id: {type: 'string'},
      supersedes_review_id: {type: 'string'},
    },
    additionalProperties: false,
  },
};
/**
 * What a read-only deployment lists (owner decision D15, MCP-09): amcp_write with inspect only, which is truthful and
 * changes nothing. prepare and execute are still refused by the server, first, with LIVE_WRITES_DISABLED.
 */
export const readOnlyWriteTool = {
  name: 'amcp_write',
  description:
    'Use this to check whether a single advertising or measurement change has a reviewed write contract. inspect checks local write-contract support for the exact native arguments, without credentials or network calls, and saves nothing. This deployment is read-only: prepare and execute are refused, and its operator can enable reviewed writes. This is an AMCP extension, not a captured AMCP tool.',
  inputSchema: {
    type: 'object',
    // No root combinator: the Claude API refuses one. The handler enforces "help, or gateway and arguments".
    required: ['action'],
    properties: {
      action: {type: 'string', enum: ['help', 'inspect']},
      topic: writeTool.inputSchema.properties.topic,
      gateway: {...writeTool.inputSchema.properties.gateway, description: 'Required unless action is help.'},
      arguments: {...writeTool.inputSchema.properties.arguments, description: 'Required unless action is help.'},
      connection_id: writeTool.inputSchema.properties.connection_id,
      evidence: writeTool.inputSchema.properties.evidence,
    },
    additionalProperties: false,
  },
};
/**
 * What a read-only deployment lists when its owner turned provider jobs on (AMCP_PROVIDER_JOBS=true, RPT-06, owner
 * decision D18): inspect for every change, and prepare, execute and status for provider report and export jobs only.
 * Every other prepare and execute is still refused with LIVE_WRITES_DISABLED, exactly as without the switch.
 */
export const providerJobWriteTool = {
  name: 'amcp_write',
  description:
    'Use this to check whether a single advertising or measurement change has a reviewed write contract, and to create a provider report or export job. inspect checks local write-contract support for the exact native arguments, without credentials or network calls, and saves nothing. This deployment is read-only for advertising changes; its owner allows provider report and export jobs (X, TikTok and Meta report jobs, Criteo reports, DV360 SDF exports, TikTok change logs and GA4 report tasks). For a job, prepare reads state and freezes a 30-minute review, execute submits it once after confirmed=true and never resubmits it, and status reads a retained review back. A job needs the account’s report-job grant (AMCP Connections). This is an AMCP extension, not a captured AMCP tool.',
  inputSchema: {
    type: 'object',
    required: ['action'],
    properties: {
      action: {type: 'string', enum: ['help', 'inspect', 'prepare', 'execute', 'status']},
      topic: writeTool.inputSchema.properties.topic,
      gateway: writeTool.inputSchema.properties.gateway,
      arguments: writeTool.inputSchema.properties.arguments,
      connection_id: writeTool.inputSchema.properties.connection_id,
      review_id: writeTool.inputSchema.properties.review_id,
      idempotency_key: writeTool.inputSchema.properties.idempotency_key,
      confirmed: writeTool.inputSchema.properties.confirmed,
      evidence: writeTool.inputSchema.properties.evidence,
    },
    additionalProperties: false,
  },
};
/** What an execution is for the owner's write pause (RPT-06): a provider job, or an advertising write. */
const pauseEffect = (plan: CompiledRequest) => (reviewedProviderJob(plan) ? 'provider_jobs' : 'advertising');
/** A guarded-reader binding: the connection's login (its revision, not token bytes) must stay the one the first read used. */
/** What execute accepts; anything else was frozen at prepare (Snapchat S12). */
const executeFields = [
  'action',
  'review_id',
  'idempotency_key',
  'confirmed',
  'spend_change_confirmed',
  'cap_override_confirmed',
  'creative_edit_confirmed',
  'destructive_confirmed',
  'people (the same people, for a review that sends data about people)',
  'arguments (for a review that holds a secret-like value, such as an authorization code: the same value alone in payload, or the arguments that prepared the review with it put back)',
  'gateway (the review’s own)',
  'connection_id (the review’s own)',
];
/** Same-target serialization (WRT-04): a hold outlasts state reads plus one transport timeout and is renewed at
 * dispatch; a crashed holder's lock lapses on its own. A second execution waits briefly, then is refused unsent. */
const targetLockMs = 120000,
  targetBusy =
    'Another reviewed write to the same target is being executed. Nothing was submitted; execute this review again in a moment. Its state is read again first.';
const sameLogin = (message: string) => ({
  value: (credentials: Credentials) => loginStamp(credentials),
  changed: (): never => fail('CONNECTION_AUTHORITY_CHANGED', message),
});
/**
 * The call that prepares a review's original request again (reviews prepared before this field existed have none): for an
 * expired review, and for one whose state changed since it was prepared (STATE_CHANGED, R25 M1, L5-04).
 */
const expiredNext = (review: JsonObject, stateChanged = false): JsonObject => {
  if (!review.prepare_input) return {};
  // The creative-edit acknowledgement was given for the impact the first review showed. After a state change the impact may
  // have changed, so the call that prepares again does not pre-fill it (lead review S4-2): execute still demands it.
  const {creative_edit_confirmed: _acknowledged, ...fresh} = review.prepare_input;
  return {
    next_call: {tool: 'amcp_write', arguments: {action: 'prepare', ...(stateChanged ? fresh : review.prepare_input)}},
    ...(review.plan?.personalData
      ? {people: 'Add people to the call: the same people as before. AMCP kept only their count and digest.'}
      : {}),
    ...(review.plan?.heldSecrets
      ? {
          secrets:
            'Add ' +
            Object.keys(review.plan.heldSecrets).join(' and ') +
            ' to the payload of the call: the same value as before. AMCP kept only its digest.',
        }
      : {}),
  };
};
/**
 * A review the provider rejected when it validated it at prepare (provider_check) is never executed (WRT-06). The refusal names what
 * the provider named, in the one function every place that refuses such a review shares (src/provider-validation.ts,
 * r25-field3-errors, AMCP-03). A trigger is the request's own text, which a record shows only to the one who prepared it: the owner who executes
 * a personal-data or cap review that another member prepared reads the rows without it, as that owner's status does (the lead re-review N5; this
 * refusal runs before the access check, which is why it applies the rule itself).
 */
function rejectedByProvider(review: JsonObject, actor: Actor): void {
  if (review.provider_check?.status === 'provider_rejected')
    throw providerRejection(
      review.user_id === actor.userId ? review.provider_check : withholdTriggers(review.provider_check),
      typeof review.id === 'string' ? review.id : undefined,
    );
}
/** What execute will ask for, decided at prepare by the same authorizeExecution rules, so a client can ask the user
 * once instead of discovering a missing flag from a refused execute. Advisory: execute re-checks everything. `state` is the state the
 * review read: with it a create under a parent the review reads PAUSED asks for no spend flag (R2.5 field fix r25-field-pausedspend). */
export function executeRequirements(
  actor: Actor,
  plan: CompiledRequest,
  policy: ExecutionPolicy,
  reviewId: string,
  creativeEdit: boolean,
  exceeded: JsonObject[] = [],
  destructiveTier = false,
  state?: readonly unknown[],
  // r25-approval-modes (owner 2026-11-21/29): the account's ask_mode. Called without one, every acknowledgement is listed, as before.
  askMode: AskMode = 'every_change',
): JsonObject {
  const reasons: JsonObject[] = [];
  let spend = false;
  try {
    authorizeExecution(actor, plan, {dry_run: false, confirmed: true, idempotency_key: reviewId}, policy, true, state);
  } catch (e) {
    if (!(e instanceof MirrorError) || e.code !== 'SPEND_CONFIRMATION_REQUIRED') throw e;
    // Under `never` the spend is still named, as information; AMCP asks for no flag for it.
    spend = askMode !== 'never';
    reasons.push({
      ...(spend ? {flag: 'spend_change_confirmed'} : {effect: 'spend'}),
      reason: e.message,
      ...(e.details.fields ? {fields: e.details.fields} : {}),
    });
  }
  if (exceeded.length)
    reasons.push({
      flag: 'cap_override_confirmed',
      reason:
        'This change goes beyond a spending cap the owner set: ' +
        describeExceeded(exceeded) +
        '. It is not refused; the user decides.',
      exceeded,
    });
  // `never` waives the creative-edit acknowledgement (coordinator decision, 2026-11-29): the review still carries it, execute supplies it.
  if (creativeEdit && askMode !== 'never')
    reasons.push({
      flag: 'creative_edit_confirmed',
      reason:
        'This review acknowledges a potentially disruptive creative edit; repeat creative_edit_confirmed=true at execute.',
    });
  // WRT-09 (P5): the owner's opt-in tier for deletions on this account.
  if (destructiveTier)
    reasons.push({
      flag: 'destructive_confirmed',
      reason:
        'The owner requires an explicit acknowledgement before anything is deleted on this account. Show the user what this review deletes, and set destructive_confirmed=true only after they approve.',
    });
  const asksCreative = creativeEdit && askMode !== 'never',
    flagged = spend || asksCreative || exceeded.length > 0 || destructiveTier,
    // `confirmed` is asked for under every_change, and under `spending` for a review that spends or goes beyond a cap.
    confirmed = askMode === 'every_change' || (askMode === 'spending' && (spend || exceeded.length > 0));
  return {
    confirmed,
    idempotency_key: reviewId,
    spend_change_confirmed: spend,
    cap_override_confirmed: exceeded.length > 0,
    creative_edit_confirmed: asksCreative,
    ...(destructiveTier ? {destructive_confirmed: true} : {}),
    ask_mode: askMode,
    reasons,
    user_approval: flagged
      ? 'Show the user before_state, the impact and the reasons, and set these flags only after they approve.'
      : confirmed
        ? 'Execute after the user approves this review.'
        : 'AMCP asks for no approval of this review (ask_mode ' +
          askMode +
          '). Execute it when it is what the user asked for.',
  };
}
/** A prepare or inspect call of amcp_write (ARC-04 stage D), with its evidence form and who prepares it. */
interface ReviewPreparation extends ToolContext {
  readonly evidence: EvidenceForm;
  readonly origin: WriteOrigin;
}
/** An execute call, and who executes the review: the person, a plan's step or a group's part. */
interface ReviewExecution extends ToolContext {
  readonly origin: WriteOrigin;
}
export class WriteReviewService {
  constructor(
    private registry: Registry,
    private compiler: Compiler,
    private store: Store,
    private transport: NativeTransport,
    private credentials: CredentialProvider,
    private options: CallOptions,
    private policy: ExecutionPolicy,
    private delegated = new DelegatedNativeCompiler(),
  ) {}
  private authority(
    actor: Actor,
    reviewPlan: CompiledRequest,
    request: CompiledRequest,
    connection: Connection,
    auth: Credentials,
  ) {
    return nativeAuthority(this.store, this.registry, actor, request, connection, auth, () => {
      this.access(actor, reviewPlan, connection.id);
      familyOf(reviewPlan)?.credentials?.(this.store.credentials(actor.tenantId, connection.id), auth);
    });
  }
  private async request(
    actor: Actor,
    reviewPlan: CompiledRequest,
    request: CompiledRequest,
    connection: Connection,
    auth: Credentials,
    beforeDispatch?: () => void,
    onDispatch?: () => void,
  ) {
    const access = this.authority(actor, reviewPlan, request, connection, auth);
    // A prepare asks an identical read-only request once (src/prepare-read-memo.ts); the authority checks above and below run for every ask.
    const response = await prepareRequest(this.transport, actor)(request, access(), auth, undefined, {
      beforeAttempt: () => {
        access();
        beforeDispatch?.();
      },
      onDispatch,
    });
    // A received mutation outcome must be retained before any post-response permission check.
    if (request.readOnly) access();
    return response;
  }
  private access(actor: Actor, plan: CompiledRequest, connectionId?: string): Connection {
    this.store.assertActorActive(actor);
    familyOf(plan)?.actor?.(plan, actor, false);
    // RPT-06 policy matrix: a provider report or export job under the deployment owner's switch is allowed while live
    // writes are off and for a reader, on an account with a report-job grant (or an operator's write grant while writes
    // are on). Every other request, advertising writes included, keeps both refusals and the account write grant.
    const job = switchedProviderJob(plan, this.policy);
    if (!this.policy.allowWrites && !job) throw readOnlyDeployment();
    if (actor.role === 'reader' && !job) throw connectorReadOnly(actor);
    const c = this.store.resolveConnection(actor, plan.gateway, plan.accountId, connectionId),
      id = normalizeAccount(plan.gateway, plan.accountId ?? (c.accounts.length === 1 ? c.accounts[0] : ''));
    if (job) assertProviderJobAccount(this.store, actor, c, id, this.policy.allowWrites);
    else assertAccountWrite(this.store, c, id);
    // The provider's checks, where the review named it (src/<provider>-adapter.ts `writes`): the other accounts a
    // write changes (Apple's shared budget), its write scopes before the family's scope check (Reddit's), its write
    // grant after it (Microsoft's msads.manage), and the write permission it requires after ScopeGuard (the
    // measurement providers').
    const writes = reviewHooks(plan.gateway);
    for (const account of writes?.sharedAccounts?.(plan) ?? []) {
      this.store.resolveConnection(actor, plan.gateway, account, c.id);
      assertAccountWrite(this.store, c, account);
    }
    writes?.writeScopes?.(c);
    familyOf(plan)?.scope?.(c, true, plan);
    writes?.writeGrant?.(c);
    plan.accountId = id;
    new ScopeGuard(this.registry, this.store).authorize(plan, c);
    writes?.writePermission?.(plan, c);
    return c;
  }
  /**
   * The reader a family's state checks use. Each read must be read-only; the review's connection is checked (actor,
   * grants, scopes) and the read authorized by the scope guard before the credentials are fetched, after, and after the
   * response. With a binding, the login must also stay the one the first read used: the binding reduces credentials to
   * a value (undefined when they are unusable), which the stored login must keep matching.
   */
  /**
   * r25-review-window (friction 1, step B; the 16-minute floor of the first cut is gone). Inside the calls of a group's parts, a check refused
   * RESOURCE_SCOPE_REQUIRED only because this login's observation lapsed is renewed from the account's own list narrowed to that ID
   * (`MirrorService.renewOwnership`), then runs again, at most four times. An ID the list no longer returns, or one this login never observed,
   * stays refused. Only reads are renewed here; nothing is sent. Outside a group `run` is called once, as before.
   */
  private async renewing<T>(actor: Actor, connectionId: unknown, run: () => T): Promise<T> {
    const renew = groupRenewer();
    for (let attempt = 0; ; attempt++) {
      try {
        return run();
      } catch (e) {
        if (
          !renew ||
          attempt >= 4 ||
          !(e instanceof MirrorError) ||
          e.code !== 'RESOURCE_SCOPE_REQUIRED' ||
          !(await renew(e.details as JsonObject, connectionId))
        )
          throw e;
      }
    }
  }
  /** A group part's write path, renewed before the group admits its parts (src/write-groups.ts); nothing is refused here. */
  async renewAccess(actor: Actor, reviewId: string): Promise<void> {
    const review = optional(this.store, actor.tenantId, 'write_review', reviewId);
    if (!review?.plan) return;
    const plan = review.plan as CompiledRequest;
    await this.renewFirst(actor, review.connection_id, () => this.access(actor, plan, review.connection_id));
    for (const read of Array.isArray(review.reads) ? (review.reads as CompiledRequest[]) : [])
      await this.renewFirst(actor, review.connection_id, () =>
        new ScopeGuard(this.registry, this.store).authorize(read, this.access(actor, plan, review.connection_id)),
      );
  }
  /** `renewing` for a check whose own refusal is raised afterwards, by the caller's line: a refusal here is left to that line. */
  private async renewFirst(actor: Actor, connectionId: unknown, run: () => unknown): Promise<void> {
    await this.renewing(actor, connectionId, run).catch(() => undefined);
  }
  private guardedReader(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    unsafe: string,
    binding?: {value: (credentials: Credentials) => string | undefined; changed: () => never},
    // r25-prepare-memo: a family's own state hook reads in sequences it designs, including a deliberate second read to compare with the first
    // (X targeting, Criteo campaigns, Google discovery: "changed during preparation"), so none of its reads is answered from the prepare's memo.
    fresh = false,
  ) {
    let bound: string | undefined;
    const read = async (request: CompiledRequest): Promise<TransportResult> => {
      if (!applyExecutionRisk(request).readOnly) fail('STATE_READ_UNSAFE', unsafe);
      const access = () => {
        const current = this.access(actor, plan, connectionId);
        new ScopeGuard(this.registry, this.store).authorize(request, current);
        if (binding) {
          const value = binding.value(this.store.credentials(actor.tenantId, current.id));
          if (value === undefined || (bound !== undefined && value !== bound)) binding.changed();
        }
        return current;
      };
      const c = await this.renewing(actor, connectionId, access),
        auth = await this.credentials.get(c);
      if (binding) {
        const value = binding.value(auth);
        if (value === undefined) binding.changed();
        bound ??= value;
      }
      access();
      const response = await this.request(actor, plan, fresh ? {...request, fresh: true} : request, c, auth);
      const reader = access();
      // r25-snap-ownership: a state read of an entity this login already owns keeps that ownership fresh, as the generic loop's does (below).
      // `authorize` ran before the request, so an ID not owned never reached the provider; `observe` learns nothing new from a state read.
      if (reviewHooks(request.gateway)?.observeState)
        new ScopeGuard(this.registry, this.store).observe(request, reader, response.data);
      return response;
    };
    return {read, bound: () => bound!};
  }
  /**
   * The reader of a build that computes its requests from what it reads (src/google-listing-group-build.ts, r25-fr-listings): the review's
   * own authority, which a read for a write needs. `shell` is a request of the family the build will prepare, for the account it will write;
   * the connection, the grant to write the account, the scopes, the login binding and the read-only check of every read are those of a
   * review's state read (`access`, `guardedReader`), and a refusal is the review's own.
   */
  treeReader(
    actor: Actor,
    shell: CompiledRequest,
    connectionId?: string,
  ): (request: CompiledRequest) => Promise<TransportResult> {
    const c = this.access(actor, shell, connectionId);
    return this.guardedReader(actor, shell, c.id, 'The read of a listing group tree must be read-only.').read;
  }
  /** `treeReader` after the shell's own access was renewed, as a group part's is (r25-bulk-edits, review S3-4): a lapsed observation of the first ID no longer refuses the call. */
  async renewedTreeReader(
    actor: Actor,
    shell: CompiledRequest,
    connectionId?: string,
  ): Promise<(request: CompiledRequest) => Promise<TransportResult>> {
    await this.renewFirst(actor, connectionId, () => this.access(actor, shell, connectionId));
    return this.treeReader(actor, shell, connectionId);
  }
  /**
   * What the request leaves out that its provider names from the login itself (`ResourceBindingHooks.resolve`; TikTok's Business
   * Center of a catalog request, r25-tiktok-bc-auto), found through the review's own authority (`treeReader`: the actor, the account's
   * write grant and the login are checked as for every state read, and each read is authorized by ScopeGuard before the login's token
   * is fetched). `plan` is completed in place; undefined for a request the provider does not claim. Prepare only.
   */
  private found(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: unknown,
    callWith: (field: string, value: unknown) => JsonObject,
    earlier: JsonObject | undefined,
    reviewId: string,
  ): Promise<JsonObject | undefined> {
    // A provider with an administrator binding panel keeps its own `resolve` (TikTok's); one without has it under `automatic` (r25-auto-xrg).
    const hooks = providerHooks(plan.gateway),
      resolve = hooks?.resourceBindings?.resolve ?? hooks?.automatic?.resolve;
    return resolve
      ? resolve(plan, {
          open: first => this.treeReader(actor, first, connectionId as string | undefined),
          callWith,
          // The accounts this actor sees on the login (a member limited to one client sees that client's, not the login's).
          visible: () =>
            this.store.resolveConnection(actor, plan.gateway, plan.accountId, connectionId as string | undefined)
              .accounts,
          // What the login's stored attachments hold for this request's account, as this actor sees it (r25-auto-tiktok).
          attached: this.attachedOf(actor, plan.gateway, plan.accountId, connectionId),
          ...(earlier ? {earlier} : {}),
          reviewId,
          // What a list read of the hook's own, made just now through the reader above, names (r25-auto-xrg): the scope guard learns it as it does from a native read.
          observe: (read, data) =>
            new ScopeGuard(this.registry, this.store).observe(
              read,
              this.store.resolveConnection(actor, plan.gateway, plan.accountId, connectionId as string | undefined),
              data,
            ),
        })
      : Promise.resolve(undefined);
  }
  /**
   * What the login's stored attachments hold of one kind for one account, as this actor sees it (src/attached-candidates.ts). A login that cannot be
   * resolved here answers as an account with nothing attached: `access` refuses it in its own words.
   */
  private attachedOf(actor: Actor, gateway: string, account: unknown, connectionId: unknown): AttachedFor {
    return (kind, options) => {
      let login: Connection;
      try {
        login = this.store.resolveConnection(
          actor,
          gateway,
          account as string | undefined,
          connectionId as string | undefined,
        );
      } catch (e) {
        if (e instanceof MirrorError) return {candidates: [], state: 'unread'};
        throw e;
      }
      return attachedCandidates(this.store, actor, {
        connection_id: login.id,
        account_id: String(account),
        kind,
        ...options,
      });
    };
  }
  /**
   * What a delegated call leaves out that its compiler cannot build the request without (a path parameter: Reddit's post author, r25-auto-xrg): its provider's
   * `automatic.completeArguments` completes the call's arguments from the account's stored attachments before anything is compiled. Prepare only; it reads
   * and sends nothing, and the review's own reads still prove the value, at prepare and at execute.
   */
  private async completeArguments(
    actor: Actor,
    gateway: string,
    args: JsonObject,
    connectionId: unknown,
    callWith: (field: string, value: unknown) => JsonObject,
  ): Promise<{arguments: JsonObject; found: JsonObject} | undefined> {
    const complete = providerHooks(gateway)?.automatic?.completeArguments;
    return complete?.(args, {
      callWith,
      attached: (account, kind) => this.attachedOf(actor, gateway, account, connectionId)(kind),
      // r25-m8-reddit-catalog-writes: a read of the provider's own record, through the review's authority (`treeReader`), which the scope guard learns from
      // as it does from a native read (the business an ad account's record names is the one a catalog create is made under).
      read: async call => {
        const shell = applyExecutionRisk(this.delegated.compile(gateway, call)),
          result = await (assertAutomaticRead(shell),
          this.treeReader(actor, shell, connectionId as string | undefined)(shell));
        new ScopeGuard(this.registry, this.store).observe(
          shell,
          this.store.resolveConnection(actor, gateway, shell.accountId, connectionId as string | undefined),
          result.data,
        );
        return result;
      },
    });
  }
  /**
   * A write whose family declares secret-like body fields (`secretFields`, src/secret-fields.ts): each is replaced in the plan by its
   * SHA-256 digest, so that what is stored, shown, audited and fingerprinted has none of them. A request that lacks a field keeps its
   * body as it is: the family's shape check has refused what the request needs.
   */
  private secrets(plan: CompiledRequest): Set<string> {
    const values = new Set<string>(),
      spec = familyOf(plan)?.secretFields;
    if (!spec) return values;
    const body = object(plan.body),
      held: Record<string, string> = {},
      rest: JsonObject = {...body};
    for (const name of spec.fields) {
      const value = body[name];
      if (typeof value !== 'string' || value === '') continue;
      refuseHiddenValueMark(name, value);
      held[name] = secretDigest(value);
      // Every spelling of the value (src/secret-fields.ts): the prepare input the review keeps is left without any of them.
      for (const spelling of secretSpellings(value)) values.add(spelling);
      delete rest[name];
    }
    if (!Object.keys(held).length) return values;
    plan.heldSecrets = held;
    plan.body = rest;
    return values;
  }
  /**
   * The values a review that holds secret-like fields takes again at execute: each is in `arguments.payload`, its digest is the reviewed
   * one, and the request spells it as the family asks (`wire`). Only two shapes of `arguments` are taken, the two the review names: the
   * values alone (`{payload: {<the held names>}}`), or the arguments that prepared the review with the values put back (the review keeps
   * its prepare input without them), so that a caller who changed anything else is told so, as one who changed the gateway or the
   * connection is, and not left to believe that its change was sent (S3-1 of the lead's review). A field the review did not hold is
   * refused too, so that execute sends nothing that prepare did not review.
   */
  private heldValues(
    plan: CompiledRequest,
    input: JsonObject,
    review: JsonObject,
  ): {values: JsonObject; secrets: Set<string>} {
    const spec = familyOf(plan)?.secretFields,
      held = plan.heldSecrets ?? {},
      payload = object(object(input.arguments).payload),
      values: JsonObject = {},
      secrets = new Set<string>();
    for (const name of Object.keys(held)) {
      const value = payload[name];
      if (typeof value !== 'string' || value === '')
        fail(
          'INVALID_ARGUMENT',
          'Send ' +
            name +
            ' again in arguments.payload: the review kept only its digest, and execute takes the value to send it. The call is the one that prepared it, with the same arguments.',
          {field: 'arguments', accepted: executeFields},
        );
      refuseHiddenValueMark(name, value);
      if (secretDigest(value) !== held[name])
        fail(
          'REVIEW_CHANGED',
          'The ' +
            name +
            ' sent is not the reviewed one: its digest differs. Nothing was submitted; send the same value, or prepare a new review.',
          {field: 'arguments'},
        );
      values[name] = spec?.wire ? spec.wire(value) : value;
      // A reply or an error may echo the value in any of its spellings, and the one sent too (S1-1 of the lead's review: a code given as
      // "%2B" is echoed by TikTok as the "+" it stands for), so each is scrubbed, by the rule the read-back finds the value by.
      for (const spelling of secretSpellings(value)) secrets.add(spelling);
      secrets.add(String(values[name]));
    }
    for (const name of spec?.fields ?? [])
      if (payload[name] !== undefined && held[name] === undefined)
        fail(
          'REVIEW_CHANGED',
          'The review did not hold ' + name + ', so execute cannot send it. Prepare a new review that names it.',
          {field: 'arguments'},
        );
    // The two shapes: the values alone, or the prepare input with the values put back (compared without them, as the review keeps it).
    const given = object(input.arguments),
      // (The one key is `payload`: the loop above refused a call whose payload has not the held names.)
      alone = Object.keys(given).length === 1 && Object.keys(payload).every(name => Object.hasOwn(held, name)),
      prepared = stable(withoutSecrets(given, secrets)) === stable(object(review.prepare_input).arguments ?? {});
    if (!alone && !prepared)
      fail(
        'REVIEW_CHANGED',
        'The arguments sent are neither ' +
          Object.keys(held).join(' and ') +
          ' alone (arguments: {payload: {...}}) nor the arguments that prepared this review. Nothing was submitted; send one of the two, or prepare a new review.',
        {field: 'arguments'},
      );
    return {values, secrets};
  }
  /**
   * A write that sends data about people (src/personal-data.ts): the people are hashed in memory and the
   * confirmations checked; the plan keeps only their counts, digest and confirmations, with a body that carries no
   * rows. Other writes take neither people nor personal_data.
   */
  private people(plan: CompiledRequest, input: JsonObject, inspecting = false): void {
    const spec = familyOf(plan)?.personalData,
      direction = spec?.direction(plan);
    if (!spec || !direction) {
      if (input.people !== undefined || input.personal_data !== undefined)
        fail(
          'INVALID_ARGUMENT',
          'people and personal_data are only for a write that sends data about people, such as a customer list.',
        );
      return;
    }
    const body = plan.body;
    // A POST without payload compiles to an empty body. A family with settings takes them from it, checked; no other
    // payload is accepted, so people cannot reach a request any other way.
    const settings = spec.settings?.(plan, direction);
    if (
      !spec.settings &&
      body !== undefined &&
      !(body && typeof body === 'object' && !Array.isArray(body) && !Object.keys(body).length)
    )
      fail(
        'INVALID_ARGUMENT',
        'Send the people in people, beside arguments: AMCP builds the request body from them. Remove payload.',
      );
    const batch = hashPeople(input.people, spec, direction, inspecting ? null : Date.now()),
      terms = confirmations(input.personal_data, direction, spec.platform);
    plan.personalData = {...batch.record, ...(settings ? {settings} : {}), ...(terms ? {confirmations: terms} : {})};
    plan.body = spec.body(plan, []);
  }
  /** The outcome as the caller receives it; a family may attach what it retained, such as a preview's receipt. */
  private delivered(plan: CompiledRequest, outcome: JsonObject, tenantId: string, reviewId: string): JsonObject {
    const deliver = familyOf(plan)?.deliver;
    return deliver ? deliver(plan, outcome, {store: this.store, tenantId, reviewId}) : outcome;
  }
  private async state(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    reads: CompiledRequest[],
    // Only a prepare shares the account read (src/account-read-memo.ts); an execute always reads the state itself.
    shareAccountRead = false,
  ): Promise<unknown[]> {
    const family = familyOf(plan);
    if (family?.state)
      return family.state(plan, {
        guarded: (unsafe, binding) => this.guardedReader(actor, plan, connectionId, unsafe, binding, true),
        sameLogin,
      });
    // The provider's parts of the state, where the review named it (src/<provider>-adapter.ts `writes`).
    const writes = reviewHooks(plan.gateway),
      ownState = writes?.ownState;
    // A write whose state is its first read and what its provider reads itself (a Meta creative's identity).
    if (ownState?.claims(plan)) {
      const read = reads[0]!,
        access = () => this.access(actor, plan, connectionId),
        c = await this.renewing(actor, connectionId, () => {
          const first = access();
          new ScopeGuard(this.registry, this.store).authorize(read, first);
          return first;
        });
      const auth = await this.credentials.get(c);
      access();
      const result = await this.request(actor, plan, read, c, auth);
      access();
      validateState(read, result);
      return [
        normalizeSnapshot(read, result.data),
        await ownState.state(plan, {
          store: this.store,
          transport: {request: prepareRequest(this.transport, actor)},
          credentials: this.credentials,
          actor,
          access,
        }),
      ];
    }
    const values: unknown[] = [];
    for (const read of reads) {
      if (!applyExecutionRisk(read).readOnly)
        fail('STATE_READ_UNSAFE', 'The state check must be independently read-only.');
      const c = await this.renewing(actor, connectionId, () => {
        const first = this.access(actor, plan, connectionId);
        new ScopeGuard(this.registry, this.store).authorize(read, first);
        return first;
      });
      const auth = await this.credentials.get(c);
      this.access(actor, plan, connectionId);
      let result: TransportResult;
      try {
        const familyReads = reviewedFamilies().some(f => f.reader && f.isRead?.(read));
        const load = () =>
          readThroughFamilies(read, async page => {
            const current = await this.renewing(actor, connectionId, () => {
              const now = this.access(actor, plan, connectionId);
              new ScopeGuard(this.registry, this.store).authorize(page, now);
              return now;
            });
            // r25-prepare-memo: a read a family's own reader handles (Google bid and goal discovery, TikTok catalogs) is built into the requests the
            // family chooses, some of them a deliberate second read to compare with the first ("changed during discovery"): none comes from the memo.
            const response = await this.request(
              actor,
              plan,
              page !== read || familyReads ? {...page, fresh: true} : page,
              current,
              auth,
            );
            this.access(actor, plan, connectionId);
            return response;
          });
        // The account's own read, at prepare, is shared for a minute (R2.5 M5, L5-07 a); the connection and the read were authorized above.
        result =
          shareAccountRead && readRole(read) === 'account'
            ? await sharedAccountRead(accountReadKey(actor.tenantId, c.id, read), load)
            : await load();
      } catch (e) {
        const absent = optionalMissingState(read, e);
        if (!absent) throw e;
        result = absent;
      }
      const reader = this.access(actor, plan, connectionId);
      validateState(read, result);
      // A provider that learns ownership from each of its state reads (Snapchat).
      if (reviewHooks(read.gateway)?.observeState)
        new ScopeGuard(this.registry, this.store).observe(read, reader, result.data);
      // A family may read more once a read names what it depends on (a Smart+ bid edit: the campaign's ad groups).
      for (const more of familyOf(plan)?.followUps?.(plan, read, result.data) ?? [])
        if (!reads.some(r => r.path === more.path && stable(r.query) === stable(more.query))) reads.push(more);
      // So may the write's provider (an ad's Snapchat lead form, after its creative).
      for (const more of writes?.dependentReads?.(plan, read, result.data) ?? [])
        if (!reads.some(r => r.path === more.path && stable(r.query) === stable(more.query))) reads.push(more);
      // An active ad under a serving ad squad, ad set or ad group also reads the campaign its parent names.
      const campaign = pausedParentFollowUp(plan, read, result.data);
      if (campaign && !reads.some(r => r.path === campaign.path && stable(r.query) === stable(campaign.query)))
        reads.push(campaign);
      // A read whose first page names how many more to read (TikTok's Instant Forms, which cannot be read by ID).
      for (const more of reviewHooks(read.gateway)?.morePages?.(read, result.data) ?? [])
        if (!reads.some(r => r.path === more.path && stable(r.query) === stable(more.query))) reads.push(more);
      // A write that changes other accounts binds each one its read shows, and reads them (Apple's shared budget).
      writes?.sharedState?.(plan, read, result.data, {
        bind: account => {
          const current = this.store.resolveConnection(actor, plan.gateway, account, connectionId);
          assertAccountWrite(this.store, current, account);
        },
        reads,
      });
      const own = familyOf(plan)?.snapshotValue?.(plan, read, object(result.data));
      values.push(own !== undefined ? own : normalizeSnapshot(read, result.data));
    }
    familyOf(plan)?.prerequisites?.(plan, values, reads);
    // The provider's prerequisites (Snapchat's creatives; TikTok's conversions, CTA portfolios and identities; Apple's
    // shared organization; Google's targeting and paused parents), then the paused-parent check, then the provider's
    // checks after it (Meta's ad set audience choice, X's paused line item).
    writes?.prerequisites?.(plan, values, reads);
    validatePausedParents(plan, values);
    writes?.parentChecks?.(plan, values);
    return values;
  }
  /**
   * What already exists of what a create would make (R2.5 M2, lead re-review N3). A provider whose objects carry no creation time and
   * refuses a duplicate name (Google Ads) has its lookup read, at prepare, the live objects of the frozen names under the frozen
   * parents, one search per kind, and the review keeps their IDs: only an object that is not among them can be this write's, because an
   * older object of the name is exactly why such a create fails. A read that fails is raised as for any state read (lead re-review 2, F2):
   * the prepare is refused with that read's own code, retryable when it is, and nothing is prepared or stored, because a review prepared
   * without the list could never tell its own object from an older one of the name. A list that was read but is not whole (a page
   * limit) is kept as such, and the lookup then calls none of its matches this write's. Undefined for any other write.
   */
  private async freezeExisting(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    // The answers read, for the name check of the same prepare to use (review S3-1): one read of the same names, not two.
    seen: TransportResult[] = [],
  ): Promise<{ids: string[]; whole: boolean} | undefined> {
    const lookup = findCreated(plan);
    if (!lookup?.existing) return undefined;
    const {read} = this.guardedReader(actor, plan, connectionId, 'The read of what already exists must be read-only.');
    const responses: TransportResult[] = [];
    for (const request of lookup.reads) responses.push(await read(request));
    seen.push(...responses);
    return lookup.existing(responses);
  }
  /**
   * The names a create or rename claims where its provider keeps them unique (r25-name-uniqueness, 2026-12-04): the provider's bounded read of
   * who holds them, through the review's guarded reader (src/name-uniqueness.ts). Undefined for a write that claims none. The holders found,
   * and whether the lists were whole, are the caller's to judge: prepare refuses a holder, execute calls it a changed state.
   */
  private async claimedNames(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    // `prefetched`: what the create's own lookup read at this prepare. `refusingOnly`: execute, where a lookup that only warns is never read (review S2-3).
    options: {prefetched?: TransportResult[]; refusingOnly?: boolean; state?: readonly unknown[]} = {},
  ) {
    const lookup = reviewHooks(plan.gateway)?.nameLookup?.(
      plan,
      (path, query = {}, body, method = 'GET') => stateRead(plan, path, query, body, method),
      options.prefetched?.length ? options.prefetched : undefined,
      options.state,
    );
    if (!lookup || (options.refusingOnly && lookup.advisory)) return undefined;
    const {read} = this.guardedReader(actor, plan, connectionId, 'The read of the claimed names must be read-only.');
    // One attempt each (review S4-4): a failed read leaves the check unknown and the provider decides, so retrying it only spends the review window.
    return readNames(lookup, request => read({...request, singleAttempt: true}));
  }
  /**
   * The prerequisites the write's provider declares (`prerequisiteLookups`), read through the review's guarded reader (src/undecided-prerequisite.ts):
   * one a read proves wrong throws its own refusal; each one that could not be decided is returned as the sentence the review shows. Prepare only.
   */
  private async prerequisites(actor: Actor, plan: CompiledRequest, connectionId: string): Promise<string[]> {
    const lookups =
      reviewHooks(plan.gateway)?.prerequisiteLookups?.(plan, (path, query = {}, body, method = 'GET') =>
        stateRead(plan, path, query, body, method),
      ) ?? [];
    if (!lookups.length) return [];
    const {read} = this.guardedReader(actor, plan, connectionId, 'The read of a prerequisite must be read-only.');
    const notices: string[] = [];
    for (const lookup of lookups) {
      const outcome = await checkPrerequisite(lookup, read);
      if (outcome.status === 'undecided') notices.push(prerequisiteUndecidedReason(lookup.what, outcome.reason));
    }
    return notices;
  }
  /**
   * At execute, before anything is claimed or sent: a name this review claimed, free or unknown when it was prepared, that an object holds now
   * is a changed state (STATE_CHANGED, nothing sent). A read that cannot be completed leaves it to the provider, as at prepare.
   */
  private async namesStillFree(actor: Actor, plan: CompiledRequest, review: JsonObject): Promise<void> {
    let names;
    try {
      names = await this.claimedNames(actor, plan, review.connection_id, {refusingOnly: true});
    } catch (e) {
      throw e instanceof MirrorError && refusedBeforeSending.includes(e.code)
        ? notSent(e, String(review.id))
        : this.ownershipRefused(actor, review, e);
    }
    const taken = names ? refusingHolders(names) : [];
    if (!taken.length) return;
    fail(
      'STATE_CHANGED',
      'A name this review claims was taken after it was prepared (the details name the object that holds it). Prepare and review a fresh request with another name.',
      {
        ...nameTakenDetails(taken),
        // The remedy names the new holder and a name to try (src/errors.ts), not the generic hashes (review S3-3).
        reason: 'name_taken',
        submission: 'not_sent',
        gateway: plan.gateway,
        ...this.again(actor, review, true),
      },
    );
  }
  /**
   * The provider validates the reviewed request without applying it (provider_check, WRT-06): through the review's own
   * connection, its authority checks and same-login binding, audited before it is sent. Never claims or reserves.
   *
   * `byDefault` (R2.5 M3, L2-12): nobody asked for it, the deployment's policy did. Then a check that cannot run (the provider
   * did not answer, or answered that it could not be asked now: `defaultCheckUnavailable`) does not refuse the prepare: it comes
   * to `not_run` with the error's code, and the review is prepared without the check. A rejection of the request is still
   * returned as it always was, and an AMCP authority refusal is still raised. An explicit check raises every failure.
   */
  private async providerCheck(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    reviewId: string,
    byDefault = false,
  ): Promise<ProviderCheck> {
    const request = providerValidationRequest(plan)!,
      c = this.access(actor, plan, connectionId),
      auth = await this.credentials.get(c);
    this.access(actor, plan, connectionId);
    const subject = {
      gateway: plan.gateway,
      account_id: plan.accountId ?? null,
      connection_id: c.id,
      action: plan.action,
    };
    this.store.appendAudit(actor.tenantId, reviewId, {event: 'provider_validation_started', ...subject});
    let check: ProviderCheck;
    try {
      check = await runProviderValidation(plan, request, () => this.request(actor, plan, request, c, auth));
    } catch (e) {
      if (!byDefault || !defaultCheckUnavailable(e)) throw e;
      check = {
        status: 'not_run',
        checked_at: Date.now(),
        reason: e.code,
        ...(typeof e.details.http_status === 'number' ? {http_status: e.details.http_status} : {}),
      };
    }
    this.access(actor, plan, connectionId);
    this.store.appendAudit(actor.tenantId, reviewId, {
      event:
        check.status === 'provider_validated'
          ? 'provider_validated'
          : check.status === 'not_run'
            ? 'provider_validation_not_run'
            : 'provider_validation_failed',
      ...subject,
      ...(check.status === 'provider_rejected' ? {field_paths: check.field_paths} : {}),
      ...(check.status === 'not_run' ? {reason: check.reason} : {}),
    });
    return byDefault ? {...check, default: true} : check;
  }
  /**
   * The ads a creative edit changes, read by its provider (Snapchat's `writes.affectedAds`) through the review's guarded
   * reader. A provider failure of this disclosure read leaves the list unknown (null, incomplete) instead of refusing
   * the review; an authority failure (access, grants, login) is raised as for any state read.
   */
  private async affectedAds(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    creativeIds: unknown[],
    affected: NonNullable<WriteReviewHooks['affectedAds']>,
  ): Promise<JsonObject> {
    const {read} = this.guardedReader(
      actor,
      plan,
      connectionId,
      'The affected-ads read of a creative review must be read-only.',
    );
    return affected(plan, creativeIds, read, stateRead);
  }
  /**
   * What a group checks for every part before its first part is sent (WRT-04): the review's owner, request shape,
   * access and grants, and the acknowledgements its execute will ask for. Sends nothing and claims nothing.
   */
  admit(actor: Actor, reviewId: string, flags: JsonObject): {plan: CompiledRequest; state: unknown; expiresAt: number} {
    const review = this.store.document(actor.tenantId, 'write_review', reviewId);
    if (review.user_id !== actor.userId)
      throw new MirrorError('FORBIDDEN', 'The review belongs to a different actor.', {}, 403);
    // A part a campaign plan retired is no part to send (the third re-review P2): the group's own execute refuses a retired group first.
    if (review.retired) retiredRefusal(review.retired, reviewId);
    const plan = review.plan as CompiledRequest;
    assertWriteShape(plan);
    rejectedByProvider(review, actor);
    const connection = this.access(actor, plan, review.connection_id);
    // The part's own state reads need the ownership its execute needs (r25-review-window, friction 1 step B): a part that cannot read its state
    // refuses the whole group here, before part 1 is sent, instead of stopping the group half applied. Sends nothing.
    for (const read of Array.isArray(review.reads) ? (review.reads as CompiledRequest[]) : [])
      new ScopeGuard(this.registry, this.store).authorize(read, connection);
    // The state the part froze, as its own execute reads it first: a part of children under a parent that read PAUSED asks for nothing here
    // that it will not ask for itself (R2.5 field fix r25-field-pausedspend); the part's execute still reads the state again.
    flags = askModeFill(
      this.store,
      actor.tenantId,
      plan.gateway,
      plan.accountId ?? '',
      review.required_acknowledgements,
      flags,
      review.creative_edit_confirmed === true,
    );
    // r25-askmode-parity: as a review's own execute, a flag the part did not list is a stale review (the group's `confirmed` is the group's, checked
    // there). The call that prepares it again is the group's, which the group adds (src/write-groups.ts), never the part's own.
    const listedOnly = <T>(check: () => T): T =>
      listedFlagsOnly(
        review,
        reviewId,
        () => ({}),
        check,
        () => writeClaimed(this.store, actor.tenantId, reviewId),
      );
    listedOnly(() =>
      authorizeExecution(
        actor,
        plan,
        {...flags, confirmed: true, idempotency_key: reviewId, dry_run: false},
        this.policy,
        true,
        review.state,
      ),
    );
    if (review.creative_edit_confirmed === true && flags.creative_edit_confirmed !== true)
      listedOnly(() =>
        fail(
          'CREATIVE_EDIT_CONFIRMATION_REQUIRED',
          'This review permits a potentially destructive creative edit. Also provide creative_edit_confirmed=true to execute.',
        ),
      );
    // WRT-09: a part needs the destructive tier's acknowledgement and its group's website approval like a review.
    listedOnly(() => assertExecutionApproval(this.store, actor, review, reviewId, flags));
    return {plan, state: review.state, expiresAt: review.expires_at};
  }
  /** A retained review's read-only reconciliation (WRT-08 Stage B), through this service's own guarded reads. */
  private reconciler() {
    return new WriteReconciler(this.store, this.registry, this.transport, this.credentials, this.policy);
  }
  /**
   * A caller that sends no `evidence` gets the compact form (r25-compact-prepare, lead decision (c) 2026-12-02), on every path. `origin` is
   * who prepares: the person directly (a retained standalone record, WRT-08), a campaign plan's step, or a group's part.
   */
  async call(input: JsonObject, actor: Actor, origin: WriteOrigin = 'standalone'): Promise<unknown> {
    guardInput(input);
    for (const key of Object.keys(input))
      if (!Object.hasOwn(writeTool.inputSchema.properties, key))
        fail('INVALID_ARGUMENT', 'Unknown write-tool parameter.', {parameter: key});
    // ARC-04 stage D: each action is an entry of an action table (src/tool-actions.ts), consulted in the order of the
    // checks the if-chain ran between them: a retained review read back or reconciled, which takes only its own
    // arguments; after the argument checks and the evidence form, prepare and inspect; then execute, the one action
    // left, which names its review. An action in no table is refused with the chain's sentence.
    const retained = actionHandler(this.retainedActions, input.action);
    if (retained) return retained({input, actor});
    for (const key of ['accept_applied', 'reconciliation_id'])
      if (input[key] !== undefined) fail('INVALID_ARGUMENT', key + ' is for reconcile.', {field: key});
    if (input.supersedes_review_id !== undefined && input.action !== 'prepare')
      fail('INVALID_ARGUMENT', 'supersedes_review_id is for prepare.', {field: 'supersedes_review_id'});
    if (input.creative_edit_confirmed !== undefined && typeof input.creative_edit_confirmed !== 'boolean')
      fail('INVALID_ARGUMENT', 'creative_edit_confirmed must be a boolean.');
    if (input.provider_check !== undefined && (typeof input.provider_check !== 'boolean' || input.action !== 'prepare'))
      fail(
        'INVALID_ARGUMENT',
        // T2 (R25 M1): at execute it is not a flag to pass. It asks the provider to validate, and never skips AMCP's check.
        // Every other refusal of it keeps the sentence it always had (inspect and the rest are no place to meet a state check).
        input.action === 'execute'
          ? 'provider_check is an argument of prepare only: it asks the provider to validate a request without applying it. It does not skip AMCP’s state check, which no flag skips.'
          : 'provider_check is a boolean that prepare takes.',
        {field: 'provider_check'},
      );
    if (
      input.destructive_confirmed !== undefined &&
      (typeof input.destructive_confirmed !== 'boolean' || input.action !== 'execute')
    )
      fail('INVALID_ARGUMENT', 'destructive_confirmed is a boolean that execute takes.', {
        field: 'destructive_confirmed',
      });
    const evidence = evidenceForm(input.evidence);
    const reviewing = actionHandler(this.reviewActions, input.action);
    // One prepare (or inspect) asks the same provider read once; execute below never does (src/prepare-read-memo.ts).
    if (reviewing) return withPrepareReadMemo(async () => reviewing({input, actor, evidence, origin}));
    if (input.action !== 'execute' || typeof input.review_id !== 'string')
      fail('INVALID_ARGUMENT', 'Use prepare or execute with a review_id.');
    return this.executeReview({input, actor, origin});
  }
  /** A retained review read back or reconciled (WRT-08), and the review a person prepares or inspects. */
  private readonly retainedActions: ActionTable<ToolContext> = {
    status: call => this.retainedReview(call),
    reconcile: call => this.retainedReview(call),
  };
  private readonly reviewActions: ActionTable<ReviewPreparation> = {
    prepare: call => this.prepareReview(call),
    inspect: call => this.prepareReview(call),
  };
  /** status and reconcile: a retained review read back by AMCP alone, or reconciled with read-only provider lookups. */
  private async retainedReview({input, actor}: ToolContext): Promise<unknown> {
    // `evidence` is accepted by every action of a review (r25-fr-meta-reads D3, the owner's friction report of 2026-11-26): prepare and
    // inspect use it; these two have no provider contract to shorten, so they check its form as prepare does and ignore it.
    const accepted =
      input.action === 'status'
        ? ['action', 'review_id', 'evidence']
        : ['action', 'review_id', 'accept_applied', 'reconciliation_id', 'evidence'];
    for (const key of Object.keys(input))
      if (!accepted.includes(key))
        fail('INVALID_ARGUMENT', input.action + ' takes ' + accepted.join(', ') + '.', {field: key, accepted});
    evidenceForm(input.evidence);
    if (input.action === 'status') {
      this.liftEndedSeal(actor, input.review_id);
      return writeStatus(this.store, actor, input.review_id);
    }
    return this.reconciler().call(input, actor);
  }
  /**
   * The old review's automatic check is queued again once a supersede of it was lifted (R2.5 M2, lead re-review N4), as the person
   * who lifts it (bindJobActor is sealed to the review the job is for). A reader cannot run a check, and a check that cannot be queued
   * never changes what the caller is told: the audit row of the lift says whether one was.
   */
  private requeueCheck(actor: Actor, oldId: string): boolean {
    if (actor.role === 'reader') return false;
    try {
      queueReconcile(this.store, actor.tenantId, oldId, this.store.bindJobActor(actor, oldId));
      return true;
    } catch {
      return false;
    }
  }
  /**
   * Lifts the seal a replacement review put on an uncertain write, in the transaction that rejects that replacement (lead re-review N4):
   * the old review is reconcilable and acceptable again, and its check is queued again. A release of the replacement's claim lifts nothing.
   */
  private liftRejectedSeal(actor: Actor, review: JsonObject, replacementId: string) {
    const old = review.supersedes_uncertain;
    if (typeof old === 'string' && old)
      liftSupersede(this.store, actor.tenantId, old, replacementId, 'rejected', () => this.requeueCheck(actor, old));
  }
  /**
   * A status finds a seal whose replacement expired without a claim (lead re-review N4) and lifts it, before the record is read: the
   * review is uncertain again, and its check is queued again. Only a reader of that review lifts it (the access check is the status').
   */
  private liftEndedSeal(actor: Actor, reviewId: unknown) {
    const {review, group} = retainedReview(this.store, actor, reviewId);
    if (group) return;
    const id = review.id as string,
      ended = endedSeal(this.store, actor.tenantId, id);
    if (ended)
      liftSupersede(this.store, actor.tenantId, id, ended.replacement, ended.why, () => this.requeueCheck(actor, id));
  }
  /**
   * The request completed from the account's stored attachments, before its identity is computed (r25-auto-meta-snap, the lead's decisions M3,
   * D2 and R1): a provider that declares `ownState.complete` fills what the request leaves out and exactly one proven attachment of the account
   * settles (a creative's Page or Instagram account), through the resolver (src/attached-candidates.ts) as this actor sees the account. It
   * reads and sends nothing, and it only chooses: the review's own state read of the provider still proves the value, at prepare and at
   * execute, and refuses what the provider no longer lists; where nothing is chosen (none, several, unread, unfinished) that read applies the
   * rule to the provider's current answer. A connection that cannot be resolved here is left to `access`, which refuses it in its own words.
   */
  private completeFromAttachments(actor: Actor, plan: CompiledRequest, connectionId?: string): void {
    const complete = reviewHooks(plan.gateway)?.ownState?.complete;
    if (!complete || !plan.accountId) return;
    let login: Connection;
    try {
      login = this.store.resolveConnection(actor, plan.gateway, plan.accountId, connectionId);
    } catch (e) {
      if (e instanceof MirrorError) return;
      throw e;
    }
    const connection = login.id,
      account = String(plan.accountId);
    complete(plan, (kind, options) =>
      attachedCandidates(this.store, actor, {connection_id: connection, account_id: account, kind, ...options}),
    );
  }
  /** prepare and inspect: the reviewed request, its current state and what executing it needs, frozen as a review. */
  private async prepareReview({input, actor, evidence, origin}: ReviewPreparation): Promise<unknown> {
    if (
      typeof input.gateway !== 'string' ||
      !input.arguments ||
      typeof input.arguments !== 'object' ||
      Array.isArray(input.arguments)
    )
      fail('INVALID_ARGUMENT', 'prepare requires gateway and arguments.');
    const isDelegated = this.registry.tools.get(input.gateway)?.mode === 'delegated',
      // A near-miss action name (T7, src/action-aliases.ts) is prepared as the canonical action it stands for, before
      // anything reads the name: the review, the stored prepare input and the calls that re-send it name the canonical
      // action, and every gate that decides on the action decides on the one its canonical name reaches. The caller is
      // told of the alias in the response (MirrorService.actionAliasWarnings).
      alias =
        !isDelegated && typeof input.arguments.action === 'string'
          ? this.registry.resolveAction(input.gateway, input.arguments.action).alias
          : undefined,
      given: JsonObject = alias ? {...input.arguments, action: alias.canonical} : input.arguments,
      nativeArgs = isDelegated ? object(given.arguments) : given;
    if (['aggregate_pages', 'paginate', 'allPages'].some(k => given[k] || nativeArgs[k]))
      fail('MUTATION_PAGINATION_FORBIDDEN', 'A reviewed mutation executes exactly one request.');
    // Enhanced-mode native_request lets the caller choose the action and the path independently, and several families
    // classify by action; a reviewed mutation must come from a catalog action whose route the compiler derived.
    if (given.native_request !== undefined || nativeArgs.native_request !== undefined)
      fail(
        'WRITE_CONTRACT_UNAVAILABLE',
        'Reviewed writes use catalog actions. native_request is a read-only extension; name the catalog action and its params instead.',
      );
    // A gateway whose schema has no dry_run (Merchant Center's read-only tool) is compiled as given, so its own refusal answers an inspect.
    const dryRun =
      !isDelegated && this.registry.tools.get(input.gateway)?.inputSchema?.properties?.dry_run !== undefined;
    const args = dryRun ? {...given, dry_run: true} : {...given};
    this.registry.validate(input.gateway, args, this.options);
    const unavailable = unsupportedProviderAlias(input.gateway, nativeArgs.action);
    if (input.action === 'inspect' && unavailable) {
      const e = new MirrorError('PROVIDER_ACTION_UNSUPPORTED', unavailable.reason, unavailable),
        remedy = errorRemedy(e);
      return {
        executed: false,
        network_requests: 0,
        review_contract_supported: false,
        request: null,
        error: {code: e.code, message: preciseMessage(e), details: e.details, category: remedy.category, remedy},
        live_permissions_verified: false,
        next_step: unavailable.replacement,
      };
    }
    // The call that prepares the same request with one more argument chosen, for a refusal that asks the caller to choose (`ResolveStage.callWith`). A
    // delegated tool carries the arguments of its native call one level down, so that is where the choice goes (r25-auto-xrg).
    const callWith = (field: string, value: unknown): JsonObject => ({
      tool: writeTool.name,
      arguments: {
        action: 'prepare',
        gateway: input.gateway,
        ...(input.connection_id !== undefined ? {connection_id: input.connection_id} : {}),
        arguments: isDelegated
          ? {...given, arguments: argumentsWith(nativeArgs, field, value)}
          : argumentsWith(given, field, value),
      },
    });
    // What a delegated call leaves out that its compiler cannot build the request without (a path parameter) is found now, from the account's stored
    // attachments, and goes into the call before it is compiled; an inspect makes no lookup (r25-auto-xrg).
    const early =
      isDelegated && input.action !== 'inspect'
        ? await this.completeArguments(
            actor,
            input.gateway,
            args,
            input.connection_id ?? nativeArgs.connection_id,
            callWith,
          )
        : undefined;
    const lacking =
      isDelegated && input.action === 'inspect'
        ? providerHooks(input.gateway)?.automatic?.inspectRefusal?.(args)
        : undefined;
    if (lacking)
      throw new MirrorError(
        lacking.code,
        lacking.message,
        {
          ...lacking.details,
          next_call: {tool: writeTool.name, arguments: {...input, action: 'prepare'}},
        },
        lacking.status,
      );
    const plan = applyExecutionRisk(
      isDelegated
        ? this.delegated.compile(input.gateway, early?.arguments ?? args)
        : this.compiler.compile(input.gateway, args, this.options),
    );
    // A tree review the server built from a source (src/google-listing-group-build.ts) carries the mark of its operations, which lets it pass the
    // 500 operations of a hand-sent review, up to 10,000 (Q28, owner 2026-11-27). Only an input the service registered gets one; the plan is
    // frozen with it, so execute checks it again.
    const built = builtInputs.get(input);
    if (built) plan.treeBuild = builtMark(plan, built.by);
    if (input.connection_id && nativeArgs.connection_id && input.connection_id !== nativeArgs.connection_id)
      fail('CONFLICTING_PARAMETER', 'Connection IDs must agree.');
    if (input.action === 'inspect') {
      let accountCapability: JsonObject;
      try {
        const c = this.store.resolveConnection(
          actor,
          plan.gateway,
          plan.accountId,
          input.connection_id ?? nativeArgs.connection_id,
        );
        // The grant is compared as enforcement compares it, normalized (Google dashes, Meta act_), MCP-09.
        accountCapability = {
          connection_id: c.id,
          account_id: plan.accountId ? normalizeAccount(plan.gateway, plan.accountId) : plan.accountId,
          selected: true,
          write_granted: plan.accountId ? accountWriteGranted(c, plan.accountId) : false,
          granted_scopes: c.scopes,
          provider_access: 'requires live preparation',
        };
      } catch (e) {
        accountCapability = {
          selected: false,
          error: e instanceof MirrorError ? {code: e.code, message: e.message} : undefined,
        };
      }
      try {
        this.people(plan, input, true);
        // A key a prepare fills is judged here as present (TikTok's Smart+ request_id), so an inspect never asks for it; the request shown is the caller's.
        const probe = providerHooks(plan.gateway)?.resourceBindings?.inspectProbe?.(plan);
        assertLocatedShape(probe?.plan ?? plan);
        familyOf(plan)?.available?.(plan);
        this.secrets(plan);
        const reads = snapshotPlans(plan, this.registry),
          // MSR-03: an offline conversion upload also gets its local rehearsal; nothing is sent or reviewed. A plan whose
          // family has no personal-data spec has no rehearsal, so this contract check never throws for it.
          personalSpec = familyOf(plan)?.personalData,
          rehearsal =
            plan.personalData && personalSpec ? offlineUploadRehearsal(plan, personalSpec, input.people) : undefined;
        return {
          executed: false,
          network_requests: 0,
          review_contract_supported: true,
          ...reviewedRequest(plan),
          contract_evidence: executionEvidence(plan, evidence),
          state_reads: reads.map(r => ({method: r.method, path: r.path})),
          live_permissions_verified: false,
          ...(probe ? {found_at_prepare: probe.message} : {}),
          account_capability: accountCapability,
          provider_check_available: providerValidationRequest(plan) !== undefined,
          // T2 (R25 M1): a request with no provider check says why, and that this is not AMCP's own state check.
          ...(providerValidationRequest(plan) === undefined ? {provider_check_reason: providerCheckUnavailable} : {}),
          // The request's effect class (src/effect-class.ts, RPT-06).
          effect: effectClass(plan),
          requirements: {
            deployment_writes_enabled: this.policy.allowWrites,
            operator_role: actor.role !== 'reader',
            account_write_grant_required: !switchedProviderJob(plan, this.policy),
            ...(reviewedProviderJob(plan)
              ? {
                  provider_jobs_switch: this.policy.providerJobs === true ? 'on' : 'off',
                  provider_job_authority:
                    this.policy.providerJobs === true
                      ? 'The account’s report-job grant, or while live writes are on an operator’s account write grant.'
                      : 'A reviewed write: live writes on, an operator role and the account’s write grant.',
                }
              : {}),
            ...(familyOf(plan)?.administratorRequired
              ? {
                  administrator_role_required: true,
                  administrator_role: actor.role === 'admin' && actor.testAccount !== true,
                }
              : {}),
            ...(plan.personalData
              ? {
                  personal_data_switch: 'The workspace owner turns personal-data writes on for the ad account.',
                  ...(plan.personalData.direction === 'add'
                    ? {owner_executes: 'Only the workspace owner executes an upload of people.'}
                    : {}),
                }
              : {}),
          },
          ...(rehearsal ? {offline_upload_rehearsal: rehearsal} : {}),
          next_step: 'Use prepare to verify live state and account access.',
        };
      } catch (e) {
        if (!(e instanceof MirrorError)) throw e;
        const remedy = errorRemedy(e);
        return {
          executed: false,
          network_requests: 0,
          review_contract_supported: false,
          ...reviewedRequest(plan),
          contract_evidence: executionEvidence(plan, evidence),
          error: {code: e.code, message: preciseMessage(e), details: e.details, category: remedy.category, remedy},
          live_permissions_verified: false,
        };
      }
    }
    // What the request leaves out and its provider names from the login itself (TikTok's Business Center of a catalog request) is found
    // now, before anything checks the request, and the review says so (r25-tiktok-bc-auto, owner 2026-12-01). An inspect sends nothing,
    // so it never gets here, and an execute runs a review that already holds what was found. Before the identity below, so that a
    // typed value and a found one are the same request to the guard against creating twice. What the compile could not do without
    // (`early`, above) is what is said; no provider both completes a call's arguments and resolves its request, so there is nothing to join.
    const reviewId = randomUUID(),
      resolved = await this.found(
        actor,
        plan,
        input.connection_id ?? nativeArgs.connection_id,
        callWith,
        early?.found,
        reviewId,
      ),
      found = early?.found ?? resolved;
    // What the account's stored attachments settle in the request (a creative's Page or Instagram account) is part of the request as sent: it goes
    // in before the identity below, so that a typed value and a found one are one request to the guard against creating twice.
    this.completeFromAttachments(actor, plan, input.connection_id ?? nativeArgs.connection_id);
    // The caller's request, as sent, before anything could change its body (a provider's deduplication key, the `dedupeBody` below):
    // the guard against creating twice compares the identity stored with each review, never the body of a stored plan
    // (R2.5 M2, lead re-review 2, merge join 4). It is computed here, before `dedupeBody` sets `plan.body`; what the review's own reads
    // complete in the request afterwards is taken into account below (`settled`), and that is the identity stored as `request_identity`.
    const identity = requestIdentity(plan);
    // R2.5 M2 (L1-09, Q16): a provider that declares `dedupeBody` takes the deduplication key of its own now, from the review's ID,
    // which exists before anything is read. No provider declares it (the lead's review S1-1: TikTok's was removed, because a key
    // per review switches off TikTok's own same-name refusal), so every body is still the caller's, except a TikTok Smart+ create's request_id, which the provider's `resolve` fills from the review's ID above (r25-request-id-fill). A key would go into a body of its
    // own, so the caller's arguments (which prepare_input keeps, and a later prepare starts from) stay as sent; the shape and state
    // stages and the summary see the request that will be sent, and the fingerprint below covers it.
    // Only a review's own fill may set this (r25-restate-verbatim, review S4): a request that arrives carrying it is judged as any other.
    delete plan.readRestated;
    const deduped = reviewHooks(plan.gateway)?.dedupeBody?.(plan, reviewId);
    if (deduped) plan.body = deduped;
    this.people(plan, input);
    assertLocatedShape(plan);
    familyOf(plan)?.available?.(plan);
    const secretValues = this.secrets(plan);
    const c = this.access(actor, plan, input.connection_id ?? nativeArgs.connection_id);
    // A review named here that was never sent holds no claim and needs no replacement: the prepare goes on and says it ignored it
    // (r25-field-tiktok, #13). Any other is a replacement of an uncertain review that a reconciliation found not applied (WRT-08 Stage B).
    const ignored =
        input.supersedes_review_id !== undefined
          ? this.reconciler().neverSent(actor, input.supersedes_review_id, plan, c.id)
          : undefined,
      supersedes =
        input.supersedes_review_id !== undefined && !ignored
          ? this.reconciler().replaceable(actor, input.supersedes_review_id, plan, c.id)
          : undefined;
    // A create identical to one that is uncertain or still being sent is not prepared again: it could make a second object.
    // The review it replaces is the one exception, and one that completed in the last ten minutes only warns (R2.5 M2, L5-06).
    let earlier = createsObjects(plan) ? earlierCreates(this.store, actor, plan, identity, [supersedes]) : undefined;
    if (earlier?.unresolved.length) refuseRepeatedCreate(earlier.unresolved);
    if (input.provider_check === true && !providerValidationRequest(plan))
      fail('INVALID_ARGUMENT', 'provider_check is available for ' + providerValidationScope + '.', {
        field: 'provider_check',
      });
    if (plan.personalData)
      assertPersonalDataAllowed(this.store, actor, plan, (plan.personalData as PersonalDataRecord).direction, false);
    const reads = snapshotPlans(plan, this.registry),
      state = await this.state(actor, plan, c.id, reads, true);
    familyOf(plan)?.stateChecks?.(plan, state, true);
    // The request as it will be sent (r25-auto-meta-snap, the lead's D2, the owner's floor of no duplicate writes): what the review's own reads
    // filled in after the identity above (a Page or an Instagram account from the live list, a split test's business, a catalog's
    // organization) is part of it, so a value typed and a value found are one create to the guard, whichever was prepared first. The guard
    // is asked again with that identity, and it is the one stored. A provider that declares dedupeBody has a key in its body that differs
    // for every review: it keeps the identity it had.
    const settled = earlier && !deduped ? requestIdentity(plan) : identity;
    // r25-request-id-fill (Opus review S1-1): a filled key must behave as if the caller had typed it. A replacement of an uncertain create
    // that is the same request sends the key of the review it replaces (its stored, sent body), never a new one: the first send may still
    // land, and TikTok de-duplicates by this key. A changed request is a new create and keeps its own key.
    const filled = asRecord(found?.request_id),
      body = asRecord(plan.body);
    if (supersedes && found && filled && body && body.request_id === filled.value) {
      const old = optional(this.store, actor.tenantId, 'write_review', supersedes),
        kept = asRecord(asRecord(old?.plan)?.body)?.request_id;
      if (old && identityOf(old) === settled && typeof kept === 'string') {
        plan.body = {...body, request_id: kept};
        found.request_id = {value: kept, kept: true};
        if (typeof found.message === 'string')
          found.message =
            found.message.split(String(filled.value)).join(kept) +
            ' This is a replacement of the same request, so the key is kept from the uncertain review it replaces, never a new one: if the first send still lands, TikTok makes the object once.';
      }
    }
    if (earlier && settled !== identity) {
      const again = earlierCreates(this.store, actor, plan, settled, [supersedes]);
      if (again.unresolved.length) refuseRepeatedCreate(again.unresolved);
      const known = new Set(earlier.completed.map(twin => twin.id));
      earlier = {
        unresolved: [],
        completed: [...earlier.completed, ...again.completed.filter(twin => !known.has(twin.id))],
      };
    }
    // r25-fr-gleft L2: a removal of what the provider already removed prepares nothing, as a build whose targets already have the tree does (src/service.ts
    // groupBuild). Only a call of a person or client (a plan's step or a group's part keeps its review), and never a replacement of an uncertain review.
    if (
      origin === 'standalone' &&
      input.supersedes_review_id === undefined &&
      reviewHooks(plan.gateway)?.alreadyRemoved?.(plan, state)
    )
      return {
        success: true,
        executed: false,
        no_change: true,
        summary: 'Every target is already removed, so nothing was prepared and nothing was sent.',
        meaning:
          'The provider already removed these targets (some go with their parent): there is no review to approve, and preparing the removal again changes nothing.',
      };
    // The concurrency token a route takes from the state, unless the family owns it (Tag Manager's fingerprint).
    if (!familyOf(plan)?.ownsConcurrency)
      reviewHooks(plan.gateway)?.concurrency?.(plan, state, this.delegated.data.routes);
    if (input.creative_edit_confirmed !== undefined && !familyOf(plan)?.creativeEditConfirmation?.(plan))
      fail(
        'INVALID_ARGUMENT',
        'creative_edit_confirmed is only for an X creative edit or deletion, or a TikTok Smart+ ad edit.',
      );
    // Under ask_mode `never` (coordinator decision, 2026-11-29) AMCP asks for no creative_edit_confirmed: a creative edit the family names is
    // prepared as acknowledged and executes on its own. `spending` and `every_change` keep asking for it.
    const approvalPolicy = reviewApprovalPolicy(this.store, actor.tenantId, plan.gateway, plan.accountId ?? ''),
      creativeGiven =
        input.creative_edit_confirmed === true ||
        (approvalPolicy.ask_mode === 'never' && !!familyOf(plan)?.creativeEditConfirmation?.(plan));
    const creativeImpact = shortenImpact(plan, writeImpact(plan, state, creativeGiven, c.id), creativeGiven, evidence);
    // A creative edit changes every ad that uses the creative: its provider names them, from a bounded read (WRT-05;
    // Snapchat's, whose impact lists the creatives and leaves the ads to this read).
    const affected =
      typeof creativeImpact?.provider === 'string'
        ? reviewHooks(providerById(creativeImpact.provider)?.gateway)?.affectedAds
        : undefined;
    if (
      affected &&
      creativeImpact &&
      creativeImpact.affected_ad_ids === null &&
      Array.isArray(creativeImpact.affected_creative_ids)
    )
      Object.assign(
        creativeImpact,
        await this.affectedAds(actor, plan, c.id, creativeImpact.affected_creative_ids, affected),
      );
    // The provider's resources the state names must be the account's (Snapchat's creative references).
    reviewHooks(plan.gateway)?.ownedReferences?.(plan, state, resource =>
      this.store.ownsResource(c, normalizeAccount(plan.gateway, plan.accountId!), resource),
    );
    const override = creativeGiven ? {creative_edit_confirmed: true} : {};
    // What already exists of what a create would make, frozen with the review (R2.5 M2, lead re-review N3).
    const seen: TransportResult[] = [],
      existing = await this.freezeExisting(actor, plan, c.id, seen);
    // A name the provider keeps unique and an object already holds is refused here, before anything is stored or sent (r25-name-uniqueness).
    const claimed = await this.claimedNames(actor, plan, c.id, {prefetched: seen, state});
    if (claimed && refusingHolders(claimed).length) throw nameRefusal(refusingHolders(claimed));
    const nameCheck = claimed ? nameCheckOf(claimed) : undefined;
    // A prerequisite the provider itself would refuse if wrong: proven wrong refuses here, a read that failed is undecided and said so (r25-undecided-prereq).
    const undecidedPrerequisites = await this.prerequisites(actor, plan, c.id);
    const fingerprint = sha256(
        stable({tenant: actor.tenantId, user: actor.userId, connection: c.id, plan, ...override}),
      ),
      windowMs = reviewWindowMs(plan, origin === 'group_part'),
      expiresAt = Date.now() + windowMs;
    // WRT-09 (P5's opt-in tier): a deletion on an account whose owner turned the destructive_confirmed tier on.
    const destructive = destructiveRequest(plan, state),
      destructiveTier = destructive && approvalPolicy.require_destructive_confirmation;
    const stateHash = reviewStateHash(state, reviewVolatile(plan.gateway)),
      spendPolicy = checkSpendPolicy(this.store, actor, plan, state),
      requirements = executeRequirements(
        actor,
        plan,
        this.policy,
        reviewId,
        creativeGiven,
        exceededCaps(spendPolicy),
        destructiveTier,
        state,
        approvalPolicy.ask_mode,
      );
    if (plan.personalData)
      Object.assign(requirements, {
        people: 'Send the same people again in people: the review kept only their count and digest.',
        ...(plan.personalData.direction === 'add'
          ? {
              owner_executes:
                'Only the workspace owner executes an upload of people: an operator prepares it, and the owner approves it by executing.',
            }
          : {}),
      });
    // Deletions, live publishes and stopped delivery are named, with the target's current status (WRT-05).
    const effects = writeEffects(plan, state);
    if (effects) {
      const flagged = requirements.reasons.length > 0;
      requirements.effects = effects;
      requirements.reasons = [...requirements.reasons, ...effectReasons(plan, state, effects)];
      // Under ask_mode `never` (and `spending` for a change that spends nothing) AMCP asks for nothing: the effects are told, no approval is ordered.
      const asks =
        requirements.confirmed === true ||
        ['spend_change_confirmed', 'cap_override_confirmed', 'creative_edit_confirmed', 'destructive_confirmed'].some(
          k => requirements[k] === true,
        );
      requirements.user_approval = asks
        ? 'This change ' +
          effectNames(effects).join(', ') +
          '. Show the user the target, its current status and the reasons' +
          (flagged ? ', set the flags only after they approve,' : '') +
          ' and execute only after they approve.'
        : 'This change ' +
          effectNames(effects).join(', ') +
          '. AMCP asks for no approval of it (ask_mode ' +
          approvalPolicy.ask_mode +
          '); tell the user the target, its current status and the reasons.';
    }
    // A create the provider has been seen to change although the request did not ask for it (src/known-behaviours.ts; R2.5 r25-fr-verify, the owner's friction
    // B1): one reason beside the others, so the agent, and the person approving on the website, read it before anything is sent. It asks for no flag.
    const knownBehaviour = creativeImpact?.known_behaviour;
    if (knownBehaviour)
      requirements.reasons = [
        ...requirements.reasons,
        {effect: 'status_ignored_on_create', reason: knownBehaviour.note},
      ];
    // The notices a provider's impact carries ({effect, reason, next_action?}: a create that is valid but may not do what its author expects, with the step
    // that remedies it): reasons beside the others, so the person approving on the website reads them too. They ask for no flag (r25-m13-snapchat-safety).
    const impactNotices = creativeImpact?.notices;
    if (Array.isArray(impactNotices)) requirements.reasons = [...requirements.reasons, ...impactNotices];
    // What the request left out and AMCP found (the Business Center a create goes to): one more reason beside the others, so that the
    // person approving on the website reads it too. It asks for no flag (r25-tiktok-bc-auto).
    if (typeof found?.message === 'string')
      requirements.reasons = [...requirements.reasons, {effect: 'found_automatically', reason: found.message}];
    // A claimed name that could not be checked is said so, and asks for no flag: the provider decides (r25-name-uniqueness).
    if (nameCheck?.status === 'unknown')
      requirements.reasons = [
        ...requirements.reasons,
        {effect: 'name_not_checked', reason: nameUnknownReason(nameCheck)},
      ];
    if (nameCheck?.status === 'warning')
      requirements.reasons = [
        ...requirements.reasons,
        {effect: 'name_may_clash', reason: nameWarningReason(nameCheck)},
      ];
    if (undecidedPrerequisites.length)
      requirements.reasons = [
        ...requirements.reasons,
        ...undecidedPrerequisites.map(reason => ({effect: 'prerequisite_not_checked', reason})),
      ];
    // R2.5 M3, L2-12 (the lead's decision on Q2, 2026-11-17): the provider's validate-only check also runs when the call says nothing
    // about it, the deployment's policy turns the default on and the provider declares it (Google Ads), and not when the call sends
    // `provider_check: false`. This module names no provider: the declaration is the provider's (`validation.byDefault`).
    const checkByDefault =
        input.provider_check === undefined &&
        this.policy.providerCheckByDefault === true &&
        providerValidatesByDefault(plan),
      providerCheck =
        input.provider_check === true || checkByDefault
          ? await this.providerCheck(actor, plan, c.id, reviewId, checkByDefault)
          : undefined;
    const acknowledgements = Object.keys(requirements).filter(k => requirements[k] === true && k !== 'confirmed'),
      // WRT-09: the owner's approval mode or the owner-only cap override (P5) names the website approval it needs.
      approval = approvalNotice(this.store, actor, plan, reviewId, acknowledgements, destructive);
    // The state read and the provider check were awaited, and another prepare for the same replacement may have stored its review and
    // sealed the earlier create in the meantime: two `prepare_next` calls at once on one held plan step (the P6a probe of the
    // r25-field-plan review, S3-2) both passed `replaceable` above, both stored a review, and the seal named the one stored last. The
    // rule is decided again here, with nothing awaited between it and the seal below, so the prepare that comes second finds the earlier
    // create already replaced and is refused: one replacement is stored, and the seal names it. (R2.5 M3 merge, after r25-field-tiktok's
    // `supersedes_ignored` branch, which decides the first time and is left as it is.)
    if (supersedes) this.reconciler().replaceable(actor, input.supersedes_review_id, plan, c.id);
    this.store.putDocument(actor.tenantId, 'write_review', reviewId, {
      user_id: actor.userId,
      // The person (MCP-02) and who prepared it: a standalone review is retained work in Operations (WRT-08).
      principal: principalOf(actor),
      origin,
      created_at: Date.now(),
      connection_id: c.id,
      plan,
      // The identity of the caller's request, taken before anything could change the plan's body (a provider's deduplication key), and
      // of what the review's own reads completed in it (`settled`): what the guard against creating twice compares, for this review and
      // for the later ones (src/write-duplicates.ts `identityOf`; lead re-review 2, merge join 4; the lead's D2).
      request_identity: settled,
      reads,
      state,
      state_hash: stateHash,
      fingerprint,
      expires_at: expiresAt,
      required_acknowledgements: acknowledgements,
      // Whether execute asks for `confirmed` (the ask_mode of prepare): the calls that later name this review follow it (r25-ask-mode-hints).
      confirmed_required: requirements.confirmed === true,
      // What a person approving on the website is shown (WRT-09): the reasons and effects, never the request body.
      approval_context: {reasons: requirements.reasons, effects: effects ?? null},
      ...(supersedes ? {supersedes_uncertain: supersedes} : {}),
      ...(existing ? {existing} : {}),
      ...(nameCheck ? {name_check: nameCheck} : {}),
      // What the person was shown at prepare: execute refuses once, with this review's own code, an identical create that
      // completed after it was prepared (src/write-duplicates.ts assertCreateNotRepeated). The warning covers the identical creates it
      // named: `duplicate_twins` keeps their review IDs (never shown: a colleague's review is not named), so that execute refuses one
      // that completed since (lead re-review N9).
      ...(earlier?.completed.length
        ? {
            duplicate_warning: repeatedCreateWarning(earlier.completed),
            duplicate_twins: earlier.completed.map(twin => twin.id).sort(),
          }
        : {}),
      ...override,
      ...(providerCheck ? {provider_check: providerCheck} : {}),
      // A tree the server built is prepared again by building it again from the state of then: its prepare input is the call that built it
      // (r25-fr-listings), never its thousands of operations, which a hand-sent review would refuse over 500.
      prepare_input: built?.prepareInput ?? {
        gateway: input.gateway,
        arguments: secretValues.size ? (withoutSecrets(given, secretValues) as JsonObject) : given,
        ...(input.connection_id !== undefined ? {connection_id: input.connection_id} : {}),
        ...(input.creative_edit_confirmed === true ? {creative_edit_confirmed: true} : {}),
        ...(input.evidence !== undefined ? {evidence: input.evidence} : {}),
        ...(input.personal_data !== undefined ? {personal_data: input.personal_data} : {}),
        // What the caller said of the check, either way: a re-prepare of an expired review keeps an opt-out (R2.5 M3, L2-12), and a
        // caller who said nothing is asked for nothing, so the default applies to the re-prepare as it did to the first.
        ...(typeof input.provider_check === 'boolean' ? {provider_check: input.provider_check} : {}),
      },
    });
    // PRV-05 shadow mode: a body that differs from its pinned vendor contract is recorded with the review.
    const wire = wireContractCheck(plan);
    this.store.appendAudit(actor.tenantId, reviewId, {
      event: 'write_prepared',
      request: auditedPlan(plan),
      fingerprint,
      expires_at: expiresAt,
      ...(wire?.status === 'violations' || wire?.status === 'check_failed' ? {wire_contract: wire} : {}),
    });
    if (supersedes) this.reconciler().supersede(actor, supersedes, reviewId);
    return {
      success: true,
      executed: false,
      review_id: reviewId,
      idempotency_key: reviewId,
      expires_at: new Date(expiresAt).toISOString(),
      ...askAware(
        reviewedPrepare(plan, state, evidence),
        requirements.confirmed === true || acknowledgements.length > 0,
      ),
      contract_evidence: executionEvidence(plan, evidence),
      spend_policy: spendPolicy,
      state_hash: stateHash,
      state_reads: reads.map(r => ({method: r.method, path: r.path})),
      fingerprint,
      // True only when execute_requirements lists an acknowledgement (r25-ask-mode-hints; under ask_mode `never` it asks for none).
      confirmation_required: requirements.confirmed === true || acknowledgements.length > 0,
      expires_in_seconds: windowMs / 1000,
      // A review the provider rejected is returned as before (success and the old fields), and says it cannot be executed
      // (r25-field3-errors, AMCP-03): an agent that reads only the top of the answer is no longer left with a ready review.
      ...(providerCheck?.status === 'provider_rejected' ? {executable: false} : {}),
      execute_requirements: requirements,
      ...(approval ? {approval} : {}),
      ...(supersedes ? {supersedes_uncertain: supersedes} : {}),
      ...(ignored ? {supersedes_ignored: ignored} : {}),
      ...(earlier?.completed.length ? {duplicate_warning: repeatedCreateWarning(earlier.completed)} : {}),
      // free, or unknown (the provider decides); a name an object holds never gets here (NAME_ALREADY_USED).
      ...(nameCheck ? {name_check: nameCheck} : {}),
      summary: reviewSummary(
        plan,
        state,
        storedAccountOf(this.store, actor, plan.gateway, plan.accountId, c.id),
        reads,
      ),
      ...(found ? {found_automatically: found} : {}),
      effect: effectClass(plan, state),
      ...(effects ? {effects} : {}),
      ...(creativeImpact ? {creative_impact: creativeImpact} : {}),
      ...(providerCheck
        ? {
            provider_check: {
              ...providerCheck,
              meaning:
                providerCheck.status === 'provider_validated'
                  ? 'The provider checked this request without applying it and found no error. It does not prove execute will succeed; execute still reads the state again.'
                  : providerCheck.status === 'not_run'
                    ? // R2.5 M3 round 2, S4-1: a refusal of the login or the route is not what a later prepare gets past.
                      checkRefusedForAccess(providerCheck)
                      ? 'The provider refused the validation request for this login or route (reason is the error code), so the review is prepared without that check. Nothing was rejected and nothing was applied. Preparing again will not help: execute will be refused the same way unless the access changes (the login’s permission for this account, or the route).'
                      : 'The provider could not be asked to validate this request just now (reason is the error code), so the review is prepared without that check. Nothing was rejected and nothing was applied. Prepare again to try the check again; execute still reads the state again, and the provider may still refuse the write.'
                    : // r25-gate49-findings A: an opaque refusal of a review that carries an allowlist note is the platform's answer for the account.
                      (allowlistMeaning(providerCheck, creativeImpact, effects) ??
                      'The provider rejected this request without applying it. This review cannot be executed: correct what provider_errors and field_paths name (the response holds the provider’s whole answer when it is small enough), and prepare it again.'),
            },
          }
        : {}),
    };
  }
  /** execute: the frozen review, after its owner, binding, integrity, approvals and window are checked, sent once. */
  private async executeReview({input, actor, origin}: ReviewExecution): Promise<unknown> {
    // The idempotency key is the review id; asking the client to repeat it protected nothing. A supplied key must still match.
    if (input.idempotency_key === undefined) input = {...input, idempotency_key: input.review_id};
    const removeArguments = () =>
      fail(
        'INVALID_ARGUMENT',
        'Remove arguments: execute takes review_id, idempotency_key, confirmed and, when execute_requirements lists them, spend_change_confirmed, cap_override_confirmed, creative_edit_confirmed or destructive_confirmed. The request was frozen at prepare; prepare a new review to change it.',
        {field: 'arguments', accepted: executeFields},
      );
    if (input.personal_data !== undefined)
      fail(
        'INVALID_ARGUMENT',
        'Remove personal_data: the confirmations were frozen at prepare. Execute takes the same people again in people.',
        {field: 'personal_data', accepted: executeFields},
      );
    let review;
    try {
      review = this.store.document(actor.tenantId, 'write_review', input.review_id);
    } catch (e) {
      // A review that is not there is refused for its arguments first, as it always was.
      if (input.arguments !== undefined) removeArguments();
      throw e;
    }
    // An upload of people is prepared by an operator and approved by the owner executing it (personal-data policy,
    // rule 3): the workspace owner may execute a personal-data review another member prepared. Likewise a review beyond
    // a spending cap, which only the owner executes (WRT-09, owner decision P5). No other review moves.
    if (
      review.user_id !== actor.userId &&
      !(
        (review.plan?.personalData || review.required_acknowledgements?.includes?.('cap_override_confirmed')) &&
        workspaceOwner(this.store, actor)
      )
    )
      throw new MirrorError('FORBIDDEN', 'The review belongs to a different actor.', {}, 403);
    // Only a review that holds a secret-like value takes arguments, and only for that value (src/secret-fields.ts). It is decided once the
    // review is found and is the caller's, so that a member of the workspace who is not its owner learns from the refusal nothing of whether
    // it holds a value (S4-3 of the lead's review).
    if (input.arguments !== undefined && !review.plan?.heldSecrets) removeArguments();
    // A review a campaign plan retired (it went on from it: amended, prepared again, cancelled or continued; r25-field3-errors, the third re-review P2 and
    // C1) is never executed, by anyone, whether or not the owner's policy is on: refused before anything is claimed or sent.
    if (review.retired) retiredRefusal(review.retired, input.review_id);
    const plan = review.plan as CompiledRequest;
    assertWriteShape(plan);
    rejectedByProvider(review, actor);
    // Repeating the review's own gateway/connection is harmless; a different one would silently change the request.
    if (
      (input.gateway !== undefined && input.gateway !== plan.gateway) ||
      (input.connection_id !== undefined && input.connection_id !== review.connection_id)
    )
      fail(
        'INVALID_ARGUMENT',
        'This review is bound to gateway ' +
          plan.gateway +
          ' and connection ' +
          review.connection_id +
          '; the ' +
          (input.gateway !== undefined && input.gateway !== plan.gateway ? 'gateway' : 'connection_id') +
          ' sent differs. Omit gateway and connection_id (repeating the same ones is accepted), or prepare a new review to use another.',
        {
          field: input.gateway !== undefined && input.gateway !== plan.gateway ? 'gateway' : 'connection_id',
          gateway: plan.gateway,
          connection_id: review.connection_id,
          accepted: executeFields,
        },
      );
    await this.renewFirst(actor, review.connection_id, () => this.access(actor, plan, review.connection_id));
    this.ownershipNotSent(actor, review, () => this.access(actor, plan, review.connection_id));
    if (input.idempotency_key !== input.review_id)
      fail('IDEMPOTENCY_REQUIRED', 'Use the exact idempotency_key returned by prepare.');
    // The account's ask_mode waives the acknowledgements AMCP no longer demands (r25-approval-modes); every check below, and the call a
    // plan's step makes, reads the filled input. The floors (caps, the owner's deletion switch, duplicates, read-back, audit) are not input.
    input = askModeFill(
      this.store,
      actor.tenantId,
      plan.gateway,
      plan.accountId ?? '',
      review.required_acknowledgements,
      input,
      review.creative_edit_confirmed === true,
    );
    // The state the review froze (R2.5 field fix r25-field-pausedspend): the first look, before anything is read again. A parent that read
    // PAUSED then and reads otherwise now is stopped at the state check in `submit` (STATE_CHANGED), before anything is claimed or sent.
    // r25-askmode-parity: an acknowledgement this review did not list is a stale review, never a bare missing flag (every check below that asks for one).
    const listedOnly = <T>(check: () => T): T =>
      listedFlagsOnly(
        review,
        input.review_id,
        () => this.again(actor, review),
        check,
        () => writeClaimed(this.store, actor.tenantId, input.review_id),
      );
    listedOnly(() => authorizeExecution(actor, plan, {...input, dry_run: false}, this.policy, true, review.state));
    assertWritesNotPaused(this.store, actor.tenantId, pauseEffect(plan));
    if (review.creative_edit_confirmed === true && input.creative_edit_confirmed !== true)
      listedOnly(() =>
        fail(
          'CREATIVE_EDIT_CONFIRMATION_REQUIRED',
          'This review permits a potentially destructive creative edit. Also provide creative_edit_confirmed=true to execute.',
        ),
      );
    if (input.creative_edit_confirmed === true && review.creative_edit_confirmed !== true)
      fail('REVIEW_CHANGED', 'Prepare a new review to acknowledge creative-edit risk. Execute cannot add an override.');
    const fingerprint = sha256(
      stable({
        tenant: actor.tenantId,
        user: review.user_id,
        connection: review.connection_id,
        plan,
        ...(review.creative_edit_confirmed === true ? {creative_edit_confirmed: true} : {}),
      }),
    );
    if (fingerprint !== review.fingerprint)
      fail('REVIEW_CHANGED', 'The stored reviewed request failed its integrity check.');
    const replayed = this.previousOutcome(actor, input, plan, fingerprint);
    if (replayed) return replayed;
    // Maker-checker (CMP-05): while the owner requires a distinct approver, a step of a plan that changes spending or
    // activates a launch executes only through its plan (execute_next or run), which checks another person's current
    // approval; a direct execute would skip it. Checked before anything is claimed or sent; the review stays valid. A plan's own call (its
    // origin is plan) and the parts a group's execute sends (group_part: the group was checked once, as a whole) are the plan's; only a call
    // that came in as a standalone one is checked.
    if (origin === 'standalone') assertExecutesThroughItsPlan(this.store, actor, input.review_id);
    familyOf(plan)?.available?.(plan);
    if (review.expires_at <= Date.now())
      fail(
        'REVIEW_EXPIRED',
        'Nothing was submitted. Prepare the same request again and review it.',
        this.again(actor, review),
      );
    // WRT-09 (owner decisions P1 and P5; both settings opt-in): the destructive tier's acknowledgement and, under an
    // approval mode, a person's website approval of this exact review. Checked after expiry (an expired review is prepared again, not
    // approved) and before anything is claimed or sent; the review stays valid.
    const approved = listedOnly(() => assertExecutionApproval(this.store, actor, review, input.review_id, input));
    if (approved)
      this.store.appendAudit(actor.tenantId, input.review_id, {
        event: 'write_approval_presented',
        approver: approved.approver,
        approver_is_owner: approved.approver_is_owner === true,
        approved_at: approved.approved_at,
        ...(approved.plan_id ? {covered_by_plan: approved.plan_id} : {}),
        actor: actor.userId,
      });
    // A personal-data review kept only counts and a digest: the people come again, hashed again in memory, and must be
    // the reviewed ones. The switch is read again: turning an account off stops reviews already prepared.
    const record = plan.personalData as PersonalDataRecord | undefined;
    let sent = plan,
      echoes: ReadonlySet<string> = new Set();
    if (record) {
      const spec = familyOf(plan)?.personalData;
      if (!spec)
        fail(
          'WRITE_CONTRACT_UNAVAILABLE',
          'This review sends data about people, and no reviewed family takes it now. Nothing was submitted.',
        );
      assertPersonalDataAllowed(this.store, actor, plan, record.direction, true);
      if (input.people === undefined)
        fail(
          'PERSONAL_DATA_REQUIRED',
          'Send the same people again in people: the review kept only their count and digest.',
          {reviewed: record.counts},
        );
      const batch = hashPeople(input.people, spec, record.direction);
      if (batch.record.digest !== record.digest)
        fail(
          'PERSONAL_DATA_CHANGED',
          'These people are not the reviewed ones: their hashed batch gives another digest. Nothing was submitted; send the same people, or prepare a new review.',
          {reviewed: record.counts, sent: batch.record.counts},
        );
      sent = {...plan, body: spec.body(plan, batch.rows)};
      // Click, transaction and event IDs are sent as they are; a reply or an error that echoes them is scrubbed.
      echoes = sentIdentifiers(spec, batch);
    } else if (input.people !== undefined)
      fail('INVALID_ARGUMENT', 'people is only for a review that sends data about people.', {
        field: 'people',
        accepted: executeFields,
      });
    // A review that holds a secret-like value kept its digest only: the value comes again, is matched by its digest, goes into the request
    // that is sent and nowhere else, and a reply or an error that echoes it is scrubbed of it (src/secret-fields.ts).
    let secrets: ReadonlySet<string> = new Set();
    if (plan.heldSecrets) {
      const taken = this.heldValues(plan, input, review);
      sent = {...sent, body: {...object(sent.body), ...taken.values}};
      secrets = taken.secrets;
    }
    // Reviews of one target execute one at a time (WRT-04): the later one reads the state again after the earlier one
    // was sent, so it is refused as STATE_CHANGED instead of being sent against state that already changed.
    const locks = this.targetLocks(actor, review, plan),
      lockOwner = randomUUID();
    await this.lockTargets(locks, lockOwner, input.review_id);
    try {
      // A second execute of this same review that waited for the lock replays what the first one recorded.
      const settled = locks.length ? this.previousOutcome(actor, input, plan, fingerprint) : undefined;
      if (settled) return settled;
      return await this.submit(
        actor,
        input,
        review,
        plan,
        sent,
        record,
        echoes,
        secrets,
        fingerprint,
        () => {
          if (locks.length && !this.store.renewLocks(locks, lockOwner, targetLockMs))
            fail('STATE_BUSY', targetBusy, {review_id: input.review_id, retry_after_ms: 2000});
        },
        origin,
      );
    } finally {
      this.store.releaseLocks(locks, lockOwner);
    }
  }
  /**
   * The details of a refusal that sent nothing, naming the call that sends the request again (r25-field3-errors, the third re-review N3-c): the plan's own call
   * when a campaign plan holds the review (as its status names it: planRefusalCall), never a standalone prepare, which would make a review no step holds;
   * otherwise the standalone prepare of the original request (`expiredNext`).
   */
  private again(actor: Actor, review: JsonObject, stateChanged = false): JsonObject {
    const call = planRefusalCall(
      this.store,
      actor.tenantId,
      String(review.id),
      review,
      stateChanged ? 'unsubmitted' : 'expired',
    );
    return call === undefined ? expiredNext(review, stateChanged) : call === null ? {} : {next_call: call};
  }
  /** A completed claim of this review replays its receipt; a pending or uncertain one is never sent again. */
  private previousOutcome(
    actor: Actor,
    input: JsonObject,
    plan: CompiledRequest,
    fingerprint: string,
  ): JsonObject | undefined {
    const previous = this.store.db
      .prepare('SELECT state,result,fingerprint FROM idempotency WHERE tenant_id=? AND key=?')
      .get(actor.tenantId, input.idempotency_key) as JsonObject | undefined;
    if (!previous) return undefined;
    if (previous.fingerprint !== fingerprint) fail('IDEMPOTENCY_CONFLICT', 'The key is bound to another request.');
    if (previous.state === 'complete') {
      const saved = {...JSON.parse(previous.result), replayed: true};
      return this.delivered(plan, saved, actor.tenantId, input.review_id);
    }
    if (previous.state === 'rejected')
      fail(
        'WRITE_REJECTED',
        'The provider refused this review without applying it, so it is never sent again. Correct the request and prepare a new review.',
        {submission: 'rejected', review_id: input.review_id, key_retired: true},
      );
    fail(
      'WRITE_OUTCOME_UNCERTAIN',
      'This review was already submitted. Inspect provider state; do not retry with a new key.',
    );
  }
  /**
   * What a review's execution must not share with another execution at the same time: each state read it compares
   * on its connection and account, or its own request target when it reads nothing generic. A read is identified by
   * what it selects, not by which fields it projects (a `fields` list, a Google query's SELECT list), so two reviews
   * that read the same record never send concurrently, whichever fields each one changes.
   */
  private targetLocks(actor: Actor, review: JsonObject, plan: CompiledRequest): string[] {
    if (!serializeTargets()) return [];
    const scope = {
        tenant: actor.tenantId,
        connection: review.connection_id,
        account: normalizeAccount(plan.gateway, plan.accountId ?? ''),
      },
      reads: CompiledRequest[] = Array.isArray(review.reads) ? review.reads : [];
    const selects = (body: unknown) => {
      const query = object(body).query;
      return typeof query === 'string'
        ? {...object(body), query: query.replace(/^\s*SELECT\s.+?\sFROM\s/is, 'FROM ')}
        : body;
    };
    const targets = reads.length
      ? reads.map(r => {
          const {fields: _projection, ...query} = object(r.query);
          return {method: r.method, path: r.path, query, body: selects(r.body) ?? null};
        })
      : [{method: plan.method, path: plan.path}];
    return [...new Set(targets.map(t => 'write-target:' + sha256(stable({...scope, ...t}))))].sort();
  }
  /** Waits a bounded time for every target lock at once, or refuses with STATE_BUSY before anything is claimed. */
  private async lockTargets(locks: string[], owner: string, reviewId: string): Promise<void> {
    const deadline = Date.now() + targetWaitMs();
    while (!this.store.acquireLocks(locks, owner, targetLockMs)) {
      if (Date.now() >= deadline) fail('STATE_BUSY', targetBusy, {review_id: reviewId, retry_after_ms: 2000});
      await pause(100);
    }
  }
  /**
   * The state of an execute, read again before anything is claimed. A read refused for a cooldown, an exhausted request budget or an
   * open circuit (the transport refuses before it sends) sent no write and claimed nothing, so the refusal says so: the review
   * stays valid, and the same one executes when the cause clears (S3-2 of the lead's review). A plan step waits on this mark instead
   * of failing; under AMCP_PROVIDER_PACING_MODE=enforce it is the usual refusal, since a block announced after a review was prepared
   * refuses the read of its execute. Any other refusal of the read keeps what it was.
   */
  private async currentState(
    actor: Actor,
    plan: CompiledRequest,
    review: JsonObject,
    reviewId: string,
  ): Promise<unknown[]> {
    try {
      return await this.state(actor, plan, review.connection_id, review.reads);
    } catch (e) {
      throw e instanceof MirrorError && refusedBeforeSending.includes(e.code)
        ? notSent(e, reviewId)
        : this.ownershipRefused(actor, review, e);
    }
  }
  /**
   * An execute refused for ownership before anything is claimed (r25-snap-ownership, friction 5): the review stays valid, so the refusal says nothing
   * was sent, names the review and the time it may still be executed, and the call that executes it again once the ownership read has run. AMCP never
   * renews ownership or retries an execute itself; the next execute runs every check again. Every other refusal passes unchanged.
   */
  private ownershipNotSent<T>(actor: Actor, review: JsonObject, run: () => T): T {
    try {
      return run();
    } catch (e) {
      throw this.ownershipRefused(actor, review, e);
    }
  }
  private ownershipRefused(actor: Actor, review: JsonObject, e: unknown): unknown {
    if (!(e instanceof MirrorError) || e.code !== 'RESOURCE_SCOPE_REQUIRED') return e;
    const id = String(review.id),
      held = planRefusalCall(this.store, actor.tenantId, id, review, 'unsubmitted') !== undefined,
      marked = notSent(e, id) as MirrorError;
    return new MirrorError(
      marked.code,
      e.localization?.key ?? e.message,
      {
        ...marked.details,
        review_executable_until: new Date(Number(review.expires_at)).toISOString(),
        // A step of a campaign plan is executed through its plan, which its own refusals name.
        ...(held
          ? {}
          : {execute_call: {tool: 'amcp_write', arguments: {action: 'execute', review_id: id, idempotency_key: id}}}),
      },
      e.status,
      e.retryable,
      e.localization?.values,
    );
  }
  private async submit(
    actor: Actor,
    input: JsonObject,
    review: JsonObject,
    plan: CompiledRequest,
    sent: CompiledRequest,
    record: PersonalDataRecord | undefined,
    // Identifying values this request sends as they are, scrubbed from a reply or an error that echoes them (DOC-02).
    echoes: ReadonlySet<string>,
    // The secret-like values it sends (src/secret-fields.ts), scrubbed from a reply or an error the same way.
    secrets: ReadonlySet<string>,
    fingerprint: string,
    keepTargets: () => void,
    origin: WriteOrigin,
  ): Promise<unknown> {
    // Reproject saved envelopes as well: a still-valid review prepared before an
    // upgrade must not conflict solely because its stored envelope was wider.
    // X creative discovery already returns its own validated resource projection.
    const expectedState = familyOf(plan)?.stateAsRead
      ? review.state
      : review.state.map((value: unknown, i: number) => normalizeSnapshot(review.reads[i], value));
    // The roles of the reads name which changed path belongs to which read only where the state has one entry per read
    // (the generic state). A family that keeps its own state, a state kept as it was read, or an owned state read first and
    // the provider's own second, puts several reads in one entry: the first subscript of a path then says nothing about its
    // read, and every path is a target (lead review S1-1). Decided before the state is read again, which may add reads.
    const readsOfState: unknown[] | undefined =
      !familyOf(plan)?.state &&
      !familyOf(plan)?.stateAsRead &&
      !reviewHooks(plan.gateway)?.ownState?.claims(plan) &&
      Array.isArray(review.reads) &&
      review.state.length === review.reads.length
        ? [...review.reads]
        : undefined;
    // Both sides are hashed with the table of the provider whose reviewed state this is (R2.5 M1, review.volatile).
    const volatile = reviewVolatile(plan.gateway),
      current = await this.currentState(actor, plan, review, input.review_id as string),
      expectedHash = reviewStateHash(expectedState, volatile),
      actualHash = reviewStateHash(current, volatile);
    const creativeImpact = shortenImpact(
      plan,
      writeImpact(plan, current, review.creative_edit_confirmed === true, review.connection_id),
      review.creative_edit_confirmed === true,
      // A review prepared with evidence "full" keeps the whole impact at execute too.
      review.prepare_input?.evidence === 'full' ? 'full' : 'ref',
    );
    if (actualHash !== expectedHash) {
      // The provider's table drops from the diff what it drops from the hash (R2.5 M1), so `changed_fields` names exactly
      // what made the hashes differ. It is computed once: `material` and `recurring_paths` are built from it.
      const changed = changedStateFields(expectedState, current, volatile),
        // The paths that changed in this provider's recent refusals too: left out when the audit cannot be read.
        recurring = recurringStatePaths(this.store, actor.tenantId, plan.gateway, changed, {review: input.review_id});
      // R25 M1 (L5-04, T2): the refusal says which of the changed fields matter (`material`), which of them changed in
      // the provider's recent refusals too (`recurring_paths`), and hands back the call that prepares the same request
      // again. The check is as strict as it was: every changed path still refuses, nothing is claimed or sent, and no
      // flag or retry exists. Preparing again is a call for the agent and the user to make.
      fail(
        'STATE_CHANGED',
        'The provider configuration changed after preparation. Prepare and review a fresh request.',
        {
          expected_state_hash: expectedHash,
          actual_state_hash: actualHash,
          changed_fields: changed,
          // Raised before anything is claimed or sent: the mark the remedy and the plan engine test (lead review S2-2).
          submission: 'not_sent',
          // The provider, so that the audit of refusals can tell its refusals from another provider's.
          gateway: plan.gateway,
          ...surfacedMaterial(materialFields(changed, readsOfState)),
          ...(recurring ? {recurring_paths: recurring} : {}),
          ...this.again(actor, review, true),
        },
      );
    }
    familyOf(plan)?.stateChecks?.(plan, current, false);
    await this.renewFirst(actor, review.connection_id, () => this.access(actor, plan, review.connection_id));
    await this.namesStillFree(actor, plan, review);
    const c = this.ownershipNotSent(actor, review, () => this.access(actor, plan, review.connection_id)),
      auth = await this.credentials.get(c);
    this.ownershipNotSent(actor, review, () => this.access(actor, plan, review.connection_id));
    // A reference a creative update changes (a lead form, top-snap media) is re-proven from the account's list when its observation lapsed inside a group.
    await this.renewing(actor, review.connection_id, () =>
      reviewHooks(plan.gateway)?.ownedReferences?.(plan, current, resource =>
        this.store.ownsResource(c, normalizeAccount(plan.gateway, plan.accountId!), resource),
      ),
    );
    if (review.expires_at <= Date.now())
      fail(
        'REVIEW_EXPIRED',
        'The review expired during state verification. Nothing was submitted; prepare it again.',
        this.again(actor, review),
      );
    familyOf(plan)?.available?.(plan);
    familyOf(plan)?.beforeSubmit?.(plan, current, auth);
    if (record) assertPersonalDataAllowed(this.store, actor, plan, record.direction, true);
    const submittedAt = Date.now(),
      actorBinding = this.store.bindJobActor(actor, input.review_id),
      family = familyOf(plan),
      submission = {
        store: this.store,
        tenantId: actor.tenantId,
        reviewId: input.review_id as string,
        connection: c,
        auth,
        state: current,
        submittedAt,
      };
    // WRT-09 (owner decision P5, always on): beyond a cap under `confirm`, only the workspace owner executes, or the owner
    // approved this exact review on the website. Checked with the caps exceeded now; nothing is reserved, claimed or
    // sent. The acknowledgement is still needed as well.
    if (input.cap_override_confirmed === true)
      assertCapOverrideOwner(
        this.store,
        actor,
        plan,
        exceededCaps(checkSpendPolicy(this.store, actor, plan, current)),
        input.review_id,
        Array.isArray(review.required_acknowledgements) &&
          review.required_acknowledgements.includes('cap_override_confirmed'),
      );
    // RPT-06: a provider job is counted and retained with a receipt keyed by its review, recorded with the claim, before
    // anything is sent; a job family without its own provider quota check is admitted against the deployment-wide
    // hourly bound first (PROVIDER_JOB_QUOTA claims and sends nothing).
    const job = reviewedProviderJob(plan);
    const claim = this.store.transaction(() => {
      // A review a campaign plan retired while this execute waited (for its target, the state read, the credentials) is never sent (r25-field3-errors, the
      // fourth check F2): the check at the top of the execute is long past, and the plan went on from the review in between, when it held no claim. The mark is read
      // again in the transaction that takes the claim. The plan's retirement is a transaction of its own, and both begin immediate, so one of them comes first and
      // the other sees it: a claim the plan found keeps the review out of its retirement, and a mark found here keeps it out of the claim.
      const retired = this.store.document(actor.tenantId, 'write_review', input.review_id as string).retired;
      if (retired) retiredRefusal(retired, input.review_id as string);
      // r25-askmode-parity: a cap another review crossed since prepare is a stale review, not a bare missing flag.
      listedFlagsOnly(
        review,
        input.review_id,
        () => this.again(actor, review),
        () =>
          checkSpendPolicy(this.store, actor, plan, current, input.review_id, input.cap_override_confirmed === true),
      );
      const claim = this.store.claim(actor.tenantId, input.idempotency_key, fingerprint);
      if (claim.fresh) {
        // R2.5 M2 (lead review S2-1): an identical create that is unresolved, or completed since this review was prepared, is
        // refused here, in the transaction that took the claim: a refusal rolls the claim back, so nothing is claimed or sent,
        // and two executes cannot both pass (the store's transactions begin immediate, so other processes wait too).
        assertCreateNotRepeated(this.store, actor, plan, review, input.review_id, this.again(actor, review, true));
        // R2.5 M2 (lead review S3-4): the write is watched from its claim, so that a crash or a deploy that leaves the claim
        // pending still gets its automatic check (due at claim + 10 minutes). It is dropped when the write settles.
        watchWrite(this.store, actor.tenantId, input.review_id, actorBinding);
        family?.admit?.(plan, submission);
        if (job) {
          if (!family?.admit) admitProviderJob(this.store, plan.gateway, plan.accountId ?? '');
          beginProviderJob(this.store, actor.tenantId, {
            id: input.review_id,
            gateway: plan.gateway,
            account_id: plan.accountId ?? '',
            connection_id: c.id,
            actor: actor.userId,
            source: 'reviewed',
            family: family?.name,
            review_id: input.review_id,
          });
        }
      }
      return claim;
    });
    if (!claim.fresh) {
      const saved = {...object(claim.result), replayed: true};
      return this.delivered(plan, saved, actor.tenantId, input.review_id);
    }
    let completed = false,
      dispatched = false;
    try {
      // The mode that applied is stated in the audit and in the answer, next to approval_mode (r25-approval-modes).
      const applied = reviewApprovalPolicy(this.store, actor.tenantId, plan.gateway, plan.accountId ?? '');
      this.store.appendAudit(actor.tenantId, input.review_id, {
        event: 'write_started',
        ask_mode: applied.ask_mode,
        approval_mode: applied.approval_mode,
        request: auditedPlan(plan),
        fingerprint,
        before_state: auditedState(plan, current),
      });
      const response = await this.request(
        actor,
        plan,
        sent,
        c,
        auth,
        () => {
          // Admission may wait. Authority is checked again after that wait, immediately before the unsent write.
          keepTargets();
          assertWritesNotPaused(this.store, actor.tenantId, pauseEffect(plan));
          // The state read again, which the state check above has shown to be the reviewed one (R2.5 field fix r25-field-pausedspend).
          // r25-askmode-parity: a flag the state read again needs and the review did not list is a stale review (nothing is sent either way).
          listedFlagsOnly(
            review,
            input.review_id,
            () => this.again(actor, review),
            () => authorizeExecution(actor, plan, {...input, dry_run: false}, this.policy, true, current),
          );
          if (record) assertPersonalDataAllowed(this.store, actor, plan, record.direction, true);
          if (review.expires_at <= Date.now())
            fail(
              'REVIEW_EXPIRED',
              'The review expired before dispatch. Nothing was submitted.',
              this.again(actor, review),
            );
          listedFlagsOnly(
            review,
            input.review_id,
            () => this.again(actor, review),
            () =>
              this.store.transaction(() => {
                checkSpendPolicy(
                  this.store,
                  actor,
                  plan,
                  current,
                  input.review_id,
                  input.cap_override_confirmed === true,
                );
              }),
          );
        },
        () => {
          dispatched = true;
        },
      );
      this.delegated.validateResponse(plan, response.data, response.status);
      const result = writeOutcome(response, plan, current);
      // A platform may echo a person's value back; nothing of it is kept or returned.
      if (record) result.data = scrubPeople(result.data, echoes);
      if (secrets.size) {
        result.data = scrubSecrets(result.data, secrets) as typeof result.data;
        // The failures of a partial outcome are built from the same response, kept beside its data and returned with it (S4-7 of the lead's review).
        if (result.failures !== undefined)
          result.failures = scrubSecrets(result.failures, secrets) as typeof result.failures;
      }
      const outcome: JsonObject = {
        ...result,
        review_id: input.review_id,
        action: plan.action,
        fingerprint,
        ask_mode: applied.ask_mode,
        approval_mode: applied.approval_mode,
        ...(creativeImpact ? {creative_impact: creativeImpact} : {}),
      };
      // A tree the server built answers by the count of its results, as the group's receipt does: its outcome is kept, replayed and audited whole.
      if (plan.treeBuild && object(outcome.data) && Array.isArray(outcome.data.results))
        outcome.data = {results: outcome.data.results.length};
      this.store.transaction(() => {
        if (result.success === true) new ScopeGuard(this.registry, this.store).observeCreated(plan, c, response.data);
        // A family keeps what the response gives it, such as a report job's receipt (kept even for a failed job, which
        // must still never be resubmitted).
        family?.retain?.(plan, response, result, submission);
        // A job the provider did not clearly accept stays uncertain: the family's own record refuses a resubmission.
        if (job)
          settleProviderJob(this.store, actor.tenantId, input.review_id, result.success ? 'accepted' : 'uncertain');
        if (result.success === true) {
          // The queued read-back is the safety net of the inline one (R2.5 r25-fr-verify): a standalone execute, or a group, reads back itself for up to
          // `inlineVerifyMs`, so the job waits that long and a second, so that the worker does not read the same resources at the same time (a group moves
          // the jobs of its parts again once its last part is sent: src/service.ts). A verified receipt is cached for 10 s.
          const job = this.store.enqueue(
            actor.tenantId,
            'write_verification',
            {review_id: input.review_id, actor_binding: actorBinding},
            Date.now() + (origin !== 'plan' && this.policy.inlineVerifyMs ? this.policy.inlineVerifyMs + 1000 : 0),
          );
          outcome.verification = {
            status: 'queued',
            job_id: job,
            next_call: {tool: 'amcp_campaign', arguments: {action: 'verify', review_id: input.review_id}},
          };
        }
        this.store.complete(actor.tenantId, input.idempotency_key, outcome);
        unwatchWrite(this.store, actor.tenantId, input.review_id);
        this.store.appendAudit(actor.tenantId, input.review_id, {event: 'write_completed', outcome});
      });
      completed = true;
      // Retain accepted outcomes first, then withhold delivery if this caller lost access.
      this.authority(actor, plan, plan, c, auth)();
      if (family?.deliver) {
        this.access(actor, plan, review.connection_id);
        return this.delivered(plan, outcome, actor.tenantId, input.review_id);
      }
      return outcome;
    } catch (e) {
      const code = e instanceof MirrorError ? e.code : 'INTERNAL_ERROR';
      // A refusal raised before the request left AMCP sent nothing (owner decision D12): the claim and the day's spend
      // reservation are released and the same review may be executed again inside its window. Once the request was
      // dispatched the outcome stays uncertain, and the reservation stays taken: a write that failed in transport may
      // still have reached the provider, and releasing it would let repeated failures walk past the daily cap.
      const unsent =
        !completed &&
        !dispatched &&
        releaseUnsentClaims() &&
        this.store.transaction(() => {
          const released = this.store.release(actor.tenantId, input.idempotency_key, fingerprint, {
            code,
            // Names the review, so an over-cap confirmation recorded before this refusal is not read as an execution.
            review_id: input.review_id,
            gateway: plan.gateway,
            account_id: plan.accountId ?? null,
            connection_id: c.id,
          });
          // The claim is gone, and so is the watch it queued (R2.5 M2, lead review S3-4). The seal a replacement put on the review it
          // replaces is NOT lifted by this release (lead re-review N4, decided 2026-11-17): a pause or a rate limit refused the write before
          // it was sent, the replacement is still alive, and the same review executes again after the cooldown without the old write
          // being settled again. The seal ends when the replacement is rejected, or when it expires with no claim (found by a status or
          // by the next check that reads the old review).
          if (released) unwatchWrite(this.store, actor.tenantId, input.review_id);
          return released;
        });
      // A definitive refusal the family proves applied nothing (CMP-04) is rejected, not uncertain: the key is retired
      // and the reservation released (D12). A lost response, timeout, rate limit or 5xx never qualifies.
      const rejected =
        !completed &&
        !unsent &&
        dispatched &&
        nonAppliedRejection(plan, e, family) &&
        this.store.transaction(() => {
          const retired = this.store.rejected(
            actor.tenantId,
            input.idempotency_key,
            fingerprint,
            {
              code,
              review_id: input.review_id,
              gateway: plan.gateway,
              account_id: plan.accountId ?? null,
              connection_id: c.id,
              http_status: Number((e as MirrorError).details.http_status),
            },
            // What the provider named, for the journal and not the audit (r25-field3-errors, AMCP-03): a journal re-checks every row
            // and keeps no trigger.
            {provider_errors: (e as MirrorError).details.provider_errors},
          );
          if (retired) {
            unwatchWrite(this.store, actor.tenantId, input.review_id);
            this.liftRejectedSeal(actor, review, input.review_id);
          }
          return retired;
        });
      if (!completed && !unsent && !rejected) {
        this.store.uncertain(actor.tenantId, input.idempotency_key);
        // R2.5 M2 (L5-05, L3-13; owner 2026-11-15: "reconcile them automatically"): the worker reads the provider for this
        // write at its claim time plus 60 s (src/write-reconcile-job.ts): the watch its claim queued is moved up. It reads
        // only and never decides the outcome. The claim is already uncertain, so a failure to queue the check never changes
        // what the caller is told: the person's own `reconcile` stays available, and the audit says the check was not queued.
        try {
          this.store.transaction(() => queueReconcile(this.store, actor.tenantId, input.review_id, actorBinding));
        } catch (queueError) {
          try {
            this.store.appendAudit(actor.tenantId, input.review_id, {
              event: 'write_reconcile_not_queued',
              code: queueError instanceof MirrorError ? queueError.code : 'INTERNAL_ERROR',
              gateway: plan.gateway,
              account_id: plan.accountId ?? null,
              connection_id: c.id,
            });
          } catch {
            // The audit is the best the caller's answer can carry: it never changes what the caller is told.
          }
        }
      }
      // RPT-06: an unsent job leaves no receipt (the same review may run again); a sent one is rejected or uncertain.
      if (job && !completed) {
        if (unsent) this.store.deleteDocument(actor.tenantId, 'provider_job', input.review_id);
        else
          settleProviderJob(this.store, actor.tenantId, input.review_id, rejected ? 'rejected' : 'uncertain', {code});
      }
      // Scoped like write_not_sent, so a member with access to the account sees it in Activity (WRT-08). A rejected
      // write has its own write_rejected audit (Store.rejected) and is never uncertain.
      if (!unsent && !rejected)
        this.store.appendAudit(actor.tenantId, input.review_id, {
          event: completed ? 'write_result_withheld' : 'write_uncertain',
          code,
          gateway: plan.gateway,
          account_id: plan.accountId ?? null,
          connection_id: c.id,
        });
      const raised = family?.safeError ? family.safeError(e, plan) : e,
        // Uncertain writes name their read-only status call (WRT-08); a rejected one is settled and names its retired key.
        safe = unsent
          ? notSent(raised, input.review_id)
          : rejected
            ? rejectedError(raised, input.review_id)
            : completed
              ? raised
              : uncertainNext(raised, input.review_id);
      // The provider's sentence is read again from the scrubbed body it came from and cut after, never cut before its scrub (S1-3 of the lead's second review).
      throw secrets.size
        ? scrubSecretError(
            record ? scrubError(safe, echoes) : safe,
            secrets,
            body => providerRefusal(plan.gateway, body).text,
          )
        : record
          ? scrubError(safe, echoes)
          : safe;
    }
  }
}
