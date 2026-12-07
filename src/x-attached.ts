import {MirrorError} from './errors.js';
import {
  attachedCandidates,
  attachedMissing,
  chooseCandidate,
  choiceRefusal,
  foundAutomatically,
  type AttachedCandidate,
} from './attached-candidates.js';
import {stateReadOf} from './family-kit.js';
import type {ResolveStage} from './provider-adapter.js';
import type {Store} from './store.js';
import type {Actor, CompiledRequest, Connection, JsonObject} from './types.js';
import {xCampaignCreate, xEntityBatchKind} from './x-entity-batches.js';
import {xCatalogKind} from './x-product-catalogs.js';
import {xCreativeKind} from './x-creative-writes.js';
import {xDraftKind} from './x-draft-writes.js';
import {xScheduledKind} from './x-scheduled-tweets.js';

/**
 * What X's own lists let AMCP find for an ad account instead of asking for it (r25-auto-xrg; owner 2026-12-01: "everything should be automated and
 * seamless", and the lead's decisions of 2026-12-02). The rule is the one of `src/attached-candidates.ts`: a value a write leaves out is filled when the
 * login's attachments hold exactly one candidate for the ad account; several are a choice of only those; none says what X lacks; a value the caller gave
 * is never touched.
 *
 * A stored attachment only CHOOSES. The funding instrument and the promotable user are proved by the reads the review makes at prepare and again at
 * execute (src/x-entity-batches.ts: the instrument is read, is the account's and `able_to_fund`; src/x-product-catalogs.ts: the account's FULL promotable
 * users). A website tag has no such read, so it is proved here, by X's own list read just now (the review is frozen with it).
 *
 * Funding instruments are billing data: the attachments hold an instrument's ID, type, currency and whether it can fund, nothing else, and nothing else
 * can appear in a sentence, a choice or the answer below.
 *
 * It names no other client's data: the candidates are the rows whose parent is the request's ad account, as this actor sees it.
 */
const gateway = 'x_ads_native_action',
  origin = 'https://ads-api.x.com';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const named = (c: AttachedCandidate) => ({id: c.id, ...(c.name ? {name: c.name} : {})});

const fundingNone =
  'X lists no funding instrument that can fund a campaign for this ad account (its funding instrument list: one that is deleted, cancelled, past its end time or unable to fund is not one). Add one or make one active in X Ads Manager, then Sync the login in Connections';
const fundingLacks = fundingNone + '; or send funding_instrument_id yourself.';
const userLacks =
  'X lists no FULL promotable user for this ad account (its promotable user list), and a catalog belongs to one. Ask the account’s administrator to give the account a FULL promotable user in X Ads Manager, then Sync the login in Connections; or send user_id yourself.';
const tagRead = 'GET /12/accounts/{account_id}/website_tags';

/** An operation of a batch that creates, and its parameters. */
const creates = (op: unknown): op is {operation_type: 'Create'; params: JsonObject} =>
  obj(op) && op.operation_type === 'Create' && obj(op.params);
/** The batch with `field` set to `value` in every create that `left` selects (new objects; the caller's own are never changed). */
const fill = (ops: unknown[], left: (op: JsonObject) => boolean, field: string, value: string) =>
  ops.map(op => (creates(op) && left(op.params) ? {...op, params: {...op.params, [field]: value}} : op));

/**
 * What a campaign batch, the one create of a campaign, a line item batch and a catalog create leave out that the ad account's lists settle: a campaign's
 * funding instrument, a line item's website tag where its goal needs a website conversion, and a catalog's promotable user. Completes `plan` in place and
 * says what it found, or refuses; undefined for any other request. Prepare only, before the request is checked (the hook of `AutomaticHooks.resolve`).
 */
export async function resolveXAttached(plan: CompiledRequest, stage: ResolveStage): Promise<JsonObject | undefined> {
  if (plan.gateway !== gateway || plan.method !== 'POST' || (plan.origin !== undefined && plan.origin !== origin))
    return undefined;
  if (!plan.accountId) return undefined;
  const batch = xEntityBatchKind(plan);
  if (batch === 'campaigns') return fundingInstrument(plan, stage);
  if (batch === 'line_items') return websiteTag(plan, stage);
  if (xCatalogKind(plan) === 'create') return promotableUser(plan, stage);
  if (xCampaignCreate(plan)) return singleFundingInstrument(plan, stage);
  const author = authorRefusal(plan);
  if (author) return promotableUser(plan, stage, 'as_user_id', author, authorLacks);
  return undefined;
}

// ---- The funding instrument of the one create of a campaign ------------------------------------------------------------------------

/**
 * `POST /12/accounts/{account_id}/campaigns` is a campaign batch of one, and X requires its funding instrument just as it does there (r25-auto-finish, item 6;
 * lead, 2026-12-02): the same candidates (the ad account's instruments that can fund, never judged by their status, which X keeps ACTIVE after an instrument
 * has ended), the same choice (`X_FUNDING_INSTRUMENT_CHOICE_REQUIRED`) and the same sentence of what X lacks, here under `FUNDING_INSTRUMENT_REQUIRED`, the
 * code the generic workflow already gives for it. The field is the body's, where the one create carries it (a reviewed write takes no query, and X reads a POST's
 * parameters from its form body), and a value the caller gave is never touched. The review then proves the instrument, a typed one too, as a batch's does
 * (`xCampaignCreateSnapshots`): X's own read of it, the account's and able to fund, at prepare and again at execute.
 */
function singleFundingInstrument(plan: CompiledRequest, stage: ResolveStage): JsonObject | undefined {
  const body = plan.body;
  if (!obj(body) || body.funding_instrument_id !== undefined) return undefined;
  const got = chooseCandidate(
    stage.attached('funding_instruments'),
    c => c.facts?.able_to_fund === 'true',
    {code: 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', label: 'X funding instrument', field: 'funding_instrument_id'},
    named,
    id => stage.callWith('payload', {...body, funding_instrument_id: id}),
  );
  if (!('candidate' in got))
    throw new MirrorError(
      'FUNDING_INSTRUMENT_REQUIRED',
      attachedMissing(got.state, 'X funding instrument', fundingLacks, got.reasons),
      {
        field: 'funding_instrument_id',
      },
    );
  plan.body = {...body, funding_instrument_id: got.candidate.id};
  return {
    funding_instrument: named(got.candidate),
    message: foundAutomatically('X funding instrument', got.candidate),
  };
}

// ---- A campaign's funding instrument -------------------------------------------------------------------------------------------

function fundingInstrument(plan: CompiledRequest, stage: ResolveStage): JsonObject | undefined {
  const ops = Array.isArray(plan.body) ? (plan.body as unknown[]) : undefined,
    left = (p: JsonObject) => p.funding_instrument_id === undefined;
  if (!ops || !ops.some(op => creates(op) && left(op.params))) return undefined;
  const got = chooseCandidate(
    stage.attached('funding_instruments'),
    c => c.facts?.able_to_fund === 'true',
    {code: 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', label: 'X funding instrument', field: 'funding_instrument_id'},
    named,
    id => stage.callWith('payload', fill(ops, left, 'funding_instrument_id', id)),
  );
  // Required by X: nothing found is a refusal that says why (the batch's shape check would refuse it too, without saying what X lacks).
  if (!('candidate' in got))
    throw new MirrorError(
      'INVALID_X_ENTITY_BATCH',
      attachedMissing(got.state, 'X funding instrument', fundingLacks, got.reasons),
      {
        field: 'funding_instrument_id',
      },
    );
  plan.body = fill(ops, left, 'funding_instrument_id', got.candidate.id);
  return {
    funding_instrument: named(got.candidate),
    message: foundAutomatically('X funding instrument', got.candidate),
  };
}

// ---- A line item's website tag ----------------------------------------------------------------------------------------------------

/** The goal or objective that measures website conversions: the one value AMCP's contract knows (src/x-entity-batches.ts; X's pinned objectives do not list it). */
const conversion = 'WEBSITE_CONVERSIONS';

async function websiteTag(plan: CompiledRequest, stage: ResolveStage): Promise<JsonObject | undefined> {
  const ops = Array.isArray(plan.body) ? (plan.body as unknown[]) : undefined,
    left = (p: JsonObject) =>
      p.primary_web_event_tag === undefined && (p.goal === conversion || p.objective === conversion);
  if (!ops || !ops.some(op => creates(op) && left(op.params))) return undefined;
  const got = chooseCandidate(
    stage.attached('pixels'),
    () => true,
    {code: 'X_WEBSITE_TAG_CHOICE_REQUIRED', label: 'X website tag', field: 'primary_web_event_tag'},
    named,
    id => stage.callWith('payload', fill(ops, left, 'primary_web_event_tag', id)),
  );
  // Optional in AMCP's contract and decided by X: none found, a list never read or one that did not finish leaves the request as it is.
  if (!('candidate' in got)) return undefined;
  // No review read proves a tag, so X's own list, read just now through the review's reader, must still name it.
  const read = stateReadOf(plan, 'AMCP_X_WEBSITE_TAG_READ', '/12/accounts/' + plan.accountId + '/website_tags', {
      count: 200,
    }),
    answer = await stage.open(read)(read),
    d = answer.data,
    rows = answer.status === 200 && obj(d) && Array.isArray(d.data) ? (d.data as unknown[]) : undefined;
  if (!rows?.some(r => obj(r) && String(r.id) === got.candidate.id && r.deleted !== true))
    throw new MirrorError(
      'INVALID_X_ENTITY_BATCH',
      'X did not confirm website tag ' +
        got.candidate.id +
        ' for this ad account just now (read ' +
        tagRead +
        '), so AMCP does not use the one it had attached. Sync the login in Connections, then try again.',
      {field: 'primary_web_event_tag', remedy_class: 'provider_read'},
    );
  plan.body = fill(ops, left, 'primary_web_event_tag', got.candidate.id);
  return {website_tag: named(got.candidate), message: foundAutomatically('X website tag', got.candidate)};
}

// ---- A catalog's promotable user -------------------------------------------------------------------------------------------------

/**
 * The catalog's `user_id` is the numeric X user ID of a FULL promotable user of the ad account (`user_id` of the row, not its own `id`: what the catalog
 * write validates as a numeric ID and what src/x-catalogs.ts reads from the same list). The review's own read of the account's FULL promotable users proves it.
 */
const userOf = (c: AttachedCandidate) => c.facts?.user_id;
function promotableUser(
  plan: CompiledRequest,
  stage: ResolveStage,
  field = 'user_id',
  code = 'INVALID_X_CATALOG',
  lacks = userLacks,
): JsonObject | undefined {
  const body = plan.body;
  if (!obj(body) || body[field] !== undefined) return undefined;
  const got = chooseCandidate(
    stage.attached('profiles'),
    c => userOf(c) !== undefined && c.facts?.promotable_user_type === 'FULL',
    {code: 'X_PROMOTABLE_USER_CHOICE_REQUIRED', label: 'X promotable user', field},
    c => ({id: userOf(c)!}),
    id => stage.callWith('payload.' + field, id),
  );
  if (!('candidate' in got))
    throw new MirrorError(code, attachedMissing(got.state, 'X promotable user', lacks, got.reasons), {field});
  const user = userOf(got.candidate)!;
  plan.body = {...body, [field]: user};
  return {
    promotable_user: {id: user},
    message: foundAutomatically('X promotable user', {id: user, proof: got.candidate.proof}),
  };
}
/**
 * The author of a Tweet, a draft or a scheduled Tweet that names none (r25-identity-fill; owner 2026-12-01: nobody types what the API proves). `as_user_id` is a
 * FULL promotable user of the ad account, the same list as a catalog's `user_id` above; each of these three creates reads that list at prepare and again at
 * execute and refuses an author that is not one (src/x-creative-writes.ts, src/x-draft-writes.ts, src/x-scheduled-tweets.ts), which is the proof.
 */
const authorLacks =
  'X lists no FULL promotable user for this ad account (its promotable user list), and a Tweet is posted as one. Ask the account’s administrator to give the account a FULL promotable user in X Ads Manager, then Sync the login in Connections; or send as_user_id yourself.';
const authorRefusal = (plan: CompiledRequest) =>
  xCreativeKind(plan) === 'tweet_create'
    ? 'INVALID_X_CREATIVE'
    : xDraftKind(plan) === 'create'
      ? 'INVALID_X_DRAFT'
      : xScheduledKind(plan) === 'create'
        ? 'INVALID_X_SCHEDULED_TWEET'
        : undefined;

// ---- The generic create_campaign workflow's funding instrument ------------------------------------------------------------------------

/**
 * The generic `create_campaign` workflow (src/workflows.ts) refuses a campaign that names no `funding_instrument_id` (`FUNDING_INSTRUMENT_REQUIRED`). It
 * compiles from the call alone and reads nothing from X, so no read of an instrument proves one chosen for the caller: nothing is filled, not even the only one
 * there is (r25-auto-finish, owner 2026-12-02). The refusal lists the funding instruments the login attached to the ad account that can fund, as this actor
 * sees them (their ID and a name made of type and currency; never a description, limit or amount, which the attachment does not hold), one call each that
 * repeats the workflow with that instrument (`X_FUNDING_INSTRUMENT_CHOICE_REQUIRED`). None attached, or a list not read to its end, keeps the refusal and says what X
 * lacks or that the list is not read. No single login for this account, as this actor sees them, leaves the refusal as it was: nothing is listed.
 */
export function xWorkflowRefusal(
  refusal: MirrorError,
  args: JsonObject,
  store: Store,
  actor: Actor,
): MirrorError | undefined {
  const account = typeof args.account_id === 'string' ? args.account_id : undefined;
  if (refusal.code !== 'FUNDING_INSTRUMENT_REQUIRED' || !account) return undefined;
  let login: Connection;
  try {
    login = store.resolveConnection(actor, gateway, account);
  } catch {
    return undefined;
  }
  const lookup = attachedCandidates(store, actor, {
      connection_id: login.id,
      account_id: account,
      kind: 'funding_instruments',
    }),
    // A list the run did not read to its end names no instrument here: the count of this sentence would be a guess, and nothing proves one later.
    rows = lookup.state === 'read' ? lookup.candidates.filter(c => c.facts?.able_to_fund === 'true') : [];
  if (!rows.length)
    return new MirrorError(
      refusal.code,
      refusal.message + ' ' + attachedMissing(lookup.state, 'X funding instrument', fundingNone + '.', lookup.reasons),
      refusal.details,
      refusal.status,
    );
  const form = obj(args.platform_form_data) ? args.platform_form_data : {},
    choice = choiceRefusal(
      {code: 'X_FUNDING_INSTRUMENT_CHOICE_REQUIRED', label: 'X funding instrument', field: 'funding_instrument_id'},
      rows.map(named),
      id => ({
        tool: 'amcp_native_action',
        arguments: {
          operation: 'create_campaign',
          arguments: {...args, platform_form_data: {...form, funding_instrument_id: id}},
        },
      }),
    );
  return new MirrorError(
    choice.code,
    'This ad account lists ' +
      rows.length +
      (rows.length === 1 ? ' funding instrument' : ' funding instruments') +
      ' that can fund a campaign. This workflow reads nothing from X that would prove one, so AMCP chooses none for you, even when there is only one. Send one as funding_instrument_id in platform_form_data; details.candidates lists only these, each with the call that sends it.',
    choice.details,
    choice.status,
  );
}
