import {MirrorError} from './errors.js';
import {fetchMetaExistingPosts} from './meta-existing-posts.js';
import {sha256, stable} from './security.js';
import type {Store} from './store.js';
import type {NativeTransport} from './transport.js';
import type {CredentialProvider} from './auth.js';
import type {Actor, CompiledRequest, Connection, JsonObject} from './types.js';
import {loginStamp} from './connection-authority.js';
import {choiceRefusal, foundAutomatically, type AttachedFor, type AttachedLookup} from './attached-candidates.js';
import {metaIdentityFound, metaLeadFormHint, metaStoredFill} from './meta-creative-features.js';
import {metaAppStoreKeys, metaCreativeAssetIds} from './meta-creative-assets.js';
import {
  assertMetaCatalogOfBusiness,
  metaCatalogFields,
  metaCatalogView,
  metaNeedsSharedIn,
  metaSharedInFields,
  metaSharedInPageSize,
  readMetaSharedIn,
} from './meta-catalogs.js';

const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,39}$/.test(v);
export const metaCreativeCreate = (p: CompiledRequest) =>
  p.gateway === 'meta_native_action' && p.method === 'POST' && /^\/v[^/]+\/act_[0-9]+\/adcreatives$/.test(p.path);
/**
 * The call-to-action types of a lead ad that names its form: Meta's lead-form types as this code base knows them (UNVERIFIED against Meta's
 * documentation, which could not be fetched on 2026-12-01). LEARN_MORE, SHOP_NOW and the other types a website ad uses are not here.
 */
const leadFormCtaTypes = ['SIGN_UP', 'SUBSCRIBE', 'APPLY_NOW', 'GET_QUOTE', 'CONTACT_US'];
/**
 * The Page's one lead form, to name in a refusal (r25-auto-meta-snap; the lead's D1 of 2026-12-01, which reverts the fill of M3). A link story with
 * no destination whose call to action is a lead-form type with neither a link nor a form is refused as it always was (a Meta creative needs a
 * destination URL, src/meta-creative-features.ts). When its Page has exactly one active (not ARCHIVED or DELETED) form attached to this ad
 * account, the refusal names it (ID only) as the way to make a lead ad. Nothing is filled: a form decides what the creative is, a website ad or
 * a lead ad, which is the person's choice, and no shape AMCP recognizes is a lead ad that names no form. The stored attachments only choose which
 * form to name; the review's own read of the Page's leadgen_forms (metaCreativeAssetState) proves a form that is sent.
 */
export function metaLeadFormToName(p: CompiledRequest, attached: AttachedFor): string | undefined {
  const body = object(p.body) ? p.body : undefined,
    story = body && object(body.object_story_spec) ? body.object_story_spec : undefined,
    link = story && object(story.link_data) ? story.link_data : undefined,
    cta = link && object(link.call_to_action) ? link.call_to_action : undefined,
    value = cta && object(cta.value) ? cta.value : {};
  if (
    !body ||
    !story ||
    !link ||
    !cta ||
    !numeric(story.page_id) ||
    body.object_story_id !== undefined ||
    body.source_instagram_media_id !== undefined ||
    link.link ||
    !leadFormCtaTypes.includes(String(cta.type)) ||
    value.link !== undefined ||
    value.lead_gen_form_id !== undefined
  )
    return undefined;
  const found = attached('lead_forms', {container: story.page_id, exclude_status: ['ARCHIVED', 'DELETED']}),
    form = found.state === 'read' && found.candidates.length === 1 ? found.candidates[0] : undefined;
  return form && numeric(form.id) ? form.id : undefined;
}
/** What a creative that leaves its Page, or its Instagram account, out asks of the ad account, in the words of its refusals. */
const pageWhat = {
  label: 'Facebook Page',
  code: 'META_PAGE_CHOICE_REQUIRED',
  field: 'object_story_spec.page_id',
  none: 'Meta lists no Facebook Page that this ad account may promote, so the creative has no Page to use. Give the ad account access to a Page in Meta Business Settings, check the login’s Page permissions, then prepare again.',
};
const instagramWhat = {
  label: 'Instagram account',
  code: 'META_INSTAGRAM_CHOICE_REQUIRED',
  field: 'instagram_user_id',
  none: 'Meta lists no Instagram account for this ad account (its instagram_accounts list), so the Instagram post has no account to use. Add the Instagram account to the ad account in Meta Business Settings, then prepare again.',
};
/** A new Page story that leaves its Page out and names no existing post: the review takes the one Page the ad account lists. */
const leavesPageOut = (b: JsonObject) =>
  object(b.object_story_spec) &&
  Object.keys(b.object_story_spec).length > 0 &&
  !b.object_story_spec.page_id &&
  !b.object_story_id &&
  !b.source_instagram_media_id;
/** An Instagram post that leaves its Instagram account out: the review takes the one the ad account lists. An optional identity is never added. */
const leavesInstagramOut = (b: JsonObject) =>
  !!b.source_instagram_media_id &&
  !(
    b.instagram_user_id ??
    (object(b.object_story_spec)
      ? (b.object_story_spec.instagram_user_id ?? b.object_story_spec.instagram_actor_id)
      : undefined)
  );
/** The call that sends one Page or Instagram account of a choice: the same prepare with that value in the request. The refusal chooses none itself. */
const chooseCall = (p: CompiledRequest, connection: string, field: 'page' | 'instagram') => (id: string) => {
  const b = p.body as JsonObject,
    s = b.object_story_spec ?? {};
  return {
    tool: 'amcp_write',
    arguments: {
      action: 'prepare',
      gateway: p.gateway,
      connection_id: connection,
      arguments: {
        action: p.action,
        account_id: p.accountId,
        payload: field === 'page' ? {...b, object_story_spec: {...s, page_id: id}} : {...b, instagram_user_id: id},
      },
    },
  };
};
/**
 * The one stored candidate of a kind whose last read of the ad account was whole (r25-auto-meta-snap, the lead's D2): exactly one is the answer,
 * several refuse with the choice (IDs only, each with the call that sends it), none refuses saying what the last sync of the login lists. A kind
 * that was never read, or whose read did not finish, answers nothing: the review's own read of the ad account's list settles it, as it always did.
 */
function storedOne(
  found: AttachedLookup,
  what: {label: string; code: string; field: string; none: string},
  nextCall: (id: string) => JsonObject,
) {
  if (found.state !== 'read') return undefined;
  const id = onlyRow(
    found.candidates.map(c => ({id: c.id})),
    {
      ...what,
      none:
        what.none +
        ' This is the list of the login’s last sync: if it changed since, Sync the login in Connections, or send the ID yourself.',
    },
    nextCall,
  );
  return found.candidates.find(c => c.id === id);
}
/**
 * The creative's part of the completion the review makes before it computes the request's identity (`ownState.complete`; the lead's D2,
 * 2026-12-01): the Page of a new Page story and the Instagram account of an Instagram post that the request leaves out are the one the ad
 * account's stored attachments hold (src/attached-candidates.ts), so a value typed and a value found are one request to the guard against
 * creating twice. It reads and sends nothing, replaces the body with new objects (the caller's own are never changed), and only chooses: the
 * review's own read of the ad account's list proves the value at prepare and at execute. It also keeps the Page's one lead form for the
 * refusal that names it (metaLeadFormToName).
 */
export function metaCreativeComplete(p: CompiledRequest, attached: AttachedFor, connectionId: string): void {
  if (!metaCreativeCreate(p)) return;
  const b = p.body as JsonObject,
    s = object(b.object_story_spec) ? b.object_story_spec : {},
    found: string[] = [],
    stored = new Set<string>();
  if (leavesPageOut(b)) {
    const one = storedOne(attached('pages'), pageWhat, chooseCall(p, connectionId, 'page'));
    if (one) {
      p.body = {...b, object_story_spec: {...s, page_id: one.id}};
      found.push(foundAutomatically(pageWhat.label, one));
      stored.add('page');
    }
  } else if (leavesInstagramOut(b)) {
    const one = storedOne(attached('instagram'), instagramWhat, chooseCall(p, connectionId, 'instagram'));
    if (one) {
      p.body = {...b, instagram_user_id: one.id};
      found.push(foundAutomatically(instagramWhat.label, one));
      stored.add('instagram');
    }
  }
  if (found.length) {
    metaStoredFill.set(p, stored);
    metaIdentityFound.set(p, [...new Set([...(metaIdentityFound.get(p) ?? []), ...found])]);
  }
  const form = metaLeadFormToName(p, attached);
  if (form) metaLeadFormHint.set(p, form);
}
export function metaCreativeIdentityReads(p: CompiledRequest) {
  const b = p.body as JsonObject,
    s = b.object_story_spec ?? {},
    ig = b.instagram_user_id ?? s.instagram_user_id ?? s.instagram_actor_id,
    // An Instagram post whose account the request leaves out is linked to its Page through the same read (r25-auto-meta-snap).
    link = ig || b.source_instagram_media_id;
  return ['promote_pages', ...(ig ? ['instagram_accounts'] : [])].map(edge => ({
    ...p,
    method: 'GET',
    path: p.path.replace(/adcreatives$/, edge),
    body: undefined,
    query: {fields: edge === 'promote_pages' && link ? 'id,instagram_business_account' : 'id', limit: 100},
    readOnly: true,
    destructive: false,
    requiresConfirmation: false,
    action: 'AMCP_META_CREATIVE_IDENTITY_READ',
  }));
}

/** Re-check creative identities on prepare and execute. Fixed advertiser edges
 * establish the Page/IG binding; existing content reuses the private Page-token
 * reader. No Graph scope exception or persistent ownership grant is introduced. */
export async function metaCreativeState(
  p: CompiledRequest,
  store: Store,
  transport: NativeTransport,
  credentials: CredentialProvider,
  actor: Actor,
  authorize: () => Connection,
): Promise<JsonObject> {
  const b = p.body as JsonObject,
    s = b.object_story_spec ?? {};
  let ig = b.instagram_user_id ?? s.instagram_user_id ?? s.instagram_actor_id,
    page = s.page_id ?? b.object_story_id?.split('_')[0],
    credentialHash: string | undefined;
  const required = [
    'ads_management',
    ...(b.object_story_id || b.source_instagram_media_id
      ? ['pages_show_list', 'pages_read_engagement', ...(b.source_instagram_media_id ? ['instagram_basic'] : [])]
      : []),
  ];
  const access = () => {
    const c = authorize(),
      missing = required.filter(scope => !c.scopes.includes(scope));
    if (missing.length)
      throw new MirrorError(
        'INSUFFICIENT_SCOPE',
        'Creative review needs recorded advertising permission and the read permissions for its existing content. Reconnect with the required approved scopes.',
        {required_scopes: missing},
        403,
      );
    if (credentialHash && loginStamp(store.credentials(actor.tenantId, c.id)) !== credentialHash)
      throw new MirrorError(
        'CONNECTION_AUTHORITY_CHANGED',
        'The selected Meta login changed during creative checks. Prepare again with the current login.',
        {},
        409,
      );
    return c;
  };
  const auth = await credentials.get(access());
  credentialHash = loginStamp(auth);
  const connection = access();
  const fail = (message: string, code = 'META_CREATIVE_STATE_UNVERIFIED'): never => {
    throw new MirrorError(code, message);
  };
  const started = performance.now();
  let bytes = 0,
    requests = 0;
  const entries = metaCreativeIdentityReads(p);
  // `done` ends a long list as soon as it holds what the caller looks for (a video library may be large).
  const list = async (read: CompiledRequest, done?: (rows: JsonObject[]) => boolean) => {
    const rows: JsonObject[] = [],
      ids = new Set<string>(),
      cursors = new Set<string>();
    let after: string | undefined;
    for (let n = 0; n < 25; n++) {
      if (++requests > 50 || performance.now() - started > 60000)
        fail('Creative identity discovery exceeded its bounded request/time limit.');
      const response = await transport.request(
        {...read, query: {...read.query, ...(after ? {after} : {})}},
        access(),
        auth,
        undefined,
        {
          beforeAttempt: () => {
            access();
          },
        },
      );
      access();
      const data = response.data,
        size = Buffer.byteLength(JSON.stringify(data) ?? '');
      bytes += size;
      if (size > 2 * 1024 * 1024 || bytes > 8 * 1024 * 1024 || performance.now() - started > 60000)
        fail('Creative identity discovery exceeded its byte/time limit.');
      if (
        response.status !== 200 ||
        !object(data) ||
        Object.keys(data).some(k => !['data', 'paging'].includes(k)) ||
        !Array.isArray(data.data) ||
        data.data.length > 100
      )
        fail('Meta did not return a complete identity collection.');
      const d = data as JsonObject;
      for (const row of d.data) {
        if (!object(row) || !numeric(row.id) || ids.has(row.id))
          fail('Meta returned malformed or duplicate identity records.');
        ids.add(row.id);
        rows.push(row);
      }
      if (rows.length > 1000) fail('Creative identity discovery exceeded 1000 identities.');
      const paging = d.paging;
      if (
        paging !== undefined &&
        (!object(paging) ||
          Object.keys(paging).some(k => !['cursors', 'next', 'previous'].includes(k)) ||
          ['next', 'previous'].some(k => paging[k] !== undefined && (typeof paging[k] !== 'string' || !paging[k])) ||
          (paging.cursors !== undefined &&
            (!object(paging.cursors) ||
              Object.keys(paging.cursors).some(k => !['before', 'after'].includes(k)) ||
              Object.values(paging.cursors).some(
                v => typeof v !== 'string' || !v || v.length > 4096 || /[\u0000-\u001f]/.test(v),
              ))))
      )
        fail('Meta returned unrecognized identity pagination.');
      if (!paging?.next || done?.(rows)) return rows;
      after = paging.cursors?.after;
      if (!after || !d.data.length || cursors.has(after)) fail('Meta identity pagination is incomplete or repeated.');
      cursors.add(after!);
    }
    return fail('Creative identity discovery exceeded 25 pages.');
  };
  // One bounded read of any single Graph node or edge, within the same request, byte and time limits as the lists.
  const get = async (read: CompiledRequest): Promise<JsonObject> => {
    if (++requests > 50 || performance.now() - started > 60000)
      fail('Creative asset discovery exceeded its bounded request/time limit.');
    const response = await transport.request(read, access(), auth, undefined, {
      beforeAttempt: () => {
        access();
      },
    });
    access();
    const size = Buffer.byteLength(JSON.stringify(response.data) ?? '');
    bytes += size;
    if (response.status !== 200 || !object(response.data) || size > 2 * 1024 * 1024 || bytes > 8 * 1024 * 1024)
      fail('Meta did not return a complete answer for a creative asset.');
    return response.data as JsonObject;
  };
  const pages = await list(entries[0]!);
  // The fallback of the one-candidate rule (r25-auto-meta-snap, owner 2026-12-01; the lead's D2): an identity the creative needs and leaves out
  // was taken from the stored attachments before the request's identity was computed (metaCreativeComplete) whenever the last read of the ad
  // account's list was whole. Where that read is missing or did not finish, the list just read is the proof and the chooser: the value goes
  // into the request as new objects (the caller's own are never changed), so the review's fingerprint, the request it shows and execute all
  // hold it, and the request's identity is compared again with it (src/write-review.ts), so a typed value and a found one are one create to
  // the guard. Several refuse with the choice (each with the call that sends it), none refuses saying what Meta lists. Nothing is sent.
  // An optional identity is never added: a creative that names no Instagram account is a choice about where the ad runs.
  const found: string[] = [],
    edgePath = (edge: string) => p.path.replace(/adcreatives$/, edge);
  let accounts: JsonObject[] | undefined;
  if (leavesPageOut(b)) {
    page = onlyRow(pages, pageWhat, chooseCall(p, connection.id, 'page'));
    p.body = {...b, object_story_spec: {...s, page_id: page}};
    found.push(foundAutomatically(pageWhat.label, {id: page, proof: edgePath('promote_pages')}));
  }
  if (leavesInstagramOut(b)) {
    accounts = await list({...entries[0]!, path: edgePath('instagram_accounts'), query: {fields: 'id', limit: 100}});
    ig = onlyRow(accounts, instagramWhat, chooseCall(p, connection.id, 'instagram'));
    p.body = {...(p.body as JsonObject), instagram_user_id: ig};
    found.push(foundAutomatically(instagramWhat.label, {id: ig, proof: edgePath('instagram_accounts')}));
  }
  if (found.length) metaIdentityFound.set(p, [...new Set([...(metaIdentityFound.get(p) ?? []), ...found])]);
  if (!page && ig) {
    const linked = pages.filter(row => row.instagram_business_account?.id === ig);
    if (linked.length !== 1)
      fail(
        'The advertiser did not return one Page linked to the selected Instagram identity. Meta returns a Page’s Instagram link only to a login with instagram_basic, so supply object_story_spec.page_id (the Page that owns the account) and the Instagram identity is checked against the ad account’s instagram_accounts.',
        'META_CREATIVE_IDENTITY_REQUIRED',
      );
    page = linked[0]!.id;
  }
  const selected = pages.find(row => row.id === page);
  if (!selected)
    fail(
      // A Page taken from the stored attachments that Meta no longer lists is not one the person "supplied" (the lead's D2).
      metaStoredFill.get(p)?.has('page')
        ? 'The Facebook Page ' +
            page +
            ', taken from this ad account’s attached Pages, is not one Meta lists for it now (its promote_pages list). Sync the login in Connections, or send the Page to use as object_story_spec.page_id.'
        : 'The selected advertiser and login cannot promote the supplied Facebook Page.',
      'META_CREATIVE_IDENTITY_REQUIRED',
    );
  // The proof of an Instagram identity is the ad account's own instagram_accounts list. A Page's instagram_business_account
  // is returned only to a login with instagram_basic (UNVERIFIED against Meta's docs, which could not be fetched; observed live
  // on 2026-11-30: the field was absent for a Page whose account the ad account lists), so it is a second proof only when Meta
  // returns it: if it names another account the identity is refused, if it is absent the list alone decides.
  let instagramProof: string | undefined;
  if (ig) {
    const identities = accounts ?? (await list(entries[1]!)),
      linked = selected!.instagram_business_account;
    const pageLink = object(linked) && linked.id !== undefined ? String(linked.id) : undefined;
    if (!identities.some(row => row.id === ig) || (pageLink !== undefined && pageLink !== ig))
      fail(
        metaStoredFill.get(p)?.has('instagram') && !identities.some(row => row.id === ig)
          ? 'The Instagram account ' +
              ig +
              ', taken from this ad account’s attached Instagram accounts, is not one Meta lists for it now (its instagram_accounts list). Sync the login in Connections, or send the account to use as instagram_user_id.'
          : 'The supplied Instagram identity must be listed for the advertiser (instagram_accounts) and, when Meta returns the Page’s Instagram link, belong to the selected Page.',
        'META_CREATIVE_IDENTITY_REQUIRED',
      );
    instagramProof = pageLink === undefined ? 'ad_account_list' : 'ad_account_list_and_page_link';
  }
  const identity = {page_id: page, ...(ig ? {instagram_user_id: ig, instagram_proof: instagramProof} : {})};
  // r25-fr-meta-creatives: the images, videos and product set the creative names belong to this account (read again
  // at execute, since this state is part of the review's hash).
  const owned = await metaCreativeAssetState(p, entries[0]!, get, list);
  if (!b.object_story_id && !b.source_instagram_media_id) return owned ? {...identity, assets: owned} : identity;
  const result = await fetchMetaExistingPosts(
    store,
    transport,
    credentials,
    {
      action: b.source_instagram_media_id ? 'GET_IG_MEDIA' : 'GET_POST_BY_ID',
      account_id: p.accountId,
      connection_id: connection.id,
      page_id: page,
      ...(b.source_instagram_media_id ? {instagram_user_id: ig} : {}),
      post_id: b.source_instagram_media_id ?? b.object_story_id,
      dry_run: false,
    },
    actor,
    'creative-prerequisite/' +
      sha256(stable({account: p.accountId, identity, post: b.source_instagram_media_id ?? b.object_story_id})),
    access,
  );
  access();
  if (!result.complete || result.posts.length !== 1) fail('Meta did not verify the exact existing creative content.');
  // Counters, request metadata, tokens and unrelated identities never enter the hash.
  return {...identity, content: result.posts[0], ...(owned ? {assets: owned} : {})};
}

/**
 * The one row of an identity list the ad account's own read returned (r25-auto-meta-snap): its ID. Several refuse with the choice, only
 * those rows (at most five here, each with the whole call that sends it), none refuses saying what Meta lists. Nothing was sent.
 */
function onlyRow(
  rows: JsonObject[],
  what: {label: string; code: string; field: string; none: string},
  nextCall: (id: string) => JsonObject,
): string {
  if (rows.length === 1) return String(rows[0]!.id);
  if (rows.length)
    throw choiceRefusal(
      {code: what.code, label: what.label, field: what.field, limit: 5},
      rows.map(r => ({id: String(r.id)})),
      nextCall,
    );
  throw new MirrorError('META_CREATIVE_IDENTITY_REQUIRED', what.none);
}

/** Re-throws a failed read with the exact paths it was needed for: same code and details, plus missing_fields. */
async function refusedAt<T>(run: () => Promise<T>, fields: string[]): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof MirrorError)
      throw new MirrorError(e.code, e.message, {...e.details, missing_fields: fields}, e.status, e.retryable);
    throw e;
  }
}

/**
 * The assets of a creative's asset_feed_spec and product_set_id, read against the ad account: every image hash is in the
 * account's image list, every video ID in its library, and the product set belongs to a catalog of the account's business
 * (the rule of src/meta-catalogs.ts). Undefined when the creative names none. Codes: an asset the account does not return
 * is CAMPAIGN_PREREQUISITE_REQUIRED, a set of another business STATE_TARGET_MISMATCH. Also read: each collection thumbnail's
 * element_id as a product of the product set's catalog (/{catalog}/products filtered by id) and each app of an app_link_spec
 * against /act_{id}/advertisable_applications.
 */
async function metaCreativeAssetState(
  p: CompiledRequest,
  base: CompiledRequest,
  get: (read: CompiledRequest) => Promise<JsonObject>,
  list: (read: CompiledRequest, done?: (rows: JsonObject[]) => boolean) => Promise<JsonObject[]>,
): Promise<JsonObject | undefined> {
  const b = p.body as JsonObject,
    feed = object(b.asset_feed_spec) ? b.asset_feed_spec : undefined,
    // Feed assets, intro-card images and videos, and every product set (product_set_id, boosted_product_set_id,
    // creative_sourcing_spec.associated_product_set_id) are read against the account (r25-meta-creative-contract).
    {hashes, videos, sets, elements, apps, forms, paths} = metaCreativeAssetIds(b),
    pathsOf = (kind: string, ids: string[]) => ids.flatMap(id => paths[kind + ':' + id] ?? []);
  if (!feed && !hashes.length && !videos.length && !sets.length && !elements.length && !apps.length && !forms.length)
    return undefined;
  const account = p.path.replace(/\/adcreatives$/, ''),
    at = (path: string, query: JsonObject): CompiledRequest => ({...base, path, query}),
    node = (id: string) => p.path.replace(/\/act_[0-9]+\/adcreatives$/, '/' + id),
    missing = (type: string, ids: string[], fields: string[]) =>
      new MirrorError(
        'CAMPAIGN_PREREQUISITE_REQUIRED',
        'The selected account did not return ' +
          (ids.length > 1 ? 'these ' + type + 's' : 'this ' + type) +
          '. Use ' +
          type +
          ' IDs from this ad account.',
        {asset_type: type, asset_ids: ids, account_id: p.accountId, missing_fields: fields},
      );
  const state: JsonObject = {};
  {
    if (hashes.length) {
      const read = await get(
          at(account + '/adimages', {hashes: JSON.stringify(hashes), fields: 'hash,account_id', limit: 100}),
        ),
        found = new Set(
          (Array.isArray(read.data) ? read.data : [])
            .filter(
              (row: unknown) =>
                object(row) && (row.account_id === undefined || String(row.account_id) === String(p.accountId)),
            )
            .map((row: JsonObject) => String(row.hash)),
        );
      const absent = hashes.filter(h => !found.has(h));
      if (absent.length) throw missing('Meta image', absent, pathsOf('hash', absent));
      state.image_hashes = [...hashes].sort();
    }
    if (videos.length) {
      const rows = await list(at(account + '/advideos', {fields: 'id', limit: 100}), r =>
        videos.every(id => r.some(row => row.id === id)),
      );
      const absent = videos.filter(id => !rows.some(row => row.id === id));
      if (absent.length) throw missing('Meta video', absent, pathsOf('video', absent));
      state.video_ids = [...videos].sort();
    }
  }
  const related: JsonObject[] = [];
  for (const id of sets) {
    const field = paths['set:' + id]![0]!; // the exact path that names this set (product_set_id comes first)
    const row = await get(at(node(id), {fields: 'id,product_catalog{id}'})).catch(e => {
        // Graph 100/33 on this read: the set does not exist for this login (Meta's error reference: `Unsupported post request`;
        // r25-fr-meta-fix C, 2026-11-29). Any other error stays Meta's own.
        const error =
          e instanceof MirrorError && e.details?.http_status === 400
            ? (e.details.upstream as JsonObject | undefined)?.error
            : undefined;
        if (object(error) && error.code === 100 && error.error_subcode === 33)
          throw new MirrorError(
            'STATE_TARGET_MISMATCH',
            'Product set ' +
              id +
              ' was not found for this ad account’s business; AMCP uses only product sets of that business’s catalogs.',
            {field, product_set_id: id},
          );
        throw e;
      }),
      catalog = object(row.product_catalog) ? String(row.product_catalog.id ?? '') : '',
      account_ = await get(at(account, {fields: 'id,business{id}'}));
    if (String(row.id) !== id || !/^[1-9][0-9]*$/.test(catalog))
      throw new MirrorError(
        'STATE_NOT_FOUND',
        'Product set ' + id + ' was not found with a catalog.',
        {product_set_id: id},
        404,
      );
    const read = await get(at(node(catalog), {fields: metaCatalogFields})),
      view = metaCatalogView(read, catalog),
      business = object(account_.business) && account_.business.id !== undefined ? String(account_.business.id) : null;
    // A catalog of another business is in scope when that business's client_product_catalogs lists it (r25-meta-catalog-writes,
    // owner 2026-11-29). Any failure to read the list, or a list that ends before the catalog, leaves it out of scope and refuses.
    // One implementation with the families: readMetaSharedIn folds only Meta's own refusal into `unreadable`, a page cap or a
    // missing cursor into `truncated`; any other error (network, 5xx) stays as it is. These reads go through the same bounded `get`.
    const shared_in = metaNeedsSharedIn(business, view)
      ? ((await readMetaSharedIn(
          async q => ({status: 200, headers: {}, data: await get(q)}),
          at(node(business!) + '/client_product_catalogs', {fields: metaSharedInFields, limit: metaSharedInPageSize}),
          view,
          25,
        )) as JsonObject)
      : undefined;
    assertMetaCatalogOfBusiness({catalog: view, business, shared_in}, catalog, field);
    const entry = {id, catalog, ...(shared_in?.status === 'shared' ? {shared_in} : {})};
    if (id === String(b.product_set_id)) state.product_set = entry;
    else related.push(entry);
  }
  if (related.length) state.related_product_sets = related;
  // A collection thumbnail's element_id must be a product of the creative's own product set's catalog: one read filtered by
  // product id, and the row returned must carry that id, so an answer that ignores the filter admits nothing
  // (r25-meta-creative-coverage, 2026-11-30; what element_id names is UNVERIFIED until a live check on a real collection creative).
  const setCatalog = object(state.product_set) ? String(state.product_set.catalog) : undefined;
  // Every app an app_link_spec names (App Store ID or package) must be an application of the account's advertisable_applications
  // (SDK 26.0.2 AdAccount edge, Application.object_store_urls). A read failure fails closed; the matched Application IDs join the
  // review state (r25-meta-creative-coverage addendum, 2026-11-30).
  if (apps.length) {
    const found = new Map<string, string>(),
      collect = (rows: JsonObject[]) => {
        for (const row of rows) {
          for (const key of [...metaAppStoreKeys(row), 'application:' + String(row.id)])
            if (apps.includes(key) && !found.has(key)) found.set(key, String(row.id));
        }
        return apps.every(key => found.has(key));
      };
    // A failed read (a 400 or a 500) is refused naming every app path, as a missing app is (phase-2 review S2-1).
    await refusedAt(
      async () =>
        collect(
          await list(at(account + '/advertisable_applications', {fields: 'id,object_store_urls', limit: 100}), collect),
        ),
      pathsOf('app', apps),
    );
    const absent = apps.filter(key => !found.has(key));
    if (absent.length) throw missing('Meta app', absent, pathsOf('app', absent));
    state.apps = apps.map(key => ({key, application_id: found.get(key)!})).sort((x, y) => x.key.localeCompare(y.key));
  }
  // A call to action's lead form must be a form of the story's own Page (Page edge leadgen_forms).
  if (forms.length) {
    const page = String(((b.object_story_spec as JsonObject | undefined) ?? {}).page_id);
    const rows = await refusedAt(
      () =>
        list(at(node(page) + '/leadgen_forms', {fields: 'id', limit: 100}), r =>
          forms.every(id => r.some(row => row.id === id)),
        ),
      pathsOf('form', forms),
    );
    const absent = forms.filter(id => !rows.some(row => row.id === id));
    if (absent.length) {
      // The refusal lists the forms this Page does list, by ID only (r25-auto-meta-snap, the lead's decision M3): a form the stored
      // attachments gave that the Page no longer lists is refused here, and the form to name is one of these.
      const refusal = missing('Meta lead form', absent, pathsOf('form', absent));
      throw new MirrorError(
        refusal.code,
        refusal.message,
        {...refusal.details, page_form_ids: rows.slice(0, 20).map(row => String(row.id))},
        refusal.status,
        refusal.retryable,
      );
    }
    state.lead_form_ids = [...forms].sort();
  }
  if (elements.length) {
    if (!setCatalog) throw missing('Meta catalog product', elements, pathsOf('element', elements));
    const absent: string[] = [];
    for (const id of elements) {
      const read = await get(
        at(node(setCatalog) + '/products', {filter: JSON.stringify({id: {eq: id}}), fields: 'id', limit: 1}),
      );
      if (!(Array.isArray(read.data) && read.data.some((row: unknown) => object(row) && String(row.id) === id)))
        absent.push(id);
    }
    if (absent.length) throw missing('Meta catalog product', absent, pathsOf('element', absent));
    state.element_ids = [...elements].sort();
  }
  return state;
}
