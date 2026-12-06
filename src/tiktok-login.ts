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
import {attachedAsset, loginErrors, perAccount} from './attached-assets.js';
import {
  assignedAdvertisers,
  assignedPath,
  assetTypeNotHeld,
  assignmentQuery,
  bcAdvertisers,
  bcAssetPath,
  tiktokAnswerOf,
  tiktokCatalogIdPattern,
  tiktokPageCap,
} from './tiktok-catalog-scope.js';
import {tiktokIdentityFacts, tiktokPixelFacts, tiktokStorePaths, tiktokStoreRows} from './tiktok-attached.js';

/**
 * TikTok's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). OAuth: TikTok for Business's
 * authorization page names the app with app_id, takes its callback in the parameter its developer portal shows
 * (AMCP_TIKTOK_REDIRECT_PARAMETER, redirect_uri by default) and has no response type; its auth_code is exchanged as JSON
 * with the app's secret, and the token is the result's data once its code says it succeeded. Discovery: the advertisers the
 * authorization reaches (a read with the app's credentials), and the pixels or identities of the selected advertisers,
 * which must fit one page (pixels are read page by page, up to 10 pages of TikTok's cap of 20).
 */
async function tiktokDiscovery(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  if (kind === 'ad_accounts') {
    if (!c.credentials.clientId || !c.credentials.clientSecret)
      throw new MirrorError(
        'PROVIDER_SETUP_REQUIRED',
        'TikTok account discovery requires its app credentials.',
        {},
        409,
      );
    const result = await c.request(
        c.plan('/v1.3/oauth2/advertiser/get/', {app_id: c.credentials.clientId, secret: c.credentials.clientSecret}),
      ),
      rows = (result.data as JsonObject).data?.list;
    if (!Array.isArray(rows))
      throw new MirrorError('ASSET_RESPONSE_INVALID', 'TikTok did not return an advertiser list.', {}, 502);
    return rows.map((r: JsonObject) => c.asset(r, kind));
  }
  if (kind === 'business_centers') return tiktokBusinessCenters(c);
  if (!c.connection.accounts.length)
    throw new MirrorError('SELECT_ACCOUNT_FIRST', 'Select an advertiser before syncing its assets.', {}, 409);
  if (kind === 'catalogs') return tiktokCatalogs(c);
  if (kind === 'business_center_links') return tiktokBusinessCenterLinks(c);
  if (kind === 'stores') return tiktokStores(c);
  // Every one of these reads names one advertiser, so what it lists belongs to that advertiser (r25-auto-attach). The
  // app list (/v1.3/app/list/) and the Instant Form pages (/v1.3/page/get/) are read from the fields their catalog entries
  // list; their answers' field names are UNVERIFIED (no page text was readable on 2026-12-01), so a shape this does not
  // recognize is a failed kind, never a guess.
  const path = {
    pixels: '/v1.3/pixel/list/',
    identities: '/v1.3/identity/get/',
    apps: '/v1.3/app/list/',
    instant_pages: '/v1.3/page/get/',
  }[kind];
  if (!path) throw new MirrorError('ASSET_KIND_INVALID', 'This asset type is not available for TikTok.', {}, 400);
  // One advertiser that refuses, or lists more than a page, is that advertiser's diagnostic: the others keep theirs (S7).
  return perAccount(c, 'tiktok', kind, async id => {
    // Pixels page at TikTok's cap of 20 (tiktokPageCap) and are read page by page, up to 10; the others fit one page of 100.
    const pixels = kind === 'pixels',
      size = pixels ? tiktokPageCap.pixelList : 100,
      maxPages = pixels ? 10 : 1,
      rows: JsonObject[] = [];
    for (let page = 1; ; page++) {
      const result = await c.request(
          c.plan(path, kind === 'apps' ? {advertiser_id: id} : {advertiser_id: id, page, page_size: size}),
        ),
        data = (result.data as JsonObject).data,
        // `apps` is the app list's own key (seen live 2026-12-01, empty); its row fields (app_id, app_name) are UNVERIFIED.
        got = data?.pixels ?? data?.identity_list ?? data?.apps ?? data?.list;
      if (!Array.isArray(got))
        throw new MirrorError('ASSET_RESPONSE_INVALID', 'TikTok did not return the requested assets.', {}, 502);
      rows.push(...got);
      const total = data.page_info?.total_page;
      if (!(total > page)) break;
      if (page >= maxPages)
        throw new MirrorError('ASSET_SYNC_LIMIT', 'This TikTok asset list requires further pagination.', {}, 409);
    }
    return rows.map((r: JsonObject) => {
      const row = {
        ...r,
        id: r.pixel_id ?? r.identity_id ?? r.app_id ?? r.page_id ?? r.id,
        name: r.pixel_name ?? r.display_name ?? r.app_name ?? r.title ?? r.name,
        // (the app's `app_id`/`app_name` above are UNVERIFIED, see `got`)
      };
      // An attachment never takes an advertiser ID a row happens to carry for its own (the stage's asset() prefers it).
      // An identity keeps its own type and Business Center, a pixel its code, where the row carries them (r25-auto-tiktok): the
      // one-candidate fills and the catalog event source's choice read them. A row without them is kept as before.
      const facts =
        kind === 'identities' ? tiktokIdentityFacts(r) : kind === 'pixels' ? tiktokPixelFacts(r) : undefined;
      return c.attach ? attachedAsset(c, row, kind, id, path, false, facts) : c.asset(row, kind, id);
    });
  });
}

/**
 * The Shop stores TikTok lists for each advertiser (r25-auto-tiktok): `/v1.3/gmv_max/store/list/` and `/v1.3/store/list/`, each with the
 * advertiser alone (the captured catalog lists no page parameter for either, so a list that says it has more than one page is not read whole).
 * Every answer field is UNVERIFIED (see src/tiktok-attached.ts): a store is attached by its `store_id` with the Business Center its row names; a
 * row without a usable `store_id` is dropped and leaves the advertiser's list incomplete, an answer in no known shape fails that list, and one
 * list failing keeps the other's stores and leaves the advertiser incomplete: "exactly one" is never claimed on what was only partly understood.
 * A store both lists name is one asset (the first list proves it, or the first that names its Business Center) and keeps a Business Center only
 * where the lists do not disagree.
 */
async function tiktokStores(c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  return perAccount(c, 'tiktok', 'stores', async account => {
    const stores = new Map<string, {name?: string; proof: string; bc?: string | null}>(),
      diagnostics: JsonObject[] = [],
      flag = (e: unknown) => {
        if (e instanceof MirrorError && loginErrors.includes(e.code)) throw e;
        diagnostics.push(assetSyncDiagnostic(e, 'tiktok', c.connection.id, 'stores', account));
      };
    for (const path of tiktokStorePaths) {
      try {
        const body = (await c.request(c.plan(path, {advertiser_id: account}))).data as JsonObject,
          data = body?.code === 0 && body.data && typeof body.data === 'object' ? (body.data as JsonObject) : undefined,
          read = tiktokStoreRows(data),
          pages = (data?.page_info as JsonObject | undefined)?.total_page;
        if (!read)
          throw new MirrorError('ASSET_RESPONSE_INVALID', 'TikTok did not return the advertiser’s stores.', {}, 502);
        if (typeof pages === 'number' && pages > 1)
          throw new MirrorError('ASSET_SYNC_LIMIT', 'This TikTok store list requires further pagination.', {}, 409);
        if (read.dropped)
          flag(new MirrorError('ASSET_RESPONSE_INVALID', 'TikTok listed a store with no usable store_id.', {}, 502));
        for (const r of read.rows) {
          const seen = stores.get(r.id);
          if (!seen) stores.set(r.id, {...(r.name ? {name: r.name} : {}), proof: path, bc: r.bc});
          else if (r.bc !== undefined && seen.bc !== null) {
            // The list that names the Business Center is the proof of it (it is the one read again): the first list that does.
            if (seen.bc === undefined) Object.assign(seen, {bc: r.bc, proof: path});
            else if (seen.bc !== r.bc) seen.bc = null;
          }
        }
      } catch (e) {
        flag(e);
      }
    }
    const assets = [...stores].map(([id, s]) =>
      c.attach
        ? attachedAsset(
            c,
            {id, ...(s.name ? {name: s.name} : {})},
            'stores',
            account,
            s.proof,
            false,
            s.bc ? {store_authorized_bc_id: s.bc} : undefined,
          )
        : c.asset({id, ...(s.name ? {name: s.name} : {})}, 'stores', account),
    );
    return diagnostics.length ? {assets, diagnostics} : assets;
  });
}

/** The page a tiktokList read failed on, by error: a skip (F2) is honoured only for page 1, as in `readIds` (last look S2-A). */
const failedPage = new WeakMap<object, number>();
/** A page of a Business Center read: TikTok's envelope (code 0) and its `data.list`, followed by `page_info.total_page`. */
async function tiktokList(
  c: DiscoveryContext,
  path: string,
  query: JsonObject,
  rowsOf: (d: JsonObject) => unknown,
  pageSize: number,
) {
  const out: JsonObject[] = [];
  for (let page = 1; page <= 10; page++) {
    const body = (
        await c.request(c.plan(path, {...query, page, page_size: pageSize})).catch((e: unknown) => {
          if (e && typeof e === 'object') failedPage.set(e, page);
          throw e;
        })
      ).data as JsonObject,
      data = body?.code === 0 && body.data && typeof body.data === 'object' ? (body.data as JsonObject) : undefined,
      rows = data ? rowsOf(data) : undefined;
    if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== 'object'))
      throw new MirrorError('ASSET_RESPONSE_INVALID', 'TikTok did not return the requested list.', {}, 502);
    out.push(...(rows as JsonObject[]));
    const total = data!.page_info?.total_page;
    if (!(typeof total === 'number' && total > page)) return out;
  }
  throw new MirrorError('ASSET_SYNC_LIMIT', 'This TikTok list has more pages than one sync reads.', {}, 409);
}
/**
 * The Business Centers the login sees (an administrator's choice list, not an asset of the login): GET /v1.3/bc/get/, rows
 * `{bc_info: {bc_id, name}}`, read like the catalogs' own first step (TikTok's page of 2026-12-01 confirms the row shape and a page_size of 1-50): a
 * row that names no valid Business Center, or an answer that is not that list, fails the read.
 */
async function tiktokBusinessCenters(c: DiscoveryContext): Promise<WorkspaceAsset[]> {
  const rows = await tiktokList(c, '/v1.3/bc/get/', {}, d => d.list, tiktokPageCap.bcGet);
  if (rows.length > 100)
    throw new MirrorError('ASSET_SYNC_LIMIT', 'This login has more than 100 Business Centers.', {}, 409);
  return rows.map(row => {
    const info = (row.bc_info ?? row) as JsonObject,
      id = info.bc_id;
    if (typeof id !== 'string' || !tiktokCatalogIdPattern.test(id))
      throw new MirrorError('ASSET_ID_INVALID', 'TikTok returned an invalid Business Center.', {}, 502);
    return c.asset({id, name: typeof info.name === 'string' ? info.name : id}, 'business_centers');
  });
}
const assignmentReadsPerRun = 200;
/**
 * A Business Center whose asset list TikTok refuses because it cannot hold that asset type at all (r25-tiktok-error-truths F2, observed live 2026-12-06: code 40002,
 * "asset_type: value is not one of the allowed values, value is CATALOG ,correct is MANAGED_BUSINESS_ACCOUNT, TT_ACCOUNT"): the skipped row `{container, code, message}`,
 * else undefined (any other failure stays a failure).
 */
function skippedContainer(e: unknown, bc: string, asked: string): JsonObject | undefined {
  const said = tiktokAnswerOf(e);
  // A refusal on a later page contradicts the pages before it: the list was only partly read, so it is a failure, not a skip.
  return said && failedPage.get(e as object) === 1 && assetTypeNotHeld(said.code, said.message, asked)
    ? {container: bc, code: String(said.code), message: said.message.slice(0, 200)}
    : undefined;
}
/**
 * The catalogs TikTok assigns to the advertisers this login holds. A catalog belongs to a Business Center, not to an advertiser,
 * so the Business Center is never the proof: the login's Business Centers (/v1.3/bc/get/), each one's catalogs
 * (/v1.3/bc/asset/get/ with asset_type CATALOG) and, per catalog, the advertisers TikTok assigns it to
 * (/v1.3/bc/asset/advertiser/assigned/). A catalog becomes one asset per held advertiser it is assigned to; a catalog assigned to
 * no held advertiser, and every Business Center, is left out. The bc/get and bc/asset/get answers are confirmed by TikTok's pages
 * of 2026-12-01; the assigned read's answer fields and page cap stay UNVERIFIED (see tiktok-catalog-scope.ts).
 */
async function tiktokCatalogs(c: DiscoveryContext): Promise<AssetGroup> {
  const held = new Set(c.connection.accounts),
    bcs = await tiktokList(c, '/v1.3/bc/get/', {}, d => d.list, tiktokPageCap.bcGet),
    assets: WorkspaceAsset[] = [],
    diagnostics: JsonObject[] = [],
    skipped: JsonObject[] = [];
  if (bcs.length > 100)
    throw new MirrorError('ASSET_SYNC_LIMIT', 'This login has more than 100 Business Centers.', {}, 409);
  let reads = 0;
  for (const row of bcs) {
    const bc = String((row.bc_info as JsonObject | undefined)?.bc_id ?? row.bc_id ?? '');
    // The Business Center's own catalog list is read apart: a denial of THAT read means the login has no access to the Business Center, which holds nothing it can use
    // (`container_denied`, which `attachedFrom` skips). A denial of a catalog's assignment read below leaves the Business Center partly read and the list incomplete.
    let listed: JsonObject[];
    try {
      if (!tiktokCatalogIdPattern.test(bc))
        throw new MirrorError('ASSET_ID_INVALID', 'TikTok returned an invalid Business Center.', {}, 502);
      listed = await tiktokList(
        c,
        '/v1.3/bc/asset/get/',
        {bc_id: bc, asset_type: 'CATALOG'},
        d => d.list,
        tiktokPageCap.bcAssetGet,
      );
    } catch (e) {
      const none = skippedContainer(e, bc, 'CATALOG');
      if (none) {
        skipped.push(none);
        continue;
      }
      const diagnostic = assetSyncDiagnostic(e, 'tiktok', c.connection.id, 'catalogs');
      diagnostics.push({
        ...diagnostic,
        parent_id: bc,
        ...(diagnostic.code === 'PROVIDER_ACCESS_DENIED' ? {container_denied: true} : {}),
      });
      continue;
    }
    try {
      for (const catalog of listed) {
        const id = String(catalog.asset_id ?? catalog.catalog_id ?? '');
        if (!tiktokCatalogIdPattern.test(id))
          throw new MirrorError('ASSET_ID_INVALID', 'TikTok returned an invalid catalog.', {}, 502);
        if (++reads > assignmentReadsPerRun)
          throw new MirrorError('ASSET_SYNC_LIMIT', 'More catalogs than one run reads the assignment of.', {}, 409);
        const advertisers = new Set<string>();
        for (let page = 1; ; page++) {
          const body = (await c.request(c.plan(assignedPath, assignmentQuery(bc, id, page)))).data as JsonObject,
            data =
              body?.code === 0 && body.data && typeof body.data === 'object' ? (body.data as JsonObject) : undefined,
            ids = assignedAdvertisers(data);
          if (!data || !ids)
            throw new MirrorError('ASSET_RESPONSE_INVALID', 'TikTok did not return the catalog’s assignment.', {}, 502);
          ids.forEach(a => advertisers.add(a));
          const total = (data.page_info as JsonObject | undefined)?.total_page;
          if (!(typeof total === 'number' && total > page)) break;
          if (page >= 10)
            throw new MirrorError('ASSET_SYNC_LIMIT', 'More assigned advertisers than one run reads.', {}, 409);
        }
        for (const advertiser of advertisers)
          if (held.has(advertiser))
            assets.push({
              ...c.asset({id, name: catalog.asset_name ?? catalog.catalog_name ?? id}, 'catalogs', advertiser),
              containerId: bc,
              proof: assignedPath,
              proofReadAt: Date.now(),
            });
      }
    } catch (e) {
      diagnostics.push({...assetSyncDiagnostic(e, 'tiktok', c.connection.id, 'catalogs'), parent_id: bc});
    }
  }
  // One catalog may be assigned to several held advertisers: the key is the catalog and its advertiser.
  const unique = [...new Map(assets.map(a => [a.id + ':' + a.parentId, a])).values()];
  const skippedPart = skipped.length ? {skipped} : {};
  return diagnostics.length
    ? {
        kind: 'catalogs',
        assets: unique,
        complete: false,
        error: 'Some Business Centers could not be read. Available catalogs are retained.',
        diagnostics,
        ...skippedPart,
      }
    : {kind: 'catalogs', assets: unique, complete: true, ...skippedPart};
}

/**
 * The Business Centers that hold the advertisers this login holds (r25-tiktok-bc-auto, owner 2026-12-01): the login's Business
 * Centers (/v1.3/bc/get/), each one's ADVERTISER assets (/v1.3/bc/asset/get/, at TikTok's page cap, at most ten pages), and one
 * asset for each Business Center and held advertiser it lists, whose parent is that advertiser and whose proof is the asset read.
 * A Business Center that lists no held advertiser is left out; one that cannot be read, or lists more advertisers than ten pages
 * hold, is a diagnostic of its own and keeps no other from its assets. It is information for the website and for the people who
 * read it: it admits nothing (the automatic Business Center of a request is found live, `resolveTiktokBusinessCenter`). The
 * login-wide list an administrator picks from is another kind (`business_centers`), and stays what it was.
 */
async function tiktokBusinessCenterLinks(c: DiscoveryContext): Promise<AssetGroup> {
  const held = new Set(c.connection.accounts),
    bcs = await tiktokList(c, '/v1.3/bc/get/', {}, d => d.list, tiktokPageCap.bcGet),
    assets: WorkspaceAsset[] = [],
    diagnostics: JsonObject[] = [],
    skipped: JsonObject[] = [];
  if (bcs.length > 100)
    throw new MirrorError('ASSET_SYNC_LIMIT', 'This login has more than 100 Business Centers.', {}, 409);
  for (const row of bcs) {
    const info = (row.bc_info ?? row) as JsonObject,
      bc = String(info.bc_id ?? '');
    try {
      if (!tiktokCatalogIdPattern.test(bc))
        throw new MirrorError('ASSET_ID_INVALID', 'TikTok returned an invalid Business Center.', {}, 502);
      // The rows of an asset list name each asset by `asset_id` (TikTok's page of 2026-12-01).
      const advertisers = bcAdvertisers({
        list: await tiktokList(
          c,
          bcAssetPath,
          {bc_id: bc, asset_type: 'ADVERTISER'},
          d => d.list,
          tiktokPageCap.bcAssetGet,
        ),
      });
      if (!advertisers)
        throw new MirrorError(
          'ASSET_RESPONSE_INVALID',
          'TikTok did not return the Business Center’s advertisers.',
          {},
          502,
        );
      for (const advertiser of new Set(advertisers))
        if (held.has(advertiser))
          assets.push({
            ...c.asset(
              {id: bc, name: typeof info.name === 'string' && info.name.trim() ? info.name.trim() : bc},
              'business_center_links',
              advertiser,
            ),
            proof: bcAssetPath,
            proofReadAt: Date.now(),
          });
    } catch (e) {
      if (e instanceof MirrorError && loginErrors.includes(e.code)) throw e;
      const none = skippedContainer(e, bc, 'ADVERTISER');
      if (none) skipped.push(none);
      else
        diagnostics.push({
          ...assetSyncDiagnostic(e, 'tiktok', c.connection.id, 'business_center_links'),
          parent_id: bc,
        });
    }
  }
  const skippedPart = skipped.length ? {skipped} : {};
  return diagnostics.length
    ? {
        kind: 'business_center_links',
        assets,
        complete: false,
        error: 'Some Business Centers could not be read. Available Business Centers are retained.',
        diagnostics,
        ...skippedPart,
      }
    : {kind: 'business_center_links', assets, complete: true, ...skippedPart};
}

export const tiktokLogin: ProviderLogin = Object.freeze({
  gateway: 'tiktok_native_action',
  oauth: Object.freeze({
    authorize: 'https://ads.tiktok.com/marketing_api/auth',
    token: 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/',
    clientParameter: 'app_id',
    redirectParameter(env: NodeJS.ProcessEnv) {
      const parameter = env.AMCP_TIKTOK_REDIRECT_PARAMETER ?? 'redirect_uri';
      if (!['redirect_uri', 'redirect_url'].includes(parameter))
        throw new MirrorError('CONFIG_ERROR', 'TikTok redirect parameter must match the developer portal URL.');
      return parameter;
    },
    noResponseType: true,
    codeParameter: 'auth_code',
    tokenRequest: (request: OAuthTokenRequest, c: OAuthContext & {readonly code: string}) => ({
      ...request,
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({app_id: c.clientId, secret: c.clientSecret, auth_code: c.code}),
    }),
    tokenResult(result: JsonObject) {
      if (result.code !== 0 || !result.data)
        throw new MirrorError('OAUTH_EXCHANGE_FAILED', 'TikTok rejected the authorization code.', {}, 502);
      return result.data;
    },
  } as const),
  discovery: Object.freeze({kind: tiktokDiscovery}),
});
