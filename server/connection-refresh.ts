import type {WorkspaceAsset} from '../src/provider-login.js';
import {assetFreshMs} from '../src/readiness.js';
import type {JsonObject} from '../src/types.js';
import {attachKinds, type PlatformDefinition} from './platform-oauth.js';

/**
 * The background refresh of a login's account list and attachments (r25-auto-fresh, owner 2026-12-01). Readiness passes an
 * attached asset only when its kind was read within a day (src/readiness.ts `assetFreshMs`), so a login someone uses with older
 * data is refreshed in the background, as the system, with no one pressing Sync: when the website shows it, or an MCP call
 * reads its stored assets (server/website-connections.ts `refresh`). These are its measures; the run is the attach run
 * (`attach`), preceded by an add-only listing of the login's accounts.
 */
/** At most one refresh attempt per login in this long, a failed attempt included (the lead, 2026-12-01). */
export const refreshAttemptMs = 6 * 3600000;
/** Refreshes running at once in the process; a login the limit leaves out is refreshed at its next use. */
export const parallelRefreshes = 4;

/** The kinds a refresh keeps: the login's accounts and each attached kind; none for a platform the automatic attach leaves out. */
export function refreshKinds(p: PlatformDefinition): string[] {
  const attached = attachKinds(p);
  return attached.length ? [p.selectionKind ?? 'ad_accounts', ...attached] : [];
}

/**
 * When the oldest of these kinds was read: the smallest `checkedAt` of the login's stored groups of these kinds (a group
 * without one counts as read at 0, so a refresh stamps it), or null when it has none (never synced: its first sync is a
 * person's).
 */
export function oldestRead(assets: JsonObject | undefined, kinds: readonly string[]): number | null {
  const times = (Array.isArray(assets?.groups) ? (assets!.groups as JsonObject[]) : [])
    .filter(g => kinds.includes(g?.kind))
    .map(g => (Number.isFinite(g.checkedAt) ? (g.checkedAt as number) : 0));
  return times.length ? Math.min(...times) : null;
}

/** Whether a login whose oldest kind was read at `read` (`oldestRead`) is older than readiness accepts. */
export const isStale = (read: number | null, now = Date.now()) => read !== null && now - read >= assetFreshMs;

/**
 * The account list after a refresh: every account listed before stays, the accounts the provider lists now are added or
 * updated, and one listed for the first time carries `foundAt`, so the website shows it as new until it is selected. Nothing
 * is removed here and no selection changes: only an administrator's Sync reconciles the list and the selection.
 */
export function addAccounts(
  previous: readonly WorkspaceAsset[],
  fresh: readonly WorkspaceAsset[],
  at: number,
): WorkspaceAsset[] {
  const list = new Map(previous.map(a => [a.id, a]));
  for (const a of fresh) {
    const was = list.get(a.id);
    list.set(a.id, was ? (was.foundAt === undefined ? a : {...a, foundAt: was.foundAt}) : {...a, foundAt: at});
  }
  return [...list.values()];
}
