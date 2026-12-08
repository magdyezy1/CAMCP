import type {Registry} from './catalog.js';
import type {NativeTransport} from './transport.js';
import type {Store} from './store.js';
import type {Actor, Connection, JsonObject} from './types.js';
import {normalizeAccount} from './account-id.js';
import {listingBinding, projectListing} from './account-free-listing.js';
import {accountKind, resolveAccountMetadata, type AccountKind} from './account-metadata.js';
import {spendCapConversion} from './budget-units.js';
import {withEffects} from './call-effects.js';
import {recordedCredentialHealth} from './connection-health.js';
import {accountPlatformGateways, accountPlatforms} from './context-operations.js';
import {writesPausedFor} from './owner-operations.js';
import {cursorBinding, decodeOffsetCursor, encodeOffsetCursor} from './page-cursor.js';
import {providerAccessStatus} from './provider-access.js';
import {providerOf} from './provider-adapters.js';
import {echoedText} from './provider-error-core.js';
import {readinessView, recordedScopeCheck} from './readiness.js';
import {violationSet} from './violation-set.js';
import {bad} from './workspace-core.js';

/**
 * `amcp_workspace {action:"matrix"}` (R2.5 M11, acceptance 1 and 4): which accounts the actor can read and write now, one row per login
 * and account, in one paged answer instead of one `check` per account. It reads what AMCP already holds and sends no provider request
 * (not even the background refresh of a stale discovery listing that other readers of the account metadata start). Each column is an
 * existing source, read the way the dashboard and `check` read it: truthful readiness (src/readiness.ts: the shared account-read
 * evidence, evaluated for this viewer), the recorded credential health, the transport's rate-limit view, the verified-write receipts,
 * the provider access register and the spend-cap currency table. An answer AMCP cannot give is `unknown`, never `yes`.
 */
export interface MatrixContext {
  store: Store;
  registry: Registry;
  transport: Pick<NativeTransport, 'rateLimit' | 'usageRecords'>;
  allowWrites: boolean;
}
/** Rows per page by default and at most (owner brief of M11: default 50, at most 100). */
const defaultLimit = 50,
  maxLimit = 100,
  emailLike = /[^\s@]+@[^\s@]+\.[^\s@]+/;
type Answer = 'yes' | 'no' | 'unknown';
type CredentialState = 'healthy' | 'expired' | 'reauthorization_required' | 'unknown';
interface Credential {
  state: CredentialState;
  reason?: string;
}
interface Slot {
  c: Connection;
  account: string;
  /** Set for an account the login reaches that nothing in AMCP binds: its stored discovery row. */
  asset?: JsonObject;
}

/** The credential column from what AMCP recorded of the login (src/connection-health.ts), never from the provider. */
function credentialColumn(health: JsonObject, now: number): Credential {
  const lapsed = typeof health.access_expires_at === 'number' && health.access_expires_at <= now;
  switch (health.state) {
    case 'reauthorization_required':
      return {
        state: 'reauthorization_required',
        reason: 'The provider rejected this login or its authorization ended.',
      };
    case 'client_changed':
      return {state: 'reauthorization_required', reason: 'This login was authorized under another OAuth client.'};
    case 'refresh_failed':
      return lapsed
        ? {state: 'expired', reason: 'The access token lapsed and its last renewal failed.'}
        : {state: 'unknown', reason: 'The last renewal failed; the current access token has not lapsed.'};
    case 'healthy':
    case 'expiring':
      return lapsed && health.renews_automatically === false
        ? {state: 'expired', reason: 'The access token lapsed and this login cannot renew itself.'}
        : {state: 'healthy'};
    default:
      return {state: 'unknown', reason: 'No credential health is recorded for this login yet.'};
  }
}
/** An account name as a row shows it: cleaned like any text a provider supplied, and never an e-mail address. */
const shownName = (v: unknown): string | null => {
  const text = echoedText(v, 100);
  return text && !emailLike.test(text) ? text : null;
};
const textOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() && v.length <= 300 ? v : null);

/**
 * The spend-cap column (M11 acceptance 4), reporting only: whether a cap stated in the account currency converts to the platform's
 * native amount. `check` carries the same fields for an account whose currency cannot be converted. Nothing is refused for it.
 */
export function spendCapFields(gateway: string, kind: AccountKind, currency: string | null): JsonObject {
  if (kind !== 'ad_account') return {spend_cap: 'not_applicable'};
  const state = spendCapConversion(gateway, currency);
  return {
    spend_cap: state,
    ...(state === 'currency_unconvertible'
      ? {
          spend_cap_reason:
            'Spend cap: cap currency unconvertible. This platform counts money in the minor unit of the account currency and the pinned offset table has none for ' +
            String(currency) +
            ', so a cap for this account must be stated in native units. This is reported only; nothing is refused for it.',
        }
      : state === 'unknown'
        ? {spend_cap_reason: 'The account currency is not recorded; check the account with live:true to read it.'}
        : state === 'native_units'
          ? {spend_cap_reason: 'No money unit is documented for this platform; a cap is stated in its native units.'}
          : {}),
  };
}

/** What `check` adds: the matrix row's cap fields for an account whose cap currency cannot be converted, and nothing for any other. */
export function unconvertibleCapFields(gateway: string, kind: AccountKind, currency: string | null): JsonObject {
  const fields = spendCapFields(gateway, kind, currency);
  return fields.spend_cap === 'currency_unconvertible' ? {...fields, currency} : {};
}

/** Why requests to this login or account stop now, whatever the stored read evidence says. */
function stopped(c: Connection, credential: Credential, cooldown: string | null): string | undefined {
  if (!c.enabled) return 'The connection is disabled.';
  if (credential.state === 'reauthorization_required' || credential.state === 'expired') return credential.reason;
  if (cooldown) return 'A provider cooldown holds requests until ' + cooldown + '.';
  return undefined;
}
const keyed = (view: JsonObject, key: string): JsonObject | undefined =>
  (view.checks as JsonObject[]).find(k => k.key === key);
const refused = (k: JsonObject) =>
  'The provider refused the exact account read' + (typeof k.code === 'string' ? ' (' + k.code + ')' : '') + '.';
const noRead = (view: JsonObject) =>
  view.readiness === 'not_applicable'
    ? 'This provider has no account read check; its own checks decide.'
    : view.stale === true
      ? 'The last account read is older than 15 minutes.'
      : 'No account read is on record.';
function readOf(store: Store, c: Connection, view: JsonObject, hold: string | undefined): [Answer, string] {
  if (hold) return ['no', hold];
  const read = keyed(view, 'provider_read');
  if (read?.status === 'passed') return ['yes', 'The exact account read succeeded within the last 15 minutes.'];
  if (read?.status === 'blocked') return ['no', refused(read)];
  if (recordedScopeCheck(store, c, 'read').status === 'blocked')
    return ['no', 'A required read permission is not recorded on this login.'];
  return ['unknown', noRead(view)];
}
const writeBlocks: Readonly<Record<string, string>> = {
  connection: 'The connection is disabled.',
  deployment_writes: 'Reviewed writes are switched off for this deployment.',
  writes_not_paused: 'An owner paused reviewed writes.',
  operator: 'Your role is read-only; reviewed writes need an operator.',
  account_grant: 'This account has no write grant.',
  provider_scopes: 'A required write permission is not recorded on this login.',
};
function writeOf(view: JsonObject, hold: string | undefined): [Answer, string] {
  if (hold) return ['no', hold];
  const checks = view.checks as JsonObject[],
    blocked = checks.find(k => k.status === 'blocked'),
    open = checks.find(k => k.status === 'unknown');
  if (blocked)
    return [
      'no',
      blocked.key === 'provider_read'
        ? refused(blocked)
        : (writeBlocks[blocked.key] ?? 'A reviewed-write prerequisite is not met.'),
    ];
  if (open)
    return [
      'unknown',
      open.key === 'provider_read'
        ? noRead(view)
        : 'AMCP cannot confirm the write permissions this login granted; the provider decides when a change is executed.',
    ];
  return view.ready === true
    ? ['yes', 'Every reviewed-write prerequisite passes for you.']
    : ['unknown', 'The prerequisites could not all be confirmed.'];
}
/**
 * The accounts a login reaches that nothing in AMCP binds, from its stored discovery: the group that lists the login's own accounts
 * (the one an account of the login is found in; the advertising accounts when it binds none yet). Shown whole to an administrator
 * without an access set and counted for everyone else (src/account-free-listing.ts); what a client access set does not reach is
 * neither shown nor counted.
 */
function unboundAccounts(store: Store, actor: Actor, c: Connection): {shown: JsonObject[]; notConnected: number} {
  const stored = store.repo('website_assets', actor.tenantId).payload(c.id),
    groups: JsonObject[] = stored && Array.isArray(stored.groups) ? stored.groups : [],
    vendor = (g: JsonObject): JsonObject[] =>
      Array.isArray(g.assets) ? g.assets.filter((a: JsonObject) => a?.source === 'vendor' && a.id !== undefined) : [],
    binding = listingBinding(store, actor, c, login => login.accounts.map(a => normalizeAccount(c.gateway, a))),
    held = new Set([...binding.reachable, ...binding.elsewhere]),
    own =
      groups.find(g => vendor(g).some(a => held.has(normalizeAccount(c.gateway, a.id)))) ??
      groups.find(g => g.kind === 'ad_accounts');
  if (!own) return {shown: [], notConnected: 0};
  const {rows, notConnected} = projectListing(
    binding,
    vendor(own),
    a => normalizeAccount(c.gateway, a.id),
    // `account` is the form AMCP binds (a listing's own prefix dropped), as the bound rows show it.
    (a, id) => ({...a, account: id, connected: false}),
  );
  return {shown: rows.filter(r => r.connected === false), notConnected};
}
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function workspaceMatrix(ctx: MatrixContext, actor: Actor, input: JsonObject): JsonObject {
  const {store, registry, transport, allowWrites} = ctx,
    platforms = accountPlatformGateways(registry);
  store.assertActorActive(actor);
  // Every broken rule at once, each naming its field (the dashboard's way).
  const rules = violationSet('INVALID_ARGUMENT', [], true);
  rules.rule('offset', () => {
    if (input.offset !== undefined)
      bad('Continue the matrix with its next_cursor; offset is not accepted here.', 'INVALID_ARGUMENT', {
        field: 'offset',
      });
  });
  rules.rule('limit', () => {
    const wanted = input.limit ?? defaultLimit;
    if (!Number.isSafeInteger(wanted) || wanted < 1 || wanted > maxLimit)
      bad('limit is a whole number of rows from 1 to ' + maxLimit + '.', 'INVALID_ARGUMENT', {
        field: 'limit',
        max: maxLimit,
      });
  });
  rules.rule('gateway', () => {
    if (input.gateway !== undefined && (typeof input.gateway !== 'string' || !platforms.has(input.gateway)))
      bad(
        'gateway names no provider AMCP connects; use a gateway or a platform name in details.allowed.',
        'INVALID_ARGUMENT',
        {field: 'gateway', allowed: accountPlatforms(registry)},
      );
  });
  rules.rule('connection_id', () => {
    if (
      input.connection_id !== undefined &&
      (typeof input.connection_id !== 'string' || !input.connection_id || input.connection_id.length > 200)
    )
      bad('Use an exact connection_id of up to 200 characters.', 'INVALID_ARGUMENT', {field: 'connection_id'});
  });
  rules.done();
  const limit: number = input.limit ?? defaultLimit,
    gateway = input.gateway === undefined ? undefined : platforms.get(input.gateway),
    logins = store.connectionsFor(actor);
  // An unknown connection and one outside the actor's access set answer alike.
  if (input.connection_id !== undefined && !logins.some(c => c.id === input.connection_id))
    bad('Select a connection in this workspace.', 'CONNECTION_NOT_FOUND');
  const filters: JsonObject = {
      ...(input.gateway === undefined ? {} : {gateway: input.gateway}),
      ...(input.connection_id === undefined ? {} : {connection_id: input.connection_id}),
    },
    // A report destination or media source is no advertising account: it is listed only when asked for, as list_accounts does (CON-05).
    explicit = Object.keys(filters).length > 0,
    connections = logins.filter(
      c =>
        (gateway === undefined || c.gateway === gateway) &&
        (input.connection_id === undefined || c.id === input.connection_id) &&
        (explicit || accountKind(c.gateway) !== 'destination'),
    ),
    slots: Slot[] = connections
      .flatMap(c => c.accounts.map(account => ({c, account})))
      .sort((x, y) => order(x.c.gateway, y.c.gateway) || order(x.c.id, y.c.id) || order(x.account, y.account));
  // A member limited to a client access set sees their set alone: nothing unbound is shown or counted for them (SEC-08).
  const limited = actor.accessSetId !== undefined,
    unbound: Slot[] = [];
  let notConnected = 0;
  if (!limited)
    for (const c of connections) {
      const found = unboundAccounts(store, actor, c);
      notConnected += found.notConnected;
      for (const asset of found.shown) unbound.push({c, account: String(asset.account), asset});
    }
  slots.push(
    ...unbound.sort((x, y) => order(x.c.gateway, y.c.gateway) || order(x.c.id, y.c.id) || order(x.account, y.account)),
  );
  const binding = cursorBinding(store, actor, {action: 'matrix', limit, ...filters}),
    offset = decodeOffsetCursor(input.cursor, binding, 'matrix'),
    page = slots.slice(offset, offset + limit),
    more = offset + page.length < slots.length,
    next = more ? encodeOffsetCursor(binding, offset + page.length) : null,
    now = Date.now(),
    paused = writesPausedFor(store, actor.tenantId, 'advertising'),
    credentials = new Map<string, Credential>(),
    credentialOf = (c: Connection): Credential => {
      let held = credentials.get(c.id);
      if (!held) credentials.set(c.id, (held = credentialColumn(recordedCredentialHealth(store, c, now), now)));
      return held;
    },
    gatewayOf = new Map(connections.map(c => [c.id, c.gateway])),
    // The newest verified write of each account, read once for the page (the same receipts the dashboard counts).
    verified = new Map<string, number>();
  if (page.some(s => !s.asset))
    for (const r of store.documents(actor.tenantId, 'write_verification')) {
      const login = gatewayOf.get(r.connection_id);
      if (r.status !== 'verified' || login === undefined || typeof r.account_id !== 'string') continue;
      if (!Number.isSafeInteger(r.checked_at)) continue;
      const key = r.connection_id + '\0' + normalizeAccount(login, r.account_id);
      verified.set(key, Math.max(verified.get(key) ?? 0, r.checked_at));
    }
  const check = (c: Connection, account: string, args: JsonObject) =>
    withEffects({
      tool: 'amcp_workspace',
      arguments: {action: 'check', connection_id: c.id, account_id: account, ...args},
    });
  const unboundRow = ({c, asset}: Slot): JsonObject => {
    const credential = credentialOf(c),
      currency = textOf(asset!.currency),
      reason = 'Not selected for this login in AMCP; AMCP sends this account nothing.';
    return {
      provider: providerOf(c.gateway)?.id ?? c.gateway,
      gateway: c.gateway,
      connection_id: c.id,
      account_id: String(asset!.account),
      account_name: shownName(asset!.name !== asset!.id ? asset!.name : null),
      connected: false,
      currency,
      read: 'no',
      read_reason: reason,
      write: 'no',
      write_reason: reason,
      credential: credential.state,
      ...(credential.reason ? {credential_reason: credential.reason} : {}),
      cooldown: null,
      rate_limit: null,
      provider_access: providerAccessStatus(c.gateway),
      evidence_age: null,
      ...spendCapFields(c.gateway, accountKind(c.gateway), currency),
      next_call: {website_path: '/connections'},
      next_step: 'An administrator selects this account for the login in Connections; AMCP then reads it.',
    };
  };
  const boundRow = ({c, account}: Slot): JsonObject => {
    const view = readinessView(store, actor, c, account, {allowWrites, paused, write: true, now}),
      credential = credentialOf(c),
      throttle = transport.rateLimit(c, account),
      cooldown = throttle.state === 'cooling' && throttle.until ? throttle.until : null,
      seen = transport
        .usageRecords(c, account)
        .filter(r => (r.regain_ms ?? 0) > 0)
        .map(r => r.at),
      hold = stopped(c, credential, cooldown),
      [read, readReason] = readOf(store, c, view, hold),
      [write, writeReason] = writeOf(view, hold),
      meta = resolveAccountMetadata(store, actor.tenantId, c, account, {refresh: false}),
      written = verified.get(c.id + '\0' + normalizeAccount(c.gateway, account)),
      // What fixes a row that is not ready, or explains it: the login first, then the account's own evidence.
      blocked = !c.enabled || credential.state === 'reauthorization_required' || credential.state === 'expired',
      live = read === 'unknown' && view.readiness !== 'not_applicable',
      step = blocked
        ? {
            next_call: withEffects({
              tool: 'amcp_workspace',
              arguments: {action: 'dashboard', sections: ['connections'], connection_id: c.id},
            }),
            next_step: c.enabled
              ? 'Ask an administrator to reauthorize this login in place from Connections.'
              : 'An administrator turns this connection on again from Connections.',
          }
        : cooldown
          ? {
              next_call: check(c, account, {requirements: {write: true}}),
              next_step: 'Wait until the cooldown ends; AMCP sends nothing to this account before then.',
            }
          : read !== 'yes' || write !== 'yes'
            ? {
                next_call: check(c, account, {...(live ? {live: true} : {}), requirements: {write: true}}),
                next_step: live
                  ? 'Check the account live: it reads the account once, saves the evidence and lists each write prerequisite.'
                  : 'Check the account: it lists each prerequisite and what to do about it.',
              }
            : {next_call: null};
    return {
      provider: providerOf(c.gateway)?.id ?? c.gateway,
      gateway: c.gateway,
      connection_id: c.id,
      account_id: account,
      account_name: shownName(meta.name),
      connected: true,
      currency: meta.currency,
      read,
      read_reason: readReason,
      write,
      write_reason: writeReason,
      credential: credential.state,
      ...(credential.reason ? {credential_reason: credential.reason} : {}),
      cooldown,
      rate_limit: {
        state: throttle.state,
        ...(throttle.usage_pct !== undefined ? {usage_pct: throttle.usage_pct} : {}),
        ...(seen.length ? {last_throttle_at: new Date(Math.max(...seen)).toISOString()} : {}),
      },
      provider_access: providerAccessStatus(c.gateway),
      // The read evidence of this login binding, however old; only a successful read stores the account it read.
      evidence_age: {
        read_ms: view.account === undefined ? null : view.age_ms,
        verified_write_ms: written === undefined ? null : now - written,
      },
      ...spendCapFields(c.gateway, meta.kind, meta.currency),
      ...step,
    };
  };
  return {
    record_kind: 'workspace_matrix',
    at: now,
    network_requests: 0,
    ...(explicit ? {filters} : {}),
    total: slots.length,
    returned: page.length,
    has_more: more,
    next_cursor: next,
    ...(next
      ? {
          next_call: withEffects({
            tool: 'amcp_workspace',
            arguments: {action: 'matrix', ...filters, limit, cursor: next},
          }),
        }
      : {}),
    // Accounts a login reaches that nothing binds: listed (connected:false) for an administrator, only counted for everyone else.
    ...(limited ? {} : {not_connected: notConnected}),
    rows: page.map(s => (s.asset ? unboundRow(s) : boundRow(s))),
    meaning:
      'Built from AMCP records only; no provider request was sent. yes is what the stored evidence says now, no is a known blocker with its reason, and unknown is what AMCP cannot tell: it is never counted as yes. Follow a row next_call to fix or explain one account.',
  };
}
