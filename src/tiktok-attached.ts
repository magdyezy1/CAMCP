import {createHash} from 'node:crypto';
import {MirrorError} from './errors.js';
import {providerMessageText} from './provider-error-core.js';
import {attachedMissing, choiceRefusal, foundAutomatically, type AttachedCandidate} from './attached-candidates.js';
import {stateReadOf} from './family-kit.js';
import type {RecipeAttachedInput, ResolveStage} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';
import {providerFailure} from './tiktok-catalog-regions.js';
import {tiktokCopyRequestIdRoutes} from './tiktok-copy-tasks.js';
import {tiktokAttributionWindowPath, tiktokValidWindows} from './tiktok-attribution-window.js';
import {assertTiktokSmartPlusAdgroup} from './tiktok-smart-plus-adgroups.js';
import {assertTiktokSmartPlusCampaign} from './tiktok-smart-plus-campaigns.js';
import {assertTiktokSmartPlusAd} from './tiktok-smart-plus-ads.js';
import {
  catalogFillCampaign,
  catalogGroup,
  catalogKindsFor,
  leadCatalogDestination,
} from './tiktok-smart-plus-catalog.js';
import {tiktokPreviewRoute, validateTiktokPreviewRead} from './tiktok-preview-reads.js';

/**
 * What TikTok's own lists let AMCP find for an advertiser instead of asking for it (r25-auto-tiktok; owner 2026-12-01: "i shouldn't ask my
 * users to input every single BC id to every ad account", then "everything should be automated and seamless"). The rule is the one of
 * `src/attached-candidates.ts`: a value left out is filled when the login's attachments hold exactly one candidate for the advertiser; several
 * are a choice of only those; none says what TikTok lacks; a value the caller gave is never touched. A stored attachment only CHOOSES: every
 * fill that sends something, and every read it admits, is proved by a live read of TikTok's list just now (`/v1.3/identity/info/`, the store
 * list that named the row), and a pack's own preflight reads stay the proof of a recipe's identity and pixel.
 *
 * Every TikTok answer shape here is UNVERIFIED (business-api.tiktok.com/portal/docs rendered no text on 2026-12-01; the captured catalog lists
 * the parameters of these routes, not their answers): a row, or an answer, that is not one of the shapes read below is not used, and says so by
 * leaving the list incomplete, which fills nothing.
 *
 * It names no other client's data: the candidates are the rows whose parent is the request's advertiser, as this actor sees it.
 */
const gateway = 'tiktok_native_action',
  origin = 'https://business-api.tiktok.com';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/** A plain TikTok ID: letters, digits, dashes and underscores. */
const plainId = /^[A-Za-z0-9_-]{1,128}$/;
/** A numeric TikTok ID (a Business Center): TikTok's "0" for an identity that has none is no ID. */
const numericId = /^[1-9][0-9]{0,31}$/;
const typeCode = /^[A-Z][A-Z_]{0,31}$/;
/** An ID as text from a string or a safe whole number (an unsafe number has lost digits): undefined when it is neither or does not fit. */
const asId = (v: unknown, pattern: RegExp): string | undefined => {
  const text = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
  return typeof text === 'string' && pattern.test(text) ? text : undefined;
};
const given = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** What an identity row says of itself that the fills read: its type and, for a Business Center identity, its Business Center. */
export function tiktokIdentityFacts(row: JsonObject): Record<string, string> {
  const type =
      typeof row.identity_type === 'string' && typeCode.test(row.identity_type) ? row.identity_type : undefined,
    bc = asId(row.identity_authorized_bc_id, numericId);
  return {...(type ? {identity_type: type} : {}), ...(bc ? {identity_authorized_bc_id: bc} : {})};
}
/** What a pixel row says of itself that the catalog event source reads: the pixel code it is bound by. */
export function tiktokPixelFacts(row: JsonObject): Record<string, string> {
  const code = asId(row.pixel_code, plainId);
  return code ? {pixel_code: code} : {};
}

/** The two lists a store is read from, in the order the first one named a store is the proof of it. */
export const tiktokStorePaths = ['/v1.3/gmv_max/store/list/', '/v1.3/store/list/'] as const;
const storeActions: Record<string, string> = {
  '/v1.3/gmv_max/store/list/': 'tiktok_gmv_max_store_list_get',
  '/v1.3/store/list/': 'tiktok_store_list_get',
};
export interface TiktokStoreRow {
  id: string;
  name?: string;
  /** The store's Business Center, when the row names one. */
  bc?: string;
}
/**
 * The stores of one TikTok store list answer (`data`): the rows of `store_list`, `stores` or `list`, each by its `store_id`, with its name and
 * its `store_authorized_bc_id`. UNVERIFIED (see the header): a row with no usable `store_id` is dropped and counted (`dropped`), and an answer in
 * none of these shapes is undefined.
 */
export function tiktokStoreRows(data: unknown): {rows: TiktokStoreRow[]; dropped: number} | undefined {
  if (!obj(data)) return undefined;
  const list = [data.store_list, data.stores, data.list].find(Array.isArray);
  if (!list) return undefined;
  const rows: TiktokStoreRow[] = [];
  let dropped = 0;
  for (const r of list as unknown[]) {
    const id = obj(r) ? asId(r.store_id, plainId) : undefined;
    if (!obj(r) || !id) {
      dropped++;
      continue;
    }
    const name = [r.store_name, r.name].find(v => typeof v === 'string' && v.trim() !== ''),
      bc = asId(r.store_authorized_bc_id, numericId);
    rows.push({id, ...(typeof name === 'string' ? {name: name.trim()} : {}), ...(bc ? {bc} : {})});
  }
  return {rows, dropped};
}

// ---- What a recipe's brief may leave out -------------------------------------------------------------------------------

/**
 * An identity a launch, Search or Smart+ pack can use: TT_USER, or BC_AUTH_TT whose row names its Business Center (a pack sends the Business
 * Center of a BC_AUTH_TT identity and of no other), and, once the brief names a type or a Business Center, the identity that matches it.
 */
function packIdentity(row: JsonObject, business: JsonObject): boolean {
  const type = row.identity_type;
  if (type !== 'TT_USER' && type !== 'BC_AUTH_TT') return false;
  if (type === 'BC_AUTH_TT' && typeof row.identity_authorized_bc_id !== 'string') return false;
  const asked = typeof business.identity_type === 'string' ? business.identity_type.trim().toUpperCase() : '';
  if (asked && asked !== type) return false;
  const bc = business.identity_authorized_bc_id;
  return typeof bc !== 'string' || bc === '' || (type === 'BC_AUTH_TT' && bc === row.identity_authorized_bc_id);
}
/**
 * The Spark Ad identity of a pack: the one TikTok account linked to the advertiser, or authorized to it through one Business Center. The row
 * that names the identity also supplies its type and its Business Center (the `identity_authorized_bc_id` nobody types again).
 */
export const tiktokIdentityInput: RecipeAttachedInput = Object.freeze({
  kind: 'identities',
  label: 'TikTok identity',
  plural: 'TikTok identities',
  code: 'TIKTOK_IDENTITY_CHOICE_REQUIRED',
  lacks:
    'TikTok lists no TikTok account identity that this advertiser can promote a post with: none is linked to it (TT_USER), and none is authorized to it through a Business Center that the identity list names (BC_AUTH_TT). Link or authorize the TikTok account in TikTok Ads Manager, then Sync the login in Connections; or send identity_type and identity_id yourself.',
  fill: true,
  companions: Object.freeze(['identity_type', 'identity_authorized_bc_id']),
  usable: packIdentity,
});
/** The pixel of a conversion pack: the one pixel TikTok lists for the advertiser. */
export const tiktokPixelInput: RecipeAttachedInput = Object.freeze({
  kind: 'pixels',
  label: 'TikTok pixel',
  code: 'TIKTOK_PIXEL_CHOICE_REQUIRED',
  lacks:
    'No pixel is attached to this advertiser: TikTok lists none for it (its pixel list). Create or assign a pixel in TikTok Events Manager, then Sync the login in Connections.',
  fill: true,
});
/** The pixel of the Smart+ Search pack, which a click goal does not use: only its CONVERT goal needs one. */
export const tiktokSearchPixelInput: RecipeAttachedInput = Object.freeze({
  ...tiktokPixelInput,
  applies: (business: JsonObject) =>
    typeof business.optimization_goal === 'string' && business.optimization_goal.trim().toUpperCase() === 'CONVERT',
});
/** The Instant Form of a lead pack: listed, never filled (the form decides what the ad is), and a brief without one is refused with the list. */
export const tiktokInstantFormInput: RecipeAttachedInput = Object.freeze({
  kind: 'instant_pages',
  label: 'Instant Form',
  plural: 'Instant Forms',
  code: 'TIKTOK_INSTANT_FORM_CHOICE_REQUIRED',
  lacks:
    'No Instant Form is attached to this advertiser: TikTok lists none for it (its page list). Create and publish an Instant Form in TikTok Ads Manager, then Sync the login in Connections.',
  fill: false,
});

// ---- The live proof ----------------------------------------------------------------------------------------------------

const storeAuthorizationRoute = '/v1.3/gmv_max/exclusive_authorization/get/',
  musicAuthorizationRoute = '/v1.3/identity/music/authorization/',
  identityInfoRoute = '/v1.3/identity/info/',
  eventSourceBindRoute = '/v1.3/catalog/eventsource/bind/';
const routeOf = (p: CompiledRequest) => p.path.replace(/^\/open_api/, '');
const refusal = (message: string, details: JsonObject) =>
  new MirrorError('RESOURCE_SCOPE_REQUIRED', message, details, 403);
/** What the request being completed carries that no later read of it may: the Business Center marks, which only their own reads set. */
const unmarked = {
  tiktokCatalogState: undefined,
  tiktokCatalogKit: undefined,
  tiktokBcMembership: undefined,
  tiktokCatalogAssignment: undefined,
  tiktokAssignmentRead: undefined,
  tiktokBcMembershipRead: undefined,
  tiktokBcOwn: undefined,
  tiktokBcRegions: undefined,
  tiktokAttachedProof: undefined,
} as Partial<CompiledRequest>;
/** One read of a TikTok list for the advertiser, built from the request being completed with its own marks cleared. */
const listRead = (plan: CompiledRequest, advertiser: string, action: string, path: string, query: JsonObject) =>
  stateReadOf(plan, action, path, {advertiser_id: advertiser, ...query}, {...unmarked, accountId: advertiser});
/** TikTok's answer to a read as its envelope (code 0), or undefined when TikTok refused or lost it: AMCP's own checks are never swallowed. */
async function answer(stage: ResolveStage, read: CompiledRequest, said?: Said): Promise<JsonObject | undefined> {
  try {
    const got = await stage.open(read)(read);
    if (got.status === 200 && obj(got.data) && got.data.code === 0) return got.data;
    if (said && obj(got.data)) Object.assign(said, tell(got.data.code, got.data.message));
    return undefined;
  } catch (e) {
    if (providerFailure(e)) {
      if (said && e instanceof MirrorError)
        Object.assign(said, tell(e.details.provider_code, e.details.provider_message));
      return undefined;
    }
    throw e;
  }
}
/**
 * What TikTok said when a read failed (r25-creative-leftovers, in the style of r25-tiktok-error-truths, applied to every list read of this module that
 * refuses on a failure): its code and its own sentence go in `details` (third-party text, cleaned and clipped, never in AMCP's sentence).
 */
type Said = {provider_code?: number | string; provider_message?: string};
const tell = (code: unknown, message: unknown): Said => {
  const sentence = providerMessageText(message);
  return {
    ...(typeof code === 'number' || (typeof code === 'string' && /^[0-9]{1,8}$/.test(code))
      ? {provider_code: code}
      : {}),
    ...(sentence !== undefined ? {provider_message: sentence} : {}),
  };
};
const saidSentence = (s: Said): string =>
  s.provider_code === undefined
    ? ''
    : ' TikTok answered with code ' +
      s.provider_code +
      (s.provider_message !== undefined ? '; its own sentence is in details.provider_message.' : '.');
/** Whether TikTok's identity read, made just now, returns this identity of this type (and, for a Business Center identity, that Business Center). */
async function identityHeld(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  id: string,
  type: string,
  bc: string | undefined,
): Promise<boolean> {
  const env = await answer(
      stage,
      listRead(plan, advertiser, 'tiktok_identity_info_get', identityInfoRoute, {
        identity_id: id,
        identity_type: type,
        ...(bc ? {identity_authorized_bc_id: bc} : {}),
      }),
    ),
    info = env && obj(env.data) && obj(env.data.identity_info) ? env.data.identity_info : undefined;
  return (
    !!info &&
    String(info.identity_id) === id &&
    info.identity_type === type &&
    (type !== 'BC_AUTH_TT' || (bc !== undefined && String(info.identity_authorized_bc_id) === bc))
  );
}
/** Whether the store list that proved the row, read again just now, still names the store with this Business Center. */
async function storeHeld(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  row: AttachedCandidate,
  bc: string,
): Promise<boolean> {
  // A stored read path is only ever one of the two lists, never a string of the stored document.
  const path = tiktokStorePaths.find(p => p === row.proof);
  if (!path) return false;
  const env = await answer(stage, listRead(plan, advertiser, storeActions[path]!, path, {})),
    read = env ? tiktokStoreRows(env.data) : undefined;
  return !!read && read.rows.some(r => r.id === row.id && r.bc === bc);
}
const notConfirmed = (what: string, id: string, read: string) =>
  'TikTok did not confirm ' +
  what +
  ' ' +
  id +
  ' for this advertiser just now (read ' +
  read +
  '), so AMCP does not use the one it had attached. Sync the login in Connections, then try again.';
/** Completes `plan` in place and marks it, or refuses: a plan that cannot carry the mark never goes on (as the Business Center marks). */
function complete(
  plan: CompiledRequest,
  advertiser: string,
  change: {query?: JsonObject; body?: JsonObject; proof?: NonNullable<CompiledRequest['tiktokAttachedProof']>},
): void {
  try {
    if (change.query) plan.query = change.query;
    if (change.body) plan.body = change.body;
    if (change.proof) plan.tiktokAttachedProof = change.proof;
  } catch {
    /* A frozen plan is refused below. */
  }
  if (
    (change.query && plan.query !== change.query) ||
    (change.body && plan.body !== change.body) ||
    (change.proof && plan.tiktokAttachedProof !== change.proof)
  )
    throw refusal('This request cannot be completed with what AMCP found.', {account_id: advertiser});
}
const named = (c: AttachedCandidate) => ({id: c.id, ...(c.name ? {name: c.name} : {})});

// ---- A store: the GMV Max exclusive-authorization read ---------------------------------------------------------------------

export const tiktokStoreLacks =
  'No TikTok Shop store is attached to this advertiser: TikTok lists none for it (its store lists). Connect a TikTok Shop store to the advertiser in TikTok Ads Manager, then Sync the login in Connections.';
const bcOfStore = (c: AttachedCandidate) => c.facts?.store_authorized_bc_id;
/**
 * The exclusive-authorization read names a store and its Business Center. Left out, the store is the one TikTok lists for the advertiser
 * (several: a choice; none: what TikTok lacks) and its Business Center is the row's; the store named without its Business Center takes the
 * row's. A store the login attached, whose list TikTok still names with that Business Center just now, admits the read in place of an
 * administrator's binding (the scope check reads the mark). A store that is not attached, or not confirmed, is left to that binding.
 */
async function admitStore(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
): Promise<JsonObject | undefined> {
  const storeId = given(plan.query.store_id),
    typedBc = given(plan.query.store_authorized_bc_id),
    lookup = stage.attached('stores'),
    // Only a row that names its Business Center can be used: a Business Center is never filled without the platform's word for it.
    usable = lookup.candidates.filter(
      c =>
        bcOfStore(c) !== undefined &&
        (storeId === undefined || c.id === storeId) &&
        (typedBc === undefined || bcOfStore(c) === typedBc),
    );
  if (storeId === undefined) {
    if (usable.length > 1)
      throw choiceRefusal(
        {code: 'TIKTOK_STORE_CHOICE_REQUIRED', label: 'TikTok Shop store', field: 'store_id'},
        usable.map(named),
        id => stage.callWith('store_id', id),
      );
    const only = usable[0];
    if (!only || lookup.state !== 'read')
      throw refusal(attachedMissing(lookup.state, 'TikTok Shop store', tiktokStoreLacks, lookup.reasons), {
        account_id: advertiser,
      });
    const bc = bcOfStore(only)!;
    if (!(await storeHeld(plan, stage, advertiser, only, bc)))
      throw refusal(notConfirmed('store', only.id, only.proof), {account_id: advertiser});
    complete(plan, advertiser, {
      query: {...plan.query, store_id: only.id, store_authorized_bc_id: bc},
      proof: {kind: 'store', store_id: only.id, store_authorized_bc_id: bc},
    });
    return {
      store: named(only),
      advertiser_id: advertiser,
      message: foundAutomatically('TikTok Shop store', only),
    };
  }
  const row = usable[0];
  if (!row) return undefined;
  const bc = bcOfStore(row)!;
  if (!(await storeHeld(plan, stage, advertiser, row, bc))) return undefined;
  const filled = typedBc === undefined;
  complete(plan, advertiser, {
    ...(filled ? {query: {...plan.query, store_authorized_bc_id: bc}} : {}),
    proof: {kind: 'store', store_id: row.id, store_authorized_bc_id: bc},
  });
  return filled
    ? {
        store: named(row),
        advertiser_id: advertiser,
        message: foundAutomatically('Business Center', {id: bc, proof: row.proof}),
      }
    : undefined;
}

// ---- An identity: the music-authorization read ------------------------------------------------------------------------------

/**
 * The music-authorization read names an identity and its type. The read names its identity (nothing is filled for it): an identity the login
 * attached to the advertiser, which TikTok's identity read still returns with that type just now, admits the read in place of an
 * administrator's binding. Any other is left to that binding.
 */
async function admitIdentity(plan: CompiledRequest, stage: ResolveStage, advertiser: string): Promise<undefined> {
  const id = given(plan.query.identity_id),
    type = given(plan.query.identity_type);
  if (!id || !type) return undefined;
  const row = stage
    .attached('identities')
    .candidates.find(c => c.id === id && (c.facts?.identity_type ?? type) === type);
  if (!row || !(await identityHeld(plan, stage, advertiser, id, type, row.facts?.identity_authorized_bc_id)))
    return undefined;
  complete(plan, advertiser, {proof: {kind: 'identity', identity_type: type, identity_id: id}});
  return undefined;
}

// ---- A preview of an ad to be created ---------------------------------------------------------------------------------------

/** Every type of identity an ads preview takes (src/tiktok-preview-reads.ts). */
const previewIdentityTypes = ['CUSTOMIZED_USER', 'AUTH_CODE', 'TT_USER', 'BC_AUTH_TT'];
/** An attached identity the preview can be made with: its type is known (and its Business Center, for BC_AUTH_TT), and it is the one the request names. */
function previewIdentity(c: AttachedCandidate, b: JsonObject): boolean {
  const type = c.facts?.identity_type,
    bc = c.facts?.identity_authorized_bc_id;
  if (type === undefined || !previewIdentityTypes.includes(type)) return false;
  if (type === 'BC_AUTH_TT' && bc === undefined) return false;
  if (given(b.identity_id) !== undefined && b.identity_id !== c.id) return false;
  if (given(b.identity_type) !== undefined && b.identity_type !== type) return false;
  const typedBc = given(b.identity_authorized_bc_id);
  return typedBc === undefined || (type === 'BC_AUTH_TT' && typedBc === bc);
}
/**
 * An ads preview of an ad to be created (ADS_CREATION) that leaves out its identity (nothing named: the one the advertiser has, several: a
 * choice) or the Business Center of a BC_AUTH_TT identity it names, or that names a store without its Business Center, gets them from the
 * attachments, each proved by TikTok's own read just now. A store left out is never filled here: a preview with no store is a preview of an
 * ad with none. A value the request gives is never touched, and what cannot be found is left for the checks that refuse it.
 */
async function fillPreview(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  b: JsonObject,
): Promise<JsonObject | undefined> {
  const blank = (k: string) => b[k] === undefined || b[k] === null || b[k] === '',
    next: JsonObject = {...b},
    said: string[] = [],
    found: JsonObject = {};
  if (
    blank('identity_id') ||
    blank('identity_type') ||
    (b.identity_type === 'BC_AUTH_TT' && blank('identity_authorized_bc_id'))
  ) {
    const lookup = stage.attached('identities'),
      rows = lookup.candidates.filter(c => previewIdentity(c, b));
    // Named, `rows` holds at most the row of that ID (`previewIdentity`); left out, the one there is.
    const row = rows[0];
    if (blank('identity_id') && rows.length > 1)
      throw choiceRefusal(
        {
          code: 'TIKTOK_IDENTITY_CHOICE_REQUIRED',
          label: 'TikTok identity',
          plural: 'TikTok identities',
          field: 'identity_id',
        },
        rows.map(named),
        id => stage.callWith('payload.identity_id', id),
      );
    if (row && (!blank('identity_id') || lookup.state === 'read')) {
      const type = row.facts!.identity_type!,
        bc = type === 'BC_AUTH_TT' ? row.facts?.identity_authorized_bc_id : undefined,
        held = await identityHeld(plan, stage, advertiser, row.id, type, bc);
      // A left-out identity that cannot be confirmed is refused (nothing was typed to keep); a named one is left as it was typed.
      if (!held && blank('identity_id'))
        throw refusal(notConfirmed('identity', row.id, identityInfoRoute), {account_id: advertiser});
      if (held) {
        if (blank('identity_id')) {
          next.identity_id = row.id;
          said.push(foundAutomatically('TikTok identity', row));
          found.identity = {...named(row), identity_type: type};
        } else if (blank('identity_type')) said.push(foundAutomatically('Identity type', {id: type, proof: row.proof}));
        if (blank('identity_type')) next.identity_type = type;
        if (bc !== undefined && blank('identity_authorized_bc_id')) {
          next.identity_authorized_bc_id = bc;
          said.push(foundAutomatically('Business Center', {id: bc, proof: row.proof}));
        }
      }
    }
  }
  if (!blank('store_id') && blank('store_authorized_bc_id')) {
    const row = stage.attached('stores').candidates.find(c => c.id === b.store_id && bcOfStore(c) !== undefined),
      bc = row ? bcOfStore(row) : undefined;
    if (row && bc !== undefined && (await storeHeld(plan, stage, advertiser, row, bc))) {
      next.store_authorized_bc_id = bc;
      said.push(foundAutomatically('Business Center', {id: bc, proof: row.proof}));
      found.store = named(row);
    }
  }
  if (!said.length) return undefined;
  complete(plan, advertiser, {body: next});
  return {...found, advertiser_id: advertiser, message: said.join(' ')};
}
/** The completed preview is checked as strictly as a whole one always was: what could not be found is the caller's, and refused as before. */
async function completePreview(plan: CompiledRequest, stage: ResolveStage, advertiser: string) {
  const b = plan.body,
    said = obj(b) && b.preview_type === 'ADS_CREATION' ? await fillPreview(plan, stage, advertiser, b) : undefined;
  validateTiktokPreviewRead(plan);
  return said;
}

// ---- A catalog event source -------------------------------------------------------------------------------------------------

/**
 * A bind that names neither an app nor a pixel is refused with the advertiser's pixels, one call for each (their `pixel_code` and name): a catalog's
 * event source is a pixel or an app, and which one is the person's choice, so nothing is filled, not even the only pixel there is. With no pixel
 * attached the family's own refusal stands, which says what to name.
 */
function chooseEventSource(plan: CompiledRequest, stage: ResolveStage): undefined {
  const b = plan.body;
  if (!obj(b) || b.app_id !== undefined || b.pixel_code !== undefined) return undefined;
  const pixels = stage
    .attached('pixels')
    .candidates.flatMap(c =>
      c.facts?.pixel_code ? [{id: c.facts.pixel_code, ...(c.name ? {name: c.name} : {})}] : [],
    );
  if (!pixels.length) return undefined;
  const choice = choiceRefusal(
    {code: 'TIKTOK_PIXEL_CHOICE_REQUIRED', label: 'TikTok pixel', field: 'pixel_code'},
    pixels,
    code => stage.callWith('payload.pixel_code', code),
  );
  throw new MirrorError(
    choice.code,
    'A catalog’s event source is a website pixel or a mobile app, and AMCP chooses neither. This advertiser lists ' +
      pixels.length +
      (pixels.length === 1 ? ' pixel' : ' pixels') +
      ': send one as pixel_code, or name an app_id instead. details.candidates lists only the pixels, each with the call that sends it.',
    choice.details,
    400,
  );
}

// ---- An app: the app list, the campaign's app and the app's attribution settings ----------------------------------------------

const appListRoute = '/v1.3/app/list/',
  attributionRoute = '/v1.3/tool/available/attribution_source/',
  smartAdgroupCreateRoute = '/v1.3/smart_plus/adgroup/create/',
  smartCampaignCreateRoute = '/v1.3/smart_plus/campaign/create/',
  smartAdCreateRoute = '/v1.3/smart_plus/ad/create/',
  catalogGetRoute = '/v1.3/catalog/get/',
  productSetGetRoute = '/v1.3/catalog/set/get/',
  minisRoute = '/v1.3/minis/get/',
  keyedCopyRoutes: ReadonlySet<string> = new Set(tiktokCopyRequestIdRoutes);
/**
 * Nobody types an app, or its attribution (r25-tracking-gaps item 4; owner 2026-12-01 and 2026-12-03). The answers read here are TikTok's own, from the
 * pages "Get the app list", "Get info of an app" and "Get available attribution sources and data sources for an app" (content_slug get-the-app-list,
 * get-info-of-an-app, get-available-attribution-sources-and-data-sources-for-an-app, v1.3, read 2026-12-03): `data.apps[]` with `app_id`, `app_name`,
 * `platform`, `is_attribution_flex_enable`; and `data.available_attribution_source_list[]` with `available_attribution_source` and
 * `available_data_source[]`. Each is a live read made just now, which is the proof; nothing stored is trusted.
 * - An app Smart+ ad group create without `app_id`: the one app the advertiser lists for the platform (a regular app campaign has no app of its own;
 *   several apps: a choice of only those; none: what TikTok lacks). Without `app_attribution_source` and
 *   `app_data_source`, for an app TikTok marks eligible: the one pair the app offers (several sources or data sources: a choice of only those).
 * A value the caller gave is never touched.
 */
async function appRows(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  dropped?: {n: number},
): Promise<JsonObject[]> {
  const said: Said = {},
    env = await answer(stage, listRead(plan, advertiser, 'tiktok_app_list_get', appListRoute, {}), said),
    apps = env && obj(env.data) && Array.isArray(env.data.apps) ? env.data.apps : undefined;
  if (!apps)
    throw refusal(
      'TikTok’s app list for this advertiser could not be read just now (read ' +
        appListRoute +
        '), so AMCP cannot find the app. Try again.' +
        saidSentence(said),
      {account_id: advertiser, ...said},
    );
  const kept = apps.filter((a): a is JsonObject => obj(a) && asId(a.app_id, numericId) !== undefined);
  if (dropped) dropped.n = apps.length - kept.length;
  return kept;
}
/** The one app the advertiser lists for a platform (several: a choice of only those; none: what TikTok lacks). */
async function onlyApp(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  platform: 'ANDROID' | 'IOS',
): Promise<string> {
  const apps = (await appRows(plan, stage, advertiser)).filter(
    a => a.platform === undefined || a.platform === platform,
  );
  if (apps.length > 1)
    throw choiceRefusal(
      {code: 'TIKTOK_APP_CHOICE_REQUIRED', label: 'TikTok app', plural: 'TikTok apps', field: 'app_id'},
      apps.map(a => ({
        id: String(a.app_id),
        ...(typeof a.app_name === 'string' && a.app_name.trim() ? {name: a.app_name.trim().slice(0, 100)} : {}),
      })),
      id => stage.callWith('payload.app_id', id),
    );
  if (!apps.length)
    throw refusal(
      'TikTok lists no ' +
        platform +
        ' app for this advertiser (read ' +
        appListRoute +
        '). Add the app in TikTok Events Manager, then try again; or send app_id yourself.',
      {account_id: advertiser},
    );
  return String(apps[0]!.app_id);
}
const windowKeys = ['click_attribution_window', 'view_attribution_window', 'engaged_view_attribution_window'];
/**
 * Whether the request, with `patch` in place of what is about to be discovered, passes its shape rules. Every discovery read comes AFTER this (lead,
 * 2026-12-04; Opus review S3-3): a body the shape rules refuse sends no request here and is refused by them afterwards.
 */
function shapeHolds(plan: CompiledRequest, body: JsonObject, patch: JsonObject): boolean {
  const whole = {...body, ...patch};
  try {
    if (routeOf(plan) === smartCampaignCreateRoute) assertTiktokSmartPlusCampaign(plan, whole);
    else if (routeOf(plan) === smartAdCreateRoute) assertTiktokSmartPlusAd({...plan, body: whole}, whole);
    else assertTiktokSmartPlusAdgroup({...plan, body: whole}, whole);
    return true;
  } catch {
    return false;
  }
}
/** The campaign rows one resolve stage has read (r25-smartplus-catalog-4, S3-6): a stage lives for one resolve, so each campaign is read once by it. */
const campaignReads = new WeakMap<ResolveStage, Map<string, Promise<JsonObject | undefined>>>();
/** The Smart+ campaign row of this ID, read just now (once for the stage), or undefined. */
function campaignRow(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  id: unknown,
): Promise<JsonObject | undefined> {
  const reads = campaignReads.get(stage) ?? new Map<string, Promise<JsonObject | undefined>>(),
    key = advertiser + ':' + String(id);
  campaignReads.set(stage, reads);
  const held = reads.get(key) ?? readCampaignRow(plan, stage, advertiser, id);
  reads.set(key, held);
  return held;
}
async function readCampaignRow(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  id: unknown,
): Promise<JsonObject | undefined> {
  const env = await answer(
      stage,
      listRead(plan, advertiser, 'tiktok_smart_plus_campaign_get', '/v1.3/smart_plus/campaign/get/', {
        filtering: {campaign_ids: [id]},
        page_size: 100,
      }),
    ),
    row = env && obj(env.data) && Array.isArray(env.data.list) ? env.data.list[0] : undefined;
  return obj(row) && String(row.campaign_id) === String(id) ? row : undefined;
}
/**
 * The attribution windows of an app, Growth Max or website conversion ad group, left out entirely (r25-smartplus-app-rest; lead, 2026-12-04; slug
 * get-available-attribution-windows-and-event-count-by-different-settings, read 2026-12-04):
 * - the shape check comes BEFORE any read: the body is checked as it would be sent, and one the shape rules refuse (a half-typed pair, any other shape error)
 *   makes no request here, and the shape rule refuses it afterwards;
 * - a window typed in part or whole is the caller's and is never touched;
 * - none typed: TikTok's `default_attribution_settings` for these settings, which its `valid_attribution_windows` must list, is what the ad group gets;
 *   a list that cannot be read, or a default that is not listed, fills nothing.
 */
async function fillWindows(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  b: JsonObject,
  next: JsonObject,
  said: string[],
): Promise<void> {
  if (windowKeys.some(k => b[k] !== undefined)) return;
  if (!shapeHolds(plan, next, {})) return;
  const app = b.promotion_type === 'APP_ANDROID' || b.promotion_type === 'APP_IOS',
    campaign = await campaignRow(plan, stage, advertiser, b.campaign_id);
  if (!campaign) return;
  let self: boolean | undefined;
  if (app) {
    const row = (await appRows(plan, stage, advertiser)).find(a => String(a.app_id) === String(next.app_id));
    self = row && typeof row.self_attribution_enabled === 'boolean' ? row.self_attribution_enabled : undefined;
  }
  const env = await answer(
    stage,
    listRead(plan, advertiser, 'tiktok_attribution_window_get', tiktokAttributionWindowPath, {
      objective_type: campaign.objective_type,
      ...(typeof campaign.app_promotion_type === 'string' ? {app_promotion_type: campaign.app_promotion_type} : {}),
      ...(typeof campaign.campaign_type === 'string' ? {campaign_type: campaign.campaign_type} : {}),
      promotion_type: b.promotion_type,
      optimization_goal: b.optimization_goal,
      // "optimization_event: Valid when optimization_goal is IN_APP_EVENT or VALUE" (the read's own page).
      ...(given(b.optimization_event) && ['IN_APP_EVENT', 'VALUE'].includes(b.optimization_goal)
        ? {optimization_event: b.optimization_event}
        : {}),
      ...(app && given(next.app_id) ? {app_id: next.app_id} : {}),
      ...(self !== undefined ? {self_attribution_enabled: self} : {}),
    }),
  );
  const d =
    env && obj(env.data) && obj(env.data.default_attribution_settings)
      ? env.data.default_attribution_settings
      : undefined;
  if (!d || typeof d.click_attribution_window !== 'string' || typeof d.view_attribution_window !== 'string') return;
  const listed = tiktokValidWindows(env!.data).some(
    w =>
      w.click_attribution_window === d.click_attribution_window &&
      w.view_attribution_window === d.view_attribution_window &&
      w.engaged_view_attribution_window ===
        (typeof d.engaged_view_attribution_window === 'string' ? d.engaged_view_attribution_window : undefined),
  );
  if (!listed) return;
  for (const k of windowKeys) if (typeof d[k] === 'string') next[k] = d[k];
  said.push(
    foundAutomatically(
      'Attribution windows ' +
        windowKeys
          .filter(k => typeof d[k] === 'string')
          .map(k => k + ' ' + String(d[k]))
          .join(', '),
      {
        id: String(d.click_attribution_window),
        proof: tiktokAttributionWindowPath,
      },
    ),
  );
}
/** One read of a catalog route for the advertiser (the catalog's own reads take their Business Center and catalog, and no advertiser ID). */
const catalogRead = (plan: CompiledRequest, advertiser: string, action: string, path: string, query: JsonObject) =>
  stateReadOf(plan, action, path, query, {...unmarked, accountId: advertiser});
/** The catalogs a refusal or a fill reads for at most: a longer list is not judged here, and the caller names the catalog. */
const catalogCandidateLimit = 20;
/**
 * What TikTok says, read just now, of one attached catalog (review S2-3): `held` (its own record, in this Business Center), `absent` (TikTok answered and
 * does not list it there) or `unknown` (the read failed or was refused, or the record cannot be judged: a catalog_type or bc_info that contradicts the
 * Business Center). Only `held` is a candidate; `unknown` is never a reason to fill another one.
 */
type CatalogProof = {state: 'held'; row: JsonObject} | {state: 'absent'} | {state: 'unknown'};
async function catalogHeld(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  bc: string,
  id: string,
): Promise<CatalogProof> {
  const env = await answer(
    stage,
    catalogRead(plan, advertiser, 'tiktok_catalog_get', catalogGetRoute, {
      bc_id: bc,
      catalog_id: id,
      page: 1,
      page_size: 10,
    }),
  );
  if (!env || !obj(env.data) || !Array.isArray(env.data.list)) return {state: 'unknown'};
  const row = env.data.list.find(r => obj(r) && String(r.catalog_id) === id);
  if (!obj(row)) return {state: 'absent'};
  // The catalog's own record names its Business Center (get-catalogs: bc_info.bc_id): another one is a record that cannot be used (review S3-6).
  if (obj(row.bc_info) && row.bc_info.bc_id !== undefined && String(row.bc_info.bc_id) !== bc)
    return {state: 'unknown'};
  return {state: 'held', row};
}
/**
 * The catalog of a catalog campaign's ad group, left out (r25-smartplus-catalog; owner 2026-12-01: "everything should be automated and seamless"): the one
 * catalog TikTok assigns to this advertiser (the login's stored catalog attachments CHOOSE the candidates; each is read again just now, which is the proof,
 * and its type must be the campaign's kind: ECOMMERCE takes an ECOM catalog, TRAVEL_ENTERTAINMENT a HOTEL, FLIGHT, DESTINATION or ENTERTAINMENT one, GENERIC a
 * GENERIC one, MINI_SERIES a MINI_SERIES one). A candidate whose read failed is unknown and is never skipped to fill another: with it there are two
 * candidates, so the choice lists both. Several: a choice of only those (TIKTOK_CATALOG_CHOICE_REQUIRED, each with the call that sends both IDs); none: what TikTok
 * lacks. A catalog_id the caller gave is never replaced; a typed Business Center only narrows the candidates. The shape check comes before any read, and only
 * a catalog campaign of a type its destination takes is filled (a sales campaign of a website, app or website and app destination, or a lead generic one under an
 * Instant Form, Website or Direct Message ad group). What was found is said when nothing is filled (F2, 2026-12-05): none attached or none of the kind (how to
 * create one), several (the choice), or a catalog whose read could not be used (why, and what to do).
 */
async function fillCatalog(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  b: JsonObject,
  next: JsonObject,
  said: string[],
): Promise<void> {
  if (b.catalog_id !== undefined) return;
  if (b.catalog_authorized_bc_id !== undefined && asId(b.catalog_authorized_bc_id, plainId) === undefined) return;
  // (An app ad group's app is found afterwards: its placeholder stands in for it, as in the app fill's own shape check.)
  if (
    !shapeHolds(plan, b, {
      catalog_id: '1',
      catalog_authorized_bc_id: b.catalog_authorized_bc_id ?? '1',
      ...(['APP_ANDROID', 'APP_IOS'].includes(b.promotion_type) && b.app_id === undefined ? {app_id: '1'} : {}),
      // An app promotion catalog ad group needs product_source CATALOG, which is filled in below; its app targeting rules are the review's (r25-smartplus-catalog-3b).
      ...(b.product_source === undefined ? {product_source: 'CATALOG'} : {}),
    })
  )
    return;
  const typed = given(b.catalog_authorized_bc_id),
    lookup = stage.attached('catalogs', typed !== undefined ? {container: typed} : undefined);
  const campaign = await campaignRow(plan, stage, advertiser, b.campaign_id);
  // A sales catalog campaign of a type its destination takes, or a lead generic one under an Instant Form, Website or Direct Message ad group (r25-smartplus-catalog-rest).
  if (!campaign || !catalogFillCampaign(campaign, b)) return;
  const kinds = catalogKindsFor(campaign);
  // F2 (live finding, 2026-12-05): an ad group of a catalog campaign that names no catalog hears what discovery found, also when the advertiser has none attached.
  const why = incompleteWhy(lookup, typed),
    // What TikTok answered for each failed Business Center, in every refusal of an incomplete list (a live check shows it).
    // and each Business Center TikTok answered cannot hold catalogs at all (skipped, not failed), with TikTok's code and message (r25-tiktok-error-truths F2).
    failedDetails = {
      ...(lookup.failures?.length ? {failed_business_centers: lookup.failures} : {}),
      ...(lookup.skipped?.length ? {skipped_business_centers: lookup.skipped} : {}),
    };
  if (!lookup.candidates.length)
    // One code for every F2 refusal (review S3-3 of 3a): the fix is a catalog, a Sync or the typed IDs, not the body.
    throw refusal(
      catalogLead(b, campaign) +
        (why ??
          attachedMissing(
            lookup.state,
            'catalog',
            catalogLacks(campaign, kinds, typed, {listed: 0, other: [], unknown: []}),
          )),
      {
        field: 'catalog_id',
        account_id: advertiser,
        ...failedDetails,
      },
    );
  if (lookup.candidates.length > catalogCandidateLimit)
    throw refusal(
      'This advertiser has more than ' +
        catalogCandidateLimit +
        ' catalogs, so AMCP cannot choose one for the ad group. Send catalog_id and catalog_authorized_bc_id yourself.',
      {account_id: advertiser},
    );
  const usable: {id: string; bc: string; name?: string}[] = [],
    unknown: {id: string; bc: string; name?: string}[] = [],
    other: string[] = [];
  let listed = 0;
  for (const c of lookup.candidates) {
    const bc = asId(c.container, plainId),
      id = asId(c.id, plainId);
    if (!bc || !id) continue;
    const proof = await catalogHeld(plan, stage, advertiser, bc, id),
      named = {id, bc, ...(c.name ? {name: c.name} : {})};
    if (proof.state === 'absent') continue;
    listed++;
    // A kind that applies and a record that names no type cannot be judged either.
    if (proof.state === 'unknown' || (kinds && typeof proof.row.catalog_type !== 'string')) unknown.push(named);
    else if (!kinds || kinds.includes(String(proof.row.catalog_type))) usable.push(named);
    else other.push(String(proof.row.catalog_type).replace(/[^A-Z_]/g, ''));
  }
  const lacks = catalogLacks(campaign, kinds, typed, {listed, other, unknown: unknown.map(u => u.id)});
  const candidates = [...usable, ...unknown];
  // Several are a choice; so is the one catalog found on a list that could not be read to its end: it is named, never filled (F2, review S1-1).
  if (candidates.length > 1 || (usable.length === 1 && lookup.state !== 'read')) {
    const choice = choiceRefusal(
      {code: 'TIKTOK_CATALOG_CHOICE_REQUIRED', label: 'TikTok catalog', plural: 'TikTok catalogs', field: 'catalog_id'},
      candidates.map(c => ({id: c.id, ...(c.name ? {name: c.name} : {})})),
      id => {
        const call = stage.callWith('payload.catalog_id', id),
          inputs = call.arguments as JsonObject,
          key = inputs.payload === undefined && inputs.body !== undefined ? 'body' : 'payload';
        return {
          ...call,
          arguments: {
            ...inputs,
            [key]: {...(inputs[key] as JsonObject), catalog_authorized_bc_id: candidates.find(c => c.id === id)!.bc},
          },
        };
      },
    );
    throw why
      ? new MirrorError(choice.code, choice.message + ' ' + why, {...choice.details, ...failedDetails}, choice.status)
      : choice;
  }
  if (usable.length === 1 && lookup.state === 'read') {
    const only = usable[0]!;
    next.catalog_id = only.id;
    next.catalog_authorized_bc_id = only.bc;
    said.push(foundAutomatically('TikTok catalog', {id: only.id, proof: catalogGetRoute}));
    return;
  }
  throw refusal(
    catalogLead(b, campaign) +
      (why ?? attachedMissing(lookup.state, 'catalog', lacks)) +
      // A catalog whose read failed says why it cannot be used, beside the sentence of a list that was not read to its end (F2).
      (lookup.state !== 'read' && (unknown.length || listed) ? ' ' + lacks : ''),
    {account_id: advertiser, ...failedDetails},
  );
}
/**
 * Why a catalog list that could not be read to its end could not (live finding F2 and review S1-1, 2026-12-05): the codes of the failures the sync stored
 * (`AttachedLookup.reasons`). A cap (`ASSET_SYNC_LIMIT`: a Business Center that lists more catalogs, or advertisers, than one run reads, mostly other advertisers') is
 * met again by every Sync, so it never suggests one: the catalog IDs are typed, or an administrator binds the catalog. A failure a Sync or a retry can fix (a credential
 * or access code, a throttle, TikTok's own outage, a timeout: `syncFixable`, or a failure the sync marked retryable) suggests a Sync. Any other failure (a refused
 * parameter, an answer AMCP could not use) is met again by the next Sync, so it says what TikTok answered (its numeric code only; its text is in the details, marked
 * untrusted) and offers the IDs (r25-tiktok-error-truths F2, S1-1). A Business Center is named only when the caller typed it. Undefined for a list that was read, and for
 * one that says nothing of why.
 */
const syncFixable = new Set([
  'AUTH_EXPIRED',
  'REAUTHORIZATION_REQUIRED',
  'PROVIDER_ACCESS_DENIED',
  'PROVIDER_PERMISSION_MISSING',
  'INSUFFICIENT_SCOPE',
  'PLATFORM_RATE_LIMIT',
  'UPSTREAM_UNAVAILABLE',
  'UPSTREAM_ERROR',
]);
const incompleteWhy = (
  lookup: {
    state: string;
    reasons?: readonly string[];
    where?: readonly string[];
    failures?: readonly {code?: string; retryable?: boolean}[];
    retryable?: boolean;
  },
  typed: string | undefined,
): string | undefined => {
  if (lookup.state !== 'incomplete' || !lookup.reasons?.length) return undefined;
  const bc =
    typed !== undefined
      ? ' (Business Center ' + typed + ')'
      : lookup.where?.length
        ? ' (Business Center ' + lookup.where.slice(0, 5).join(', ') + ')'
        : '';
  // Only TikTok's own numeric codes are said to be TikTok's: an AMCP code (ASSET_RESPONSE_INVALID) is not an answer of TikTok.
  const codes = [
      ...new Set((lookup.failures ?? []).map(f => f.code).filter((c): c is string => !!c && /^[0-9]{1,9}$/.test(c))),
    ],
    answered = codes.length
      ? ' (TikTok answered ' + codes.join(', ') + '; its message is in details.failed_business_centers)'
      : '';
  return lookup.reasons.includes('ASSET_SYNC_LIMIT')
    ? 'TikTok’s catalog lists for this login are longer than one read covers' +
        bc +
        ': a Business Center lists more catalogs, mostly other advertisers’, than AMCP can match to advertisers in one run, so it cannot say which catalog belongs to this advertiser, and a Sync reads the same cap again. Send catalog_id and catalog_authorized_bc_id yourself (AMCP’s read of that catalog proves them), or ask an administrator to bind the catalog to this advertiser.'
    : // `lookup.retryable` is read from every failure, not from the five rows `failures` keeps (r25-error-leftovers S3-G).
      lookup.reasons.some(r => syncFixable.has(r)) ||
        lookup.retryable === true ||
        lookup.failures?.some(f => f.retryable === true)
      ? 'A Business Center of this login could not be read to the end' +
        bc +
        ' (' +
        lookup.reasons.join(', ') +
        '), so AMCP cannot say which catalog belongs to this advertiser. Sync the login in Connections and try again, or send catalog_id and catalog_authorized_bc_id yourself.'
      : 'A Business Center of this login could not be read to the end' +
        bc +
        ' (' +
        lookup.reasons.join(', ') +
        ')' +
        answered +
        ', so AMCP cannot say which catalog belongs to this advertiser. A Sync would read the same answer again: send catalog_id and catalog_authorized_bc_id yourself (AMCP’s read of that catalog proves them).';
};
/**
 * What an ad group of a catalog campaign that names no catalog is told first (live finding F2, 2026-12-05): the campaign and what it needs. The review's own check
 * says the same words, so a refusal of discovery and one of the review read alike.
 */
const catalogLead = (b: JsonObject, campaign: JsonObject): string =>
  'Smart+ campaign ' +
  String(b.campaign_id).replace(/[^0-9]/g, '') +
  ' is a catalog campaign (' +
  String(campaign.catalog_type).replace(/[^A-Z_]/g, '') +
  '): its ad groups need catalog_id and catalog_authorized_bc_id, and AMCP found none to fill in. ';
/**
 * What TikTok lacks, read just now, for a catalog campaign's ad group (F2): no catalog attached to this advertiser (with how to create one), catalogs of another kind
 * (named), or a catalog whose read could not be used (a Business Center that also lists other advertisers' catalogs can refuse it). Each ends with the next step.
 */
function catalogLacks(
  campaign: JsonObject,
  kinds: readonly string[] | undefined,
  typed: string | undefined,
  seen: {listed: number; other: string[]; unknown: string[]},
): string {
  const type = String(campaign.catalog_type).replace(/[^A-Z_]/g, ''),
    bc = typed !== undefined ? ' in Business Center ' + typed : '',
    next =
      ' Create a catalog of type ' +
      (kinds ? kinds.join(' or ') : type) +
      ' in TikTok Business Center (Assets, then Catalogs, in the Business Center that owns this advertiser) and assign it to this advertiser, then Sync the login in Connections; or send catalog_id and catalog_authorized_bc_id yourself.';
  if (seen.unknown.length)
    return (
      'The read of catalog ' +
      seen.unknown.slice(0, 5).join(', ') +
      ' did not return a record AMCP can use (TikTok failed or refused it, or the record names another Business Center: a Business Center that also lists other advertisers’ catalogs can do that), so AMCP cannot say which catalog belongs to this advertiser. Try again after a Sync, or send catalog_id and catalog_authorized_bc_id yourself.'
    );
  if (seen.listed)
    return (
      'TikTok lists ' +
      seen.listed +
      ' catalog' +
      (seen.listed === 1 ? '' : 's') +
      ' for this advertiser' +
      bc +
      ', none that a campaign of type ' +
      type +
      ' can use' +
      (kinds ? ' (a catalog of type ' + kinds.join(' or ') + ')' : '') +
      (seen.other.length ? '; it lists ' + [...new Set(seen.other)].join(', ') : '') +
      '.' +
      next
    );
  return (
    'TikTok lists no catalog of that kind for this advertiser' +
    bc +
    ': none is assigned to it (a catalog that sits in a Business Center the advertiser belongs to is not the advertiser’s until it is assigned).' +
    next
  );
}
/**
 * The product set of a catalog ad that asks for PRODUCT_SET and names none (r25-smartplus-catalog): the product sets of the catalog of its ad group, read just
 * now (the ad group row names the catalog and its Business Center). Exactly one is filled in; several are a choice of only those
 * (TIKTOK_PRODUCT_SET_CHOICE_REQUIRED); none, or a list longer than one read, says so. A product_set_id the caller gave is never replaced.
 */
async function fillProductSet(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
): Promise<JsonObject | undefined> {
  const b = plan.body;
  if (!obj(b) || plan.method !== 'POST' || !obj(b.ad_configuration)) return undefined;
  const ac = b.ad_configuration;
  if (ac.product_specific_type !== 'PRODUCT_SET' || ac.product_set_id !== undefined) return undefined;
  if (!shapeHolds(plan, b, {ad_configuration: {...ac, product_set_id: '1'}})) return undefined;
  const env = await answer(
      stage,
      listRead(plan, advertiser, 'tiktok_smart_plus_adgroup_get', '/v1.3/smart_plus/adgroup/get/', {
        filtering: {adgroup_ids: [b.adgroup_id]},
        page_size: 100,
      }),
    ),
    group =
      env && obj(env.data) && Array.isArray(env.data.list)
        ? env.data.list.find(r => obj(r) && String(r.adgroup_id) === String(b.adgroup_id))
        : undefined,
    bc = obj(group) ? asId(group.catalog_authorized_bc_id, plainId) : undefined,
    catalog = obj(group) && catalogGroup(group) ? asId(group.catalog_id, plainId) : undefined;
  if (!bc || !catalog) return undefined;
  const said: Said = {},
    sets = await answer(
      stage,
      catalogRead(plan, advertiser, 'tiktok_catalog_set_get', productSetGetRoute, {
        bc_id: bc,
        catalog_id: catalog,
        return_product_count: false,
      }),
      said,
    ),
    rows = sets && obj(sets.data) && Array.isArray(sets.data.list) ? sets.data.list : undefined;
  if (!rows)
    throw refusal(
      'TikTok’s list of product sets of catalog ' +
        catalog +
        ' could not be read just now (read ' +
        productSetGetRoute +
        '), so AMCP cannot find the product set. Try again, or send product_set_id yourself.' +
        saidSentence(said),
      {account_id: advertiser, ...said},
    );
  const total = obj(sets!.data) && obj(sets!.data.page_info) ? sets!.data.page_info.total_page : undefined;
  if (typeof total === 'number' && total > 1)
    throw refusal(
      'Catalog ' +
        catalog +
        ' has more product sets than one read lists, so AMCP cannot choose one. Send product_set_id yourself.',
      {account_id: advertiser},
    );
  const found = rows.flatMap(r =>
    obj(r) && asId(r.product_set_id, plainId)
      ? [
          {
            id: String(r.product_set_id),
            ...(typeof r.product_set_name === 'string' && r.product_set_name.trim()
              ? {name: r.product_set_name.trim().slice(0, 100)}
              : {}),
          },
        ]
      : [],
  );
  if (found.length > 1)
    throw choiceRefusal(
      {
        code: 'TIKTOK_PRODUCT_SET_CHOICE_REQUIRED',
        label: 'product set',
        plural: 'product sets',
        field: 'ad_configuration.product_set_id',
      },
      found,
      id => stage.callWith('payload.ad_configuration', {...ac, product_set_id: id}),
    );
  if (!found.length)
    throw refusal(
      'Catalog ' +
        catalog +
        ' has no product set (read ' +
        productSetGetRoute +
        '). Create one with a reviewed product set write, or ask for product_specific_type ALL (every product).',
      {account_id: advertiser},
    );
  const only = found[0]!;
  complete(plan, advertiser, {body: {...b, ad_configuration: {...ac, product_set_id: only.id}}});
  return {
    advertiser_id: advertiser,
    message: foundAutomatically('Product set', {id: only.id, proof: productSetGetRoute}),
    product_set: {id: only.id},
  };
}
/**
 * The request_id of a Smart+ campaign or ad group create, or a campaign copy task create (r25-m4b-smartcopy), that names none (r25-request-id-fill; owner 2026-12-01: never make users type what AMCP
 * can make). TikTok's create pages make it required and use it to create the object once, so the contract refuses a create without it. Only these
 * two routes: a classic create takes the key optionally, and a key there switches off TikTok's own same-name refusal (src/write-review.ts, the
 * removed `dedupeBody`). The key comes from the review's ID (lead, 2026-12-05): TikTok de-duplicates by it with no stated window, so a key from the
 * request would make a deliberate later create of the same body (a re-create after a delete) a false refusal. A review is executed once and never
 * retried, so the key is stable where it matters; a re-prepare of an uncertain create is caught by the create-twice guard (src/write-duplicates.ts),
 * whose identity drops request_id. A caller's own value, valid or not, is kept.
 */
function fillRequestId(
  plan: CompiledRequest,
  advertiser: string,
  reviewId: string | undefined,
): {value: string; message: string} | undefined {
  const b = plan.body;
  if (!obj(b) || b.request_id !== undefined || !reviewId) return undefined;
  const digest = createHash('sha256')
      .update('amcp-tiktok-single-write-request-id\n' + reviewId)
      .digest(),
    // 1 to 2^63 - 1, never 0: the range the contract accepts.
    value = String((digest.readBigUInt64BE(0) % 9223372036854775807n) + 1n);
  complete(plan, advertiser, {body: {...b, request_id: value}});
  // A copy task page says the key holds within a 10-second cache time, then a new request (last look, S3-2).
  const holds = keyedCopyRoutes.has(routeOf(plan))
    ? 'TikTok requires one on this create and holds it for 10 seconds only (after that the same key is a new request)'
    : 'TikTok requires one on this create and uses it to create the object only once';
  return {
    value,
    message:
      'request_id ' +
      value +
      ', filled by AMCP: ' +
      holds +
      '. It is derived from this review, so a later review of the same request has another key, except a replacement of an uncertain create, which keeps the key of the review it replaces. Send your own request_id to use one.',
  };
}
/** An inspect's judgement of a keyless Smart+ create (the hook of `ResourceBindingHooks.inspectProbe`): the same request with a key present, and what a prepare does. */
export function tiktokInspectProbe(plan: CompiledRequest): {plan: CompiledRequest; message: string} | undefined {
  const b = plan.body,
    route = routeOf(plan);
  // A custom identity that names no identity_id: a prepare finds the one the advertiser has (fillCustomIdentity), so an inspect judges it present.
  const identified =
    plan.gateway === gateway && (!plan.origin || plan.origin === origin) ? withCustomIdentity(plan, '1') : undefined;
  if (identified)
    return {
      plan: {...plan, body: identified},
      message:
        'identity_id is left out of an ad under a custom identity (CUSTOMIZED_USER): AMCP reads the advertiser’s custom identities when this is prepared and, if it has exactly one, fills it and says so in the review (none, or several, are refused with what TikTok lists). Send your own identity_id to use one.',
    };
  if (
    plan.gateway !== gateway ||
    (plan.origin && plan.origin !== origin) ||
    plan.method !== 'POST' ||
    (route !== smartAdgroupCreateRoute && route !== smartCampaignCreateRoute && !keyedCopyRoutes.has(route)) ||
    !obj(b) ||
    b.request_id !== undefined
  )
    return undefined;
  return {
    plan: {...plan, body: {...b, request_id: '1'}},
    message:
      'request_id is left out: TikTok requires one on this create, and AMCP fills one when this is prepared and says so in the review. Send your own request_id to use one.',
  };
}
/**
 * The apps of a website and app (WEB_AND_APP) ad group that names none (r25-smartplus-catalog-4, review S3-9 of 3a; owner 2026-12-01: nobody types what the API proves;
 * create-upgraded-smart-non-catalog-ads-with-website-and-app-optimization, read 2026-12-06: `app_config` "App IDs for an Android app, an iOS app, or both", from /app/list/).
 * The campaign row says it is a website and app campaign; the advertiser's app list, read just now, is the proof. Exactly one app is filled in. One app of each platform
 * is a choice (each alone, or both); several of one platform a choice of those. None says what TikTok lacks. Every refusal lists the app IDs. An app_config the caller gave
 * is never replaced. The shape check comes first, so a body its rules refuse sends no request here.
 */
async function fillAppConfig(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
  b: JsonObject,
  next: JsonObject,
  said: string[],
): Promise<void> {
  if (b.app_config !== undefined || next.app_config !== undefined) return;
  // A website and app ad group takes the goals CONVERT or VALUE (the guide); with a typed catalog_id and another goal this adds no read beyond 3a's (review S1-1).
  if (b.catalog_id !== undefined && !['CONVERT', 'VALUE'].includes(String(b.optimization_goal))) return;
  if (!shapeHolds(plan, next, {app_config: [{app_id: '1'}]})) return;
  const campaign = await campaignRow(plan, stage, advertiser, b.campaign_id);
  if (!campaign || campaign.objective_type !== 'WEB_CONVERSIONS' || campaign.sales_destination !== 'WEB_AND_APP')
    return;
  const dropped = {n: 0},
    apps = await appRows(plan, stage, advertiser, dropped),
    listed = apps.map(a => ({
      id: String(a.app_id),
      platform: typeof a.platform === 'string' ? a.platform.replace(/[^A-Z]/g, '') : undefined,
      ...(typeof a.app_name === 'string' && a.app_name.trim() ? {name: a.app_name.trim().slice(0, 100)} : {}),
    })),
    lead =
      'Smart+ campaign ' +
      String(b.campaign_id).replace(/[^0-9]/g, '') +
      ' is a website and app (WEB_AND_APP) campaign: its ad groups need app_config, the one or two apps (an Android app, an iOS app, or both) from /app/list/. ';
  if (!listed.length)
    throw refusal(
      lead +
        'TikTok lists no app for this advertiser (read ' +
        appListRoute +
        '). Add the app in TikTok Events Manager, then try again; or send app_config yourself.',
      {account_id: advertiser, field: 'app_config'},
    );
  const [only] = listed;
  // Never filled from a list that was not read whole: a row without a usable app_id was dropped (review S2-3), so the readable apps are a choice.
  if (only && listed.length === 1 && dropped.n === 0) {
    next.app_config = [{app_id: only.id}];
    said.push(foundAutomatically('TikTok app (app_config)', {id: only.id, proof: appListRoute}));
    return;
  }
  // app_config holds an Android app, an iOS app, or both: each app alone, and every Android x iOS pair ("+" joins the two IDs).
  const android = listed.filter(a => a.platform === 'ANDROID'),
    ios = listed.filter(a => a.platform === 'IOS'),
    pairs = android.flatMap(a =>
      ios.map(i => ({id: a.id + '+' + i.id, name: 'both apps (Android ' + a.id + ' and iOS ' + i.id + ')'})),
    ),
    each = listed.map(a => ({
      id: a.id,
      ...(a.name || a.platform
        ? {name: (a.name ? a.name + ' ' : '') + (a.platform ? '(' + a.platform + ')' : '')}
        : {}),
    }));
  const choice = choiceRefusal(
    {code: 'TIKTOK_APP_CHOICE_REQUIRED', label: 'TikTok app', plural: 'TikTok apps', field: 'app_config'},
    [...each, ...pairs],
    id =>
      stage.callWith(
        'payload.app_config',
        id.split('+').map(app_id => ({app_id})),
      ),
  );
  // The count is of the apps, not of the pairs (the choice counts every candidate it lists).
  const message = choice.message.replace(/This account has \d+ /, 'This account has ' + listed.length + ' ');
  throw new MirrorError(
    choice.code,
    lead + (dropped.n ? dropped.n + ' app(s) of the list have no usable app ID and are left out. ' : '') + message,
    choice.details,
    choice.status,
  );
}
async function fillApp(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
): Promise<JsonObject | undefined> {
  const b = plan.body;
  if (!obj(b) || plan.method !== 'POST') return undefined;
  const route = routeOf(plan),
    next: JsonObject = {...b},
    said: string[] = [],
    found: JsonObject = {};
  if (route === smartCampaignCreateRoute) {
    // An iOS 14 dedicated app install campaign names its app (the one iOS app the advertiser lists); nothing else is filled.
    // A typed app_id, of any type, is the caller's and is never replaced (S2-2).
    if (b.campaign_type !== 'IOS14_CAMPAIGN' || b.app_promotion_type !== 'APP_INSTALL' || b.app_id !== undefined)
      return undefined;
    if (!shapeHolds(plan, b, {app_id: '1'})) return undefined;
    const only = await onlyApp(plan, stage, advertiser, 'IOS');
    next.app_id = only;
    said.push(foundAutomatically('TikTok app', {id: only, proof: appListRoute}));
    found.app = {id: only};
  } else if (route === smartAdgroupCreateRoute) {
    if (b.promotion_type === 'MINI_APP' || b.promotion_type === 'MINI_GAME') {
      // The TikTok Mini of a Growth Max ad group (create-an-upgraded-smart-ad-group: minis_id "Required when promotion_type is MINI_APP or MINI_GAME";
      // the guides: select a Mini with minis_status ACTIVE and minis_type MINI_GAME, or MINI_SERIES for MINI_APP, from /minis/get/). The answer's row
      // shape is UNVERIFIED (its page could not be fetched): rows are looked for in `data.list`, `data.minis` or `data.minis_list`, and only `minis_id` is read.
      if (b.minis_id === undefined) {
        // The shape check first (S3-3): a body the shape rules refuse sends no request here.
        if (!shapeHolds(plan, b, {minis_id: '1'})) return undefined;
        const type = b.promotion_type === 'MINI_GAME' ? 'MINI_GAME' : 'MINI_SERIES',
          said: Said = {},
          env = await answer(stage, listRead(plan, advertiser, 'tiktok_minis_get', minisRoute, {page_size: 100}), said),
          rows =
            env && obj(env.data)
              ? ([env.data.list, env.data.minis, env.data.minis_list].find(Array.isArray) as unknown[] | undefined)
              : undefined;
        if (!rows)
          throw refusal(
            'TikTok’s list of TikTok Minis for this advertiser could not be read just now (read ' +
              minisRoute +
              '), so AMCP cannot find the Mini. Try again, or send minis_id yourself.' +
              saidSentence(said),
            {account_id: advertiser, ...said},
          );
        // Fails closed (lead, 2026-12-04): the page of /minis/get/ could not be fetched, so only `minis_id`, the field the ad group page documents, is read
        // from a row. Whether a Mini is active and of the right type is not proved by any row shape AMCP has seen, so nothing is filled, not even a
        // single Mini: the caller is asked to choose one (the guides: ACTIVE, and MINI_GAME or MINI_SERIES for this promotion_type).
        const ids = [
          ...new Set(rows.flatMap(r => (obj(r) && asId(r.minis_id, numericId) ? [String(r.minis_id)] : []))),
        ];
        if (!ids.length)
          throw refusal(
            'AMCP could not find a TikTok Mini in TikTok’s list for this advertiser (read ' +
              minisRoute +
              '). Send minis_id yourself: an active ' +
              type +
              ' TikTok Mini of this advertiser.',
            {account_id: advertiser},
          );
        const choice = choiceRefusal(
          {code: 'TIKTOK_MINIS_CHOICE_REQUIRED', label: 'TikTok Mini', plural: 'TikTok Minis', field: 'minis_id'},
          ids.map(id => ({id})),
          id => stage.callWith('payload.minis_id', id),
        );
        throw new MirrorError(
          choice.code,
          'AMCP does not choose a TikTok Mini: its list does not prove here which one is active and of the type ' +
            type +
            '. Send minis_id, one of details.candidates (the first 100 of TikTok’s list, each with the call that sends it); the guides ask for a Mini whose minis_status is ACTIVE and minis_type is ' +
            type +
            '.',
          choice.details,
          400,
        );
      }
      // No window fill for a Growth Max ad group (S3-2): both guides' attribution row says "Not specified" and that click_attribution_window defaults to
      // THIRTY_DAYS, and a window cannot be updated once set, so TikTok's own default is left to TikTok.
      return undefined;
    }
    if (leadCatalogDestination(b)) {
      // The catalog of a lead generic campaign's Instant Form, Website or TikTok Direct Message ad group (r25-smartplus-catalog-rest; create-upgraded-smart-lead-generic-catalog-ads, read 2026-12-05).
      await fillCatalog(plan, stage, advertiser, b, next, said);
      if (!said.length) return undefined;
      complete(plan, advertiser, {body: next});
      return {advertiser_id: advertiser, message: said.join(' ')};
    }
    if (b.promotion_type === 'WEBSITE') {
      // The catalog of a catalog campaign's ad group (r25-smartplus-catalog), then the windows of a conversion goal.
      await fillCatalog(plan, stage, advertiser, b, next, said);
      // The apps of a website and app campaign (r25-smartplus-catalog-4), after the catalog: the shape check sees the catalog that was found.
      await fillAppConfig(plan, stage, advertiser, b, next, said);
      if (['CONVERT', 'VALUE'].includes(b.optimization_goal)) await fillWindows(plan, stage, advertiser, b, next, said);
      if (!said.length) return undefined;
      complete(plan, advertiser, {body: next});
      return {advertiser_id: advertiser, message: said.join(' ')};
    }
    if (b.promotion_type !== 'APP_ANDROID' && b.promotion_type !== 'APP_IOS') return undefined;
    // A body whose goal is no app goal is refused by its own shape rules; the app list is not read for it. (CLICK is a Sales to an app catalog goal.)
    if (!['CLICK', 'INSTALL', 'IN_APP_EVENT', 'VALUE'].includes(b.optimization_goal)) return undefined;
    // The catalog of a Sales to an app campaign's ad group (r25-smartplus-catalog): first, because a CLICK app ad group is a catalog one and its shape
    // is judged with the catalog that was found (the shape check of the fill itself comes before any read).
    await fillCatalog(plan, stage, advertiser, b, next, said);
    // An app promotion catalog campaign (online-to-offline, travel) needs product_source CATALOG on its ad groups ("Required"; create-upgraded-smart-non-dc-app-o2o-catalog-ads,
    // read 2026-12-05): nobody types what the campaign row proves (r25-smartplus-catalog-3b).
    if (next.catalog_id !== undefined && next.product_source === undefined) {
      const row = await campaignRow(plan, stage, advertiser, b.campaign_id);
      if (row?.objective_type === 'APP_PROMOTION' && row.catalog_enabled === true) {
        next.product_source = 'CATALOG';
        said.push(
          'product_source CATALOG, set automatically: TikTok requires it on the ad groups of an app promotion catalog campaign (read: /v1.3/smart_plus/campaign/get/).',
        );
      }
    }
    // The shape check first (S3-3); a typed app_id of any type is the caller's, judged by the shape rule, never replaced (S2-2).
    // The attribution pair's missing half is also discovered here (a choice's next_call may set one field), so a pair with one half typed is judged with a
    // placeholder for the other; a window pair is not discovered by halves and stays whole-or-nothing.
    const halfPair = (b.app_attribution_source === undefined) !== (b.app_data_source === undefined);
    if (
      !shapeHolds(plan, next, {
        ...(b.app_id === undefined ? {app_id: '1'} : {}),
        ...(halfPair
          ? {
              app_attribution_source: b.app_attribution_source ?? 'SAN',
              app_data_source: b.app_data_source ?? 'EVENT_SDK',
            }
          : {}),
      })
    )
      return undefined;
    if (b.app_id === undefined) {
      // An iOS 14 dedicated campaign names its app (S2-1; get-upgraded-smart-campaigns returns campaign_type and app_id), so the ad group asks for nothing.
      // A regular app campaign has no app of its own (its ad groups name it): the app is the one the advertiser lists for the platform.
      const campaign = await campaignRow(plan, stage, advertiser, b.campaign_id),
        own = campaign?.campaign_type === 'IOS14_CAMPAIGN' ? asId(campaign.app_id, numericId) : undefined,
        only = own ?? (await onlyApp(plan, stage, advertiser, b.promotion_type === 'APP_ANDROID' ? 'ANDROID' : 'IOS'));
      next.app_id = only;
      said.push(
        own
          ? foundAutomatically('TikTok app', {
              id: only,
              proof: '/v1.3/smart_plus/campaign/get/ (the iOS 14 dedicated campaign’s app)',
            })
          : foundAutomatically('TikTok app', {id: only, proof: appListRoute}),
      );
      found.app = {id: only};
    }
    const app = given(next.app_id);
    const haveSource = given(b.app_attribution_source),
      haveData = given(b.app_data_source);
    // Both halves given is the caller's (typed values stay untouched); one given is narrowed by the read, so a choice's next_call may set one field.
    if (app !== undefined && (haveSource === undefined || haveData === undefined)) {
      const row = (await appRows(plan, stage, advertiser)).find(a => String(a.app_id) === app);
      if (row?.is_attribution_flex_enable === true) {
        const env = await answer(
            stage,
            listRead(plan, advertiser, 'tiktok_app_attribution_source_get', attributionRoute, {
              app_id: app,
              ...(given(b.optimization_event) ? {optimization_event: b.optimization_event} : {}),
            }),
          ),
          listed =
            env && obj(env.data) && Array.isArray(env.data.available_attribution_source_list)
              ? env.data.available_attribution_source_list.filter(
                  (o: unknown): o is JsonObject =>
                    obj(o) &&
                    typeof o.available_attribution_source === 'string' &&
                    Array.isArray(o.available_data_source),
                )
              : [],
          dataOf = (o: JsonObject) =>
            (o.available_data_source as unknown[]).filter((x): x is string => typeof x === 'string'),
          options = listed.filter(
            o =>
              (haveSource === undefined || o.available_attribution_source === haveSource) &&
              (haveData === undefined || dataOf(o).includes(String(haveData))),
          ),
          // The next_call sets the whole pair, so the shape rule ("set together") passes on the next pass.
          pair = (source: string, data: string): JsonObject => {
            const c = stage.callWith('payload.app_attribution_source', source),
              inputs = c.arguments as JsonObject,
              key = inputs.payload === undefined && inputs.body !== undefined ? 'body' : 'payload';
            return {...c, arguments: {...inputs, [key]: {...(inputs[key] as JsonObject), app_data_source: data}}};
          };
        if (options.length > 1 && haveSource === undefined)
          throw choiceRefusal(
            {
              code: 'TIKTOK_APP_ATTRIBUTION_CHOICE_REQUIRED',
              label: 'TikTok app attribution source',
              plural: 'TikTok app attribution sources',
              field: 'app_attribution_source',
            },
            options.map(o => ({id: String(o.available_attribution_source)})),
            id => {
              const o = options.find(x => x.available_attribution_source === id)!,
                data = haveData !== undefined ? String(haveData) : dataOf(o).length === 1 ? dataOf(o)[0]! : undefined;
              return data === undefined ? stage.callWith('payload.app_attribution_source', id) : pair(id, data);
            },
          );
        const only = options[0],
          sources = only ? dataOf(only) : [];
        if (only && haveData === undefined && sources.length > 1)
          throw choiceRefusal(
            {
              code: 'TIKTOK_APP_ATTRIBUTION_CHOICE_REQUIRED',
              label: 'TikTok app data source',
              plural: 'TikTok app data sources',
              field: 'app_data_source',
            },
            sources.map(id => ({id})),
            id => pair(String(only.available_attribution_source), id),
          );
        if (only && options.length === 1) {
          const source = String(only.available_attribution_source),
            data = haveData !== undefined ? String(haveData) : sources.length === 1 ? sources[0]! : undefined;
          if (data !== undefined) {
            next.app_attribution_source = source;
            next.app_data_source = data;
            said.push(
              foundAutomatically('App attribution source ' + source + ' with data source', {
                id: data,
                proof: attributionRoute,
              }),
            );
          }
        }
      }
    }
    await fillWindows(plan, stage, advertiser, b, next, said);
  } else return undefined;
  if (!said.length) return undefined;
  complete(plan, advertiser, {body: next});
  return {...found, advertiser_id: advertiser, message: said.join(' ')};
}

// ---- A custom identity: the advertiser's identity list ---------------------------------------------------------------------------

const adCreateRoute = '/v1.3/ad/create/',
  identityListRoute = '/v1.3/identity/get/',
  customIdentityType = 'CUSTOMIZED_USER';
const left = (v: unknown) => v === undefined || v === null || v === '';
/**
 * The request with `id` as the identity of every place that names a custom identity (CUSTOMIZED_USER) and leaves identity_id out: a Smart+ ad create's
 * `ad_configuration`, and each creative of a classic ad create. Undefined when the request has no such place. A typed identity_id is never replaced.
 */
function withCustomIdentity(plan: CompiledRequest, id: string): JsonObject | undefined {
  const b = plan.body,
    route = routeOf(plan);
  if (!obj(b) || plan.method !== 'POST') return undefined;
  if (route === smartAdCreateRoute) {
    const ac = b.ad_configuration;
    return obj(ac) && ac.identity_type === customIdentityType && left(ac.identity_id)
      ? {...b, ad_configuration: {...ac, identity_id: id}}
      : undefined;
  }
  if (route !== adCreateRoute || !Array.isArray(b.creatives)) return undefined;
  const wants = (c: unknown) => obj(c) && c.identity_type === customIdentityType && left(c.identity_id);
  return b.creatives.some(wants)
    ? {...b, creatives: b.creatives.map(c => (wants(c) ? {...(c as JsonObject), identity_id: id} : c))}
    : undefined;
}
/**
 * The custom identities TikTok lists for the advertiser, read just now ("Get the identity list", content_slug get-the-identity-list, v1.3: `identity_type`
 * CUSTOMIZED_USER filters; `data.identity_list[]` with `identity_id`, `identity_type`, `display_name`; `data.page_info.total_page`). One page of 100: a longer
 * list is not judged here. A read that fails, an answer in another shape, or a row AMCP cannot use (so that "exactly one" is not proved) refuses with its reason.
 */
async function customIdentities(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
): Promise<{found: {id: string; name?: string}[]; more: boolean}> {
  const said: Said = {},
    env = await answer(
      stage,
      listRead(plan, advertiser, 'tiktok_identity_get', identityListRoute, {
        identity_type: customIdentityType,
        page: 1,
        page_size: 100,
      }),
      said,
    ),
    data = env && obj(env.data) ? env.data : undefined,
    rows = data && Array.isArray(data.identity_list) ? data.identity_list : undefined;
  if (!data || !rows)
    throw refusal(
      'TikTok’s identity list for this advertiser could not be read just now (read ' +
        identityListRoute +
        '), so AMCP cannot find the custom identity. Try again, or send identity_id yourself.' +
        saidSentence(said),
      {account_id: advertiser, ...said},
    );
  const pages = obj(data.page_info) ? data.page_info.total_page : undefined,
    more = typeof pages === 'number' && pages > 1;
  const found: {id: string; name?: string}[] = [];
  let unusable = 0;
  for (const r of rows) {
    const id = obj(r) ? asId(r.identity_id, plainId) : undefined;
    // A row of another type is no custom identity (the read filters, and a row that says otherwise is not counted); one with no type or ID is not understood.
    if (obj(r) && typeof r.identity_type === 'string' && r.identity_type !== customIdentityType) continue;
    if (!obj(r) || !id) {
      unusable++;
      continue;
    }
    const name = typeof r.display_name === 'string' && r.display_name.trim() ? r.display_name.trim().slice(0, 100) : '';
    found.push({id, ...(name ? {name} : {})});
  }
  if (unusable && found.length < 2 && !more)
    throw refusal(
      'TikTok’s identity list for this advertiser holds ' +
        unusable +
        ' row(s) AMCP cannot use (read ' +
        identityListRoute +
        '), so it cannot say that the advertiser has exactly one custom identity. Send identity_id yourself.',
      {account_id: advertiser},
    );
  return {found, more};
}
/**
 * The identity of an ad under a custom identity (CUSTOMIZED_USER) that names none (owner 2026-12-01: nobody types what the API proves; the finding of the
 * TikTok Smart+ creative review, 2026-12-06). A Smart+ ad create (`ad_configuration`) and a classic ad create (each creative) are completed with the one custom
 * identity TikTok lists for the advertiser, read just now, which is the proof. Several: a choice of only those (TIKTOK_IDENTITY_CHOICE_REQUIRED, each with the
 * call that sends it); none: what TikTok lacks. An identity_id the caller gave is never touched, and a Smart+ body that its shape rules refuse sends no
 * request here (they refuse it afterwards). Edits need none: an edit restates the identity the ad holds from its live read.
 */
async function fillCustomIdentity(
  plan: CompiledRequest,
  stage: ResolveStage,
  advertiser: string,
): Promise<JsonObject | undefined> {
  const probe = withCustomIdentity(plan, '1'),
    smart = routeOf(plan) === smartAdCreateRoute;
  if (!probe) return undefined;
  if (smart && !shapeHolds(plan, plan.body as JsonObject, {ad_configuration: probe.ad_configuration})) return undefined;
  const {found: listed, more} = await customIdentities(plan, stage, advertiser),
    field = smart ? 'ad_configuration' : 'creatives';
  // More than one page of identities is a choice too (owner-side review, 2026-12-07): the first page is the candidates, and the longer list is said.
  if (listed.length > 1 || (more && listed.length)) {
    const choice = choiceRefusal(
      {
        code: 'TIKTOK_IDENTITY_CHOICE_REQUIRED',
        label: 'TikTok custom identity',
        plural: 'TikTok custom identities',
        field: smart ? 'ad_configuration.identity_id' : 'creatives.identity_id',
      },
      listed,
      id => stage.callWith('payload.' + field, withCustomIdentity(plan, id)![field]),
    );
    throw more
      ? new MirrorError(
          choice.code,
          'This advertiser holds more than one page of custom identities (read ' +
            identityListRoute +
            '), so AMCP cannot choose one. Send identity_id; details.candidates lists the first page only. ' +
            choice.message,
          choice.details,
          choice.status,
        )
      : choice;
  }
  const only = listed[0];
  if (more || !only)
    throw refusal(
      more
        ? 'This advertiser holds more than one page of custom identities (read ' +
            identityListRoute +
            ') and AMCP can use none on the first page, so it cannot choose one. Send identity_id yourself.'
        : 'TikTok lists no custom identity (CUSTOMIZED_USER) for this advertiser (read ' +
            identityListRoute +
            '). Create one with a reviewed tiktok_identity_create write, or send identity_id yourself (a Spark Ads identity, TT_USER or BC_AUTH_TT, is another identity_type).',
      {account_id: advertiser},
    );
  complete(plan, advertiser, {body: withCustomIdentity(plan, only.id)!});
  return {
    advertiser_id: advertiser,
    identity: {...only, identity_type: customIdentityType},
    message: foundAutomatically('TikTok custom identity', {id: only.id, proof: identityListRoute}),
  };
}

// ---- The hook, the scope check and the words -----------------------------------------------------------------------------------

/**
 * What a request leaves out that the login's attachments settle (the hook of `ResourceBindingHooks.resolve`, after the Business Center's): the
 * identity and store of an ads preview, a GMV Max store and the store or identity of the two qualified reads that an attachment admits, and
 * the pixel of a catalog event source's bind. Undefined for any other request. Prepare and native reads only, as the Business Center's.
 */
export async function resolveTiktokAttached(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (plan.gateway !== gateway || (plan.origin && plan.origin !== origin)) return undefined;
  const advertiser = given(plan.accountId);
  if (!advertiser) return undefined;
  const route = routeOf(plan);
  if (tiktokPreviewRoute(plan) === 'ads_preview') return completePreview(plan, stage, advertiser);
  if (plan.method === 'GET' && plan.readOnly && route === storeAuthorizationRoute)
    return admitStore(plan, stage, advertiser);
  if (plan.method === 'GET' && plan.readOnly && route === musicAuthorizationRoute)
    return admitIdentity(plan, stage, advertiser);
  if (plan.method === 'POST' && route === eventSourceBindRoute) return chooseEventSource(plan, stage);
  if (plan.method === 'POST' && (route === smartAdgroupCreateRoute || route === smartCampaignCreateRoute)) {
    // The key goes in first: the shape check before every discovery read refuses a create without it.
    const key = fillRequestId(plan, advertiser, stage.reviewId),
      app = await fillApp(plan, stage, advertiser);
    if (!key) return app;
    return {
      ...app,
      advertiser_id: advertiser,
      request_id: {value: key.value},
      message: [key.message, app?.message].filter(m => typeof m === 'string').join(' '),
    };
  }
  // The two campaign copy task creates require the key too (r25-m4b-smartcopy): the same fill, with no discovery read of its own.
  if (plan.method === 'POST' && keyedCopyRoutes.has(route)) {
    const key = fillRequestId(plan, advertiser, stage.reviewId);
    return key ? {advertiser_id: advertiser, request_id: {value: key.value}, message: key.message} : undefined;
  }
  if (plan.method === 'POST' && route === adCreateRoute) return fillCustomIdentity(plan, stage, advertiser);
  if (plan.method === 'POST' && route === smartAdCreateRoute) {
    // The identity goes in first: the product set's shape check judges the body with it.
    const identity = await fillCustomIdentity(plan, stage, advertiser),
      set = await fillProductSet(plan, stage, advertiser);
    if (identity && set) return {...identity, ...set, message: identity.message + ' ' + set.message};
    return set ?? identity;
  }
  return undefined;
}
/** Whether this qualified read carries the mark of a store or identity that was just proved for exactly the ones it names. */
export function tiktokAttachedAdmits(p: CompiledRequest): boolean {
  const m = p.tiktokAttachedProof;
  if (!m) return false;
  return m.kind === 'identity'
    ? routeOf(p) === musicAuthorizationRoute &&
        p.query.identity_id === m.identity_id &&
        p.query.identity_type === m.identity_type
    : routeOf(p) === storeAuthorizationRoute &&
        p.query.store_id === m.store_id &&
        p.query.store_authorized_bc_id === m.store_authorized_bc_id;
}
/**
 * What TikTok lacks when a qualified read of a store or an identity is refused (r25-auto-tiktok, row 44): not "an administrator must bind". An
 * exact resource binding stays an override. The other qualified reads (a TikTok account's `business_id`, a messaging account) have no such list:
 * they keep their own sentence.
 */
export function tiktokQualifiedRefusal(route: string): string | undefined {
  if (route === storeAuthorizationRoute)
    return 'TikTok’s store lists for this advertiser, read just now, do not show AMCP that this store and this Business Center belong to it, so AMCP does not read the store’s exclusive authorization. Leave store_id and store_authorized_bc_id out and AMCP uses the one store TikTok lists for the advertiser (the website lists them under Stores after a Sync); an administrator may also provision an exact resource binding for this read as an override.';
  if (route === musicAuthorizationRoute)
    return 'TikTok’s identity list for this advertiser, read just now, does not show AMCP that this identity of this type belongs to it, so AMCP does not read its music authorization. Name an identity the advertiser lists (the website lists them under Identities after a Sync); an administrator may also provision an exact resource binding for this read as an override.';
  return undefined;
}
