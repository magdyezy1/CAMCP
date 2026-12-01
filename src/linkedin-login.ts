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
      return match
        ? [attachedAsset(c, {id: match[1], name: 'Organization ' + match[1]}, kind, account, proof, true)]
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

async function linkedinDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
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

export const linkedinLogin: ProviderLogin = Object.freeze({
  gateway: 'linkedin_native_action',
  oauth: Object.freeze({
    authorize: 'https://www.linkedin.com/oauth/v2/authorization',
    token: 'https://www.linkedin.com/oauth/v2/accessToken',
  }),
  discovery: Object.freeze({
    kind: linkedinDiscovery,
    headers: () => ({'LinkedIn-Version': linkedinVersion(), 'X-Restli-Protocol-Version': '2.0.0'}),
    nextStart: linkedinNextStart,
  }),
});
