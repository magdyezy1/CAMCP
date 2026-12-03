import type {Store} from './store.js';
import type {Actor, CompiledRequest, Connection, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {readinessBinding} from './readiness.js';
import {
  invalid,
  ledgerFence,
  ledgerRead,
  ledgerReference,
  pageReference,
  readFailureFacts,
  type ReadContext,
} from './measurement-ledger-core.js';

/**
 * The shared parts of `tracking_gaps` (r25-tracking-gaps, owner 2026-12-03: "everything needs to be fixed"; every provider the API allows):
 * a read-only list of the live campaigns, ad groups and ads on a goal that needs conversion tracking, each marked `present`, `missing` or
 * `unknown` with the field read and the level that carries it. Provider-neutral on purpose (the seam rule): each provider's adapter
 * (src/<provider>-tracking-gaps.ts) names its own fields; this file holds the record, the verdict and the bounded read.
 *
 * Rules every adapter keeps:
 * - A level that failed, was capped, or listed a partial page is `unknown`, never "none": its entities are never counted as a clean bill.
 * - A tracked parent makes its children `present` at the parent's level (a TikTok website ad shows its own pixel as "0" by design), and a child
 *   is `missing` only when its parent's level was observed completely.
 * - Nothing is sent, no snapshot is saved (except LinkedIn's five-minute ownership memory of the listed campaigns), no test event: GET (or a read-only search POST) requests under the ledger's own allowance.
 */
export type Tracking = 'present' | 'missing' | 'unknown';
export interface GapEntity extends JsonObject {
  level: string;
  id: string;
  name: string | null;
  parent_id: string | null;
  goal: string | null;
  tracking: Tracking;
  /** The level that carries the tracking the entity has (its own or a parent's), or null when none was found. */
  tracked_at: string | null;
  /** The provider field the answer was read from. */
  field: string;
  reason: string;
}
export interface LevelRead extends JsonObject {
  level: string;
  /** `unavailable`: the provider's API names no such field; `not_applicable`: the provider has no such concept (an attribution provider itself). */
  state: 'observed' | 'unknown' | 'unavailable' | 'not_applicable';
  reason: string;
  field: string;
  rows: number;
}
export interface GapOut {
  scope: JsonObject;
  levels: LevelRead[];
  entities: GapEntity[];
  /** Live entities that are on a goal that needs no tracking (or are not live): counted, not listed. */
  skipped: number;
  /** Extra summary counts from the adapter, merged into the record's summary. */
  summary?: JsonObject;
  source_references: JsonObject[];
}
/** What an adapter's level read returns: its entities and whether every page of the list was read. */
export interface LevelResult {
  rows: number;
  entities: GapEntity[];
  skipped: number;
  complete: boolean;
  reason?: string;
}
/** The most entities one answer lists; the summary counts them all. */
export const trackingGapsEntityLimit = 200;
/** The most pages of one list; a list that goes on is `unknown` (list_capped), never complete. */
export const trackingGapsMaxPages = 10;

/** The context of one adapter: the selected account, its login and fence, the ledger allowance and the collected levels. */
export interface GapContext extends ReadContext {
  ledger: string;
  levels: LevelRead[];
  entities: GapEntity[];
  skipped: {n: number};
  /** Extra summary counts an adapter adds (r25-gaps-dedupe: entities another level of the same read judges, counted here and not twice). */
  summary: JsonObject;
  /** The ledger's gateway request for one read of the account; every adapter builds its reads through this. */
  plan(action: string, method: 'GET' | 'POST', path: string, query?: JsonObject, body?: JsonObject): CompiledRequest;
}
export function gapContext(
  base: Omit<GapContext, 'levels' | 'entities' | 'skipped' | 'summary' | 'plan'>,
  gateway: string,
): GapContext {
  return {
    ...base,
    levels: [],
    entities: [],
    skipped: {n: 0},
    summary: {},
    plan: (action, method, path, query = {}, body) => ({
      gateway,
      accountId: base.account,
      action,
      method,
      path,
      query,
      ...(body === undefined ? {} : {body}),
      headers: {},
      readOnly: true,
      destructive: false,
      requiresConfirmation: false,
      evidence: 'Tracking gaps read of one selected ad account',
      warnings: [],
    }),
  };
}

/**
 * Runs one level read. A changed actor, login or access (the fence) refuses the whole read; a failed, partial or capped read leaves only this
 * level `unknown`, with AMCP's own reason and, for a provider refusal, the provider's allow-listed facts. The whole-read allowance ending
 * leaves this level and every later one `unknown` (read_limit): the answer never says "none" for what it did not read.
 */
export async function readLevel(
  ctx: GapContext,
  level: string,
  field: string,
  run: () => Promise<LevelResult>,
): Promise<LevelRead> {
  let read: LevelRead;
  try {
    const out = await run();
    ctx.fence();
    ctx.entities.push(...out.entities);
    ctx.skipped.n += out.skipped;
    read = {
      level,
      field,
      rows: out.rows,
      state: out.complete ? 'observed' : 'unknown',
      reason: out.complete ? 'complete' : (out.reason ?? 'list_capped'),
    };
  } catch (error) {
    ctx.fence();
    if (!(error instanceof MirrorError)) throw error;
    const limit = error.code === 'REPORT_COLLECTION_LIMIT';
    read = {
      level,
      field,
      rows: 0,
      state: 'unknown',
      reason: limit ? 'read_limit' : 'read_failed',
      error: limit ? 'MEASUREMENT_LEDGER_READ_LIMIT' : error.code,
      ...readFailureFacts(error),
    };
  }
  ctx.levels.push(read);
  return read;
}

/**
 * One list read in bounded pages. `step` reads page `n` (1 first) with the previous page's cursor and returns its rows, whether more
 * follow and the next cursor. A repeated cursor or a page that announces more without a way to continue is refused; a list that is still
 * going after the page cap is returned as incomplete.
 */
export async function readPages(
  ctx: GapContext,
  resource: string,
  step: (
    page: number,
    cursor: string | undefined,
  ) => Promise<{rows: JsonObject[]; more: boolean; cursor?: string; request: CompiledRequest; data: unknown}>,
): Promise<{rows: JsonObject[]; complete: boolean}> {
  const rows: JsonObject[] = [],
    pages: JsonObject[] = [],
    seen = new Set<string>();
  let cursor: string | undefined,
    first: CompiledRequest | undefined,
    complete = false;
  for (let page = 1; page <= trackingGapsMaxPages; page++) {
    const out = await step(page, cursor);
    first ??= out.request;
    ctx.budget.rows(resource + ':' + page, out.rows.length);
    pages.push(pageReference(page, out.rows.length, out.data));
    rows.push(...out.rows);
    if (!out.more) {
      complete = true;
      break;
    }
    if (out.cursor !== undefined) {
      if (!out.cursor || out.cursor.length > 4096 || seen.has(out.cursor))
        invalid('Pagination was malformed or repeated, so the list is incomplete.');
      seen.add(out.cursor);
    }
    cursor = out.cursor;
  }
  if (first) ctx.references.push(ledgerReference(resource, first, pages, rows.length));
  return {rows, complete};
}

/** One read of the selected account, as the ledger reads: authorized per attempt, 200 and an object only. */
export const gapRead = (ctx: GapContext, plan: CompiledRequest) => ledgerRead(ctx, plan);

/** The fence of the whole read: the ledger's (actor, login, account permission) and the readiness binding of the account's access. */
export function gapFence(
  store: Store,
  actor: Actor,
  gateway: string,
  account: string,
  connection: Connection,
  permitted: (c: Connection) => void,
) {
  const base = ledgerFence(store, actor, gateway, account, connection, permitted),
    binding = readinessBinding(connection);
  return () => {
    base();
    if (readinessBinding(store.resolveConnection(actor, gateway, account, connection.id)) !== binding)
      throw new MirrorError(
        'STATE_CHANGED',
        'Account access or the login changed during the read. Read the tracking gaps again.',
      );
  };
}

/** A read-only entity row: every field an adapter keeps is an exact string, or null. */
export const idOf = (v: unknown): string | null =>
  typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v)
    ? v
    : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
      ? String(v)
      : null;
export const nameOf = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() && [...v].length <= 256 && !/[\u0000-\u001f\u007f]/.test(v) ? v : null;
/** A pixel or tracking ID is present unless it is empty, null or the zero TikTok writes for none. */
export const heldId = (v: unknown): boolean =>
  !(v === undefined || v === null || v === '' || v === 0 || v === '0' || (Array.isArray(v) && v.length === 0));

/** The record every adapter's answer becomes: the entities (gaps first, bounded), the summary and the verdict. */
export function gapRecord(out: GapOut, extra: JsonObject): JsonObject {
  const count = (t: Tracking) => out.entities.filter(e => e.tracking === t).length,
    order: Record<Tracking, number> = {missing: 0, unknown: 1, present: 2},
    sorted = [...out.entities].sort(
      (a, b) => order[a.tracking] - order[b.tracking] || a.level.localeCompare(b.level) || a.id.localeCompare(b.id),
    ),
    observed = out.levels.filter(l => l.state === 'observed').length,
    unknownLevels = out.levels.filter(l => l.state === 'unknown').length,
    missing = count('missing'),
    unknown = count('unknown');
  // gaps_found stands even when a level is unknown (a gap that was read is a gap); no_gaps needs every level observed, so a capped read never says it.
  const verdict =
    missing > 0
      ? 'gaps_found'
      : unknownLevels > 0 || unknown > 0
        ? 'unknown'
        : observed > 0
          ? 'no_gaps'
          : out.levels.length && out.levels.every(l => l.state === 'not_applicable')
            ? 'not_applicable'
            : 'unavailable';
  return {
    record_kind: 'tracking_gaps',
    scope: out.scope,
    verdict,
    complete: unknownLevels === 0 && observed > 0,
    levels: out.levels,
    summary: {
      present: count('present'),
      missing,
      unknown,
      live_entities: out.entities.length,
      skipped_not_on_a_tracked_goal: out.skipped,
      ...out.summary,
    },
    entities: sorted.slice(0, trackingGapsEntityLimit),
    ...(sorted.length > trackingGapsEntityLimit ? {entities_omitted: sorted.length - trackingGapsEntityLimit} : {}),
    source_references: out.source_references,
    provider_mutations: 0,
    snapshot_saved: false,
    meaning:
      'Live campaigns, ad groups and ads on a goal that needs tracking, each marked present, missing or unknown with the field read and the level that carries it. A level that failed or was capped is unknown, never none. A tracked ad group tracks its ads. Nothing was sent or saved; this reads configuration, not event delivery.',
    ...extra,
  };
}
