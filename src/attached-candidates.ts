import {normalizeAccount} from './account-id.js';
import {MirrorError} from './errors.js';
import type {Store} from './store.js';
import type {Actor, JsonObject} from './types.js';

/**
 * The attached assets an account may use, for the one-candidate rule (r25-auto, owner 2026-12-01: nobody types an ID the
 * platform proves from the login). Names no provider and imports no provider module: a caller says which kind of asset, and
 * how to word it, in its own provider's facts.
 *
 * A candidate is a row of the login's stored inventory (`website_assets`, which the automatic run and a tab sync write) whose
 * parent is the account AND that carries a proof, the read that listed it for that account (src/attached-assets.ts). A row with
 * no parent or no proof (a login-level inventory row, such as the Pages a tab sync lists) is never a candidate.
 *
 * Who sees what is the rule of `visibleConnection` (server/website-connections.ts): the login as `Store.connectionsFor(actor)`
 * narrows it, so a member limited to a client access set resolves only their own accounts, and an account outside the set answers
 * as an account with nothing attached.
 *
 * A stored attachment only CHOOSES. It is never the proof of a write: the live read of the review at prepare and at execute is
 * (Meta's `promote_pages` and `adspixels` reads in src/meta-prerequisites.ts, the creative identity reads in
 * src/meta-creative-state.ts), and a stale attachment is refused there.
 */

/** One attached asset of an account, as the stored inventory holds it. */
export interface AttachedCandidate {
  /** The provider's own ID (`providerId ?? id`). */
  readonly id: string;
  readonly name?: string;
  /** The read that proved it: its path, never its query. */
  readonly proof: string;
  /** The container the asset is read through (a lead form's Page), when it has one. */
  readonly container?: string;
  readonly status?: string;
  /** What the platform's read said of it beyond a name (an identity's type and Business Center): short plain IDs and codes, never text. */
  readonly facts?: Readonly<Record<string, string>>;
}

/**
 * How far the last read of this kind for this account can be trusted: `read` (the kind was read and no failure of it names this
 * account or the whole kind), `incomplete` (a read of this account, or of the whole kind, failed or was cut short, so "exactly one"
 * proves nothing) or `unread` (no group of the kind is stored, or the account is not the actor's).
 */
export type AttachedState = 'read' | 'incomplete' | 'unread';

export interface AttachedLookup {
  readonly candidates: AttachedCandidate[];
  readonly state: AttachedState;
  /**
   * Why an `incomplete` list is (r25-smartplus-catalog-3a, F2): the codes of the failures that name this account or the whole kind (`ASSET_SYNC_LIMIT`,
   * `ASSET_RESPONSE_INVALID`...), never their text. Absent for a list that was read.
   */
  readonly reasons?: readonly string[];
  /** Whether any failure of this account (not only the five rows of `failures`) was marked retryable: a later read may answer differently (r25-error-leftovers S3-G). */
  readonly retryable?: true;
  /** The containers (Business Center IDs) whose read failed, when the diagnostics name them. */
  readonly where?: readonly string[];
  /** What TikTok answered for each failed container: its numeric code and message as the diagnostic holds them (no token or request), so a live check shows it. */
  readonly failures?: readonly {container?: string; code?: string; message?: string; retryable?: boolean}[];
  /** Containers the platform answered that they cannot hold this kind at all (not failures): its code and message, so a live check shows it. */
  readonly skipped?: readonly {container?: string; code?: string; message?: string}[];
}

export interface AttachedQuery {
  readonly connection_id: string;
  readonly account_id: string;
  /** The inventory group: `pages`, `pixels`, `lead_forms`... (the provider's asset kind). */
  readonly kind: string;
  /** Only rows read through this container (a lead form's Page). */
  readonly container?: string;
  /** Rows with one of these statuses (upper case) are no candidates: an archived lead form. */
  readonly exclude_status?: readonly string[];
}
/**
 * The candidates of one kind for the account of the request being reviewed, for the actor who prepares it: what the review hands a provider
 * that completes a request from the account's stored attachments (`ownState.complete`, src/provider-adapter.ts).
 */
export type AttachedFor = (
  kind: string,
  options?: {readonly container?: string; readonly exclude_status?: readonly string[]},
) => AttachedLookup;

const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
/** Third-party text placed in a sentence: one line, bounded. */
const clean = (v: string) =>
  v
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, 100);

/**
 * The candidates of one account in one stored inventory document, without any actor check: for a caller that already holds the
 * login and the account through `connectionsFor(actor)` (recipe_context walks its targets this way).
 */
export function attachedFrom(doc: JsonObject | undefined, gateway: string, query: AttachedQuery): AttachedLookup {
  const groups = Array.isArray(doc?.groups) ? (doc?.groups as unknown[]) : [],
    group = groups.find(g => object(g) && g.kind === query.kind);
  if (!object(group)) return {candidates: [], state: 'unread'};
  const wanted = normalizeAccount(gateway, query.account_id),
    rows = Array.isArray(group.assets) ? (group.assets as unknown[]) : [],
    seen = new Set<string>(),
    candidates: AttachedCandidate[] = [];
  for (const row of rows) {
    if (!object(row) || typeof row.proof !== 'string' || !row.proof || row.parentId === undefined) continue;
    if (normalizeAccount(gateway, row.parentId) !== wanted) continue;
    if (query.container !== undefined && row.containerId !== query.container) continue;
    if (row.status !== undefined && query.exclude_status?.includes(String(row.status).toUpperCase())) continue;
    const id = row.providerId ?? row.id;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    const facts = object(row.facts)
      ? Object.fromEntries(Object.entries(row.facts).filter(([, v]) => typeof v === 'string' && v !== ''))
      : {};
    candidates.push({
      id,
      ...(text(row.name) && row.name !== id ? {name: clean(row.name as string)} : {}),
      proof: row.proof,
      ...(text(row.containerId) ? {container: row.containerId as string} : {}),
      ...(text(row.status) ? {status: row.status as string} : {}),
      ...(Object.keys(facts).length ? {facts: facts as Record<string, string>} : {}),
    });
  }
  // A complete group was read to its end. An incomplete one carries a diagnostic for each thing that failed: one that names this
  // account, or none at all (the whole kind failed, or the run read fewer accounts than the login holds), leaves "exactly one" unproven.
  // A container (a Business Center) the login has no access to (PROVIDER_ACCESS_DENIED: TikTok's permission answer) holds nothing this login can use, so it is
  // skipped and does not leave the list unproven (r25-smartplus-catalog-4, live finding 2026-12-06); any other failure still does.
  const noAccess = (d: JsonObject) =>
      d.code === 'PROVIDER_ACCESS_DENIED' && d.container_denied === true && typeof d.parent_id === 'string',
    diagnostics = (Array.isArray(group.diagnostics) ? group.diagnostics.filter(object) : []).filter(d => !noAccess(d)),
    failed =
      group.complete !== true &&
      (!diagnostics.length ||
        diagnostics.some(d => d.account_id === undefined || normalizeAccount(gateway, d.account_id) === wanted)) &&
      !(Array.isArray(group.diagnostics) && group.diagnostics.length > 0 && !diagnostics.length);
  // Containers the platform says cannot hold this kind at all (TikTok's asset_type refusal, r25-tiktok-error-truths F2): no failure, named with the platform's code and message.
  const clip = (v: unknown, n: number): string | undefined =>
      typeof v === 'string' || typeof v === 'number'
        ? String(v)
            .replace(/[\r\n]+/g, ' ')
            .slice(0, n)
        : undefined,
    skipped = (Array.isArray(group.skipped) ? group.skipped.filter(object) : []).slice(0, 5).map(d => {
      const container = clip(d.container, 32),
        code = clip(d.code, 64),
        message = clip(d.message, 200);
      return {...(container ? {container} : {}), ...(code ? {code} : {}), ...(message ? {message} : {})};
    }),
    skippedPart = skipped.length ? {skipped} : {};
  if (!failed) return {candidates, state: 'read', ...skippedPart};
  const mine = diagnostics.filter(
      d => d.account_id === undefined || normalizeAccount(gateway, d.account_id) === wanted,
    ),
    reasons = [
      ...new Set(
        mine
          .map(d => (typeof d.code === 'string' && /^[A-Z_]{1,64}$/.test(d.code) ? d.code : undefined))
          .filter((c): c is string => c !== undefined),
      ),
    ],
    // The Business Centers (IDs the login already knows) that failed to read, so the refusal can name them.
    where = [
      ...new Set(
        mine
          .map(d => (typeof d.parent_id === 'string' && /^[0-9]{1,32}$/.test(d.parent_id) ? d.parent_id : undefined))
          .filter((c): c is string => c !== undefined),
      ),
    ];
  const failures = mine.slice(0, 5).map(d => {
    const p = object(d.provider) ? d.provider : {},
      container = clip(d.parent_id, 32),
      code = clip(p.code ?? d.code, 64),
      message = clip(p.message ?? d.message, 200);
    return {
      ...(container ? {container} : {}),
      ...(code ? {code} : {}),
      ...(message ? {message} : {}),
      // A temporary failure (a throttle, TikTok's own outage, a timeout) is met differently by a later read (r25-tiktok-error-truths S1-1).
      ...(d.retryable === true ? {retryable: true} : {}),
    };
  });
  return {
    candidates,
    state: 'incomplete',
    ...(reasons.length ? {reasons} : {}),
    ...(where.length ? {where} : {}),
    ...(failures.length ? {failures} : {}),
    ...(mine.some(d => d.retryable === true) ? {retryable: true as const} : {}),
    ...skippedPart,
  };
}

/**
 * The candidates of an account for an actor: the login must be one the actor reaches (a client access set narrows it) and hold
 * the account. Anything else is `unread` with nothing, the answer of an account that has nothing attached, so it tells nothing.
 */
export function attachedCandidates(store: Store, actor: Actor, query: AttachedQuery): AttachedLookup {
  const login = store.connectionsFor(actor).find(c => c.id === query.connection_id);
  if (!login) return {candidates: [], state: 'unread'};
  const wanted = normalizeAccount(login.gateway, query.account_id);
  if (!login.accounts.some(a => normalizeAccount(login.gateway, a) === wanted))
    return {candidates: [], state: 'unread'};
  const doc = store.documents(actor.tenantId, 'website_assets').find(d => d.id === login.id);
  // r25-auto-fresh: a resolver read also starts the background refresh of attachments a day old or more.
  store.attachmentsRead?.(login, doc);
  const found = attachedFrom(doc, login.gateway, query);
  // A member limited to an access set learns no Business Center ID of the login (the website hides them the same way, r25-tiktok-error-truths S2-3):
  // the code and the message of each failure and skip stay, the container goes.
  if (actor.accessSetId === undefined) return found;
  const {where: _where, failures, skipped, ...rest} = found,
    bare = (rows?: readonly {container?: string}[]) => rows?.map(({container: _c, ...row}) => row);
  return {
    ...rest,
    ...(failures ? {failures: bare(failures)} : {}),
    ...(skipped ? {skipped: bare(skipped)} : {}),
  } as AttachedLookup;
}

/**
 * "<label> <id>, found automatically: the platform lists it for this account (read <the read that proves it>)." The statement of the
 * one-candidate rule. It names the ID only: a name is the platform's own text, and a review's reasons, warnings and refusals are AMCP's
 * sentences, shown unmarked (the lead's review M1, 2026-12-01). The name stays in a structured field of the answer, which the answer
 * marks as provider text (everything under `data`, and `error.details.candidates` of a choice).
 */
export function foundAutomatically(label: string, candidate: {readonly id: string; readonly proof: string}): string {
  return (
    label +
    ' ' +
    candidate.id +
    ', found automatically: the platform lists it for this account (read ' +
    candidate.proof +
    ').'
  );
}

/** What a person is told when nothing can be filled: nothing attached and why (what the platform lacks), or not known yet. */
export function attachedMissing(
  state: AttachedState,
  label: string,
  lacks: string,
  reasons?: readonly string[],
): string {
  if (state === 'read') return lacks;
  // A read cap (ASSET_SYNC_LIMIT) is met again by every Sync, so no Sync is suggested for it (r25-tiktok-error-truths S2-5, applied to every provider).
  if (state === 'incomplete' && reasons?.includes('ASSET_SYNC_LIMIT'))
    return (
      'The last read of this account’s ' +
      label +
      ' list hit a read limit, so AMCP cannot say which one belongs to it, and a Sync reads the same limit again. Send the ID yourself, or ask an administrator to bind it.'
    );
  return state === 'incomplete'
    ? 'The last read of this account’s ' +
        label +
        ' list did not finish, so AMCP cannot say which one belongs to it. Sync the login in Connections, then try again.'
    : 'AMCP has not read this account’s ' + label + ' list yet. Sync the login in Connections, then try again.';
}

/** The most candidates a refusal lists; the rest is a count. */
export const choiceListLimit = 20;

/**
 * The one-candidate rule's decision for a value a write leaves out, taken from one stored list (r25-auto-xrg): the candidate when `usable` leaves exactly
 * one and the list was read to its end; the choice refusal when it leaves several (a list that did not finish still names real candidates, the person
 * chooses among those, and the live read decides); otherwise nothing is chosen and `state` says why (`read`: the platform lists none; `unread` or
 * `incomplete`: AMCP cannot say yet). `shown` names a candidate in the refusal (an X user's ID is a fact of its row, not the row's ID), `nextCall` is the
 * call that sends the shown ID.
 */
export function chooseCandidate(
  lookup: AttachedLookup,
  usable: (c: AttachedCandidate) => boolean,
  what: Parameters<typeof choiceRefusal>[0],
  shown: (c: AttachedCandidate) => {id: string; name?: string},
  nextCall: (shownId: string) => JsonObject,
): {candidate: AttachedCandidate} | {state: AttachedState; reasons?: readonly string[]} {
  const rows = lookup.candidates.filter(usable);
  if (rows.length > 1) throw choiceRefusal(what, rows.map(shown), nextCall);
  // `reasons` (why an incomplete list is) lets the refusal say no Sync helps for a read limit (r25-tiktok-error-truths S2-5).
  return rows.length === 1 && lookup.state === 'read'
    ? {candidate: rows[0]!}
    : {state: lookup.state, ...(lookup.reasons?.length ? {reasons: lookup.reasons} : {})};
}

/**
 * The refusal of the one-candidate rule when several are attached: only those candidates (ID and name), each with the call that
 * sends it. Nothing is sent and nothing is chosen for the person: the refusal sets no call of its own (`details.next_call`), only one
 * per candidate. `code` is the provider's own `<PROVIDER>_<KIND>_CHOICE_REQUIRED`, declared in its remedy table. The message and the
 * remedy name no candidate: the names are the platform's own text, which only `details.candidates` holds, and errorResult
 * (src/errors.ts) marks that path untrusted for every code that ends in `_CHOICE_REQUIRED` (the lead's review M2, 2026-12-01).
 */
export function choiceRefusal(
  what: {
    code: string;
    label: string;
    field: string;
    limit?: number;
    /** The label in the plural, where it is not the label and an s. */
    plural?: string;
    /** An input AMCP never fills, even when only one is listed (an Instant Form: it decides what the ad is): the sentence says so. */
    decides?: true;
  },
  found: readonly {id: string; name?: string}[],
  nextCall?: (id: string) => JsonObject,
): MirrorError {
  const listed = found.slice(0, what.limit ?? choiceListLimit),
    many = what.plural ?? what.label + 's';
  return new MirrorError(
    what.code,
    what.decides
      ? 'This account has ' +
          found.length +
          ' ' +
          (found.length === 1 ? what.label : many) +
          '. AMCP never chooses one for you, because it decides what the ad is. Choose one and send it as ' +
          what.field +
          '; details.candidates lists only these, each with the call that sends it.'
      : 'This account has ' +
          found.length +
          ' ' +
          many +
          ', so AMCP cannot choose one. Choose one and send it as ' +
          what.field +
          '; details.candidates lists only these, each with the call that sends it.',
    {
      field: what.field,
      candidates: listed.map(c => ({
        id: c.id,
        ...(c.name ? {name: c.name} : {}),
        ...(nextCall ? {next_call: nextCall(c.id)} : {}),
      })),
      ...(found.length > listed.length ? {more: found.length - listed.length} : {}),
    },
    400,
  );
}
