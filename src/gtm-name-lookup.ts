import type {CompiledRequest} from './types.js';
import type {NameHolder, NameLookup} from './provider-adapter.js';
import {readOf} from './family-kit.js';
import {object} from './write-common.js';
import type {TransportResult} from './transport.js';

/**
 * Tag Manager tag, trigger and variable names (r25-name-uniqueness, lead 2026-12-04). The Tag Manager API pages say nothing on unique names (read
 * 2026-12-04: accounts.containers.workspaces.tags create has no such sentence, and the variables page describes `name` only as "Variable display name.").
 * The rule the lead knows is the Tag Manager interface's, so a name that another tag, trigger or variable of the workspace holds is a WARNING in the
 * review (`name_check` warning, reason `name_may_clash`), never a refusal, until a live check in the test workspace shows Tag Manager refusing it.
 * THE one switch is `gtmNameRefuses`.
 *
 * Checked: a bulk update's added and updated tags, triggers and variables (src/gtm-workspace-writes.ts), and a plain create or update of one through
 * its collection route. The workspace's live list of that kind is read (pages followed, up to the service's batch cap) and compared exactly, trimmed,
 * within the same kind; the entity a rename targets is never its own holder.
 */
export const gtmNameRefuses = false;
const kinds = {
  tag: {collection: 'tags', list: 'tag', id: 'tagId'},
  trigger: {collection: 'triggers', list: 'trigger', id: 'triggerId'},
  variable: {collection: 'variables', list: 'variable', id: 'variableId'},
} as const;
type Kind = keyof typeof kinds;
interface Claim {
  kind: Kind;
  name: string;
  self?: string;
}
const prefix = '/tagmanager/v2/',
  workspace = '(accounts/[A-Za-z0-9_-]+/containers/[A-Za-z0-9_-]+/workspaces/[A-Za-z0-9_-]+)';
const bulk = new RegExp('^' + prefix + workspace + '/bulk_update$'),
  plain = new RegExp('^' + prefix + workspace + '/(tags|triggers|variables)(?:/(\\d+))?$');
const kindOfCollection = (c: string) => (Object.keys(kinds) as Kind[]).find(k => kinds[k].collection === c)!;

function claimsOf(plan: CompiledRequest): {w: string; claims: Claim[]} | undefined {
  const body = object(plan.body);
  const bulkAt = bulk.exec(plan.path);
  if (bulkAt && plan.method === 'POST' && Array.isArray(body.changes)) {
    const claims = body.changes.flatMap((change: unknown): Claim[] => {
      const c = object(change),
        kind = (Object.keys(kinds) as Kind[]).find(k => object(c[k]) && Object.keys(object(c[k])).length);
      if (!kind || !['added', 'updated'].includes(String(c.changeStatus))) return [];
      const row = object(c[kind]),
        name = typeof row.name === 'string' ? row.name.trim() : '';
      return name ? [{kind, name, self: c.changeStatus === 'updated' ? String(row[kinds[kind].id]) : undefined}] : [];
    });
    return {w: bulkAt[1]!, claims};
  }
  const at = plain.exec(plan.path);
  if (!at || !['POST', 'PUT'].includes(plan.method) || (plan.method === 'POST') === (at[3] !== undefined))
    return undefined;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  return {w: at[1]!, claims: name ? [{kind: kindOfCollection(at[2]!), name, self: at[3]}] : []};
}

export function gtmNameLookup(
  plan: CompiledRequest,
  _read?: unknown,
  _prefetched?: unknown,
  state?: readonly unknown[],
): NameLookup | undefined {
  const found = claimsOf(plan),
    rows = (state ?? []).map(object);
  // An update that leaves the name as the entity holds it claims nothing (the review's own read of the entity shows it).
  const claims = found?.claims.filter(
    c => !(c.self !== undefined && rows.some(r => String(r[kinds[c.kind].id]) === c.self && r.name === c.name)),
  );
  if (!found || !claims?.length) return undefined;
  const w = found.w,
    wanted = [...new Set(claims.map(c => c.kind))],
    // The kind each response answers, in the order read.
    order: Kind[] = [];
  // The complete workspace snapshot the review already read (src/gtm-workspace-writes.ts) lists every tag, trigger and variable: no second read (review S3-2).
  const snapshot = rows.find(
    r => r.amcpWorkspaceSnapshot === 1 && r.path === w && Object.keys(object(r.entities)).length,
  );
  const answered = snapshot
    ? (wanted.map(kind => ({
        status: 200,
        headers: {},
        data: {[kinds[kind].list]: Object.values(object(object(snapshot.entities)[kind]))},
      })) as TransportResult[])
    : undefined;
  if (answered) order.push(...wanted);
  const list = (kind: Kind, pageToken?: string) => {
    order.push(kind);
    return readOf(
      plan,
      {
        action: 'AMCP_GTM_WORKSPACE_READ',
        path: prefix + w + '/' + kinds[kind].collection,
        query: pageToken ? {pageToken} : {},
        clears: ['specialTransport', 'responseControls'],
      },
      {gtmState: undefined, gtmWorkspaceState: undefined},
    );
  };
  const reads = answered ? [] : wanted.map(kind => list(kind));
  let consumed = answered?.length ?? 0;
  return {
    ...(gtmNameRefuses ? {} : {advisory: true}),
    reads,
    ...(answered ? {answered} : {}),
    more(responses) {
      const next: CompiledRequest[] = [];
      for (; consumed < responses.length; consumed++) {
        const token = object(responses[consumed]!.data).nextPageToken;
        if (typeof token === 'string' && token) next.push(list(order[consumed]!, token));
      }
      return next;
    },
    held(responses) {
      const holders: NameHolder[] = [];
      responses.forEach((response, i) => {
        const data = object(response.data),
          kind = order[i]!;
        for (const row of Array.isArray(data[kinds[kind].list]) ? (data[kinds[kind].list] as unknown[]) : []) {
          const r = object(row);
          for (const claim of claims)
            if (
              claim.kind === kind &&
              typeof r.name === 'string' &&
              r.name.trim() === claim.name &&
              String(r[kinds[kind].id]) !== claim.self
            )
              holders.push({kind, name: claim.name, id: String(r[kinds[kind].id]), status: null});
        }
      });
      // A kind whose last page still names a next page (the batch cap stopped the reading) is not whole.
      const last = new Map(responses.map((r, i) => [order[i]!, r]));
      return {holders, whole: [...last.values()].every(r => !object(r.data).nextPageToken)};
    },
  };
}
