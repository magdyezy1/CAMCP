import {MirrorError} from './errors.js';
import {attachedMissing, chooseCandidate, foundAutomatically, type AttachedCandidate} from './attached-candidates.js';
import {stateReadOf} from './family-kit.js';
import {nativeParameterKey} from './parameter-key.js';
import type {ArgumentsStage, ResolveStage} from './provider-adapter.js';
import {readRedditProfiles} from './reddit-creative-writes.js';
import {redditPostCreation} from './reddit-post-creation.js';
import {redditWriteKind} from './reddit-writes.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * What Reddit's own lists let AMCP find for an ad account instead of asking for it (r25-auto-xrg; owner 2026-12-01: "everything should be automated
 * and seamless", and the lead's decisions of 2026-12-02). The rule is the one of `src/attached-candidates.ts`: a value a write leaves out is filled when
 * the login's attachments hold exactly one candidate for the ad account; several are a choice of only those; none says what Reddit lacks; a value the
 * caller gave is never touched (not even `null`, which is Reddit's own "none" for a campaign's funding instrument). A campaign's funding instrument is
 * the one exception to the refusals: Reddit does not require it (it uses the ad account's default), so only exactly one is filled and nothing is ever refused.
 *
 * A stored attachment only CHOOSES. Nothing is proved here: the review's own reads, which run after this and again at execute, are the proof, and each
 * refuses what Reddit no longer lists: the complete profile list and its "one unambiguous author" check (src/reddit-creative-writes.ts), the ad account's
 * pixel list (`REDDIT_PIXEL_NOT_IN_ACCOUNT`) and the funding instrument's own read (`STATE_TARGET_MISMATCH`, src/reddit-writes.ts).
 *
 * It names no other client's data: the candidates are the rows whose parent is the request's ad account, as this actor sees it.
 */
const gateway = 'reddit_native_action',
  origin = 'https://ads-api.reddit.com';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const named = (c: AttachedCandidate) => ({id: c.id, ...(c.name ? {name: c.name} : {})});

const pixelLacks =
  'Reddit lists no conversion pixel for this ad account (its pixel list), and Reddit requires one for every ad group and CBO campaign. Create a pixel in Reddit Events Manager and associate it with the ad account, then Sync the login in Connections; or send conversion_pixel_id yourself.';
const profileLacks =
  'Reddit lists no profile for this ad account (its profile list), so there is no author to publish the post as. Associate a profile with the ad account in Reddit Ads Manager, then Sync the login in Connections; or send profile_id yourself.';
/** What a review says of a campaign that names no funding instrument and for which AMCP found none to name (the lead's decision of 2026-12-02). */
const defaultInstrument =
  'This campaign names no funding instrument, so Reddit uses the ad account’s default funding instrument.';

/**
 * What an ad group, a CBO campaign or a campaign leaves out that the ad account's lists settle: its conversion pixel (an ad group and a CBO campaign need
 * one) and a campaign's funding instrument; and the author of a post whose profile `completeRedditArguments` chose. Completes `plan` in place with new
 * objects (the caller's own are never changed) and says what it found, or refuses; undefined for any other request. Prepare only, before the request is
 * checked (the hook of `AutomaticHooks.resolve`).
 */
export async function resolveRedditAttached(
  plan: CompiledRequest,
  stage: ResolveStage,
): Promise<JsonObject | undefined> {
  if (plan.gateway !== gateway || plan.method !== 'POST' || (plan.origin && plan.origin !== origin)) return undefined;
  const creation = redditPostCreation(plan);
  if (creation) return confirmAuthor(plan, stage, creation.profileId);
  const route = redditWriteKind(plan),
    body = plan.body;
  if (!route?.create || (route.kind !== 'ad_groups' && route.kind !== 'campaigns')) return undefined;
  // A body that is not the native {data:{...}} is left to the shape check, which refuses it.
  if (!obj(body) || !obj(body.data) || !plan.accountId) return undefined;
  const data = body.data,
    wantsPixel =
      data.conversion_pixel_id === undefined &&
      (route.kind === 'ad_groups' || data.is_campaign_budget_optimization === true),
    // A campaign's funding instrument is optional in the pinned v3 schema, and `null` is Reddit's own "none": only a value left out is filled.
    wantsFunding = route.kind === 'campaigns' && data.funding_instrument_id === undefined;
  if (!wantsPixel && !wantsFunding) return undefined;
  const next: JsonObject = {...data},
    said: string[] = [],
    found: JsonObject = {};
  if (wantsPixel) {
    const got = chooseCandidate(
      stage.attached('pixels'),
      () => true,
      {code: 'REDDIT_PIXEL_CHOICE_REQUIRED', label: 'Reddit pixel', field: 'conversion_pixel_id'},
      named,
      id => stage.callWith('payload.data', {...data, conversion_pixel_id: id}),
    );
    // Required by Reddit: nothing found is a refusal that says why (the shape check would refuse it too, without saying what Reddit lacks).
    if (!('candidate' in got))
      throw new MirrorError(
        'INVALID_REDDIT_MUTATION',
        attachedMissing(got.state, 'Reddit pixel', pixelLacks, got.reasons),
        {
          field: 'conversion_pixel_id',
        },
      );
    next.conversion_pixel_id = got.candidate.id;
    said.push(foundAutomatically('Reddit pixel', got.candidate));
    found.pixel = named(got.candidate);
  }
  if (wantsFunding) {
    // Only an instrument that can serve and is not past its end time (the attachment's `able_to_fund`) is a candidate. A campaign is never refused for
    // this field (the lead, 2026-12-02): Reddit takes it only when present and uses the ad account's default funding instrument otherwise, so nothing
    // here may be a choice. Exactly one on a list read to its end, which Reddit still returns and says can serve just now (`stillServes`), is filled and
    // said; several, none, a list never read, one that did not finish and an attachment that no longer holds leave it out as it was accepted before,
    // and the review says in one sentence what Reddit then does.
    const lookup = stage.attached('funding_instruments'),
      usable = lookup.candidates.filter(c => c.facts?.able_to_fund === 'true'),
      only = usable.length === 1 && lookup.state === 'read' ? usable[0] : undefined;
    if (only && (await stillServes(plan, stage, only.id))) {
      next.funding_instrument_id = only.id;
      said.push(foundAutomatically('Reddit funding instrument', only));
      found.funding_instrument = named(only);
    } else if (!plan.warnings.includes(defaultInstrument)) plan.warnings = [...plan.warnings, defaultInstrument];
  }
  if (!said.length) return undefined;
  plan.body = {...body, data: next};
  return {...found, message: said.join(' ')};
}

/**
 * Whether Reddit still returns this instrument for the ad account and says it can serve, read just now as the review reads an instrument it is named
 * (src/reddit-writes.ts; `mode=ALL` returns one that cannot serve too, so the read tells which). A campaign is never refused for an instrument it did
 * not name, so an attachment that no longer holds, or a read Reddit failed, only means that nothing is filled. A refusal of AMCP's own around the read
 * (the actor, the grants, the scope guard) is never swallowed. Nothing of the answer is kept: only whether it names this instrument.
 */
async function stillServes(plan: CompiledRequest, stage: ResolveStage, id: string): Promise<boolean> {
  const read = stateReadOf(
    plan,
    'AMCP_REDDIT_FUNDING_READ',
    '/api/v3/ad_accounts/' + plan.accountId + '/funding_instruments',
    {
      funding_instrument_ids: id,
      mode: 'ALL',
    },
  );
  try {
    const answer = await stage.open(read)(read),
      d = answer.data,
      row = obj(d) && Array.isArray(d.data) && d.data.length === 1 ? d.data[0] : undefined;
    return (
      answer.status === 200 &&
      obj(row) &&
      row.id === id &&
      (row.ad_account_id === undefined || row.ad_account_id === plan.accountId) &&
      row.is_servable === true
    );
  } catch (e) {
    // Reddit's own refusal carries the HTTP status the transport recorded, and a lost request is UPSTREAM_UNAVAILABLE.
    if (e instanceof MirrorError && (e.details.http_status !== undefined || e.code === 'UPSTREAM_UNAVAILABLE'))
      return false;
    throw e;
  }
}

// ---- A post's author: the profile in the path ---------------------------------------------------------------------------------

/**
 * The profile `completeRedditArguments` chose, proved by the list Reddit gives for the ad account, read again just now through the review's reader:
 * it must still name the profile. The scope guard then learns that list as it does from a native read of it, because the path of a post names the
 * profile and no ad account, so the guard finds a profile's ownership only in a list read that named it; a stored attachment cannot give it, a live
 * read can. The review's complete profile list proves the author again, at prepare and at execute. A profile the caller typed is none of this: it is
 * left to the checks it always had.
 */
async function confirmAuthor(
  plan: CompiledRequest,
  stage: ResolveStage,
  profile: string,
): Promise<JsonObject | undefined> {
  const earlier = stage.earlier?.profile;
  if (!obj(earlier) || earlier.id !== profile || !plan.accountId || !stage.observe) return undefined;
  // Reddit lists at most 100 profiles a page (its pinned OpenAPI: a page.size above it is its own 400), so the list is read 100 at a time through the review's own
  // reader of it, which follows its pages to the end and refuses more than 1,000 profiles (src/reddit-creative-writes.ts; r25-auto-finish, item 7).
  const read = stateReadOf(plan, 'AMCP_REDDIT_PROFILE_LIST', '/api/v3/ad_accounts/' + plan.accountId + '/profiles', {
      'page.size': 100,
    }),
    answer = await readRedditProfiles({...read, redditProfilesState: true}, stage.open(read)),
    d = answer.data,
    rows = obj(d) && Array.isArray(d.amcpRedditProfiles) ? d.amcpRedditProfiles : [];
  if (!(
    answer.status === 200 &&
    rows.some(p => obj(p) && p.id === profile && (p.ad_account_id === undefined || p.ad_account_id === plan.accountId))
  ))
    throw new MirrorError(
      'INVALID_REDDIT_MUTATION',
      'Reddit did not confirm profile ' +
        profile +
        ' for this ad account just now (its profile list), so AMCP does not use the one it had attached. Sync the login in Connections, then try again.',
      {field: 'profile_id', remedy_class: 'provider_read'},
    );
  // The scope guard learns every profile the list named, from every page, as it does from a native read of the list.
  stage.observe(read, {data: rows});
  return undefined;
}

/** The creates of a post, whose path names the profile that publishes it. */
const postOperation = 'reddit_post_ops',
  postActions = ['CREATE_POST', 'CREATE_STRUCTURED_POST_JOB'];
/** The values a call gives a native parameter under any spelling of its name (`profile_id`, `profileId`), as the compiler reads them: none empty. */
function given(native: JsonObject, names: readonly string[]): unknown[] {
  const keys = new Set(names.map(nativeParameterKey));
  return [native, native.params, native.path_params].filter(obj).flatMap(bag =>
    Object.entries(bag)
      .filter(([k, v]) => keys.has(nativeParameterKey(k)) && v !== undefined && v !== null && v !== '')
      .map(([, v]) => v),
  );
}

/**
 * The post author a create leaves out (`params.profile_id`), which the compiler needs to build the path: the one profile Reddit lists for the call's ad
 * account, filled before the call is compiled (several: a choice; none or never read: what Reddit lacks, under the compiler's own code). The ad account
 * is the call's own `account_id` (or `ad_account_id`); a call that names none, or two that disagree, is left to the compiler and the scope check. A
 * profile the caller names is never touched. Nothing is read: the review's complete profile list proves the author, at prepare and at execute.
 */
export function completeRedditArguments(
  args: JsonObject,
  stage: ArgumentsStage,
): {arguments: JsonObject; found: JsonObject} | undefined {
  const native = args.arguments;
  if (args.operation !== postOperation || !obj(native) || !postActions.includes(native.action)) return undefined;
  if (given(native, ['profile_id']).length) return undefined;
  const accounts = [...new Set(given(native, ['account_id', 'ad_account_id']).map(String))];
  if (accounts.length !== 1) return undefined;
  const got = chooseCandidate(
    stage.attached(accounts[0]!, 'profiles'),
    () => true,
    {code: 'REDDIT_PROFILE_CHOICE_REQUIRED', label: 'Reddit profile', field: 'profile_id'},
    named,
    id => stage.callWith('profile_id', id),
  );
  if (!('candidate' in got))
    throw new MirrorError(
      'MISSING_PARAMETER',
      attachedMissing(got.state, 'Reddit profile', profileLacks, got.reasons),
      {
        parameter: 'profile_id',
      },
    );
  return {
    arguments: {
      ...args,
      arguments: {...native, params: {...(obj(native.params) ? native.params : {}), profile_id: got.candidate.id}},
    },
    found: {profile: named(got.candidate), message: foundAutomatically('Reddit profile', got.candidate)},
  };
}
