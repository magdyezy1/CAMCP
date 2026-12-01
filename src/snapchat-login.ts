import type {AssetGroup, DiscoveryContext, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {assetSyncDiagnostic, assetSyncErrorMessage} from './report-errors.js';
import {attachedAsset, attachedId, loginErrors, perAccount} from './attached-assets.js';
import {snapchatBusinessOrigin, snapchatProfileApi, snapchatProfileScope} from './snapchat-business-api.js';

/**
 * Snapchat's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). Discovery: the organizations
 * the login reaches, and each one's ad accounts, public profiles, pixels, apps or catalogs. Its authorization is
 * OAuth 2.0 with the authorization code at Snap's own endpoints, without a step of its own.
 */
/**
 * The ad account's own reads (r25-auto-attach, S10): this repository's registry lists GET /v1/adaccounts/{ad_account_id}/pixels
 * (its answer, `pixels[].pixel`, is the one AMCP's measurement ledger reads), /mobile_apps and /lead_generation_forms, each
 * answering for that ad account only, so each row is attached to it with that read as proof. The answers of the last two follow
 * Snap's `<list>[].<item>` envelope (UNVERIFIED: no page text was read for them).
 */
const accountEdges: Record<string, {edge: string; item: string}> = {
  pixels: {edge: 'pixels', item: 'pixel'},
  mobile_apps: {edge: 'mobile_apps', item: 'mobile_app'},
  lead_forms: {edge: 'lead_generation_forms', item: 'lead_generation_form'},
};

const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The Public Profile API (r25-snapchat-profiles, owner 2026-12-01; Profile Asset Management page, "List Sharing Policies",
 * read by the lead 2026-12-01): `GET /v1/adaccounts/{ad_account_id}/sharing_policies?shared_resource_types=...` on the
 * business host lists the resources shared with one ad account, `sharing_policies[].source.{resource_type, resource_id}`. That
 * read is the per-account proof of a public profile and of a catalog. One run reads each account once for both kinds.
 */
const sharingProof = 'GET /v1/adaccounts/{ad_account_id}/sharing_policies';
const sharedReads = new WeakMap<DiscoveryContext, Map<string, Promise<{type: string; id: unknown}[]>>>();
function sharedResources(c: DiscoveryContext, account: string) {
  let reads = sharedReads.get(c);
  if (!reads) sharedReads.set(c, (reads = new Map()));
  let read = reads.get(account);
  if (!read)
    reads.set(
      account,
      (read = (async () => {
        const rows = await c.pages(
          '/v1/adaccounts/' + encodeURIComponent(account) + '/sharing_policies',
          {shared_resource_types: 'public_profiles,catalogs'},
          d => d.sharing_policies,
          snapchatBusinessOrigin,
        );
        // An unknown shape fails closed: a policy without a typed source names nothing the account may be given.
        return rows.map(r => {
          if (!isObject(r.source) || typeof r.source.resource_type !== 'string')
            throw new MirrorError(
              'ASSET_RESPONSE_INVALID',
              'The provider returned an invalid sharing policy.',
              {},
              502,
            );
          return {type: r.source.resource_type, id: r.source.resource_id};
        });
      })()),
    );
  return read;
}

/** The `type` resources the account's sharing policies name, attached to it with that read as proof. */
async function attachShared(c: DiscoveryContext, kind: string, type: string, names: Map<string, string>) {
  const shared = new Set<string>();
  const result = await perAccount(c, 'snapchat', kind, async account =>
    (await sharedResources(c, account))
      .filter(s => s.type === type)
      .map(s => {
        const id = attachedId(s.id, type);
        shared.add(id);
        return attachedAsset(c, {id, name: names.get(id) ?? id}, kind, account, sharingProof);
      }),
  );
  return {result, shared};
}

/** Attachments plus the organization inventory, with every organization's and account's diagnostic kept on the group. */
function withInventory(
  kind: string,
  inventory: WorkspaceAsset[],
  attached: WorkspaceAsset[] | AssetGroup,
  organizationDiagnostics: JsonObject[],
): WorkspaceAsset[] | AssetGroup {
  const group = Array.isArray(attached) ? {assets: attached, diagnostics: []} : attached,
    assets = [...group.assets, ...inventory],
    diagnostics = [...organizationDiagnostics, ...(group.diagnostics ?? [])];
  if (!diagnostics.length) return assets;
  return {
    kind,
    assets,
    complete: false,
    error: 'Some organizations or accounts could not be read. ' + diagnostics.map(assetSyncErrorMessage).join(' '),
    diagnostics,
  };
}

const organizations = (c: DiscoveryContext) =>
  c.pages('/v1/me/organizations', {}, d => d.organizations.map((r: JsonObject) => r.organization));

/** The organization's own list of a kind on the Ads API host: inventory, parented to the organization. */
async function organizationInventory(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[]> {
  const assets: WorkspaceAsset[] = [];
  for (const org of await organizations(c)) {
    const edge = kind === 'ad_accounts' ? 'adaccounts' : kind;
    const rows = await c.pages('/v1/organizations/' + encodeURIComponent(String(org.id)) + '/' + edge, {}, d =>
      d[edge].map(
        (r: JsonObject) =>
          r[edge === 'adaccounts' ? 'adaccount' : edge === 'mobile_apps' ? 'mobile_app' : edge.replace(/s$/, '')],
      ),
    );
    assets.push(...rows.map(r => c.asset(r, kind, String(org.id))));
  }
  return assets;
}

/**
 * Public profiles. Without the setting the Ads API host has no such route (production answered 404 E3003), so the kind says
 * what the owner must do and sends nothing. With it, each organization's list (business host) names the profiles, and an
 * automatic run attaches each profile to the held accounts its sharing policies name; a profile shared with none stays
 * organization inventory.
 */
async function profiles(c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (!snapchatProfileApi())
    throw new MirrorError(
      'PROVIDER_SETUP_REQUIRED',
      "Snapchat profiles need Snap's Public Profile API access for this app (Snap allowlists it), then the AMCP_SNAPCHAT_PROFILE_API setting and a Reauthorize.",
      {},
      409,
    );
  if (!c.connection.scopes.includes(snapchatProfileScope))
    throw new MirrorError(
      'INSUFFICIENT_SCOPE',
      'This Snapchat login was authorized without profile access. Reauthorize it to add the snapchat-profile-api permission.',
      {},
      403,
    );
  const diagnostics: JsonObject[] = [],
    listed: WorkspaceAsset[] = [];
  for (const org of await organizations(c)) {
    const id = String(org.id);
    try {
      const rows = await c.pages(
        '/v1/organizations/' + encodeURIComponent(id) + '/public_profiles',
        {},
        d => d.public_profiles?.map((r: JsonObject) => r.public_profile),
        snapchatBusinessOrigin,
      );
      // The profile's own name is `display_name` (Profiles page); the stage reads `name`.
      listed.push(
        ...rows.map(r =>
          c.asset({...r, name: typeof r.display_name === 'string' ? r.display_name : undefined}, 'profiles', id),
        ),
      );
    } catch (e) {
      if (e instanceof MirrorError && loginErrors.includes(e.code)) throw e;
      diagnostics.push(assetSyncDiagnostic(e, 'snapchat', c.connection.id, 'profiles', id));
    }
  }
  if (!c.attach) return withInventory('profiles', listed, [], diagnostics);
  const {result, shared} = await attachShared(
    c,
    'profiles',
    'public_profiles',
    new Map(listed.map(a => [a.id, a.name])),
  );
  return withInventory(
    'profiles',
    listed.filter(a => !shared.has(a.id)),
    result,
    diagnostics,
  );
}

/** Catalogs: the organization's list as before, plus (setting on, automatic run) the catalogs each held account is shared. */
async function catalogs(c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  const inventory = await organizationInventory('catalogs', c);
  if (!c.attach || !snapchatProfileApi() || !c.connection.scopes.includes(snapchatProfileScope)) return inventory;
  const {result} = await attachShared(c, 'catalogs', 'catalogs', new Map(inventory.map(a => [a.id, a.name])));
  return withInventory('catalogs', inventory, result, []);
}

async function snapchatDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  const own = accountEdges[kind];
  // A tab sync of pixels and apps still lists the organization's inventory; the run attaches per ad account.
  if (own && (c.attach || kind === 'lead_forms'))
    return perAccount(c, 'snapchat', kind, async id => {
      const rows = await c.pages('/v1/adaccounts/' + encodeURIComponent(id) + '/' + own.edge, {}, d =>
        d[own.edge].map((r: JsonObject) => r[own.item]),
      );
      return rows.map(r => attachedAsset(c, r, kind, id, 'GET /v1/adaccounts/{ad_account_id}/' + own.edge));
    });
  if (kind === 'profiles') return profiles(c);
  if (kind === 'catalogs') return catalogs(c);
  return organizationInventory(kind, c);
}

export const snapchatLogin: ProviderLogin = Object.freeze({
  gateway: 'snapchat_native_action',
  oauth: Object.freeze({
    authorize: 'https://accounts.snapchat.com/login/oauth2/authorize',
    token: 'https://accounts.snapchat.com/login/oauth2/access_token',
    // The Public Profile API's scope is requested only when the owner turned it on (Snap allowlists the app first).
    scopes: (scopes: readonly string[], env: NodeJS.ProcessEnv) =>
      snapchatProfileApi(env) && !scopes.includes(snapchatProfileScope)
        ? [...scopes, snapchatProfileScope]
        : [...scopes],
  }),
  discovery: Object.freeze({kind: snapchatDiscovery}),
});
