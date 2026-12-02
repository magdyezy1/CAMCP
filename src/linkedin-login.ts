import type {AssetGroup, DiscoveryContext, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {attachedAsset, attachedId, perAccount} from './attached-assets.js';
import {linkedinVersion} from './linkedin-version.js';

/**
 * LinkedIn's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). Discovery: the accounts the
 * authenticated member can use, with the member's role on each; its requests carry the reviewed LinkedIn-Version and
 * Rest.li 2.0, and its listings page by start and count. Its authorization is OAuth 2.0 with the authorization code at
 * LinkedIn's own endpoints, without a step of its own (its token response states the login's lifetime).
 */

/** LinkedIn accounts named by their own read in one sync; the rest (rare) keep their ID as their name. */
const linkedinNamedAccounts = 200;
/**
 * adAccountUsers gives the account URN and the member's role only; each account's own read gives its name, currency
 * and status. An account whose read fails keeps its ID as its name, so no name is invented.
 */
/**
 * The account-scoped kinds (r25-auto-attach, owner 2026-12-01), each read for one selected ad account, at the pinned
 * LinkedIn-Version (src/linkedin-version.ts). Read 2026-12-01 at learn.microsoft.com/en-us/linkedin/marketing/
 * (li-lms-2026-11 and li-lms-2026-09 monikers):
 * - organizations: the account's own record, GET /rest/adAccounts/{id}, field `reference` ("The entity on whose behalf
 *   the account is advertised": urn:li:organization or urn:li:person), integrations/ads/account-structure/
 *   create-and-manage-accounts. Only an organization reference is attached. The Pages a member may sponsor
 *   (GET /rest/organizationAcls?q=roleAssignee, community-management/organizations/organization-access-control-by-role)
 *   are the member's roles, not an assignment to one ad account: never attached (an API limit).
 * - insight_tags: GET /rest/insightTags?q=account&account={sponsoredAccount URN}, integrations/ads-reporting/
 *   conversion-tracking. Includes a tag shared to the account by Insight Tag permission.
 * - conversion_rules: GET /rest/conversions?q=account&account={URN}, same page; paged by start and count.
 * - lead_forms: GET /rest/leadForms?q=owner&owner=(sponsoredAccount:{URN}), as src/linkedin-lead-forms.ts pins it (checked
 *   2026-09-26, li-lms-2026-09). Each form's `owner` must name the account, or it is refused. Organization-owned forms
 *   have no account-scoped read and are an API limit.
 */
const linkedinUrn = (id: string) => 'urn:li:sponsoredAccount:' + id;
async function linkedinAccountKind(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  return perAccount(c, 'linkedin', kind, async account => {
    const urn = linkedinUrn(account);
    if (kind === 'organizations') {
      const proof = 'GET /rest/adAccounts/{id} reference';
      const {data} = await c.request(c.plan('/rest/adAccounts/' + account));
      const reference = (data as JsonObject)?.reference;
      if (String((data as JsonObject)?.id) !== account)
        throw new MirrorError('ASSET_RESPONSE_INVALID', 'LinkedIn returned another ad account.', {}, 502);
      const match = typeof reference === 'string' ? /^urn:li:organization:(\d+)$/.exec(reference) : null;
      // The name is a label only (r25-bind-live-fixes): looked up once per organization and run, "Organization <id>" without one.
      const name = match ? (await lookupNames(c, [match[1]!])).names.get(match[1]!) : undefined;
      return match
        ? [attachedAsset(c, {id: match[1], name: name ?? 'Organization ' + match[1]}, kind, account, proof, true)]
        : [];
    }
    const specs: Record<string, {path: string; query: JsonObject}> = {
      insight_tags: {path: '/rest/insightTags', query: {q: 'account', account: urn}},
      conversion_rules: {path: '/rest/conversions', query: {q: 'account', account: urn, count: 100, start: 0}},
      lead_forms: {path: '/rest/leadForms', query: {q: 'owner', owner: {sponsoredAccount: urn}, count: 100, start: 0}},
    };
    const spec = specs[kind];
    if (!spec) throw new MirrorError('ASSET_KIND_INVALID', 'This asset type is not available for the platform.');
    const rows = await c.pages(spec.path, spec.query, d => d.elements);
    const proof = 'GET ' + spec.path + '?q=' + spec.query.q;
    return rows.map(r => {
      // The finder is the proof; a row that names another account is refused rather than attached.
      if (
        (kind === 'conversion_rules' && r.account !== undefined && r.account !== urn) ||
        (kind === 'lead_forms' && r.owner?.sponsoredAccount !== urn)
      )
        throw new MirrorError('ASSET_ID_INVALID', 'LinkedIn returned an asset of another account.', {}, 502);
      const id = attachedId(r.id, kind);
      const status =
        typeof r.status === 'string'
          ? r.status
          : typeof r.state === 'string'
            ? r.state
            : r.enabled === undefined
              ? undefined
              : r.enabled
                ? 'ENABLED'
                : 'DISABLED';
      return attachedAsset(
        c,
        {id, name: r.name ?? kind + ' ' + id, status},
        kind,
        account,
        proof,
        kind === 'insight_tags',
      );
    });
  });
}

/**
 * The roles that let a member sponsor content for a Page (r25-bind-panel): LinkedIn's Direct Sponsored Content needs the Page's
 * administrator or its direct sponsored content poster. The role values are LinkedIn's (ADMINISTRATOR, DIRECT_SPONSORED_CONTENT_POSTER,
 * RECRUITING_POSTER, LEAD_CAPTURE_ADMINISTRATOR, LEAD_GEN_FORMS_MANAGER, ANALYST, CURATOR, CONTENT_ADMINISTRATOR; read 2026-12-02): an
 * unlisted role is simply not offered, never guessed, and the list only offers; the bind re-reads it and LinkedIn still decides each request.
 */
const sponsoringRoles: readonly string[] = ['ADMINISTRATOR', 'DIRECT_SPONSORED_CONTENT_POSTER'];
/**
 * An unlisted kind, `organization_roles` (r25-bind-panel, row 13 of the inventory): the Pages the login's member holds an approved
 * role on that can sponsor content, GET /rest/organizationAcls?q=roleAssignee (community-management/organizations/organization-access-
 * control-by-role). It is the member's roles, not an assignment to one ad account, so it is never attached to an account and no tab
 * lists it: an administrator chooses from it, and the bind reads it again. The answer names no Page, so each is "Organization <id>".
 */
async function linkedinPages(c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  const rows = await c.pages(
      '/rest/organizationAcls',
      {q: 'roleAssignee', state: 'APPROVED', count: 100, start: 0},
      d => d.elements,
    ),
    ids = new Set<string>();
  for (const r of rows) {
    // The documented names (organization-access-control-by-role, read 2026-12-02): the roleAssignee finder returns `organization`,
    // other organizationAcls answers `organizationTarget`. A row with neither is skipped, never guessed. (The code read the
    // misspelled `organizationalTarget` before, which LinkedIn never sends.)
    const org = r.organization ?? r.organizationTarget,
      match = typeof org === 'string' ? /^urn:li:organization:(\d+)$/.exec(org) : null;
    if (match && r.state === 'APPROVED' && sponsoringRoles.includes(String(r.role))) ids.add(match[1]!);
  }
  // The names are for the administrator's list only (the panel asks with the argument `names`); the bind's own re-read sends no lookup.
  const named = c.argument === 'names' ? await lookupNames(c, [...ids]) : undefined,
    assets = [...ids].map(id =>
      c.asset({id, name: named?.names.get(id) ?? 'Organization ' + id}, 'organization_roles'),
    ),
    why = named && (named.why ?? (assets.some(a => !named.names.has(a.id)) ? namesPartial : undefined));
  return why
    ? {
        kind: 'organization_roles',
        assets,
        complete: true,
        diagnostics: [{code: 'LINKEDIN_PAGE_NAMES_UNAVAILABLE', message: why}],
      }
    : assets;
}
/**
 * The name of an organization, a label only (r25-bind-live-fixes, owner 2026-12-02: the panel showed "Organization <number>"). One
 * batch read of the Organization Lookup API, GET /rest/organizations?ids=List(...) (community-management/organizations/organization-
 * lookup-api, li-lms-2026-11 page, read 2026-12-02): `results` is keyed by organization ID with `localizedName`, `errors` names the IDs it
 * refused (403 for a Page the member does not administer). The page states no batch limit; shortcut: 20 IDs a request, widen only if
 * the docs name a limit. The route needs r_compliance or rw_organization_admin (the pinned catalog): with scopes recorded and neither,
 * nothing is sent. A refused or failed lookup never fails the list: that Page keeps "Organization <number>" and a line says why. The name
 * decides nothing (a bind still uses the number and its proof) and is stored and logged nowhere beyond the list it labels.
 */
const nameScopes = ['r_compliance', 'rw_organization_admin'],
  namesBatch = 20,
  namesPartial = 'LinkedIn gave no name for some Pages, so they show their number.',
  namesMissingScope =
    'Page names need the permission rw_organization_admin, which this login was not granted, so the Pages show their number. Add rw_organization_admin to AMCP_LINKEDIN_SCOPES (keeping the scopes already listed) once the LinkedIn app’s Auth tab lists it, then Reauthorize this login.',
  namesRefused = 'LinkedIn did not give the names of the Pages just now, so they show their number.';
const lookedUp = new WeakMap<DiscoveryContext, {names: Map<string, string>; tried: Set<string>; why?: string}>();
async function lookupNames(c: DiscoveryContext, ids: string[]) {
  let state = lookedUp.get(c);
  if (!state) lookedUp.set(c, (state = {names: new Map(), tried: new Set()}));
  const need = ids.filter(id => !state.tried.has(id));
  if (!need.length || state.why) return state;
  const granted = c.connection.scopes ?? [];
  if (granted.length && !nameScopes.some(s => granted.includes(s))) {
    state.why = namesMissingScope;
    return state;
  }
  for (let i = 0; i < need.length; i += namesBatch) {
    const batch = need.slice(i, i + namesBatch);
    try {
      const {data} = await c.request(c.plan('/rest/organizations', {ids: batch}));
      const results = (data as JsonObject)?.results;
      for (const id of batch) {
        state.tried.add(id);
        const row = results && typeof results === 'object' ? (results as JsonObject)[id] : undefined,
          name = row && typeof row === 'object' && String(row.id) === id ? row.localizedName : undefined,
          // Provider text: one short line, no control characters.
          clean =
            typeof name === 'string'
              ? name
                  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
                  .trim()
                  .slice(0, 120)
              : '';
        if (clean) state.names.set(id, clean);
      }
    } catch (e) {
      if (
        e instanceof MirrorError &&
        ['CONNECTION_CHANGED', 'CONNECTION_AUTHORITY_CHANGED', 'CONNECTION_NOT_FOUND'].includes(e.code)
      )
        throw e;
      state.why = namesRefused;
      break;
    }
  }
  return state;
}
/**
 * An unlisted kind, `media_owner` (r25-bind-panel, row 14): the owner of one image or video, read with the login (GET /rest/images/{urn} or
 * /rest/videos/{urn}). LinkedIn lists no account's media, so the URN is the administrator's to give; this proves it exists, that this login
 * can read it, and who owns it. A URN of another shape is refused before anything is sent. The asset's `facts.owner` is the owner as one
 * short URN, or absent when the answer names none in a closed shape.
 */
async function linkedinMediaOwner(c: DiscoveryContext): Promise<WorkspaceAsset[]> {
  const urn = c.argument,
    match = typeof urn === 'string' ? /^urn:li:(image|video):[A-Za-z0-9_-]{1,200}$/.exec(urn) : null;
  if (!urn || !match)
    throw new MirrorError('ASSET_ID_INVALID', 'Give the image or video as its LinkedIn URN.', {}, 400);
  const {data} = await c.request(
      c.plan('/rest/' + (match[1] === 'video' ? 'videos' : 'images') + '/' + encodeURIComponent(urn)),
    ),
    row = data as JsonObject;
  if (!row || typeof row !== 'object' || row.id !== urn)
    throw new MirrorError('ASSET_RESPONSE_INVALID', 'LinkedIn returned another media item.', {}, 502);
  const owner =
    typeof row.owner === 'string' && /^urn:li:(?:organization|person):[A-Za-z0-9_-]{1,100}$/.test(row.owner);
  return [{...c.asset({id: urn, name: urn}, 'media_owner'), ...(owner ? {facts: {owner: row.owner}} : {})}];
}

async function linkedinDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (kind === 'organization_roles') return linkedinPages(c);
  if (kind === 'media_owner') return linkedinMediaOwner(c);
  if (kind !== 'ad_accounts') return linkedinAccountKind(kind, c);
  const rows = await c.pages('/rest/adAccountUsers', {q: 'authenticatedUser', count: 100, start: 0}, d => d.elements);
  const assets: WorkspaceAsset[] = [];
  for (const [index, r] of rows.entries()) {
    const id = String(r.account ?? '').replace(/^urn:li:sponsoredAccount:/, '');
    if (!/^\d+$/.test(id))
      throw new MirrorError('ASSET_ID_INVALID', 'LinkedIn returned an invalid account URN.', {}, 502);
    let account: JsonObject = {};
    if (index < linkedinNamedAccounts)
      try {
        const {data} = await c.request(c.plan('/rest/adAccounts/' + id));
        if (String((data as JsonObject)?.id) === id) account = data as JsonObject;
      } catch (e) {
        if (
          e instanceof MirrorError &&
          ['CONNECTION_CHANGED', 'CONNECTION_AUTHORITY_CHANGED', 'CONNECTION_NOT_FOUND'].includes(e.code)
        )
          throw e;
      }
    // The member's role is retained as observed metadata (a closed-set token, never free text). It is evidence for
    // the member_account_access prerequisite of LinkedIn programs; LinkedIn still decides each request.
    const role = typeof r.role === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(r.role) ? r.role : undefined;
    assets.push({
      ...c.asset(
        {
          id,
          name: typeof account.name === 'string' && account.name.trim() ? account.name : id,
          currency: typeof account.currency === 'string' ? account.currency : undefined,
          status: typeof account.status === 'string' ? account.status : r.role,
        },
        kind,
      ),
      ...(role ? {linkedinRole: role, linkedinRoleObservedAt: Date.now()} : {}),
    });
  }
  return assets;
}
/** The next page of a listing that pages by start and count, while its total (or a full page) says there is one. */
function linkedinNextStart(data: JsonObject, rows: readonly unknown[]): number | undefined {
  if (!(
    Number.isInteger(data.paging?.start) &&
    Number.isInteger(data.paging?.count) &&
    (typeof data.paging?.total === 'number'
      ? data.paging.start + rows.length < data.paging.total
      : rows.length === data.paging.count && rows.length > 0)
  ))
    return undefined;
  if (!rows.length || data.paging.count < 1)
    throw new MirrorError('ASSET_RESPONSE_INVALID', 'LinkedIn returned inconsistent pagination.', {}, 502);
  return data.paging.start + data.paging.count;
}

/**
 * The permissions each kind's reads need, "any of" (r25-bind-live-fixes, owner 2026-12-02), taken from the `oauth_scopes` of the
 * pinned catalog's routes (.mirror/CATALOG/linkedin_native_action.json; tests/discovery-scopes.test.mjs compares them). A login that
 * records scopes and none of these is refused before anything is sent. A kind that reads two routes lists the permissions of both
 * (media_owner: an image or a video, which one is the argument), so the check only ever refuses a login that neither route accepts.
 */
const adsScopes = ['r_ads', 'rw_ads'],
  organizationScopes = ['r_organization_admin', 'rw_organization_admin'],
  organizationsStep =
    'Add r_organization_admin to AMCP_LINKEDIN_SCOPES (keeping the scopes already listed) once the LinkedIn app’s Auth tab lists it, then Reauthorize this login.';
const linkedinScopes = {
  ad_accounts: {any: adsScopes},
  organizations: {any: adsScopes},
  insight_tags: {any: adsScopes},
  conversion_rules: {any: [...adsScopes, 'rw_conversions']},
  lead_forms: {any: [...adsScopes, 'r_marketing_leadgen_automation']},
  organization_roles: {any: organizationScopes, step: organizationsStep},
  media_owner: {any: [...adsScopes, 'w_member_social', 'w_organization_social', 'w_power_creators']},
} as const;

export const linkedinLogin: ProviderLogin = Object.freeze({
  gateway: 'linkedin_native_action',
  oauth: Object.freeze({
    authorize: 'https://www.linkedin.com/oauth/v2/authorization',
    token: 'https://www.linkedin.com/oauth/v2/accessToken',
  }),
  discovery: Object.freeze({
    kind: linkedinDiscovery,
    scopes: linkedinScopes,
    headers: () => ({'LinkedIn-Version': linkedinVersion(), 'X-Restli-Protocol-Version': '2.0.0'}),
    nextStart: linkedinNextStart,
  }),
});
