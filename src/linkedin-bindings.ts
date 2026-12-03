import {randomUUID} from 'node:crypto';
import {MirrorError} from './errors.js';
import type {LiveReads, ResourceBindingHooks} from './provider-adapter.js';
import type {Store} from './store.js';
import type {Connection, JsonObject} from './types.js';
import {linkedinOrganizationProof} from './linkedin-posts.js';

/**
 * What an administrator binds to a LinkedIn login on the website (r25-bind-panel, rows 13, 14 and 43 of the inventory; owner 2026-12-01: nobody
 * types or binds what the API can prove, and where it cannot, a person still has a way through). Two exact path bindings, the entries of
 * `connection.resourceBindings` that the scope guard already reads (`{accountId, pathPrefix}`, no query): there is no second store format.
 *  - A Page: `/rest/organizations/{id}` (src/linkedin-posts.ts `linkedinOrganizationProof`). LinkedIn ties no Page to an ad account, so the
 *    administrator chooses one the login's member holds an approved sponsoring role on (the unlisted discovery kind `organization_roles`,
 *    src/linkedin-login.ts); the bind reads that list again just now and refuses a Page it no longer shows.
 *  - One image or video: `/rest/images/{urn}` or `/rest/videos/{urn}` (`mediaBound`). LinkedIn lists no account's media, so the URN is the one
 *    thing typed; the bind reads the media with the login (kind `media_owner`) and refuses what the login cannot read, or whose owner is not an
 *    organization this account may already use (a Page bound to it, or the organization the account's own record names).
 * A binding is a trust statement the scope guard accepts, so every bind is proved by those live reads and fails closed. Listing grants nothing,
 * and removing a binding always works.
 */
const gateway = 'linkedin_native_action',
  pagePrefix = '/rest/organizations/',
  mediaUrn = /^urn:li:(image|video):[A-Za-z0-9_-]{1,200}$/,
  mediaPath = /^\/rest\/(?:images|videos)\/(urn:li:(?:image|video):[A-Za-z0-9_-]+)$/,
  pagePath = /^\/rest\/organizations\/(\d+)$/;

const refuse = (code: string, message: string, status = 400, details: JsonObject = {}): never => {
  throw new MirrorError(code, message, details, status);
};
const invalid = (message: string, field: string): never => refuse('INVALID_ARGUMENT', message, 400, {field});
const pathOf = (kind: unknown, id: string) =>
  kind === 'page' ? pagePrefix + id : '/rest/' + (id.startsWith('urn:li:video:') ? 'videos' : 'images') + '/' + id;

/** The exact binding a request names: its kind, its ID (a Page number, or a media URN) and its account, all checked for shape. */
function named(connection: Connection, input: JsonObject): {account: string; kind: 'page' | 'media'; id: string} {
  if (connection.gateway !== gateway) invalid('These bindings belong to LinkedIn logins.', 'account_id');
  const {account_id: account, kind, id} = input;
  if (typeof account !== 'string' || !connection.accounts.includes(account))
    invalid('account_id must be an ad account granted to this login.', 'account_id');
  if (kind === 'page' && typeof id === 'string' && /^\d{1,20}$/.test(id)) return {account, kind, id};
  if (kind === 'media' && typeof id === 'string' && mediaUrn.test(id)) return {account, kind, id};
  return invalid(
    kind === 'media'
      ? 'id must be the LinkedIn URN of one image or video (urn:li:image:… or urn:li:video:…).'
      : 'id must be the number of one Page.',
    'id',
  );
}
const exact = (b: {pathPrefix: string; query?: JsonObject}, path: string) =>
  b.pathPrefix === path && Object.keys(b.query ?? {}).length === 0;

/** The Pages and media bound on this login, as the website shows them. Entries of any other shape are another binding's, and are not shown. */
export function listLinkedinBindings(connection: Connection): JsonObject[] {
  return (connection.resourceBindings ?? []).flatMap(b => {
    if (Object.keys(b.query ?? {}).length) return [];
    const page = pagePath.exec(b.pathPrefix),
      media = mediaPath.exec(b.pathPrefix);
    return page
      ? [{account_id: b.accountId, kind: 'page', id: page[1]!, origin: 'administrator'}]
      : media
        ? [{account_id: b.accountId, kind: 'media', id: media[1]!, origin: 'administrator'}]
        : [];
  });
}

/** One live read that must have worked: its assets, or the read's own refusal (never relabelled, as the Business Center list does). */
async function proved(live: LiveReads | undefined, kind: string, argument?: string) {
  if (!live)
    return refuse(
      'PROVIDER_SETUP_REQUIRED',
      'A LinkedIn binding is proved by a read of LinkedIn, which this call cannot make.',
      409,
    );
  const group = await live.list(kind, argument);
  if (!group.complete) {
    const code = String(group.diagnostics?.[0]?.code ?? 'PLATFORM_ERROR');
    return refuse(
      code,
      // A missing permission says so, with the step that grants it (r25-bind-live-fixes, owner 2026-12-02), never a bare "could not be listed".
      code === 'INSUFFICIENT_SCOPE' && group.error
        ? group.error + ' Nothing was bound.'
        : kind === 'media_owner'
          ? 'LinkedIn did not show this media to this login, so AMCP does not bind it.'
          : 'The Pages of this login could not be listed, so AMCP does not bind one.',
      502,
    );
  }
  return group.assets;
}

/** Writes or removes one entry of the stored record, inside one transaction on the record as it is now. True when the record changed. */
function change(
  store: Store,
  userId: string,
  connection: Connection,
  account: string,
  path: string,
  add: boolean,
): boolean {
  // The binding list alone: the ownership AMCP observed for the login is kept (Store.updateResourceBindings).
  return store.updateResourceBindings(
    {tenantId: connection.tenantId, userId, role: 'admin'},
    connection.tenantId,
    connection.id,
    current => {
      const held = current.resourceBindings ?? [],
        present = held.some(b => b.accountId === account && exact(b, path));
      if (present === add) return undefined;
      if (add && !current.accounts.includes(account))
        refuse('ACCOUNT_SCOPE_MISMATCH', 'This ad account is no longer granted to this login.', 403);
      return add
        ? [...held, {accountId: account, pathPrefix: path}]
        : held.filter(b => !(b.accountId === account && exact(b, path)));
    },
  );
}
const audit = (
  store: Store,
  tenant: string,
  event: 'linkedin_binding_bound' | 'linkedin_binding_unbound',
  connection: Connection,
  b: {account: string; kind: string; id: string},
  actor: string,
) =>
  store.appendAudit(tenant, randomUUID(), {
    event,
    connection_id: connection.id,
    account_id: b.account,
    kind: b.kind,
    id: b.id,
    origin: 'administrator',
    actor,
    vendor_writes: 0,
  });

export const linkedinBindingHooks: ResourceBindingHooks = {
  panel: 'exact_paths',
  website:
    'If it is a Page, or an image or a video, an administrator binds it on the website: Connections, then Manage on this login, under Pages and media access.',
  // The Pages the login's member may sponsor content for, read live with the login's own credentials (src/linkedin-login.ts); the website's
  // picker lists them for an administrator, and listing grants nothing.
  centers: {kind: 'organization_roles', argument: 'names'},
  list: (_store: Store, connection: Connection) => listLinkedinBindings(connection),
  async bind(store, actor, connection, input, live) {
    const b = named(connection, input),
      userId = actor.userId;
    if (b.kind === 'page') {
      // A Page is the login's member's, not one client's: a member limited to some clients may not bind one to their client's account.
      if (actor.accessSetId !== undefined)
        refuse(
          'FORBIDDEN',
          'A member limited to some clients does not bind a Page; ask a workspace administrator.',
          403,
        );
      const listed = await proved(live, 'organization_roles');
      if (!listed.some(a => a.id === b.id))
        refuse(
          'LINKEDIN_PAGE_NOT_FOUND',
          'LinkedIn does not list Page ' +
            b.id +
            ' among the Pages this login’s member holds an approved role on that can sponsor content, so AMCP does not bind it.',
          409,
          {account_id: b.account},
        );
    } else {
      const read = (await proved(live, 'media_owner', b.id)).find(a => a.id === b.id),
        owner = read?.facts?.owner;
      if (!read || typeof owner !== 'string' || !/^urn:li:organization:\d+$/.test(owner))
        refuse(
          'LINKEDIN_MEDIA_OWNER_MISMATCH',
          read
            ? 'LinkedIn names no organization as the owner of this media, so AMCP does not bind it to an ad account.'
            : 'LinkedIn did not show this media to this login, so AMCP does not bind it.',
          409,
          {account_id: b.account},
        );
      if (!linkedinOrganizationProof(connection, b.account, owner as string, store))
        refuse(
          'LINKEDIN_MEDIA_OWNER_MISMATCH',
          // The owner is not named: it is another organization's, and a refusal never lists what the account may not use.
          'The owner of this media is neither the organization the record of ad account ' +
            b.account +
            ' names nor a Page bound to it, so AMCP does not bind the media. Bind the owning Page to the account first, if it may use it.',
          409,
          {account_id: b.account},
        );
    }
    if (change(store, userId, connection, b.account, pathOf(b.kind, b.id), true))
      audit(store, connection.tenantId, 'linkedin_binding_bound', connection, b, userId);
    return {account_id: b.account, kind: b.kind, id: b.id, origin: 'administrator'};
  },
  unbind(store, actor, connection, input) {
    const b = named(connection, input);
    const removed = change(store, actor.userId, connection, b.account, pathOf(b.kind, b.id), false);
    if (removed) audit(store, connection.tenantId, 'linkedin_binding_unbound', connection, b, actor.userId);
    return removed;
  },
};
