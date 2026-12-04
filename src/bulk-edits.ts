import {MirrorError} from './errors.js';
import {refuseViolations, type Violation} from './violation-set.js';
import type {TransportResult} from './transport.js';
import type {BuiltGroup} from './write-groups.js';
import type {JsonObject} from './types.js';
import {groupMaxParts} from './write-groups.js';
import {stable} from './security.js';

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
  /** How many ids one read takes. */
  readSize: number;
  fields: Readonly<Record<string, BulkField>>;
  /** The parent the provider's route needs and cannot find from the entity (Microsoft's ad groups under a campaign, Snapchat's ad squads under a campaign): the call names it as `payload.parent_id`. */
  parent?: string;
  /** The arguments of the read of these ids (a native action of the provider's catalog), for the account. */
  read(account: string, ids: string[], parent?: string): JsonObject;
  /** The rows a read answered, or a refusal when the answer is not the provider's list. */
  rows(data: unknown): JsonObject[];
  /** The id a row carries. */
  idOf(row: JsonObject): string;
  /** The arguments of the ordinary update that sets `field` to the checked value on these ids. */
  part(account: string, ids: string[], field: string, value: unknown, parent?: string): JsonObject;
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
export const bulkMaxIds = (level: BulkLevel) => level.per * groupMaxParts;

/** The call, checked before anything is read. */
export function parseBulkSet(input: JsonObject, table: BulkTable): BulkCall {
  const args = input.arguments as JsonObject;
  for (const key of Object.keys(input))
    if (!['action', 'gateway', 'arguments', 'connection_id', 'provider_check', 'evidence'].includes(key))
      bad('bulk_set takes action, gateway, arguments, connection_id, provider_check and evidence.', key);
  for (const key of Object.keys(args))
    if (!['action', 'account_id', 'connection_id', 'payload'].includes(key))
      bad('bulk_set takes action, account_id, connection_id and payload in arguments.', 'arguments.' + key);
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
  if (level.parent && (typeof parent !== 'string' || !/^[A-Za-z0-9_.:~-]{1,64}$/.test(parent)))
    bad('A ' + level.label + ' is changed under its ' + level.parent.replace(/_id$/, '') + ': name it as payload.parent_id.', 'payload.parent_id');
  if (!level.parent && parent !== undefined)
    bad('A ' + level.label + ' has no parent to name; remove payload.parent_id.', 'payload.parent_id');
  const ids = payload.ids;
  if (!Array.isArray(ids) || !ids.length || !ids.every(i => typeof i === 'string' && /^[A-Za-z0-9_.:~-]{1,64}$/.test(i)))
    bad('payload.ids lists the IDs of the ' + level.label + 's to change, as text.', 'payload.ids');
  const list = ids as string[];
  if (new Set(list).size !== list.length) bad('An ID is named twice.', 'payload.ids');
  const limit = bulkMaxIds(level);
  if (list.length > limit)
    bad(
      'One review takes at most ' +
        limit +
        ' ' +
        level.label +
        's (' +
        groupMaxParts +
        ' parts' +
        (level.per > 1 ? ' of ' + level.per : ', one for each') +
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
  const value = level.fields[payload.field as string]!.check(payload.value);
  const account = args.account_id;
  if (typeof account !== 'string' && typeof account !== 'number')
    bad('account_id names the account the entities belong to.', 'arguments.account_id');
  const connectionId = input.connection_id ?? args.connection_id;
  if (input.connection_id !== undefined && args.connection_id !== undefined && input.connection_id !== args.connection_id)
    bad('Connection IDs must agree.', 'connection_id');
  if (connectionId !== undefined && typeof connectionId !== 'string') bad('connection_id is text.', 'connection_id');
  if (input.provider_check !== undefined && typeof input.provider_check !== 'boolean')
    bad('provider_check is a boolean that prepare takes.', 'provider_check');
  return {
    level: payload.level as string,
    ids: list,
    field: payload.field as string,
    value,
    account: String(account),
    ...(typeof parent === 'string' ? {parent} : {}),
    ...(connectionId !== undefined ? {connectionId: connectionId as string} : {}),
    prepareInput: {
      gateway: input.gateway,
      arguments: structuredClone(args),
      ...(input.connection_id !== undefined ? {connection_id: input.connection_id} : {}),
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
      (level.per > 1 ? 'up to ' + level.per + ' per request' : 'one for each') +
      '). One approval executes every part; the parts are sent in order and stop at the first that does not succeed.',
  };
}

/** The arguments of the first part, with the id the group starts from: what the review's access checks read before the first read (the shell). */
export const bulkShellArguments = (call: BulkCall, table: BulkTable): JsonObject =>
  table[call.level]!.part(call.account, [call.ids[0]!], call.field, call.value, call.parent);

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
    rows = new Map<string, JsonObject>();
  for (let i = 0; i < call.ids.length; i += level.readSize) {
    const chunk = call.ids.slice(i, i + level.readSize);
    try {
      const answer = await read(level.read(call.account, chunk, call.parent));
      if (answer.status !== 200) throw new MirrorError('STATE_READ_FAILED', 'The read answered HTTP ' + answer.status + '.');
      for (const row of level.rows(answer.data)) rows.set(level.idOf(row), row);
    } catch (e) {
      if (!(e instanceof MirrorError)) throw e;
      for (const id of chunk)
        found.push({
          field: 'payload.ids',
          message: level.label + ' ' + id + ' was not read: ' + e.message,
          kind: 'fixable',
          extra: {id, code: e.code},
        });
    }
  }
  for (const id of call.ids)
    if (!rows.has(id) && !found.some(v => v.extra?.id === id))
      found.push({
        field: 'payload.ids',
        message: level.label + ' ' + id + ' is not among this account’s entities the login can read.',
        kind: 'fixable',
        extra: {id},
      });
  refuseViolations('BULK_EDIT_REFUSED', found);
  const skipped: JsonObject[] = [],
    todo: string[] = [];
  for (const id of call.ids) {
    if (same(field.current(rows.get(id)!), call.value)) skipped.push({id, reason: 'already holds this value'});
    else todo.push(id);
  }
  const digest: JsonObject = {
    action: bulkSetAction,
    level: call.level,
    field: call.field,
    value: call.value as JsonObject,
    entities: call.ids.length,
    changing: todo.length,
    skipped,
    full_reads: 'Each part is an ordinary review: prepare it with evidence:"full", or read it with amcp_write status, for its full state reads.',
  };
  if (!todo.length) return {skipped, digest};
  const parts: BuiltGroup['parts'] = [];
  for (let i = 0; i < todo.length; i += level.per) {
    const ids = todo.slice(i, i + level.per);
    parts.push({
      arguments: level.part(call.account, ids, call.field, call.value, call.parent),
      target: {ids},
      records: ids.length,
    });
  }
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
          from: field.current(rows.get(id)!) ?? null,
          to: call.value as JsonObject,
        })),
        state_hash: answer.state_hash,
        spend_policy: answer.spend_policy,
        ...(answer.provider_check
          ? {provider_check: {status: answer.provider_check.status, default: answer.provider_check.default === true}}
          : {}),
        ...(answer.duplicate_warning ? {duplicate_warning: answer.duplicate_warning} : {}),
      }),
      digest: views => ({
        ...digest,
        parts: views.length,
        summary:
          'Set ' +
          call.field +
          ' on ' +
          todo.length +
          ' ' +
          level.label +
          (todo.length === 1 ? '' : 's') +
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
