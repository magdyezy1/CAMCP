import {randomUUID} from 'node:crypto';
import {MirrorError} from './errors.js';
import type {Store} from './store.js';
import type {Actor, CompiledRequest, JsonObject} from './types.js';
import {fingerprint} from './workspace-core.js';
import {observedHash} from './write-verification.js';
import {checkGroupSpendPolicy, describeExceeded} from './spend-policy.js';
import {assertWritesNotPaused} from './owner-operations.js';
import {groupPartSeconds, retiredRefusal} from './write-common.js';
import {
  approvalNotice,
  askModeFill,
  assertCapOverrideOwner,
  assertGroupApproval,
  unlistedFlagRefusal,
  type AskMode,
} from './write-approval.js';
import {providerRejection} from './provider-validation.js';
import {repeatedGroupWarning} from './write-duplicates.js';
import {writeClaim, writeClaimed} from './job-repository.js';
import {groupLock, groupProgress, groupResumable} from './write-record-repository.js';
import {planRefusalCall, type WriteOrigin} from './write-records.js';
// The record list a provider's request is split along (ARC-01 phase B, wave 4c: its adapter's `writes.batch`).
import {providerHooks} from './provider-hooks.js';
import {builtInputs} from './built-requests.js';
import {refuseViolations} from './violation-set.js';
import {reviewWindowSeconds} from './review-window.js';

/**
 * One approval for a request longer than one native call allows (the owner's item 4, 2026-09-29): Google Ads
 * mutations and Snapchat entity batches take at most 25 records per reviewed call, so 84 negative keywords took four
 * reviews. A longer list is now split into parts of 25. Each part is an ordinary review, with its own state reads,
 * state hash, idempotency key, spending check and read-back; the group adds only the single approval. Execution runs
 * the parts in order and stops at the first that does not succeed: a part whose outcome is uncertain is never sent
 * again, and the parts after it are not sent. The group has its own idempotency record, so a completed group replays
 * its receipt and an interrupted one is never re-sent.
 */
/**
 * What makes two reasons of a group's parts one: a flag, or an effect (the first part's target is shown for an effect reason). A name reason (a
 * warning or an unchecked name) names its own holders, so each different sentence is kept (r25-name-uniqueness, review S4-2).
 */
export const groupReasonKey = (r: JsonObject): string =>
  String(r.flag ?? 'effect:' + r.effect + (/^name_/.test(String(r.effect)) ? ':' + String(r.reason) : ''));
export const groupPartSize = 25;
export const groupMaxParts = 40;
/**
 * A group whose parts the service built, not sliced (src/google-listing-group-build.ts, r25-fr-listings; the owner's friction report A2): one part for
 * each target, each the arguments of an ordinary tree review that the build wrote from the trees it read. A tree is one mutate and is never cut, so
 * what goes in parts is the set of trees. The parts are prepared, approved, executed, resumed and verified as any group's are; this adds what the
 * answer shows of each (a digest, never the 3,000 nodes) and the marks that let a built part pass the 500 operations of a hand-sent review.
 */
export interface BuiltGroup {
  parts: {
    arguments: JsonObject;
    target: JsonObject;
    /** How many operations the part holds. */
    records: number;
    /** The mark of operations the service built (a tree). A part that is an ordinary update (r25-bulk-edits) has none, and keeps the 500-operation limit of a hand-sent review. */
    mark?: {by: string; prepareInput: JsonObject};
    /** The uncertain review this part replaces (supersedes_review_id), when the call named one for this target. */
    supersedes?: string;
  }[];
  /** What a "prepare again" of a part or of the group repeats: the call that built them. */
  prepareInput: JsonObject;
  /**
   * The code a group raises when parts are refused at prepare (r25-bulk-edits, lead 2026-12-04). Set: every part is prepared, and all the refusals are
   * returned once, impossible first (src/violation-set.ts), each naming its part and ids. Unset: the first refused part refuses the group.
   */
  collectRefusals?: string;
  /** One part's entry of the answer, from the answer of its prepare and the review it stored. */
  view(answer: JsonObject, review: JsonObject, index: number): JsonObject;
  /** The digest of the whole group, from the entries `view` made. */
  digest(views: JsonObject[]): JsonObject;
}
/** The rows of a cap that a group of built trees shows: the rest are counted (3,047 units over a bid cap are one line, not 3,047). */
const shownRows = 5;
/**
 * The lease a group is sent under (r25-mf-groups, the audit of 2026-11-25, finding 3). A group is claimed under its own key only after its parts ran,
 * so two executes of one group that overlapped each sent from part 1: the second met the first's claim on part 1, said the later parts "were not sent"
 * while the first sent them, and claimed the group uncertain, which left the first (every part sent) uncertain too. One execute sends at a time; another
 * is refused as busy before it claims anything. A process that dies leaves the lease to lapse (the same lease and heartbeat as a background plan run,
 * src/campaign-background.ts), and the next execute then finds the parts that were sent by their own claims, as after any crash. The lease's key
 * (`groupLock`) and whether it is live (`groupLeaseLive`, which the status reads use) are in src/write-record-repository.ts.
 */
const groupLeaseMs = 120000,
  groupBeatMs = 30000;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * The list a request would be split along, or undefined when it is not one AMCP splits: its provider's record list
 * (Google Ads' operations, Snapchat's one record list; moved verbatim to their adapters).
 */
export function splittableBatch(gateway: unknown, args: unknown): {key: string; items: unknown[]} | undefined {
  if (!object(args) || !object(args.payload)) return undefined;
  return providerHooks(gateway)?.writes?.batch?.(args.payload);
}
export const needsGroup = (gateway: unknown, args: unknown) =>
  (splittableBatch(gateway, args)?.items.length ?? 0) > groupPartSize;
/** A refusal of the 25-record limit itself ("Reviewed Google mutations require 1–25 …", "Provide 1–25 native ads
 * records"), not of a family whose own limit differs (100 recommendations, 500 listing groups) or of a text length. */
export const groupLimitRefusal = (e: unknown) =>
  e instanceof MirrorError && /\b1[–-]25\b(?!\s*(?:characters|UTF))/.test(e.message);
/**
 * A refusal of one part names its operation by the part's own index, and the group's caller counted the whole list: the 28th
 * record is the third of its part (R2.5 M3, L5-10). The index, and the one a field path carries (`operations[2].create.x`),
 * become the place in the whole list. Anything else of the refusal, and any refusal that names no operation, is as it was.
 */
function withGroupIndex(error: unknown, offset: number): unknown {
  if (!(error instanceof MirrorError) || offset === 0) return error;
  const shift = (path: string) =>
      path.replace(/^operations\[(\d+)\]/, (_, n: string) => 'operations[' + (Number(n) + offset) + ']'),
    details = error.details as {operation?: unknown; field?: unknown; field_paths?: unknown; provider_errors?: unknown};
  // The rows and field paths a provider named for a part (r25-field3-errors, M5-a) are places in that part too: they are moved the same way.
  const named = {
    ...(Array.isArray(details.provider_errors)
      ? {
          provider_errors: details.provider_errors.map((row: Record<string, unknown>) => ({
            ...row,
            ...(Number.isInteger(row.operation_index) ? {operation_index: Number(row.operation_index) + offset} : {}),
            ...(typeof row.field_path === 'string' ? {field_path: shift(row.field_path)} : {}),
          })),
        }
      : {}),
    ...(Array.isArray(details.field_paths)
      ? {field_paths: details.field_paths.map(path => (typeof path === 'string' ? shift(path) : path))}
      : {}),
  };
  if (!Number.isInteger(details.operation) && !Object.keys(named).length) return error;
  error.details = {
    ...error.details,
    ...(Number.isInteger(details.operation)
      ? {
          operation: Number(details.operation) + offset,
          ...(typeof details.field === 'string' ? {field: shift(details.field)} : {}),
        }
      : {}),
    ...named,
  };
  return error;
}
/** The arguments of each part, in order; the arguments themselves when they are not split. */
export function groupParts(gateway: unknown, args: JsonObject): JsonObject[] {
  const batch = needsGroup(gateway, args) ? splittableBatch(gateway, args)! : undefined;
  if (!batch) return [args];
  return Array.from({length: Math.ceil(batch.items.length / groupPartSize)}, (_, i) => {
    const part = structuredClone(args);
    part.payload[batch.key] = batch.items.slice(i * groupPartSize, (i + 1) * groupPartSize);
    return part;
  });
}
type Reviewed = (input: JsonObject, actor: Actor) => Promise<any>;
/** What execute would check of one part before claiming it (WriteReviewService.admit); sends and claims nothing. */
type Admit = (
  actor: Actor,
  reviewId: string,
  flags: JsonObject,
) => {plan: CompiledRequest; state: unknown; expiresAt: number};
/**
 * The latest time execute can start so that part i (0-based) still has (i+1) part durations of its own window left
 * (WRT-04): a group that starts later would run out of time part-way and stop half applied.
 */
const executeBy = (expiries: number[], seconds: number) =>
  Math.min(...expiries.map((expires, i) => expires - (i + 1) * seconds * 1000));
/**
 * The maker-checker of a direct execute (CMP-05): refuses a group, or a part of one, that a plan's step holds while the owner requires a distinct
 * approver for a plan that changes spending (src/write-review.ts assertExecutesThroughItsPlan; r25-field3-errors, the lead's item 8).
 */
type PlanGate = (actor: Actor, reviewId: string) => void;
export class WriteGroups {
  constructor(
    private store: Store,
    private reviewed: Reviewed,
    private admit?: Admit,
    private planGate?: PlanGate,
    private renew?: (actor: Actor, reviewId: string) => Promise<void>,
  ) {}
  /** The parts' frozen requests and reviewed state, in order. */
  private reviews(actor: Actor, parts: string[]): {plan: CompiledRequest; state: unknown; expiresAt: number}[] {
    return parts.map(id => {
      const review = this.store.document(actor.tenantId, 'write_review', id);
      return {plan: review.plan, state: review.state, expiresAt: review.expires_at};
    });
  }
  /** How to send one part that a stopped group did not send: execute it while its review lasts, else prepare it again. */
  private partCall(actor: Actor, part: string, approved: JsonObject): JsonObject {
    const review = this.store.document(actor.tenantId, 'write_review', part);
    if (review.expires_at <= Date.now() && review.prepare_input)
      return {tool: 'amcp_write', arguments: {action: 'prepare', ...review.prepare_input}};
    return {
      tool: 'amcp_write',
      arguments: {
        action: 'execute',
        review_id: part,
        idempotency_key: part,
        // Named only where the part's review asks for it (r25-ask-mode-hints); a review kept before it carries no such mark and keeps asking.
        ...(review.confirmed_required === false ? {} : {confirmed: true}),
      },
      ...(Object.keys(approved).length ? {add_after_user_approval: approved} : {}),
    };
  }
  /** Whether the group, or any of its parts, holds a claim: something may have been sent, so "nothing was sent" is never said of it (r25-askmode-parity, lead review S1-2). */
  private sent(actor: Actor, id: string, group: JsonObject): boolean {
    return [id, ...(group.parts as string[])].some(key => writeClaimed(this.store, actor.tenantId, key));
  }
  group(actor: Actor, id: unknown): JsonObject | undefined {
    if (typeof id !== 'string') return undefined;
    const row = this.store.db
      .prepare("SELECT data FROM documents WHERE tenant_id=? AND kind='write_review_group' AND id=?")
      .get(actor.tenantId, id) as {data: string} | undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
  /**
   * `origin`: who prepares the group; a standalone group is retained work in Operations, like a review (WRT-08). `built`: the parts the service
   * built (a copy or a match of product trees), each the arguments of a tree review, in place of the slices of 25 of a long list.
   */
  async prepare(input: JsonObject, actor: Actor, origin = 'standalone', built?: BuiltGroup): Promise<JsonObject> {
    const batch = built ? undefined : splittableBatch(input.gateway, input.arguments)!,
      count = built ? built.parts.length : Math.ceil(batch!.items.length / groupPartSize);
    if (count > groupMaxParts)
      throw new MirrorError(
        'INVALID_ARGUMENT',
        built
          ? 'A review takes at most ' +
              groupMaxParts +
              ' targets, a part of the group for each; this has ' +
              count +
              '.'
          : 'A reviewed request takes at most ' +
              groupMaxParts * groupPartSize +
              ' records (' +
              groupMaxParts +
              ' parts of ' +
              groupPartSize +
              '); this one has ' +
              batch!.items.length +
              '.',
        built
          ? {field: 'payload.targets', limit: groupMaxParts}
          : {field: 'arguments.payload.' + batch!.key, limit: groupMaxParts * groupPartSize},
      );
    const parts: JsonObject[] = [],
      refused: MirrorError[] = [];
    let slowest = 0;
    for (let i = 0; i < count; i++) {
      const args = built
        ? structuredClone(built.parts[i]!.arguments)
        : (structuredClone(input.arguments) as JsonObject);
      if (batch) args.payload[batch.key] = batch.items.slice(i * groupPartSize, (i + 1) * groupPartSize);
      // A built part is its own review of a tree: the call's supersedes names one target's part, not every part, and the input is marked as the
      // service's own (src/built-requests.ts builtInputs), which puts the mark of its operations on its plan.
      const {supersedes_review_id: _all, ...rest} = input,
        partInput: JsonObject = built
          ? {
              ...rest,
              arguments: args,
              ...(built.parts[i]!.supersedes ? {supersedes_review_id: built.parts[i]!.supersedes} : {}),
            }
          : {...input, arguments: args};
      void _all;
      if (built?.parts[i]!.mark) builtInputs.set(partInput, built.parts[i]!.mark!);
      // Each part is an ordinary review. If one cannot be prepared, the group is refused: unexecuted part reviews
      // simply expire.
      const started = performance.now();
      try {
        const part = await this.reviewed(partInput, actor);
        // A part the provider rejected when it validated it is a part that cannot be prepared (r25-field3-errors, M5-a): the group is refused with
        // that part's refusal, in places of the whole list, rather than prepared with a part that its first admit would refuse.
        if (part.provider_check?.status === 'provider_rejected') {
          // The review that was rejected is the part's, not the group's (a group has none yet): named as the not-sent path of a group names it (part_review_id),
          // so that the part's own status is not read as the correction of the whole request (lead review S4-6).
          const refusal = providerRejection(part.provider_check);
          refusal.details = {...refusal.details, part_review_id: part.review_id};
          throw refusal;
        }
        parts.push(part);
      } catch (e) {
        // A built part's refusal names the target it is about: its operations are numbered in its own request, not in a list of the whole.
        if (built && e instanceof MirrorError) e.details = {...e.details, part: i + 1, target: built.parts[i]!.target};
        // Only a refusal of the request itself (400, no localized sentence) is collected; a part's 403, 409, 429 or 502 stands at once, with its own
        // status and details, as violation-set.ts does (review S3-1): the later parts are not prepared against a provider that is refusing or limiting.
        if (built?.collectRefusals && e instanceof MirrorError && e.status === 400 && !e.localization) {
          refused.push(e);
          continue;
        }
        throw withGroupIndex(e, built ? 0 : i * groupPartSize);
      }
      slowest = Math.max(slowest, performance.now() - started);
    }
    // r25-bulk-edits: every refused part in one answer, one violation for each, the impossible ones first. The parts that were prepared expire unused.
    if (built?.collectRefusals && refused.length)
      refuseViolations(
        built.collectRefusals,
        refused.map(e => {
          const d = e.details as JsonObject,
            ids = ((d.target as JsonObject | undefined)?.ids ?? []) as string[],
            listed = (Array.isArray(d.violations) ? d.violations : []) as JsonObject[],
            // A part refused for one rule carries `kind`; one refused for several carries `impossible_count` and a kind on each violation.
            firstImpossible = listed.find(v => v.kind === 'impossible'),
            impossible = d.kind === 'impossible' || Number(d.impossible_count) > 0 || !!firstImpossible,
            alternatives = Array.isArray(d.alternatives) ? d.alternatives : firstImpossible?.alternatives;
          return {
            field: 'payload.ids',
            message: 'Part ' + String(d.part) + ' (' + ids.join(', ') + '): ' + e.message,
            kind: impossible ? ('impossible' as const) : ('fixable' as const),
            ...(impossible && Array.isArray(alternatives) ? {alternatives} : {}),
            extra: {
              part: d.part as number,
              ids,
              code: e.code,
              ...(listed.length ? {violations: listed} : {}),
              // What the part's own refusal told the caller to do is kept with it.
              ...Object.fromEntries(
                ['next_call', 'fix', 'fix_base', 'ownership_reads'].filter(k => d[k] !== undefined).map(k => [k, d[k]]),
              ),
            },
          };
        }),
      );
    // The parts together are one change for the owner's spending caps (WRT-04): each part counts the earlier parts'
    // increases, so a daily cap only the whole group crosses is named now, and refused now under `block`.
    const stored = this.reviews(
        actor,
        parts.map(p => p.review_id),
      ),
      together = checkGroupSpendPolicy(this.store, actor, stored),
      // A group of built trees names the first rows of what exceeds a cap and counts the rest: 3,047 units over a bid cap are one line.
      shown = (rows: JsonObject[]) => (built ? rows.slice(0, shownRows) : rows),
      more = (rows: JsonObject[]) =>
        built && rows.length > shownRows ? ' (and ' + (rows.length - shownRows) + ' more)' : '',
      // What each part adds to the answer, from the review it stored: a digest of its tree, never the request.
      views = built ? parts.map((p, i) => built.view(p, stored[i] as unknown as JsonObject, i)) : undefined,
      build = built && views ? built.digest(views) : undefined;
    // Each part needs time of its own window left when its turn comes; the group lasts until the last moment at which
    // every part still has it (WRT-04), measured from how long the parts took to prepare.
    const seconds = groupPartSeconds(slowest),
      windows = parts.map(p => Date.parse(p.expires_at)),
      expires = seconds ? Math.min(...windows, executeBy(windows, seconds)) : Math.min(...windows);
    if (expires <= Date.now() + 5000)
      throw new MirrorError(
        'WRITE_GROUP_TOO_LONG',
        'This request has ' +
          count +
          ' parts and each needs about ' +
          seconds +
          ' seconds, which is more than one review window holds. Nothing was submitted; send fewer ' +
          (built ? 'targets' : 'records') +
          ' per request.',
        {
          parts: count,
          seconds_per_part: seconds,
          review_window_seconds: reviewWindowSeconds(stored[0]?.plan, true),
          // R2.5 M3 round 2, S4-3: a part validated by default (L2-12) spent a request of its own, and its time is part of what each part
          // is given, so the opt-out is named beside fewer records, but only where it would change something (details only).
          shorten_by: [
            built ? 'Name fewer targets in one call.' : 'Send fewer records per request.',
            ...(parts.some(p => p.provider_check?.default === true)
              ? ['Send provider_check: false, which skips the default validate-only request of each part.']
              : []),
          ],
        },
      );
    const id = randomUUID(),
      union = (key: string) => parts.some(p => p.execute_requirements?.[key] === true),
      cap = union('cap_override_confirmed') || together.exceeded.length > 0;
    const reasons = [
      ...new Map(
        parts
          .flatMap(p => (p.execute_requirements?.reasons ?? []) as JsonObject[])
          .filter(r => r.flag !== 'cap_override_confirmed')
          // An effect reason (WRT-05) names the first part's target; one per effect is kept. A name reason names its own holders (r25-name-uniqueness,
          // review S4-2), so each different sentence is kept.
          .map(r => [groupReasonKey(r), r]),
      ).values(),
      ...(cap
        ? [
            {
              flag: 'cap_override_confirmed',
              reason:
                'Together, the parts of this change go beyond a spending cap the owner set: ' +
                describeExceeded(shown(together.exceeded)) +
                more(together.exceeded) +
                '. It is not refused; the user decides.',
              exceeded: shown(together.exceeded),
            },
          ]
        : []),
    ];
    const partEffects = parts.map(p => p.execute_requirements?.effects).filter(Boolean) as JsonObject[],
      effects = partEffects.length
        ? Object.fromEntries(
            ['destructive', 'irreversible', 'publishes_live', 'stops_delivery'].map(k => [
              k,
              partEffects.some(e => e[k] === true),
            ]),
          )
        : undefined;
    // The parts' account is one, so they share its ask_mode (r25-approval-modes): `confirmed` is asked for as a single review's is.
    const askMode = (parts[0]?.execute_requirements?.ask_mode ?? 'every_change') as AskMode,
      requirements: JsonObject = {
        confirmed: askMode === 'every_change' || (askMode === 'spending' && (union('spend_change_confirmed') || cap)),
        ask_mode: askMode,
        ...(union('spend_change_confirmed') ? {spend_change_confirmed: true} : {}),
        ...(cap ? {cap_override_confirmed: true} : {}),
        ...(union('creative_edit_confirmed') ? {creative_edit_confirmed: true} : {}),
        ...(union('destructive_confirmed') ? {destructive_confirmed: true} : {}),
        ...(reasons.length ? {reasons} : {}),
        ...(effects ? {effects} : {}),
      };
    const last = together.parts.at(-1)!;
    const spendPolicy: JsonObject =
      last.configured === true
        ? {
            configured: true,
            policy_id: last.policy_id,
            scope: last.scope,
            enforcement: last.enforcement,
            requested_increase_decimal: together.increase_decimal,
            reserved_today_decimal: together.parts[0]!.reserved_today_decimal,
            units: 'native',
            counted: 'Every part together, in order, as one change.',
            ...(together.exceeded.length
              ? {
                  exceeded: shown(together.exceeded),
                  ...(built ? {exceeded_count: together.exceeded.length} : {}),
                  cap_override_required: true,
                  exceeded_summary: describeExceeded(shown(together.exceeded)) + more(together.exceeded),
                }
              : {}),
          }
        : last;
    const first = this.store.document(actor.tenantId, 'write_review', parts[0]!.review_id),
      // The parts that repeat an identical create that completed in the last ten minutes (the part's prepare found it: src/write-review.ts).
      warned = parts.flatMap((p, i) =>
        p.duplicate_warning ? [{part: i + 1, warning: p.duplicate_warning as JsonObject}] : [],
      );
    // WRT-09: one website approval covers every part, as one acknowledgement does.
    const asked = Object.keys(requirements).filter(k => requirements[k] === true),
      acknowledgements = asked.filter(k => k !== 'confirmed'),
      groupAsks = requirements.confirmed === true || acknowledgements.length > 0,
      approval = approvalNotice(this.store, actor, first.plan, id, acknowledgements, effects?.destructive === true);
    this.store.putDocument(actor.tenantId, 'write_review_group', id, {
      user_id: actor.userId,
      principal: first.principal,
      origin,
      account_id: first.plan.accountId,
      connection_id: first.connection_id,
      gateway: input.gateway,
      parts: parts.map(p => p.review_id),
      records: built
        ? built.parts.map(p => p.records)
        : parts.map((_, i) => Math.min(groupPartSize, batch!.items.length - i * groupPartSize)),
      expires_at: expires,
      slowest_prepare_ms: Math.round(slowest),
      created_at: Date.now(),
      // What a person approving the group on the website is shown (WRT-09): the reasons and effects of every part, and
      // the acknowledgements of the whole group (a cap only the parts together cross included).
      approval_context: {reasons, effects: effects ?? null},
      required_acknowledgements: acknowledgements,
      // Whether execute asks for `confirmed` (r25-ask-mode-hints): the calls that later name this group follow it.
      confirmed_required: requirements.confirmed === true,
      // A group of built trees keeps its digest (counts, a sample, hashes): execute answers each part by its count, never by the 3,000 results.
      ...(build ? {build} : {}),
      prepare_input: built?.prepareInput ?? {
        gateway: input.gateway,
        arguments: input.arguments,
        ...(input.connection_id !== undefined ? {connection_id: input.connection_id} : {}),
        // What the caller said of the provider's check, so that preparing the group again keeps an opt-out (R2.5 M3, L2-12).
        ...(typeof input.provider_check === 'boolean' ? {provider_check: input.provider_check} : {}),
      },
    });
    const recordCount = built ? built.parts.reduce((total, p) => total + p.records, 0) : batch!.items.length;
    this.store.appendAudit(actor.tenantId, id, {
      event: 'write_group_prepared',
      actor: actor.userId,
      parts: parts.map(p => p.review_id),
      records: recordCount,
      ...(build ? {build} : {}),
    });
    return {
      success: true,
      executed: false,
      group: true,
      review_id: id,
      idempotency_key: id,
      expires_at: new Date(expires).toISOString(),
      expires_in_seconds: Math.max(0, Math.floor((expires - Date.now()) / 1000)),
      records: recordCount,
      parts:
        views ??
        parts.map((p, i) => ({
          part: i + 1,
          review_id: p.review_id,
          records: Math.min(groupPartSize, batch!.items.length - i * groupPartSize),
          // A part says what the group asks (R2.5 M5, H-LIVE-1, lead review S2-2): its own block could say false while the parts together cross a cap.
          request: askingBlock(p.request, groupAsks),
          state_hash: p.state_hash,
          state_reads: p.state_reads,
          spend_policy: p.spend_policy,
          // The part's own warning (r25-mf-groups, audit finding 1): each part is a review that holds it, and the person is shown it here.
          ...(p.duplicate_warning ? {duplicate_warning: p.duplicate_warning} : {}),
          // The part's own name check (r25-name-uniqueness, review S4-2): free, unknown or a warning naming its holders.
          ...(p.name_check ? {name_check: p.name_check} : {}),
        })),
      ...(build ? {build} : {}),
      ...(warned.length ? {duplicate_warning: repeatedGroupWarning(warned)} : {}),
      spend_policy: spendPolicy,
      time_budget: {
        seconds_per_part: seconds,
        execute_by: new Date(expires).toISOString(),
        meaning:
          'Each part needs this much of its own review window when its turn comes. Execute before execute_by, or the group is refused before its first part is sent.',
      },
      contract_evidence: parts[0]!.contract_evidence,
      // True only when execute_requirements lists an acknowledgement (r25-ask-mode-hints; under ask_mode `never` it asks for none).
      confirmation_required: groupAsks,
      execute_requirements: requirements,
      // A built group offers the call that executes it, as a review's prepare does (r25-fr-listings, journey J25): the acknowledgements it asks for are
      // added after the person approves, never pre-filled. A group split from a long list keeps its answer as it was.
      ...(built
        ? {
            next_call: {
              tool: 'amcp_write',
              arguments: {action: 'execute', review_id: id, idempotency_key: id},
              ...(asked.length ? {add_after_user_approval: Object.fromEntries(asked.map(k => [k, true]))} : {}),
            },
          }
        : {}),
      ...(approval ? {approval} : {}),
      ...(effects ? {effects} : {}),
      meaning:
        'One approval covers every part. Before the first part is sent, execute checks every part (access, acknowledgements, the owner’s spending caps for the parts together, and the time each part needs); then it sends the parts in order, each checked against the state it was reviewed on, and stops at the first that does not succeed; nothing after it is sent.',
    };
  }
  /** `origin`: who executes: the person directly (a standalone call), or a campaign plan's own call, which has checked its approvals (CMP-05). */
  async execute(input: JsonObject, actor: Actor, origin: WriteOrigin = 'standalone'): Promise<JsonObject> {
    const id = input.review_id as string,
      group = this.group(actor, id)!;
    if (group.user_id !== actor.userId)
      throw new MirrorError('FORBIDDEN', 'The review belongs to a different actor.', {}, 403);
    // A group a campaign plan retired (it went on from it: amended, prepared again, cancelled or continued; r25-field3-errors, the third re-review P2 and
    // C1) is never executed, by anyone, whether or not the owner's policy is on: refused before anything is claimed or sent.
    if (group.retired) retiredRefusal(group.retired, id);
    if (input.arguments !== undefined || input.gateway !== undefined || input.connection_id !== undefined)
      throw new MirrorError(
        'INVALID_ARGUMENT',
        'Remove arguments, gateway and connection_id: a group executes its frozen parts with review_id, idempotency_key, confirmed and the flags execute_requirements lists.',
        {field: 'arguments'},
      );
    if ((input.idempotency_key ?? id) !== id)
      throw new MirrorError('IDEMPOTENCY_REQUIRED', 'Use the exact idempotency_key returned by prepare.', {
        field: 'idempotency_key',
      });
    // The account's ask_mode waives what AMCP no longer demands (r25-approval-modes); the parts read the filled flags.
    input = askModeFill(
      this.store,
      actor.tenantId,
      String(group.gateway),
      String(group.account_id ?? ''),
      group.required_acknowledgements,
      input,
    );
    // r25-askmode-parity: a `confirmed` the group did not list (a stricter ask_mode was saved after it was prepared) is a stale review, not a bare refusal.
    if (input.confirmed !== true)
      throw unlistedFlagRefusal(
        group,
        id,
        new MirrorError('CONFIRMATION_REQUIRED', 'Set confirmed: true to execute every part of this review.', {
          field: 'confirmed',
        }),
        () =>
          group.prepare_input
            ? {next_call: {tool: 'amcp_write', arguments: {action: 'prepare', ...group.prepare_input}}}
            : {},
        () => this.sent(actor, id, group),
      );
    const flags = {
      ...(input.spend_change_confirmed !== undefined ? {spend_change_confirmed: input.spend_change_confirmed} : {}),
      ...(input.cap_override_confirmed !== undefined ? {cap_override_confirmed: input.cap_override_confirmed} : {}),
      ...(input.creative_edit_confirmed !== undefined ? {creative_edit_confirmed: input.creative_edit_confirmed} : {}),
      ...(input.destructive_confirmed !== undefined ? {destructive_confirmed: input.destructive_confirmed} : {}),
    };
    // A group that has run replays its receipt without the lease: it sends nothing, so it is never refused as busy.
    const done = writeClaim(this.store, actor.tenantId, id);
    if (done?.state === 'complete') return {...JSON.parse(done.result), replayed: true};
    // One execute of a group sends at a time (`groupLock`). The second is refused before it claims or sends anything, and it does not say that parts
    // were not sent: another call is sending them. The status read says how far that call got.
    const lock = groupLock(actor.tenantId, id),
      owner = randomUUID();
    if (!this.store.acquireLock(lock, owner, groupLeaseMs))
      throw new MirrorError(
        'STATE_BUSY',
        'This write group is held by another call that is executing it (or that stopped without finishing: its lease lapses within two minutes), so this call sent nothing. Read amcp_write status of this review (next_call) until it settles; never prepare the same change again.',
        {
          review_id: id,
          group: true,
          retry_after_ms: 2000,
          next_call: {tool: 'amcp_write', arguments: {action: 'status', review_id: id}},
        },
        409,
      );
    // shortcut: a lease lost while this call is still sending (a stall longer than the lease, or a database error in the heartbeat) is not noticed:
    // the parts' own claims keep anything from being sent twice and the next execute finds the group as after a crash; check `holdsLock` before each part if that ever matters.
    const beat = setInterval(() => {
      try {
        this.store.renewLock(lock, owner, groupLeaseMs);
      } catch {
        // The lease then lapses on its own, which the next execute finds as after a crash.
      }
    }, groupBeatMs);
    beat.unref?.();
    try {
      return await this.send(id, group, actor, origin, flags);
    } finally {
      clearInterval(beat);
      this.store.releaseLock(lock, owner);
    }
  }
  /** What an execute does once it holds the group's lease: every check, then the parts in order (`execute` takes the lease). */
  private async send(
    id: string,
    group: JsonObject,
    actor: Actor,
    origin: WriteOrigin,
    flags: JsonObject,
  ): Promise<JsonObject> {
    // A group that already ran replays its receipt; one that stopped is never run again. Each part's own claim is
    // what prevents a duplicate send; the group's record is written once its parts have run.
    const earlier = this.store.db
      .prepare('SELECT state,result FROM idempotency WHERE tenant_id=? AND key=?')
      .get(actor.tenantId, id) as {state: string; result: string} | undefined;
    if (earlier?.state === 'complete') return {...JSON.parse(earlier.result), replayed: true};
    // A group that stopped part-way (its key claimed uncertain by the stop, the parts that were sent all applied) is finished by its plan, never by a direct
    // execute (r25-field3-errors, the third re-review P4): the plan's own call, which has checked its current approval, sends the parts not sent while the
    // group's window lasts, the applied parts replay, and the group's claim, which the stop left uncertain, then completes.
    const resuming =
      !!earlier &&
      origin === 'plan' &&
      earlier.state === 'uncertain' &&
      groupResumable(groupProgress(this.store, actor.tenantId, id));
    if (earlier && !resuming)
      throw new MirrorError(
        'WRITE_OUTCOME_UNCERTAIN',
        'This review stopped part-way or has an uncertain outcome. Read its parts back before resolving it.',
        {},
        409,
      );
    // Maker-checker (CMP-05; r25-field3-errors, the lead's item 8): a group that a plan's step holds executes only through its plan while the owner
    // requires a distinct approver, as a single review of a step does (src/write-review.ts). A plan's own call is checked by the plan, and a
    // group that completed has replayed above. Checked before anything is claimed or sent; the group stays valid.
    if (origin === 'standalone') this.planGate?.(actor, id);
    const prepareAgain = group.prepare_input
        ? {next_call: {tool: 'amcp_write', arguments: {action: 'prepare', ...group.prepare_input}}}
        : {},
      // The call that sends the group again after a refusal that sent nothing: the plan's own when a campaign plan's step holds the group (as its status names
      // it), never a standalone prepare of the whole, which would make a group no step holds (r25-field3-errors, the third re-review N3-c).
      sendAgain = (state: 'expired' | 'unsubmitted'): JsonObject => {
        const call = planRefusalCall(this.store, actor.tenantId, id, group, state);
        return call === undefined ? prepareAgain : call === null ? {} : {next_call: call};
      };
    // The claims the parts hold, read once (r25-field3-errors, the second re-review N1-b, the duplicate-write guard): the group's own key is claimed
    // after its parts ran, and each part under its own, so a crash or a deploy between the parts leaves a part sent and the group's key free. What the
    // expiry and time checks below say, that nothing was submitted and the request is prepared again, is true only of a group no part of which holds a
    // claim (a claim released by a refusal before dispatch is no claim). For any other group they refuse it as an outcome that is not known, which
    // sends a plan's step to uncertain and not back to pending, and which names no prepare.
    const held = (group.parts as string[]).map(part => writeClaimed(this.store, actor.tenantId, part)),
      partsSent = held.filter(Boolean).length,
      sentUnder = (why: string) =>
        new MirrorError(
          'WRITE_OUTCOME_UNCERTAIN',
          'Part of this review was sent under its parts’ own keys, and ' +
            why +
            ', so nothing more was sent now. Read amcp_write status of this review (next_call) for the state of each part; never prepare the same change again.',
          {
            review_id: id,
            parts_claimed: partsSent,
            next_call: {tool: 'amcp_write', arguments: {action: 'status', review_id: id}},
          },
          409,
        );
    // Every part must still be inside its review window before the first is sent: never half a group by expiry.
    if (group.expires_at <= Date.now() + 5000) {
      if (partsSent) throw sentUnder('its review window has ended');
      throw new MirrorError(
        'REVIEW_EXPIRED',
        'This review expired before execution; nothing was submitted. Prepare the same request again.',
        sendAgain('expired'),
        409,
      );
    }
    // Before the first part is sent, every part is checked the way its own execute will check it (WRT-04): the owner's
    // pause, access and grants, the acknowledgements, the spending caps for all the parts together, and the time each
    // part needs. A refusal here sends nothing and claims nothing.
    if (this.admit) {
      assertWritesNotPaused(this.store, actor.tenantId);
      // A part's write path whose ownership lapsed while the group waited is renewed first (r25-review-window, friction 1 step B); a part that
      // cannot be renewed is refused by its own admit below.
      for (const part of group.parts as string[]) await this.renew?.(actor, part);
      // r25-askmode-parity: a part's stale-review refusal (a flag it did not list) names the call that prepares the group again.
      const admitted = (group.parts as string[]).map(part => {
        try {
          return this.admit!(actor, part, flags);
        } catch (e) {
          if (e instanceof MirrorError && e.code === 'REVIEW_CHANGED' && e.details.reason === 'approval_rules_changed')
            Object.assign(e.details, sendAgain('unsubmitted'));
          throw e;
        }
      });
      // The caps count the parts still to send only (the second re-review, S4-d): the reservation of a part that was applied is kept, so it is already
      // counted as reserved today, and counting its increase again asked for a cap acknowledgement a resume that fits the cap does not need. Each part
      // is named by its place in the group.
      const toSpend = admitted.map((a, i) => ({a, place: i + 1})).filter((_, i) => !held[i]),
        together = checkGroupSpendPolicy(
          this.store,
          actor,
          toSpend.map(t => t.a),
          toSpend.map(t => t.place),
        );
      if (together.exceeded.length && flags.cap_override_confirmed !== true)
        throw unlistedFlagRefusal(
          group,
          id,
          new MirrorError(
            'CAP_CONFIRMATION_REQUIRED',
            'Together, the parts of this change go beyond a spending cap the owner set: ' +
              describeExceeded(together.exceeded) +
              '. Nothing was sent. Show the user and, once they approve, execute again with cap_override_confirmed=true.',
            {exceeded: together.exceeded, group: true},
          ),
          () => sendAgain('unsubmitted'),
          () => this.sent(actor, id, group),
        );
      // WRT-09 (owner decision P5, always on): beyond a cap, only the workspace owner executes, or
      // approves the group on the website. A group kept before groups recorded their acknowledgements counts as having
      // named the cap. The first part's account is the group's, as for its approval (write-approval.ts).
      assertCapOverrideOwner(
        this.store,
        actor,
        admitted[0]!.plan,
        together.exceeded,
        id,
        !Array.isArray(group.required_acknowledgements) ||
          group.required_acknowledgements.includes('cap_override_confirmed'),
      );
      // WRT-09: under an approval mode, a person's website approval of the whole group, a cap only the parts together
      // cross included (each part's own check sees only its own acknowledgements).
      const approved = assertGroupApproval(this.store, actor, id, together.exceeded.length > 0);
      if (approved)
        this.store.appendAudit(actor.tenantId, id, {
          event: 'write_approval_presented',
          approver: approved.approver,
          approver_is_owner: approved.approver_is_owner === true,
          approved_at: approved.approved_at,
          ...(approved.plan_id ? {covered_by_plan: approved.plan_id} : {}),
          actor: actor.userId,
        });
      // The time is counted for the parts still to send, in order: a part that was sent is replayed and needs none of its own.
      const seconds = groupPartSeconds(group.slowest_prepare_ms),
        now = Date.now(),
        toSend = admitted.map((_, i) => i).filter(i => !held[i]),
        lateAt = seconds ? toSend.findIndex((i, n) => admitted[i]!.expiresAt - now < (n + 1) * seconds * 1000) : -1,
        late = lateAt >= 0 ? toSend[lateAt]! : -1;
      if (late >= 0) {
        if (partsSent) throw sentUnder('too little of its review window is left to send the parts not sent');
        throw new MirrorError(
          'REVIEW_EXPIRED',
          'Too little of the review window is left: part ' +
            (late + 1) +
            ' of ' +
            admitted.length +
            ' needs about ' +
            (lateAt + 1) * seconds +
            ' seconds from now and has ' +
            Math.max(0, Math.floor((admitted[late]!.expiresAt - now) / 1000)) +
            '. Nothing was submitted; prepare the same request again and execute it promptly.',
          {
            ...sendAgain('expired'),
            part: late + 1,
            seconds_per_part: seconds,
            needed_seconds: (lateAt + 1) * seconds,
            remaining_seconds: Math.max(0, Math.floor((admitted[late]!.expiresAt - now) / 1000)),
          },
          409,
        );
      }
    }
    const results: JsonObject[] = [];
    let failure: {part: number; error: MirrorError} | undefined;
    for (const [i, part] of (group.parts as string[]).entries()) {
      try {
        const out = await this.reviewed(
          {action: 'execute', review_id: part, idempotency_key: part, confirmed: true, ...flags},
          actor,
        );
        // A part of built trees answers by the count of its results, not by the three thousand resource names: the retained receipt of the part
        // (writeStatus) holds them whole.
        const data =
          group.build && object(out.data) && Array.isArray(out.data.results)
            ? {results: out.data.results.length}
            : out.data;
        results.push({part: i + 1, review_id: part, outcome: out.outcome ?? 'succeeded', data});
        if (out.success === false) {
          failure = {
            part: i,
            error: new MirrorError('WRITE_PARTIAL_OR_FAILED', 'Part ' + (i + 1) + ' did not succeed.'),
          };
          break;
        }
      } catch (e) {
        failure = {
          part: i,
          error:
            e instanceof MirrorError ? e : new MirrorError('WRITE_OUTCOME_UNCERTAIN', 'Part ' + (i + 1) + ' failed.'),
        };
        break;
      }
    }
    if (failure) {
      // The claims the parts hold now, read after the loop (r25-field3-errors, the third re-review N1-c). A part without an idempotency claim was
      // refused before it was sent; a part with one was sent, whatever place it has in the group: a part sent alone, by an earlier execute or by a crash
      // holds its claim while an earlier part is the one that failed. Nothing of the group reached the provider only when no part holds a claim; any
      // other group stopped part-way and is never run again, and the parts it lists as not sent are the parts with no claim.
      const heldNow = (group.parts as string[]).map(part => writeClaimed(this.store, actor.tenantId, part)),
        sent = failure.part,
        claimed = heldNow[failure.part]!,
        notSent = (group.parts as string[]).slice(failure.part + 1).filter((_, i) => !heldNow[failure.part + 1 + i]);
      this.store.appendAudit(actor.tenantId, id, {
        event: 'write_group_stopped',
        part: failure.part + 1,
        code: failure.error.code,
      });
      // Nothing of the group was sent: the group's own refusal, under the group's review id.
      if (!heldNow.some(Boolean)) {
        const details: JsonObject = {
          ...failure.error.details,
          ...(failure.error.details.review_id !== undefined ? {review_id: id, part_review_id: group.parts[0]} : {}),
        };
        // R25 M1 (L5-04): a part refused for a changed state names the call that prepares that part, 25 records of the
        // request. The group is prepared again whole, with the call it was prepared by (none for a group kept before
        // groups recorded theirs, which then names no call rather than a part's). So is a part refused as a repeat of a create
        // that completed after the group was prepared (r25-mf-groups, audit finding 1): the group prepared again carries the warning.
        if (
          ['STATE_CHANGED', 'DUPLICATE_OF_COMPLETED_WRITE'].includes(failure.error.code) ||
          // r25-askmode-parity (lead review S3-2): a part that needs a flag it did not list, found when it is sent, is the group's to prepare again.
          (failure.error.code === 'REVIEW_CHANGED' && failure.error.details.reason === 'approval_rules_changed')
        ) {
          delete details.next_call;
          Object.assign(details, sendAgain('unsubmitted'));
        }
        throw new MirrorError(
          failure.error.code,
          failure.error.message,
          details,
          failure.error.status,
          failure.error.retryable,
        );
      }
      // A group that stopped before is claimed already (the stop that this execute resumed): it stays uncertain until its parts are all sent.
      if (!resuming) {
        this.store.claim(actor.tenantId, id, fingerprint({group: id, parts: group.parts}));
        this.store.uncertain(actor.tenantId, id);
      }
      // The parts never sent, the stopped one included when it was refused before sending, and none that holds a claim. Each is an ordinary review:
      // once the cause is resolved it is sent on its own (WRT-04). After an uncertain part nothing is offered.
      const from = claimed ? failure.part + 1 : failure.part,
        unsent = (group.parts as string[]).slice(from).filter((_, i) => !heldNow[from + i]),
        approved = Object.fromEntries(Object.entries(flags).filter(([, v]) => v === true)),
        calls = claimed ? [] : unsent.map(part => this.partCall(actor, part, approved)),
        // A group a campaign plan's step holds is finished through its plan, never part by part (the third re-review P4): a part's own execute is refused where
        // the owner requires another person's approval, and sends the part outside the plan where it does not. The call is the plan's execute_next, which sends
        // only the parts not sent while the group's window lasts. Undefined for a group no plan holds; null when it is a plan's and no plan names it any longer.
        inPlan = claimed ? undefined : planRefusalCall(this.store, actor.tenantId, id, group, 'unsubmitted'),
        place = (part: string) => group.parts.indexOf(part) + 1;
      throw new MirrorError(
        claimed ? 'WRITE_OUTCOME_UNCERTAIN' : 'WRITE_PARTIAL_OR_FAILED',
        'Part ' +
          (failure.part + 1) +
          ' of ' +
          group.parts.length +
          ' did not succeed (' +
          failure.error.code +
          '): ' +
          (sent ? 'parts 1–' + sent + ' were applied; ' : '') +
          (claimed
            ? notSent.length
              ? notSent.length + ' later part' + (notSent.length > 1 ? 's were' : ' was') + ' not sent. '
              : ''
            : 'it ' +
              (notSent.length
                ? 'and ' + notSent.length + ' later part' + (notSent.length > 1 ? 's were' : ' was')
                : 'was') +
              ' not sent. ') +
          (claimed
            ? 'Nothing is sent again automatically; read the parts back before any correction.'
            : inPlan !== undefined
              ? 'Applied parts are never sent again; once the cause is resolved, the plan’s execute_next (details.next_call) sends only the parts not sent, under the plan’s approvals and checks, while the review windows last.'
              : 'Applied parts are never sent again; once the cause is resolved, send the parts not sent with details.next_call, one review at a time.'),
        {
          parts: results,
          failed_part: group.parts[failure.part],
          not_sent: notSent,
          part_error: failure.error.code,
          part_submitted: claimed,
          ...(inPlan !== undefined
            ? {
                in_plan: true,
                ...(inPlan ? {next_call: inPlan} : {}),
                not_sent_parts: unsent.map(part => ({part: place(part), review_id: part})),
              }
            : calls.length
              ? {
                  next_call: calls[0],
                  not_sent_parts: unsent.map((part, i) => ({part: place(part), review_id: part, call: calls[i]})),
                }
              : {}),
        },
        409,
      );
    }
    const outcome = {
      success: true,
      executed: true,
      group: true,
      outcome: 'succeeded',
      review_id: id,
      records: (group.records as number[]).reduce((a, b) => a + b, 0),
      parts: results,
      verification: {
        status: 'queued',
        next_call: {tool: 'amcp_campaign', arguments: {action: 'verify', review_id: id}},
      },
    };
    if (!resuming) this.store.claim(actor.tenantId, id, fingerprint({group: id, parts: group.parts}));
    this.store.complete(actor.tenantId, id, outcome);
    this.store.appendAudit(actor.tenantId, id, {
      event: 'write_group_completed',
      parts: group.parts.length,
      ...(resuming ? {resumed: true} : {}),
    });
    return outcome;
  }
  /** Every part read back; the group is verified when every part is. */
  async verify(actor: Actor, id: string, verifyPart: (part: string) => Promise<JsonObject>): Promise<JsonObject> {
    const group = this.group(actor, id)!;
    if (group.user_id !== actor.userId)
      throw new MirrorError('FORBIDDEN', 'The review belongs to a different actor.', {}, 403);
    const parts: JsonObject[] = [];
    for (const part of group.parts as string[]) parts.push(await verifyPart(part));
    const statuses = parts.map(p => p.status),
      status = statuses.includes('failed')
        ? 'failed'
        : statuses.every(s => s === 'verified')
          ? 'verified'
          : statuses.includes('pending')
            ? 'pending'
            : statuses.includes('mismatch')
              ? 'mismatch'
              : statuses.includes('unsupported')
                ? 'unsupported'
                : 'inconclusive';
    const checks = parts.flatMap((p, i) => (p.checks ?? []).map((c: JsonObject) => ({...c, part: i + 1})));
    return {
      review_id: id,
      group: true,
      status,
      ...(status === 'mismatch'
        ? {code: 'VERIFICATION_MISMATCH'}
        : status === 'inconclusive'
          ? {code: 'VERIFICATION_INCONCLUSIVE'}
          : {}),
      checks,
      ...(['mismatch', 'inconclusive'].includes(status) && checks.every(c => typeof c.actual_hash === 'string')
        ? {actual_hash: observedHash(checks)}
        : {}),
      parts: parts.map((p, i) => ({part: i + 1, review_id: p.review_id, status: p.status})),
      checked_at: Date.now(),
      ...(parts.some(p => p.verified_resources)
        ? {verified_resources: parts.flatMap(p => p.verified_resources ?? [])}
        : {}),
      ...(parts.some(p => p.next_call)
        ? {
            retry_read_after_ms: Math.max(...parts.map(p => p.retry_read_after_ms ?? 0)),
            next_call: {tool: 'amcp_campaign', arguments: {action: 'verify', review_id: id}},
          }
        : {}),
    };
  }
}
/** A part's shown request with its requiresConfirmation (when it has one) set to what the group asks. The stored part review is untouched. */
const askingBlock = (request: unknown, asks: boolean): unknown =>
  request && typeof request === 'object' && 'requiresConfirmation' in request
    ? {...request, requiresConfirmation: asks}
    : request;
