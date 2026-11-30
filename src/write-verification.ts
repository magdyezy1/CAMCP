import type {VerificationReadOptions} from './reviewed-family.js';
import {Store} from './store.js';
import {Registry} from './catalog.js';
import {NativeTransport, type TransportResult} from './transport.js';
import {CredentialProvider} from './auth.js';
import {ScopeGuard} from './scope.js';
import {independentlyReadOnly} from './execution-risk.js';
import {MirrorError, mismatchedAnswerDetails} from './errors.js';
import {readConsistently, readEachConsistently} from './read-consistency.js';
import {maxBatchNames} from './reviewed-family.js';
import {optionalMissingState} from './write-common.js';
import {validateState} from './write-state.js';
import {audit, bad, fingerprint, obj, optional, read} from './workspace-core.js';
import type {Actor, CompiledRequest, Connection, Credentials, JsonObject} from './types.js';
import {nativeAuthority} from './native-authority.js';
import {familyOf, readThroughFamilies} from './reviewed-families.js';
import {normalize, differing, verificationReads, entity, verificationContractVersion} from './verification-reads.js';
import {checkedView, checkHashes} from './verification-core.js';
import {knownBehaviours, type KnownBehaviour} from './known-behaviours.js';
import type {VerificationSink} from './write-inline-check.js';
import {reviewVolatile} from './review-state.js';
import {loginStamp} from './connection-authority.js';
import {writeClaim} from './job-repository.js';
// The provider's parts of a verification (ARC-01 phase B, wave 4c): the other accounts its write changes (Apple's
// shared budget) and the phase its reads show (GA4's provider jobs), from its adapter's `writes` hooks.
import {providerHooks} from './provider-hooks.js';

type Readback = {value?: JsonObject; attempts: number; consistent: boolean; stable?: boolean};
/**
 * One resource a check that saves nothing looks at (`WriteVerifier.inspect`, r25-m5-verify): what its write planned, and after `read` what the provider
 * holds (`live`), or why it could not be read (`unreadable`, never verified), or that the time given ran out first (`unread`).
 */
export interface InspectedItem {
  /** The caller's name for the write this belongs to (a plan step's ID). */
  key: string;
  review_id: string;
  resource_id?: string;
  planned?: JsonObject;
  /** Sent fields a read may leave out: such a field has no live value to compare. */
  optional?: string[];
  live?: JsonObject;
  unreadable?: {code: string; message: string};
  unread?: boolean;
  internal?: {
    ctx: Opened;
    item: ReturnType<typeof verificationReads>[number];
    volatile: ReturnType<typeof reviewVolatile>;
  };
}
export interface Inspection {
  items: InspectedItem[];
  /** Reads these items, sharing requests by batch key across reviews; an item whose turn comes after `deadline` (ms since the epoch) is `unread`. */
  read(items: InspectedItem[], deadline: number): Promise<{requests: number}>;
}
/** A completed write as a read-back sees it. */
type Opened = {
  review: any;
  result: any;
  plan: CompiledRequest;
  c: Connection;
  family: ReturnType<typeof familyOf>;
  checkSharedAccounts: () => void;
};
const unreadable = (code: string, message: string) => ({code, message});
/** What a read that finds nothing says (the codes `readConsistently` retries on, with a 404): the item is not in the answer yet. */
const missingCodes = ['STATE_NOT_FOUND', 'STATE_TARGET_MISMATCH'];
/** A guarded-reader binding: the connection's login (its revision, not token bytes) must stay the one the first read used. */
const sameLogin = (message: string) => ({
  value: (credentials: Credentials) => loginStamp(credentials),
  changed: (): never => bad(message, 'CONNECTION_AUTHORITY_CHANGED'),
});
/** A resource of a login and an account, as one key. */
const resourceKey = (c: Connection, account: string, resource: string) =>
  [c.tenantId, c.id, account, resource].join('\0');
export class WriteVerifier {
  constructor(
    private store: Store,
    private registry: Registry,
    private transport: NativeTransport,
    private credentials: CredentialProvider,
  ) {}
  /**
   * What this verification renewed for its own reads, as login, account and resource. MirrorService.verifyWrite makes one WriteVerifier for
   * each verify call, and nothing here is written to the store: no prepare, execute, plan step or later verification can find it, and a
   * verification repeated every minute leaves nothing writable (the security review of 2026-11-27, F1).
   */
  private readonly renewed = new Set<string>();
  /**
   * The store as this verification's reads see it (the scope guard's, and the request's own authority check): `ownsResource` also holds for
   * what the call renewed. Everything else is the store's own, bound to it, so the view writes nothing.
   */
  private reads(): Store {
    const renewed = this.renewed;
    return new Proxy(this.store, {
      get(store, name) {
        if (name === 'ownsResource')
          return (c: Connection, account: string, resource: string) =>
            store.ownsResource(c, account, resource) || renewed.has(resourceKey(c, account, resource));
        const member = Reflect.get(store, name, store);
        return typeof member === 'function' ? member.bind(store) : member;
      },
    });
  }
  /**
   * The scope guard for a verification's read. A read-back is of what the review itself wrote, so when the guard refuses only because the
   * observation of that ID lapsed (this login observed it before and nothing has cleared it since), the ID counts as owned for the rest of
   * this call and the guard is asked once more: the owner's friction B3, a correct write read "unverified" after the window (r25-fr-window;
   * the lead's decision of 2026-11-27: whatever the object is, since this only reads back what AMCP wrote). Only a provider that names the
   * resource of a path (`scope.lapsedResource`) is renewed. An ID this login never observed, one a re-issue cleared and every other refusal
   * stand, and no prepare, execute or plan step comes through here.
   */
  private authorize(read: CompiledRequest, connection: Connection): string {
    const guard = new ScopeGuard(this.registry, this.reads());
    try {
      return guard.authorize(read, connection);
    } catch (e) {
      const details = e instanceof MirrorError && e.code === 'RESOURCE_SCOPE_REQUIRED' ? e.details : undefined,
        resource =
          typeof details?.path === 'string'
            ? providerHooks(read.gateway)?.scope?.lapsedResource?.(details.path)
            : undefined;
      if (
        !resource ||
        typeof details?.account_id !== 'string' ||
        !this.store.ownershipLapsed(connection, details.account_id, resource)
      )
        throw e;
      this.renewed.add(resourceKey(connection, details.account_id, resource));
      return guard.authorize(read, connection);
    }
  }
  private async request(actor: Actor, plan: CompiledRequest, connection: Connection, auth: Credentials) {
    const access = nativeAuthority(this.reads(), this.registry, actor, plan, connection, auth);
    const response = await this.transport.request(plan, access(), auth, undefined, {beforeAttempt: access});
    access();
    return response;
  }
  /**
   * The reader a family's verification uses, the counterpart of the review's. Each read must be read-only. Before the
   * credentials are fetched, after, and after the response, the actor must still be active, the `actor` check runs,
   * the connection is resolved, `check` runs on it and the scope guard authorizes the read. A binding keeps the login
   * the first read used; `after` sees the connection and response last checked and may return the response to use.
   */
  private guardedReader(
    actor: Actor,
    plan: CompiledRequest,
    connectionId: string,
    unsafe: string,
    options: VerificationReadOptions = {},
  ) {
    let bound: string | undefined;
    return async (read: CompiledRequest): Promise<TransportResult> => {
      if (!independentlyReadOnly(read)) bad(unsafe, 'VERIFICATION_UNSUPPORTED');
      const access = () => {
        this.store.assertActorActive(actor);
        options.actor?.();
        const current = this.store.resolveConnection(actor, plan.gateway, plan.accountId, connectionId);
        options.check?.(current);
        this.authorize(read, current);
        if (
          options.binding &&
          bound !== undefined &&
          options.binding.value(this.store.credentials(actor.tenantId, current.id)) !== bound
        )
          options.binding.changed();
        return current;
      };
      const current = access(),
        auth = await this.credentials.get(current);
      if (options.binding) bound ??= options.binding.value(auth);
      access();
      const response = await this.request(actor, read, current, auth);
      return options.after?.(read, access(), response, auth) ?? response;
    };
  }
  /** A completed write's review, its claim's result and its connection, checked for the actor as a read-back checks them (verify and inspect). */
  private open(actor: Actor, reviewId: string): Opened {
    const review = read(this.store, actor, 'write_review', reviewId);
    if (review.user_id !== actor.userId && actor.role !== 'admin')
      bad('This write belongs to another actor.', 'FORBIDDEN');
    const row = writeClaim(this.store, actor.tenantId, reviewId);
    if (row?.state !== 'complete' || !row.result)
      bad(
        'The write outcome is uncertain or unavailable; verification cannot make it safe to resubmit.',
        'WRITE_OUTCOME_UNCERTAIN',
      );
    const result = JSON.parse(row.result),
      plan = review.plan as CompiledRequest,
      c = this.store.resolveConnection(actor, plan.gateway, plan.accountId, review.connection_id);
    // Every other account the write changes (Apple's shared budget) is checked like the selected one, at each read.
    const checkSharedAccounts = () => {
      for (const account of providerHooks(plan.gateway)?.writes?.sharedAccounts?.(plan) ?? [])
        this.store.resolveConnection(actor, plan.gateway, account, c.id);
    };
    checkSharedAccounts();
    const family = familyOf(plan);
    family?.actor?.(plan, actor, true);
    family?.scope?.(c, false, plan);
    if (result.success !== true)
      // An outcome that says the provider's answer was not accepted passes its marker and its facts on, so this refusal has the
      // remedy of that and not the advice to check access, scopes or tier (r12-gpreview, lead review S4-4).
      bad(
        'Inspect the retained partial failure before recovery.',
        'WRITE_PARTIAL_OR_FAILED',
        mismatchedAnswerDetails(result.data),
      );
    return {review, result, plan, c, family, checkSharedAccounts};
  }
  /** One page-by-page read with every actor, scope and login check of a read-back, whichever request it is (an item's own, or a batch's shared one). */
  private reader(actor: Actor, ctx: Opened, live?: () => void) {
    const {plan, c, family, checkSharedAccounts} = ctx;
    return async (request: CompiledRequest) => {
      live?.();
      this.store.assertActorActive(actor);
      checkSharedAccounts();
      const current = this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id);
      this.authorize(request, current);
      const auth = await this.credentials.get(current);
      this.store.assertActorActive(actor);
      this.authorize(request, this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id));
      let response;
      try {
        response = await readThroughFamilies(request, async page => {
          this.store.assertActorActive(actor);
          const latest = this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id);
          family?.readCheck?.(latest);
          this.authorize(page, latest);
          const result = await this.request(actor, page, latest, auth);
          this.store.assertActorActive(actor);
          const current = this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id);
          family?.readCheck?.(current);
          this.authorize(page, current);
          return result;
        });
      } catch (e) {
        const absent = optionalMissingState(request, e);
        if (!absent) throw e;
        response = absent;
      }
      this.store.assertActorActive(actor);
      this.authorize(request, this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id));
      return response;
    };
  }
  /**
   * What the reads of the writes of `reviewIds` hold, for a check that saves nothing (R2.5 M5, r25-m5-verify, `verify_plan`): each review's reads
   * and what they expect, built locally, then (`read`) the items the caller picks read together with the others of their batch key across all the
   * reviews (one request for a resource type and account), at most `maxBatchNames` a request. It saves no verification, uses no cache, remembers no
   * resource and audits nothing, and an item it cannot read has no `live` and says why: it is never taken as verified. A family that verifies
   * itself (`verify`) cannot be shown to read without saving, so its items are unreadable.
   */
  inspect(actor: Actor, entries: {key: string; review_id: string}[]): Inspection {
    const items: InspectedItem[] = [];
    for (const {key, review_id: reviewId} of entries) {
      try {
        const ctx = this.open(actor, reviewId),
          {plan, result, review, family} = ctx;
        if (family?.verify) {
          items.push({
            key,
            review_id: reviewId,
            unreadable: unreadable(
              'VERIFICATION_UNSUPPORTED',
              'The own read-back of this kind of write saves a receipt, so a check that saves nothing does not run it.',
            ),
          });
          continue;
        }
        const reads = verificationReads(plan, result, this.registry, review.state);
        if (!reads.length) {
          items.push({
            key,
            review_id: reviewId,
            unreadable: unreadable('VERIFICATION_UNSUPPORTED', 'No native read shows the result of this write.'),
          });
          continue;
        }
        const volatile = reviewVolatile(plan.gateway);
        for (const item of reads) {
          if (!obj(item.expected) || !Object.keys(item.expected).length || !independentlyReadOnly(item.read))
            items.push({
              key,
              review_id: reviewId,
              resource_id: item.id,
              unreadable: unreadable(
                'VERIFICATION_UNSUPPORTED',
                'No complete configuration read contract exists for this write.',
              ),
            });
          else
            items.push({
              key,
              review_id: reviewId,
              resource_id: item.id,
              planned: normalize(item.expected, volatile) as JsonObject,
              optional: item.readOptional ?? [],
              internal: {ctx, item, volatile},
            });
        }
      } catch (e) {
        if (!(e instanceof MirrorError)) throw e;
        items.push({key, review_id: reviewId, unreadable: unreadable(e.code, e.message)});
      }
    }
    return {
      items,
      read: async (wanted, deadline) => {
        let requests = 0;
        const todo = wanted.filter(i => i.internal && !i.unreadable),
          units: InspectedItem[][] = [],
          byKey = new Map<string, InspectedItem[]>();
        for (const i of todo) {
          const batch = i.internal!.item.batch;
          if (!batch) units.push([i]);
          else
            byKey.set(i.internal!.ctx.c.id + '\0' + batch.key, [
              ...(byKey.get(i.internal!.ctx.c.id + '\0' + batch.key) ?? []),
              i,
            ]);
        }
        for (const group of byKey.values()) {
          const size = Math.min(group[0]!.internal!.item.batch!.max ?? maxBatchNames, maxBatchNames);
          for (let at = 0; at < group.length; at += size) units.push(group.slice(at, at + size));
        }
        for (const unit of units) {
          if (Date.now() >= deadline) {
            for (const i of unit) i.unread = true;
            continue;
          }
          const first = unit[0]!.internal!;
          try {
            for (const i of unit)
              i.internal!.ctx.family?.bindVerificationRead?.(i.internal!.ctx.plan, i.internal!.item.read, i.review_id);
            const request = first.item.batch
              ? first.item.batch.merge(unit.map(i => i.internal!.item.read))
              : first.item.read;
            if (!independentlyReadOnly(request))
              bad('No complete configuration read contract exists for this write.', 'VERIFICATION_UNSUPPORTED');
            requests++;
            const response = await this.reader(actor, first.ctx)(request);
            first.ctx.checkSharedAccounts();
            for (const i of unit) {
              const {item, volatile} = i.internal!;
              try {
                const answer = item.batch
                  ? {...response, data: item.batch.find(response.data as JsonObject)}
                  : response;
                validateState(item.read, answer);
                const live = normalize(entity(item.read, answer.data as JsonObject), volatile) as JsonObject;
                if (live?.amcp_absent === true)
                  i.unreadable = unreadable(
                    'STATE_NOT_FOUND',
                    'The provider does not return this resource (it is absent, or not readable).',
                  );
                else i.live = live;
              } catch (e) {
                // The refusals a lone read treats as not read yet: this item is missing from the answer.
                if (e instanceof MirrorError && (e.status === 404 || missingCodes.includes(e.code)))
                  i.unreadable = unreadable(
                    'STATE_NOT_FOUND',
                    'The provider does not return this resource (it is absent, or not readable).',
                  );
                else throw e;
              }
            }
          } catch (e) {
            if (!(e instanceof MirrorError)) throw e;
            for (const i of unit) i.unreadable = unreadable(e.code, e.message);
          }
        }
        return {requests};
      },
    };
  }
  /**
   * `sink`, when a caller waits for the answer a few seconds at most (the inline read-back of an execute, src/write-inline-check.ts), is filled as the
   * read-back goes: how many resources it means to read, and each check as it is finished. The read-back itself is the same, with or without it.
   */
  async verify(actor: Actor, reviewId: string, sink?: VerificationSink): Promise<JsonObject> {
    const ctx = this.open(actor, reviewId),
      {review, result, plan, c, family, checkSharedAccounts} = ctx;
    const cached = optional(this.store, actor.tenantId, 'write_verification', reviewId),
      cacheVersion = verificationContractVersion(plan);
    if (
      !family?.verifyEveryTime &&
      cached?.status === 'verified' &&
      cached.verification_cache_version === cacheVersion &&
      Date.now() - cached.checked_at < 10000
    )
      return {...cached, cached: true};
    let reads: ReturnType<typeof verificationReads> = [],
      status = 'unverified',
      checks: JsonObject[] = [],
      resources: JsonObject[] = [],
      retryUseful = false;
    const previousChecks: JsonObject[] = Array.isArray(cached?.checks) ? cached.checks : [];
    // The inline read-back (src/write-inline-check.ts) says `stopped` when its wait is over: from then on nothing more is asked of the provider, and a read
    // that was cut short stores no receipt (the queued job reads it, once). A read already in flight ends as it is.
    let interrupted = false;
    const live = () => {
      if (!sink?.stopped) return;
      interrupted = true;
      throw new Error('The inline read-back stopped.');
    };
    try {
      const own = family?.verify?.(plan, {
        result,
        state: review.state,
        reviewId,
        connection: c,
        store: this.store,
        actor,
        guarded: (unsafe, options) => {
          const reader = this.guardedReader(actor, plan, c.id, unsafe, options);
          return read => {
            live();
            return reader(read);
          };
        },
        sameLogin,
        current: () => this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id),
      });
      if (own) {
        const verified = await own;
        status = verified.status;
        checks = verified.checks;
        resources = verified.resources ?? [];
        if (sink) {
          sink.total += checks.length;
          sink.checks.push(...checks);
        }
      } else {
        reads = verificationReads(plan, result, this.registry, review.state);
        if (sink) sink.total += reads.length;
        // What changes by itself in this provider's lists is left out of each item on both sides, as it always was.
        const volatile = reviewVolatile(plan.gateway),
          compare = (item: (typeof reads)[number]) => {
            if (!obj(item.expected) || !Object.keys(item.expected).length || !independentlyReadOnly(item.read))
              bad('No complete configuration read contract exists for this write.', 'VERIFICATION_UNSUPPORTED');
            const planned = normalize(item.expected, volatile),
              optional = item.readOptional ?? [],
              // A read-optional field the read omits is compared with the write response instead.
              split = (actual: unknown) => {
                const exp = {...planned},
                  ack = {...(item.acknowledged ?? {})};
                for (const field of optional)
                  if (obj(actual) && actual[field] === undefined && Object.hasOwn(exp, field)) {
                    ack[field] = {sent: exp[field], echoed: obj(result.data) ? result.data[field] : undefined};
                    delete exp[field];
                  }
                return {exp, ack};
              },
              // The provider has been seen to ignore the status this create sends (src/known-behaviours.ts): a read that differs in exactly that field, from what was
              // sent to what the provider is known to set, is a finding at its first read and not a disagreement that may still be settling.
              known = item.known ? knownBehaviours[item.known] : undefined,
              explains = (actual: unknown) => !!known && explainedBy(known, split(actual).exp, actual);
            return {
              split,
              explains,
              matches: (actual: unknown) => differing(split(actual).exp, actual).length === 0 || explains(actual),
            };
          };
        const fetchRead = this.reader(actor, ctx, live);
        // Items that share a batch key are read together, at most `maxBatchNames` to a request (R2.5 M5, r25-m5-readbacks). Each keeps its own
        // check: an item the shared answer leaves out has no value, so it can only be inconclusive, and a partial answer never verifies it.
        const chunkOf = new Map<(typeof reads)[number], typeof reads>(),
          batchReadbacks = new Map<(typeof reads)[number], Readback>(),
          byKey = new Map<string, typeof reads>();
        for (const item of reads)
          if (item.batch) byKey.set(item.batch.key, [...(byKey.get(item.batch.key) ?? []), item]);
        for (const group of byKey.values())
          for (
            let size = Math.min(group[0]!.batch!.max ?? maxBatchNames, maxBatchNames), at = 0;
            at < group.length;
            at += size
          ) {
            const chunk = group.slice(at, at + size);
            for (const member of chunk) chunkOf.set(member, chunk);
          }
        const bound = new Set<(typeof reads)[number]>(),
          bind = (item: (typeof reads)[number]) => {
            if (bound.has(item)) return;
            bound.add(item);
            family?.bindVerificationRead?.(plan, item.read, reviewId);
          };
        const readChunk = async (chunk: typeof reads) => {
          for (const member of chunk) bind(member);
          const compared = chunk.map(compare),
            shared = chunk[0]!.batch!.merge(chunk.map(member => member.read));
          if (!independentlyReadOnly(shared))
            bad('No complete configuration read contract exists for this write.', 'VERIFICATION_UNSUPPORTED');
          const results = await readEachConsistently<JsonObject>(
            chunk.length,
            async () => {
              const response = await fetchRead(shared);
              checkSharedAccounts();
              return chunk.map(member => {
                try {
                  const answer = {...response, data: member.batch!.find(response.data as JsonObject)};
                  validateState(member.read, answer);
                  return normalize(entity(member.read, answer.data as JsonObject), volatile);
                } catch (e) {
                  // The same refusals a lone read treats as not read yet (src/read-consistency.ts): this item is missing from the answer.
                  if (e instanceof MirrorError && (e.status === 404 || missingCodes.includes(e.code))) return undefined;
                  throw e;
                }
              });
            },
            (i, actual) => compared[i]!.matches(actual),
          );
          chunk.forEach((member, i) => batchReadbacks.set(member, results[i]!));
        };
        for (const item of reads) {
          live();
          bind(item);
          const {split, explains, matches} = compare(item);
          if (item.batch && !batchReadbacks.has(item)) await readChunk(chunkOf.get(item)!);
          const readback =
            batchReadbacks.get(item) ??
            (await readConsistently(async () => {
              const response = await fetchRead(item.read);
              validateState(item.read, response);
              checkSharedAccounts();
              return normalize(entity(item.read, response.data as JsonObject), volatile);
            }, matches));
          const actual = readback.value as JsonObject,
            {exp: expected, ack: acknowledged} = split(actual),
            changed = differing(expected, actual),
            explained = changed.length > 0 && explains(actual),
            agrees = readback.consistent && !explained,
            unacknowledged = Object.entries(acknowledged)
              .filter(([, v]) => differing(normalize(v.sent, volatile), normalize(v.echoed, volatile)).length)
              .map(([k]) => '/' + k);
          // The provider's phase of what the write started (GA4's provider jobs); verified without one.
          const providerPhase = providerHooks(item.read.gateway)?.writes?.verificationPhase,
            measured = explained
              ? 'mismatch'
              : readback.consistent
                ? providerPhase
                  ? providerPhase(item.read, actual)
                  : 'verified'
                : 'inconclusive',
            // What was read is hashed over the fields that were checked (R2.5 r25-fr-verify, the owner's friction B5): the whole entity always holds more than was
            // sent, so a check that verified showed two hashes that differ. With nothing differing the checked fields are what was sent, and the hashes are equal.
            hashes = checkHashes(changed, expected, checkedView(expected, actual)),
            actualHash = hashes.actual_hash,
            // Every read of this round returned the same differing state. When the previous round saw the same
            // state too, the disagreement is not propagation: it is a mismatch, and reading again changes nothing.
            stableReads = !readback.consistent && readback.stable === true,
            settled =
              stableReads &&
              previousChecks.some(
                (p: JsonObject) => p.resource_id === item.id && p.actual_hash === actualHash && p.stable_reads === true,
              ),
            phase = settled ? 'mismatch' : measured === 'verified' && unacknowledged.length ? 'inconclusive' : measured;
          if (phase === 'inconclusive' && !readback.consistent && !settled) retryUseful = true;
          const check: JsonObject = {
            resource_id: item.id,
            status: phase,
            code:
              phase === 'inconclusive'
                ? 'VERIFICATION_INCONCLUSIVE'
                : phase === 'mismatch'
                  ? 'VERIFICATION_MISMATCH'
                  : undefined,
            read_attempts: readback.attempts,
            changed_fields: changed,
            ...(phase === 'mismatch' ? {diff: fieldDiff(expected, actual, changed)} : {}),
            ...(stableReads ? {stable_reads: true} : {}),
            ...(explained ? {known: item.known} : {}),
            ...hashes,
            checked_fields: Object.keys(expected),
            ...(Object.keys(acknowledged).length
              ? {
                  acknowledged_fields: Object.keys(acknowledged),
                  acknowledgment:
                    'The native read did not return these fields; they are compared with the provider write response.',
                  ...(unacknowledged.length ? {unacknowledged_fields: unacknowledged} : {}),
                }
              : {}),
            ...(item.unobservable?.length
              ? {
                  unobservable_fields: item.unobservable,
                  unobservable:
                    'Neither the write response nor any native read returns these sent fields, so they cannot be compared.',
                }
              : {}),
            ...(item.observe?.(actual) ?? {}),
          };
          checks.push(check);
          sink?.checks.push(check);
          family?.afterReadBack?.(
            plan,
            {id: item.id, expected: item.expected, actual, consistent: agrees},
            {
              store: this.store,
              result,
              current: () => this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id),
            },
          );
          const created = agrees ? (family?.verifiedResources?.(plan, actual as JsonObject) ?? []) : [];
          if (created.length) {
            const current = this.store.resolveConnection(actor, plan.gateway, plan.accountId, c.id);
            family!.scope?.(current, true, plan);
            for (const id of created) this.store.rememberResource(current, plan.accountId!, id);
          }
        }
        status = reads.length
          ? checks.some(c => c.status === 'failed')
            ? 'failed'
            : checks.every(c => c.status === 'verified')
              ? 'verified'
              : checks.some(c => c.status === 'pending')
                ? 'pending'
                : checks.some(c => c.status === 'mismatch')
                  ? 'mismatch'
                  : 'inconclusive'
          : 'unsupported';
      }
    } catch (e) {
      if (interrupted) throw e;
      if (family?.pendingOnRetryableError?.(plan) && e instanceof MirrorError && e.retryable) status = 'pending';
      checks.push({
        status: status === 'pending' ? 'pending' : 'unverified',
        code: e instanceof MirrorError ? e.code : 'READ_FAILED',
        message: e instanceof MirrorError ? e.message : 'Verification read failed.',
      });
    }
    // A family's own read-back may have given way to the stop as to any failed read: what it answers then is no receipt.
    if (interrupted) throw new Error('The inline read-back stopped.');
    this.store.assertActorActive(actor);
    const receipt = {
      review_id: reviewId,
      connection_id: c.id,
      account_id: plan.accountId,
      action: plan.action,
      status,
      ...(cacheVersion ? {verification_cache_version: cacheVersion} : {}),
      ...(status === 'inconclusive' ? {code: 'VERIFICATION_INCONCLUSIVE'} : {}),
      ...(status === 'mismatch' ? {code: 'VERIFICATION_MISMATCH'} : {}),
      checks,
      // What the operator accepts when accepting the observed state: one hash over every resource read back.
      ...(['mismatch', 'inconclusive'].includes(status) && checks.every(c => typeof c.actual_hash === 'string')
        ? {actual_hash: observedHash(checks)}
        : {}),
      checked_at: Date.now(),
      automatic_retry_of_mutation: false,
      recovery:
        'Preserve successful resources. Field disagreement after bounded reads is inconclusive, not permission to repeat a mutation. Corrective writes need a new review; verification never resets idempotency.',
      // Another read is suggested only when it can change the answer: never for a mismatch or a missing echo.
      ...(status === 'pending' || (status === 'inconclusive' && (retryUseful || !reads.length))
        ? {
            retry_read_after_ms:
              family?.retryReadAfterMs ??
              (checks.some(c => c.stable_reads === true && c.status === 'inconclusive') ? 5000 : 1000),
            next_call: {tool: 'amcp_campaign', arguments: {action: 'verify', review_id: reviewId}},
          }
        : {}),
    };
    if (resources.length) Object.assign(receipt, {verified_resources: resources});
    this.store.putDocument(actor.tenantId, 'write_verification', reviewId, receipt);
    audit(this.store, actor, 'write_verification', {
      connection_id: c.id,
      account_id: plan.accountId,
      review_id: reviewId,
      status,
    });
    return receipt;
  }
}
/** The value at a path as `differing` names it (`/status`, `/a/b`), or undefined. */
export const valueAt = (value: unknown, path: string): unknown =>
  path
    .slice(1)
    .split('/')
    .reduce((o: any, k) => (o && typeof o === 'object' ? o[k] : undefined), value);
/**
 * Whether a read differs from what was sent in exactly the field a known behaviour names (src/known-behaviours.ts), from what the create sent to what the
 * provider is known to set, and in nothing else.
 */
function explainedBy(known: KnownBehaviour, expected: unknown, actual: unknown): boolean {
  const changed = differing(expected, actual);
  return (
    changed.length === 1 &&
    changed[0] === known.field &&
    valueAt(expected, known.field) === known.sent &&
    valueAt(actual, known.field) === known.reads
  );
}
/** The fields a mismatch disagrees on, with what was sent and what the provider holds (bounded; provider text). */
function fieldDiff(expected: unknown, actual: unknown, changed: string[]): JsonObject[] {
  const clip = (v: unknown) => {
    const text = JSON.stringify(v ?? null);
    return text.length > 300 ? {omitted_bytes: Buffer.byteLength(text)} : (v ?? null);
  };
  return changed
    .slice(0, 20)
    .map(field => ({field, expected: clip(valueAt(expected, field)), actual: clip(valueAt(actual, field))}));
}
/** One hash over every resource a verification read back; with one resource, that resource's own actual_hash. */
export function observedHash(checks: JsonObject[]): string {
  return checks.length === 1
    ? checks[0]!.actual_hash
    : fingerprint(checks.map(c => [c.resource_id ?? null, c.actual_hash]));
}
