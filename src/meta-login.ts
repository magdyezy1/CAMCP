import {attachedAsset, attachedId, loginErrors, perAccount} from './attached-assets.js';
import type {
  AssetGroup,
  DiscoveryContext,
  OAuthContext,
  OAuthTokenRequest,
  ProviderLogin,
  WorkspaceAsset,
} from './provider-login.js';
import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {assetSyncDiagnostic} from './report-errors.js';
import {metaDialogUrl, metaGraphUrl, metaPrefix} from './meta-version.js';
import {metaPermissionGrants} from './meta-auth-diagnostic.js';

/**
 * Meta's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). OAuth: the versioned login dialog
 * and Graph token endpoint; its scopes are joined with commas, a renewal asks again for declined permissions and an
 * owner-set login configuration replaces the default response type; the code is exchanged with a GET, and the
 * short-lived token for a long-lived one unless AMCP_META_LONG_LIVED_TOKEN is false. Discovery: the login's ad
 * accounts, with the user's name and ID and what Meta granted; its Pages and their Instagram accounts; and, for the
 * selected ad accounts, each account edge's pixels, catalogs, apps or custom conversions, and the lead forms of the
 * Pages each ad account promotes. Sign-in: Facebook Login's endpoints, for AMCP's own sign-in.
 */
/**
 * The Pages Meta's promote_pages lists for an ad account, read once for one discovery: the `pages` and the `lead_forms` kinds of an
 * automatic run both start from it (r25-auto-meta-snap), and the quota of a login's run is not spent twice on the same list. Keyed by
 * the discovery's own connection copy, so nothing outlives the run.
 */
const promotedPages = new WeakMap<object, Map<string, Promise<JsonObject[]>>>();
function promotedFor(c: DiscoveryContext, id: string): Promise<JsonObject[]> {
  const memo = promotedPages.get(c.connection) ?? new Map<string, Promise<JsonObject[]>>();
  promotedPages.set(c.connection, memo);
  let rows = memo.get(id);
  if (!rows) {
    rows = c.pages(
      metaPrefix + 'act_' + encodeURIComponent(id) + '/promote_pages',
      {fields: 'id,name', limit: 100},
      d => d.data,
    );
    memo.set(id, rows);
  }
  return rows;
}
/**
 * The forms of a Page belong to the Page, not to the ad accounts that promote it: one discovery reads each Page's leadgen_forms once, for
 * every ad account whose promote_pages names it (an agency's Pages are shared by many accounts, so a read per account and Page would be
 * thousands). At most this many different Pages are read in one run; the rest are a diagnostic of the accounts that promote them.
 */
const leadFormPageLimit = 200;
const pageForms = new WeakMap<object, Map<string, Promise<JsonObject[]>>>();
function formsOf(c: DiscoveryContext, pageId: string): Promise<JsonObject[]> {
  const memo = pageForms.get(c.connection) ?? new Map<string, Promise<JsonObject[]>>();
  pageForms.set(c.connection, memo);
  let rows = memo.get(pageId);
  if (!rows) {
    if (memo.size >= leadFormPageLimit)
      return Promise.reject(
        new MirrorError(
          'ASSET_SYNC_LIMIT',
          'This login promotes more Pages than one run reads the lead forms of.',
          {},
          409,
        ),
      );
    rows = c.pages(metaPrefix + pageId + '/leadgen_forms', {fields: 'id,name,status', limit: 100}, d => d.data);
    memo.set(pageId, rows);
  }
  return rows;
}
async function metaDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  let assets: WorkspaceAsset[] = [];
  if (kind === 'ad_accounts') {
    assets = (
      await c.pages(
        metaPrefix + 'me/adaccounts',
        {fields: 'id,account_id,name,account_status,currency,timezone_name', limit: 100},
        d => d.data,
      )
    ).map(r => c.asset(r, kind));
    try {
      const identity = await c.request(c.plan(metaPrefix + 'me', {fields: 'id,name'}));
      if (typeof (identity.data as JsonObject).name === 'string') c.found.label = (identity.data as JsonObject).name;
      const id = (identity.data as JsonObject).id;
      if (typeof id === 'string' && /^[0-9]{1,32}$/.test(id)) c.found.identity = id;
    } catch {
      /* Account discovery remains valid when identity profile access is unavailable. */
    }
    // What Meta actually granted (CON-03): one read per connect, sync or renewal of the ad accounts. A failed or
    // unreadable answer records "unknown", never the requested permissions, and does not fail discovery.
    try {
      const permissions = await c.request(c.plan(metaPrefix + 'me/permissions', {limit: 100}));
      c.found.grants = metaPermissionGrants(permissions.data);
    } catch (e) {
      if (
        e instanceof MirrorError &&
        ['CONNECTION_CHANGED', 'CONNECTION_AUTHORITY_CHANGED', 'CONNECTION_NOT_FOUND', 'SIGN_IN_REQUIRED'].includes(
          e.code,
        )
      )
        throw e;
      c.found.grants = {
        source: 'permissions_endpoint',
        known: false,
        reason: e instanceof MirrorError ? e.code : 'PROVIDER_READ_FAILED',
        checked_at: Date.now(),
      };
    }
  } else if (c.attach && (kind === 'pages' || kind === 'instagram')) {
    // The automatic run (r25-auto-attach): a Page or Instagram account is attached to an ad account only when the ad account's
    // own edge lists it (`promote_pages`, `instagram_accounts`), never because the login can merely see it (me/accounts).
    // Edge names are from Meta's AdAccount reference as known to this code base; not re-read on 2026-12-01 (UNVERIFIED).
    const edge = kind === 'pages' ? 'promote_pages' : 'instagram_accounts';
    return perAccount(c, 'meta', kind, async id => {
      const path = metaPrefix + 'act_' + encodeURIComponent(id) + '/' + edge,
        rows =
          kind === 'pages'
            ? await promotedFor(c, id)
            : await c.pages(path, {fields: 'id,username', limit: 100}, d => d.data);
      // The asset keeps its native ID (a Page is its Page ID); the account it is attached to is its `parentId`.
      return rows.map(r => attachedAsset(c, r, kind, id, path));
    });
  } else if (kind === 'lead_forms') {
    // A lead form belongs to a Page, and a Page to the ad accounts that promote it (r25-auto-meta-snap, owner 2026-12-01): per ad account,
    // the Pages its promote_pages lists, then each Page's own leadgen_forms (the read the creative review makes, src/meta-creative-state.ts).
    // Only the form's ID, name and status are kept, never a lead. The Page is the form's container. A Page whose forms Meta refuses to this
    // login (the read may need more than the user token) is that Page's own diagnostic: its forms are not attached and the group says it is
    // incomplete, so no form is ever filled from a list that may be short. The edge and its fields are UNVERIFIED against Meta's documentation,
    // which could not be fetched on 2026-12-01; an answer of another shape is that Page's diagnostic too.
    return perAccount(c, 'meta', kind, async id => {
      const assets: WorkspaceAsset[] = [],
        diagnostics: JsonObject[] = [];
      for (const page of await promotedFor(c, id)) {
        const pageId = attachedId(page.id, 'Page'),
          path = metaPrefix + pageId + '/leadgen_forms';
        try {
          for (const row of await formsOf(c, pageId))
            assets.push({...attachedAsset(c, row, kind, id, path), containerId: pageId});
        } catch (e) {
          if (e instanceof MirrorError && loginErrors.includes(e.code)) throw e;
          diagnostics.push({...assetSyncDiagnostic(e, 'meta', c.connection.id, kind, id), parent_id: pageId});
        }
      }
      return {assets, diagnostics};
    });
  } else if (kind === 'pages' || kind === 'instagram') {
    const rows = await c.pages(
      metaPrefix + 'me/accounts',
      {fields: 'id,name,instagram_business_account{id,username}', limit: 100},
      d => d.data,
    );
    assets =
      kind === 'pages'
        ? rows.map(r => c.asset(r, kind))
        : rows
            .filter(r => r.instagram_business_account)
            .map(r => c.asset(r.instagram_business_account, kind, String(r.id)));
  } else if (kind === 'catalogs') {
    // An ad account has no product_catalogs edge (Graph: "(#100) Tried accessing nonexisting field", seen live 2026-12-01).
    // A catalog belongs to a business: the scope Meta catalog reads and writes already admit (owner decision 2026-11-29, see
    // src/meta-catalog-reads.ts) is the account's own business and exactly its owned and shared-in catalog lists. An account with
    // no business has no catalogs (no error); one that refuses is that account's diagnostic.
    return perAccount(c, 'meta', kind, async id => {
      const account = metaPrefix + 'act_' + encodeURIComponent(id),
        read = await c.request(c.plan(account, {fields: 'id,business{id}'})),
        business = ((read.data as JsonObject).business as JsonObject | undefined)?.id;
      if (business === undefined || business === null) return [];
      if (typeof business !== 'string' || !/^[0-9]{1,32}$/.test(business))
        throw new MirrorError('ASSET_ID_INVALID', 'Meta returned an invalid business identifier.', {}, 502);
      const out = new Map<string, WorkspaceAsset>();
      for (const edge of ['owned_product_catalogs', 'client_product_catalogs']) {
        const path = metaPrefix + encodeURIComponent(business) + '/' + edge;
        for (const r of await c.pages(path, {fields: 'id,name', limit: 100}, d => d.data)) {
          const asset = c.attach ? attachedAsset(c, r, kind, id, path) : c.asset(r, kind, id);
          out.set(asset.id, out.get(asset.id) ?? asset);
        }
      }
      return [...out.values()];
    });
  } else {
    const edge = {
      pixels: 'adspixels',
      mobile_apps: 'advertisable_applications',
      custom_conversions: 'customconversions',
    }[kind];
    // One account that refuses is that account's diagnostic: the others' assets stay (r25-auto-attach).
    return perAccount(c, 'meta', kind, async id => {
      const rows = await c.pages(
        metaPrefix + 'act_' + encodeURIComponent(id) + '/' + edge,
        {fields: 'id,name', limit: 100},
        d => d.data,
      );
      return rows.map(r => c.asset(r, kind, id));
    });
  }
  return assets;
}

const metaToken = metaGraphUrl('oauth/access_token');
/** Meta's token and provider-stated lifetime; missing expiry needs app-bound inspection, never an invented lifetime. */
async function metaLongLived(result: JsonObject, c: OAuthContext & {assertActive(): void}): Promise<JsonObject> {
  if (c.env.AMCP_META_LONG_LIVED_TOKEN === 'false') return result;
  if (typeof result.access_token !== 'string' || !result.access_token)
    throw new MirrorError('OAUTH_RESPONSE_INVALID', 'Meta did not return a usable short-lived token.', {}, 502);
  const exchangeUrl = new URL(metaToken);
  exchangeUrl.search = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: c.clientId!,
    client_secret: c.clientSecret!,
    fb_exchange_token: result.access_token,
  }).toString();
  const extended = await c.readResponse(await c.send(exchangeUrl, {method: 'GET'}));
  c.assertActive();
  const invalid = () =>
    new MirrorError('OAUTH_RESPONSE_INVALID', 'Meta did not return a valid long-lived token and lifetime.', {}, 502);
  if (typeof extended.access_token !== 'string' || !extended.access_token) throw invalid();
  const seconds = (value: unknown): number | undefined => {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^[0-9]+$/.test(value))) return;
    const n = Number(value);
    return n >= 0 && Number.isSafeInteger(n) && Number.isSafeInteger(n * 1000) ? n : undefined;
  };
  const lifetimes = ['expires_in', 'expires']
    .filter(key => extended[key] !== undefined)
    .map(key => seconds(extended[key]));
  if (lifetimes.some(n => n === undefined)) throw invalid();
  // Facebook's SDK also recognizes `expires`. Neither form may inherit the short token's expiry.
  const {expires_in: _shortExpiry, expires: _shortAlias, ...token} = {...result, ...extended};
  if (lifetimes.length && lifetimes.every(n => n! > 0))
    return {...token, expires_in: Math.min(...(lifetimes as number[]))};

  // A zero or absent lifetime can be a business or user token with no fixed token expiry, or a token already extended.
  // Only Meta can establish validity, app binding and expiry. Do not expose the inspection result or app secret.
  const debugUrl = new URL(metaGraphUrl('debug_token'));
  debugUrl.searchParams.set('input_token', extended.access_token);
  const inspected = await c.readResponse(
    await c.send(debugUrl, {method: 'GET', headers: {Authorization: 'Bearer ' + c.clientId + '|' + c.clientSecret}}),
  );
  c.assertActive();
  const data = inspected.data,
    deadlines: number[] = [];
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const raw of [data.expires_at, data.data_access_expires_at]) {
      if (raw === undefined || raw === null) continue;
      const parsed = seconds(raw);
      if (parsed === undefined) throw invalid();
      deadlines.push(parsed);
    }
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    data.is_valid !== true ||
    String(data.app_id) !== c.clientId ||
    (data.error !== undefined && data.error !== null) ||
    !['USER', 'SYSTEM_USER', 'BUSINESS_ASSET_USER'].includes(String(data.type)) ||
    !deadlines.length
  )
    throw invalid();
  const finite = deadlines.filter(n => n > 0);
  if (!finite.length) return token; // Meta verified a token with no scheduled expiry.
  const remaining = Math.floor((Math.min(...finite) * 1000 - Date.now()) / 1000);
  if (remaining <= 0) throw invalid();
  return {...token, expires_in: remaining};
}

export const metaLogin: ProviderLogin = Object.freeze({
  gateway: 'meta_native_action',
  oauth: Object.freeze({
    authorize: metaDialogUrl,
    token: metaToken,
    scopeSeparator: ',',
    authorizeParameters(
      parameters: URLSearchParams,
      {reauthorization, env}: {reauthorization: boolean; env: NodeJS.ProcessEnv},
    ) {
      // Meta asks again for permissions the user declined earlier only when the dialog is told to.
      if (reauthorization) parameters.set('auth_type', 'rerequest');
      if (env.AMCP_META_CONFIG_ID) {
        parameters.set('config_id', env.AMCP_META_CONFIG_ID);
        parameters.set('override_default_response_type', 'true');
      }
    },
    // The code is exchanged with a GET whose query is the form, without its grant type.
    tokenRequest(request: OAuthTokenRequest) {
      const form = request.body as URLSearchParams;
      form.delete('grant_type');
      request.url.search = form.toString();
      return {...request, method: 'GET', body: undefined};
    },
    extend: metaLongLived,
  }),
  discovery: Object.freeze({kind: metaDiscovery}),
  // Facebook Login, AMCP's own sign-in (server/social-signin.ts): the same versioned dialog and token endpoint, and
  // the Graph API's own profile of the signed-in user.
  signIn: Object.freeze({authorize: metaDialogUrl, token: metaToken, profile: metaGraphUrl('me')}),
});
