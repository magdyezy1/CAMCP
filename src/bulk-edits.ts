import {MirrorError} from './errors.js';
import {refuseViolations, type Violation} from './violation-set.js';
import type {TransportResult} from './transport.js';
import type {BuiltGroup} from './write-groups.js';
import type {JsonObject} from './types.js';
import {groupMaxParts} from './write-groups.js';
import {stable} from './security.js';
import {normalizeAccount} from './account-id.js';
import {accountKeysOf, knownAccountKeys} from './bulk-edit-kit.js';

/**
 * "Set field F to value V on these entities" (r25-bulk-edits; friction 2 of impl\r25-snap-frictions-INVENTORY.md and section B of
 * impl\r25-restate-INVENTORY.md). One call names ids, a field and a value. The service reads each entity through the review's own authority, leaves out
 * the ones that already hold the value, and builds one part for each request the provider takes: a list of up to `per` ids where its route is a list
 * (TikTok's status routes), one entity otherwise (Meta, the Smart+ ad update). The parts are prepared as one write group (src/write-groups.ts): each
 * an ordinary review of the family's own update, so its state reads, state hash, spend check, owner caps, restate rules, read-back and idempotency are
 * the review's; the group adds the one approval, the one idempotency record, the claim and lease, the window, and stops at the first failure.
 *
 * A provider adds itself with one table (`writes.bulk`, src/provider-adapter.ts). The table names the levels, the fields of each, how to read its
 * entities and how to write them; nothing else is provider-specific.
 *
 * Owner decisions: every platform the API allows, never a typed container id (2026-12-01, 2026-12-02). Budgets, bids and targeting stay out: they need
 * a spend rule for each part. DELETE stays a single review: a bulk call never deletes.
 */
export const bulkSetAction = 'bulk_set';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/** One field a level can set: its check, and how to tell from a read row that the entity already holds the value. */
export interface BulkField {
  /** The value in the form the family takes, or a refusal (INVALID_ARGUMENT, field `payload.value`). Returns the value as it will be sent. */
  check(value: unknown): unknown;
  /** What the entity holds now, from its read row; undefined when the row does not say (the part's own review then decides). */
  current(row: JsonObject): unknown;
}
export interface BulkLevel {
  /** The entity in a sentence ("campaign", "Smart+ ad"). */
  label: string;
  /** How many ids one provider request takes (1 for one request an entity); the parts are chunks of it. */
  per: number;
  /** A field whose provider request takes another number of ids than `per` (TikTok's status list takes 20, its name update one entity). */
  perField?: Readonly<Record<string, number>>;
  /** How many ids one read takes. */
  readSize: number;
  fields: Readonly<Record<string, BulkField>>;
  /** The parent the provider's route needs and cannot find from the entity (Microsoft's ad groups under a campaign, Snapchat's ad squads under a campaign): the call names it as `payload.parent_id`. */
  parent?: string;
  /** The parent of an entity, from its own read (Snapchat's ad squad of an ad): the call never types it (owner 2026-12-01). */
  parentOf?(row: JsonObject): string | undefined;
  /** A parent id named by the call is the one the read found: same text unless a level keeps a composite parent. */
  sameParent?(given: string, found: string): boolean;
  /** Finds the entities and their parents by reading down from the account, where no read by id exists (Microsoft's ad groups need their campaign to be read). */
  locate?(
    call: {account: string; ids: string[]; parent?: string},
    read: (args: JsonObject) => Promise<TransportResult>,
  ): Promise<Map<string, {row: JsonObject; parent?: string}>>;
  /** A write the review's access checks can read before the parents are known (an update of the account's own entity), when `part` needs a parent. */
  shell?(account: string, ids: string[], field: string, value: unknown, parent?: string): JsonObject;
  /** What stands for the parent in the shell. */
  placeholder?: string;
  /**
   * Names of this level are unique in the provider (or by AMCP's own family rule): one name on several entities would apply the first and refuse the
   * rest, a group half applied. `rule` says where it is documented; `documented` false marks an AMCP rule, which is `fixable`, never `impossible`.
   */
  uniqueName?: {
    rule: string;
    documented: boolean;
    /**
     * The scope a name is unique in, from the entity's own read (the campaign of an ad group). Without it the scope is the whole account and a name on
     * more than one id is refused before any read; with it, only ids that share a scope are refused (the same name in two campaigns is valid).
     */
    within?(row: JsonObject, parent?: string): string;
  };
  /** Said beside an id the read did not find, for a level whose read starts at the account and stops at a bound (Microsoft's scan). */
  scanNote?: string;
  /** The arguments of the read of these ids (a native action of the provider's catalog), for the account. */
  read(account: string, ids: string[], parent?: string): JsonObject;
  /** The rows a read answered, or a refusal when the answer is not the provider's list. */
  rows(data: unknown): JsonObject[];
  /** The id a row carries. */
  idOf(row: JsonObject): string;
  /** The arguments of the ordinary update that sets `field` to the checked value on these ids. */
  part(account: string, ids: string[], field: string, value: unknown, parent?: string, rows?: JsonObject[]): JsonObject;
  /** Why an entity, from its own read, cannot be changed by the family's update (an ad of a type the update does not take): named with that type. */
  unsupported?(row: JsonObject): string | undefined;
}
export type BulkTable = Readonly<Record<string, BulkLevel>>;

export interface BulkCall {
  level: string;
  ids: string[];
  field: string;
  value: unknown;
  account: string;
  parent?: string;
  connectionId?: string;
  prepareInput: JsonObject;
}

const bad = (message: string, field: string, extra: JsonObject = {}): never => {
  throw new MirrorError('INVALID_ARGUMENT', message, {field, ...extra});
};

/** Whether this prepare or inspect is a bulk set (for any provider; whether the provider has a table is the service's to answer). */
export function isBulkSet(input: JsonObject): boolean {
  return (
    typeof input.gateway === 'string' &&
    obj(input.arguments) &&
    typeof input.arguments.action === 'string' &&
    input.arguments.action.toLowerCase() === bulkSetAction
  );
}

/** The most ids one call takes: a part for each `per` ids, at most `groupMaxParts` parts (the cap is kept for now, lead 2026-12-04). */
export const bulkPer = (level: BulkLevel, field?: string) => (field && level.perField?.[field]) || level.per;
export const bulkMaxIds = (level: BulkLevel, field?: string) => bulkPer(level, field) * groupMaxParts;

// The own-gateway account keys (src/bulk-edit-kit.ts `withAccountKeys`) are aliases of account_id; another provider's key is refused by name, and two
// keys that name different accounts are a conflict (parent_conflict).
/** The call, checked before anything is read. */
export function parseBulkSet(input: JsonObject, table: BulkTable): BulkCall {
  const args = input.arguments as JsonObject,
    accountAliases = accountKeysOf.get(table) ?? [];
  for (const key of Object.keys(input))
    if (!['action', 'gateway', 'arguments', 'connection_id', 'provider_check', 'evidence'].includes(key))
      bad('bulk_set takes action, gateway, arguments, connection_id, provider_check and evidence.', key);
  for (const key of Object.keys(args))
    if (!['action', 'account_id', 'connection_id', 'payload', ...accountAliases].includes(key))
      bad(
        knownAccountKeys.has(key)
          ? 'arguments.' +
              key +
              ' is another provider’s account key, not this gateway’s. Name the account as account_id' +
              (accountAliases.length ? ' or ' + accountAliases.join(', ') : '') +
              '.'
          : 'bulk_set takes action, account_id, connection_id and payload in arguments.',
        'arguments.' + key,
      );
  // The account: `account_id`, or the provider's own key as its alias; two that differ refuse (parent_conflict).
  let accountKey = args.account_id;
  for (const key of accountAliases) {
    if (args[key] === undefined) continue;
    // The same account written two ways (Meta act_123 and 123, Google with dashes, a LinkedIn URN) is not a conflict.
    if (
      accountKey !== undefined &&
      normalizeAccount(String(input.gateway), args[key]) !== normalizeAccount(String(input.gateway), accountKey)
    )
      bad('arguments.' + key + ' and the account already named are different accounts; name one.', 'arguments.' + key, {
        code: 'parent_conflict',
        expected: String(accountKey),
      });
    accountKey ??= args[key];
  }
  const payload = args.payload;
  if (!obj(payload)) return bad('bulk_set takes a payload: {level, ids, field, value}.', 'arguments.payload');
  for (const key of Object.keys(payload))
    if (!['level', 'ids', 'field', 'value', 'parent_id'].includes(key))
      bad('payload.' + key + ' is not accepted.', 'payload.' + key, {
        allowed: ['level', 'ids', 'field', 'value', 'parent_id'],
      });
  const levels = Object.keys(table),
    level = typeof payload.level === 'string' ? table[payload.level] : undefined;
  if (!level) return bad('payload.level is one of: ' + levels.join(', ') + '.', 'payload.level', {allowed: levels});
  const fields = Object.keys(level.fields);
  if (typeof payload.field !== 'string' || !level.fields[payload.field])
    bad('payload.field for a ' + level.label + ' is one of: ' + fields.join(', ') + '.', 'payload.field', {
      allowed: fields,
    });
  // One parent for every id of a call: the ids of other parents are another call (the cap's split is by parent).
  const parent = payload.parent_id;
  // payload.parent_id is optional: each entity's parent comes from its own read (owner 2026-12-01). When it is named it must match the read.
  if (
    parent !== undefined &&
    (!level.parent || typeof parent !== 'string' || !/^[A-Za-z0-9_.:~/-]{1,129}$/.test(parent))
  )
    bad(
      level.parent
        ? 'payload.parent_id is the ID of the ' + level.parent.replace(/_id$/, '').replace(/_/g, ' ') + ', as text.'
        : 'A ' + level.label + ' has no parent to name; remove payload.parent_id.',
      'payload.parent_id',
    );
  const ids = payload.ids;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every(i => typeof i === 'string' && /^[A-Za-z0-9_.:~-]{1,64}$/.test(i))
  )
    bad('payload.ids lists the IDs of the ' + level.label + 's to change, as text.', 'payload.ids');
  const list = ids as string[];
  if (new Set(list).size !== list.length) bad('An ID is named twice.', 'payload.ids');
  const per = bulkPer(level, payload.field),
    limit = bulkMaxIds(level, payload.field);
  if (list.length > limit)
    bad(
      'One review takes at most ' +
        limit +
        ' ' +
        level.label +
        's (' +
        groupMaxParts +
        ' parts' +
        (per > 1 ? ' of ' + per : ', one for each') +
        '); this names ' +
        list.length +
        '. Nothing was read or sent. Split the IDs into calls of at most ' +
        limit +
        ' (by parent, or in groups of ' +
        limit +
        '), one approval for each.',
      'payload.ids',
      {limit, count: list.length},
    );
  // One name on several entities where names are unique applies the first and refuses the rest (a group half applied): refused before any read (review S2-2).
  if (payload.field === 'name' && level.uniqueName && !level.uniqueName.within && list.length > 1)
    throw new MirrorError(
      'INVALID_ARGUMENT',
      'The names of ' +
        level.label +
        's are unique (' +
        level.uniqueName.rule +
        '), so one name on ' +
        list.length +
        ' of them would apply the first and refuse the rest. Nothing was read or sent. Rename one ' +
        level.label +
        ' in each call, with its own name.',
      {
        field: 'payload.ids',
        kind: level.uniqueName.documented ? 'impossible' : 'fixable',
        count: list.length,
        ...(level.uniqueName.documented
          ? {
              alternatives: [
                {
                  kind: 'amcp_route',
                  text:
                    'Rename each ' +
                    level.label +
                    ' with its own name: one bulk_set call with one id, or one review of its own.',
                },
              ],
            }
          : {}),
      },
    );
  const value = level.fields[payload.field as string]!.check(payload.value);
  const account = accountKey;
  if (typeof account !== 'string' && typeof account !== 'number')
    bad('account_id names the account the entities belong to.', 'arguments.account_id');
  // The account in the form the gateway binds (as `account_id` is), for the build's reads and every part alike.
  const normalized = normalizeAccount(String(input.gateway), account),
    canonical = structuredClone(args);
  for (const key of accountAliases) delete canonical[key];
  canonical.account_id = normalized;
  const connectionId = input.connection_id ?? args.connection_id;
  if (
    input.connection_id !== undefined &&
    args.connection_id !== undefined &&
    input.connection_id !== args.connection_id
  )
    bad('Connection IDs must agree.', 'connection_id');
  if (connectionId !== undefined && typeof connectionId !== 'string') bad('connection_id is text.', 'connection_id');
  if (input.provider_check !== undefined && typeof input.provider_check !== 'boolean')
    bad('provider_check is a boolean that prepare takes.', 'provider_check');
  return {
    level: payload.level as string,
    ids: list,
    field: payload.field as string,
    value,
    account: normalized,
    ...(typeof parent === 'string' ? {parent} : {}),
    ...(connectionId !== undefined ? {connectionId: connectionId as string} : {}),
    prepareInput: {
      gateway: input.gateway,
      arguments: canonical,
      ...(connectionId !== undefined ? {connection_id: connectionId} : {}),
      ...(typeof input.provider_check === 'boolean' ? {provider_check: input.provider_check} : {}),
    },
  };
}

/** What `inspect` says of a bulk set. Nothing is read or sent. */
export function inspectBulkSet(call: BulkCall, table: BulkTable): JsonObject {
  const level = table[call.level]!;
  return {
    executed: false,
    network_requests: 0,
    review_contract_supported: true,
    build: {action: bulkSetAction, level: call.level, field: call.field, entities: call.ids.length},
    live_permissions_verified: false,
    next_step:
      'Use prepare: it reads each ' +
      level.label +
      ', leaves out those that already hold the value, and returns the rest as one write group, a review for each request (' +
      (bulkPer(level, call.field) > 1 ? 'up to ' + bulkPer(level, call.field) + ' per request' : 'one for each') +
      '). One approval executes every part; the parts are sent in order and stop at the first that does not succeed.',
  };
}

/** The arguments of the first part, with the id the group starts from: what the review's access checks read before the first read (the shell). */
export const bulkShellArguments = (call: BulkCall, table: BulkTable): JsonObject => {
  const level = table[call.level]!;
  // The parent is not known until the entities are read; the shell only stands for the write the review's access checks look at.
  return (level.shell ?? level.part)(
    call.account,
    [call.ids[0]!],
    call.field,
    call.value,
    level.placeholder ?? call.parent ?? '1',
  );
};

const same = (a: unknown, b: unknown) => a !== undefined && stable(a) === stable(b);

/**
 * Reads the entities, leaves out those that hold the value, and builds the parts. A read that fails, or an id the read does not return, is a
 * violation; every one is listed in one answer (impossible first, src/violation-set.ts), never the first alone.
 */
export async function expandBulkSet(
  call: BulkCall,
  table: BulkTable,
  read: (args: JsonObject) => Promise<TransportResult>,
): Promise<{group?: BuiltGroup; skipped: JsonObject[]; digest: JsonObject}> {
  const level = table[call.level]!,
    field = level.fields[call.field]!,
    found: Violation[] = [],
    rows = new Map<string, {row: JsonObject; parent?: string}>(),
    unread = (ids: string[], e: MirrorError) => {
      for (const id of ids)
        found.push({
          field: 'payload.ids',
          message: level.label + ' ' + id + ' was not read: ' + e.message,
          kind: 'fixable',
          // What the read's own refusal named for the caller (the ownership read an unobserved ID needs, a next call): kept, never dropped.
          extra: {
            id,
            code: e.code,
            ...Object.fromEntries(
              ['ownership_reads', 'next_call'].filter(k => e.details[k] !== undefined).map(k => [k, e.details[k]]),
            ),
          },
        });
    };
  if (level.locate) {
    try {
      for (const [id, at] of await level.locate({account: call.account, ids: call.ids, parent: call.parent}, read))
        rows.set(id, at);
    } catch (e) {
      if (!(e instanceof MirrorError)) throw e;
      unread(call.ids, e);
    }
  } else
    for (let i = 0; i < call.ids.length; i += level.readSize) {
      const chunk = call.ids.slice(i, i + level.readSize);
      try {
        const answer = await read(level.read(call.account, chunk, call.parent));
        if (answer.status !== 200)
          throw new MirrorError('STATE_READ_FAILED', 'The read answered HTTP ' + answer.status + '.');
        for (const row of level.rows(answer.data)) rows.set(level.idOf(row), {row, parent: level.parentOf?.(row)});
      } catch (e) {
        if (!(e instanceof MirrorError)) throw e;
        unread(chunk, e);
      }
    }
  for (const id of call.ids) {
    const at = rows.get(id);
    if (!at) {
      if (!found.some(v => v.extra?.id === id))
        found.push({
          field: 'payload.ids',
          message:
            level.label +
            ' ' +
            id +
            (call.parent
              ? ' was not found under ' +
                level.parent +
                ' ' +
                call.parent +
                ' (parent_conflict, or not in this account).'
              : ' is not among this account’s entities the login can read.' +
                (level.scanNote ? ' ' + level.scanNote : '')),
          kind: 'fixable',
          extra: {id, ...(call.parent ? {code: 'parent_conflict', expected: call.parent} : {})},
        });
    } else if (level.unsupported?.(at.row))
      found.push({
        field: 'payload.ids',
        message: level.label + ' ' + id + ' ' + level.unsupported!(at.row),
        // An AMCP gap, not a provider limit (lead 2026-12-04): never `impossible`, which is only for a rule a provider's own documentation states.
        kind: 'fixable',
        extra: {
          id,
          code: 'not_qualified',
          alternative: {
            kind: 'not_qualified',
            text: 'AMCP does not qualify the update of this kind of ' + level.label + ' yet.',
          },
        },
      });
    else if (level.parent && at.parent === undefined)
      found.push({
        field: 'payload.ids',
        message:
          level.label + ' ' + id + ' did not name its ' + level.parent + ' in the read, so it cannot be changed here.',
        kind: 'fixable',
        extra: {id, code: 'parent_unknown'},
      });
    else if (
      call.parent &&
      at.parent !== undefined &&
      !(level.sameParent ?? ((a, b) => a === b))(call.parent, at.parent)
    )
      found.push({
        field: 'payload.parent_id',
        message:
          level.label +
          ' ' +
          id +
          ' is under ' +
          level.parent +
          ' ' +
          at.parent +
          ', not ' +
          call.parent +
          ' (parent_conflict).',
        kind: 'fixable',
        extra: {id, code: 'parent_conflict', expected: call.parent, found: at.parent},
      });
  }
  // A name that is unique within a scope (the campaign of an ad group) may repeat across scopes: only ids whose own reads put them in the same scope
  // are refused, since one name on them would apply the first and refuse the rest (lead 2026-12-04, S3-A).
  const within = level.uniqueName?.within;
  if (call.field === 'name' && within) {
    const scopes = new Map<string, string[]>();
    for (const id of call.ids) {
      const at = rows.get(id);
      if (at) scopes.set(within(at.row, at.parent), [...(scopes.get(within(at.row, at.parent)) ?? []), id]);
    }
    for (const [scope, same] of scopes)
      if (same.length > 1)
        found.push({
          field: 'payload.ids',
          message:
            level.label +
            's ' +
            same.join(', ') +
            ' are in the same scope (' +
            scope +
            '), where names are unique (' +
            level.uniqueName!.rule +
            '): one name on them would apply the first and refuse the rest. Rename one in each call, or give them different names.',
          kind: level.uniqueName!.documented ? 'impossible' : 'fixable',
          ...(level.uniqueName!.documented
            ? {
                alternatives: [
                  {
                    kind: 'amcp_route' as const,
                    text:
                      'Rename each ' +
                      level.label +
                      ' with its own name: one bulk_set call with one id, or one review of its own.',
                  },
                ],
              }
            : {}),
          extra: {ids: same, code: 'name_not_unique', scope},
        });
  }
  refuseViolations('BULK_EDIT_REFUSED', found);
  const skipped: JsonObject[] = [],
    todo = new Map<string, string[]>();
  for (const id of call.ids) {
    const at = rows.get(id)!;
    if (same(field.current(at.row), call.value)) skipped.push({id, reason: 'already holds this value'});
    else todo.set(at.parent ?? '', [...(todo.get(at.parent ?? '') ?? []), id]);
  }
  const changing = [...todo.values()].reduce((n, l) => n + l.length, 0);
  const digest: JsonObject = {
    action: bulkSetAction,
    level: call.level,
    field: call.field,
    value: call.value as JsonObject,
    entities: call.ids.length,
    changing,
    skipped,
    full_reads:
      'Each part is an ordinary review: prepare it with evidence:"full", or read it with amcp_write status, for its full state reads.',
  };
  if (!changing) return {skipped, digest};
  // One part for each parent, then chunks of what the provider's request takes: the ids of two parents are never one request.
  const parts: BuiltGroup['parts'] = [],
    per = bulkPer(level, call.field);
  for (const [parent, list] of todo)
    for (let i = 0; i < list.length; i += per) {
      const ids = list.slice(i, i + per);
      parts.push({
        arguments: level.part(
          call.account,
          ids,
          call.field,
          call.value,
          parent || undefined,
          ids.map(id => rows.get(id)!.row),
        ),
        target: {ids, ...(parent ? {parent} : {})},
        records: ids.length,
      });
    }
  if (parts.length > groupMaxParts)
    throw new MirrorError(
      'INVALID_ARGUMENT',
      'These ' +
        level.label +
        's need ' +
        parts.length +
        ' requests (one for each parent, ' +
        per +
        ' at most each) and a review takes at most ' +
        groupMaxParts +
        '. Nothing was sent. Split the IDs into calls (by parent, or in groups of ' +
        groupMaxParts +
        ' requests), one approval for each.',
      {field: 'payload.ids', limit: groupMaxParts, count: parts.length},
    );
  return {
    skipped,
    digest,
    group: {
      parts,
      prepareInput: call.prepareInput,
      collectRefusals: 'BULK_EDIT_REFUSED',
      view: (answer, review, index) => ({
        part: index + 1,
        review_id: answer.review_id,
        ids: parts[index]!.target.ids,
        // The change list of the part, from the state it read: what each entity holds now and what it will hold.
        change: (parts[index]!.target.ids as string[]).map(id => ({
          id,
          field: call.field,
          from: field.current(rows.get(id)!.row) ?? null,
          to: call.value as JsonObject,
        })),
        state_hash: answer.state_hash,
        spend_policy: answer.spend_policy,
        ...(answer.provider_check
          ? {provider_check: {status: answer.provider_check.status, default: answer.provider_check.default === true}}
          : {}),
        ...(answer.duplicate_warning ? {duplicate_warning: answer.duplicate_warning} : {}),
        // The part's own disclosures (review S3-5): the group's reasons keep the first part's words only, and a creative edit says what it changes per part.
        ...Object.fromEntries(
          ['creative_impact', 'summary', 'effect', 'name_check']
            .filter(k => answer[k] !== undefined)
            .map(k => [k, answer[k]]),
        ),
      }),
      digest: views => ({
        ...digest,
        parts: views.length,
        summary:
          'Set ' +
          call.field +
          ' on ' +
          changing +
          ' ' +
          level.label +
          (changing === 1 ? '' : 's') +
          ' in ' +
          views.length +
          ' request' +
          (views.length === 1 ? '' : 's') +
          (skipped.length ? '; ' + skipped.length + ' already hold it and are left out' : '') +
          '.',
      }),
    },
  };
}
