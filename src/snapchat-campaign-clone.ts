import {MirrorError} from './errors.js';
import type {Actor, JsonObject} from './types.js';
import {obj, type ToolCall} from './workspace-core.js';
import {pick, read, unpicked, type Step} from './campaign-clone-core.js';
import {snapchatPixelNotOwned, snapchatPixelRows} from './snapchat-pixel-ownership.js';

// Snapchat's campaign clone, its adapter's `campaign.clone` (ARC-01 phase B, wave 4c: moved verbatim from
// src/campaign-clone.ts, which keeps the checks every clone passes and the spec's changes).
// Snapchat: fields the repository's fixtures and families send on create.
const snapCampaignFields = [
  'name',
  'ad_account_id',
  'start_time',
  'end_time',
  'buy_model',
  'objective_v2_properties',
  'daily_budget_micro',
  'lifetime_spend_cap_micro',
];
const snapSquadFields = [
  'name',
  'type',
  'status',
  'targeting',
  'billing_event',
  'bid_strategy',
  'bid_micro',
  'daily_budget_micro',
  'lifetime_budget_micro',
  'optimization_goal',
  'pixel_id',
  'start_time',
  'end_time',
  'delivery_constraint',
  'pacing_type',
  'child_ad_type',
];
const snapAdFields = ['name', 'type', 'creative_id'];
const snapSystem = [
  'id',
  'created_at',
  'updated_at',
  'status',
  'campaign_id',
  'ad_squad_id',
  'ad_account_id',
  'delivery_status',
  'creation_state',
  'review_status',
  'review_status_reasons',
  'effective_status',
  'placement',
];
// A child keeps ACTIVE or PAUSED; any other state (a deleted one, say) is created PAUSED.
const snapStatus = (row: JsonObject) => (row.status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED');
/** The records of a Snapchat list answer, unwrapped from {sub_request_status, <singular>: {...}}. */
const rows = (d: unknown, kind: string) =>
  ((obj(d) && Array.isArray(d[kind]) ? d[kind] : []) as JsonObject[]).map(w => w?.[kind.slice(0, -1)] ?? w).filter(obj);
/**
 * Whether the caller's `changes` already settle `field` of the ad squad step `sid` (a set of it or of what holds it, or a drop of the step): the clone
 * then leaves the field to the caller, so that what it says of its own choices is true of the plan that is saved.
 */
function settled(changes: unknown, sid: string, field: string): boolean {
  const c = obj(changes) ? changes : {},
    at = '/payload/adsquads/0/' + field;
  return (
    (Array.isArray(c.drop) && c.drop.includes(sid)) ||
    (Array.isArray(c.set) &&
      c.set.some(
        s =>
          obj(s) && s.step_id === sid && typeof s.path === 'string' && (s.path === at || at.startsWith(s.path + '/')),
      ))
  );
}
/**
 * The pixels the source's ad squads name that this ad account does not own (R2.5 M13, L4-36: Snapchat refuses such a squad with E2405, but only when it is
 * written). Each is replaced by the one pixel the account owns with the same name, and the clone says so; with none or several, or a name that cannot be
 * read, the clone refuses and names the owned pixels: it never chooses between pixels. The name of a pixel the account does not own is read from its
 * organization's pixel list (the account's own read names the organization). Account and organization pixel lists that cannot be read change nothing
 * of the first and refuse the second: each squad create checks its pixel again when it is prepared. Returns the owned pixel of each replaced step.
 */
async function ownedPixels(call: ToolCall, actor: Actor, base: JsonObject, judged: {sid: string; pixel: string}[]) {
  const out = {pixels: new Map<string, string>(), notes: [] as string[]};
  if (!judged.length) return out;
  // A read that fails is no answer; it never fails the clone.
  const asked = async <T>(input: JsonObject, use: (answer: unknown) => T): Promise<T | undefined> => {
    try {
      return use(await read(call, actor, 'snapchat_native_action', {...base, ...input}));
    } catch (e) {
      if (!(e instanceof MirrorError)) throw e;
      return undefined;
    }
  };
  const owned = await asked({action: 'snapchat_pixel_list', aggregate_pages: true}, snapchatPixelRows);
  if (!owned || owned.some(p => typeof p.id !== 'string')) return out;
  const ownedIds = owned.map(p => p.id as string),
    foreign = [...new Set(judged.map(j => j.pixel).filter(id => !ownedIds.includes(id)))];
  if (!foreign.length) return out;
  const organization = await asked(
      {action: 'snapchat_account_get', path_params: {ad_account_id: base.account_id}},
      answer => rows(answer, 'adaccounts')[0]?.organization_id,
    ),
    named =
      typeof organization === 'string'
        ? await asked(
            {
              action: 'snapchat_organizations_organization_id_pixels_get',
              path_params: {organization_id: organization},
              aggregate_pages: true,
            },
            snapchatPixelRows,
          )
        : undefined,
    unresolved: string[] = [];
  for (const id of foreign) {
    const name = named?.find(p => p.id === id)?.name,
      same = typeof name === 'string' ? owned.filter(p => p.name === name) : [];
    if (same.length !== 1) {
      unresolved.push(id);
      continue;
    }
    const steps = judged.filter(j => j.pixel === id).map(j => j.sid);
    for (const sid of steps) out.pixels.set(sid, same[0]!.id as string);
    out.notes.push(
      steps.join(', ') +
        (steps.length === 1 ? ' uses' : ' use') +
        ' the pixel "' +
        String(name).slice(0, 80) +
        '" (' +
        same[0]!.id +
        ') of this ad account, the one it owns with the name of the source pixel ' +
        id +
        ', which it does not own. Change it with changes.set of /payload/adsquads/0/pixel_id.',
    );
  }
  if (unresolved.length) {
    const steps = judged.filter(j => unresolved.includes(j.pixel)).map(j => j.sid);
    throw snapchatPixelNotOwned(unresolved, ownedIds, {
      steps,
      next_action:
        'Name an owned pixel for ' +
        steps.join(', ') +
        ' with changes.set ({step_id, path: "/payload/adsquads/0/pixel_id", value: <an owned pixel id>} for each), or leave the step out with changes.drop. A clone never chooses a pixel by itself: a pixel is replaced only by the one owned pixel that has its name.',
    });
  }
  return out;
}
export async function snapchatClone(call: ToolCall, actor: Actor, input: JsonObject) {
  const base = {connection_id: input.connection_id, account_id: input.account_id},
    id = String(input.source.campaign_id);
  const campaign = rows(
    await read(call, actor, 'snapchat_native_action', {...base, action: 'snapchat_campaign_list', result_ids: [id]}),
    'campaigns',
  )[0];
  if (!campaign)
    throw new MirrorError('CLONE_SOURCE_NOT_FOUND', 'Campaign ' + id + ' is not in this ad account’s campaign list.', {
      field: 'source.campaign_id',
    });
  const squads = rows(
      await read(call, actor, 'snapchat_native_action', {
        ...base,
        action: 'snapchat_adsquad_list',
        aggregate_pages: true,
      }),
      'adsquads',
    ).filter(s => s.campaign_id === id),
    squadIds = new Set(squads.map(s => s.id)),
    ads = rows(
      await read(call, actor, 'snapchat_native_action', {...base, action: 'snapchat_ad_list', aggregate_pages: true}),
      'ads',
    ).filter(a => squadIds.has(a.ad_squad_id));
  const step = (sid: string, args: JsonObject, depends: string[] = []): Step => ({
    id: sid,
    kind: 'write',
    gateway: 'snapchat_native_action',
    connection_id: input.connection_id,
    account_id: input.account_id,
    arguments: args,
    depends_on: depends,
  });
  const campaignRef = {$ref: 'campaign#/data/campaigns/0/campaign/id'};
  const steps: Step[] = [
    step('campaign', {
      action: 'snapchat_campaign_create',
      payload: {
        campaigns: [
          {...pick(campaign, snapCampaignFields), ad_account_id: input.account_id, name: input.name, status: 'PAUSED'},
        ],
      },
    }),
  ];
  const notCopied: JsonObject[] = [],
    notes: string[] = [];
  const note = (entity: string, fields: string[]) => {
    if (fields.length) notCopied.push({entity, fields});
  };
  note('campaign', unpicked(campaign, snapCampaignFields, snapSystem));
  const sidOf = (i: number) => 'squad_' + (i + 1),
    // A pixel the caller's changes settle is the caller's (L4-36); every other pixel is the account's or is refused here.
    owned = await ownedPixels(
      call,
      actor,
      base,
      squads.flatMap((s, i) =>
        typeof s.pixel_id === 'string' && !settled(input.changes, sidOf(i), 'pixel_id')
          ? [{sid: sidOf(i), pixel: s.pixel_id}]
          : [],
      ),
    ),
    automatic: string[] = [];
  squads.forEach((s, i) => {
    const sid = sidOf(i),
      // Snapchat's GET never returns placement_v2 (L4-30, L4-33): where the read has none, the copy says AUTOMATIC explicitly, as the clone discloses below,
      // unless the caller's changes settle it. A placement the read does return is copied as it is.
      placement: JsonObject = obj(s.placement_v2)
        ? {placement_v2: s.placement_v2}
        : settled(input.changes, sid, 'placement_v2')
          ? {}
          : {placement_v2: {config: 'AUTOMATIC'}};
    if (placement.placement_v2 && !obj(s.placement_v2)) automatic.push(sid);
    steps.push(
      step(
        sid,
        {
          action: 'snapchat_adsquad_create',
          path_params: {campaign_id: campaignRef},
          payload: {
            adsquads: [
              {
                ...pick(s, snapSquadFields),
                ...(owned.pixels.has(sid) ? {pixel_id: owned.pixels.get(sid)} : {}),
                ...placement,
                campaign_id: campaignRef,
                status: snapStatus(s),
              },
            ],
          },
        },
        ['campaign'],
      ),
    );
    // Snapchat never returns placement_v2 on GET: the clone uses AUTOMATIC unless changes set it (said in the notes).
    note(sid, [
      ...unpicked(s, [...snapSquadFields, 'placement_v2'], snapSystem),
      ...(obj(s.placement_v2) ? [] : ['placement_v2 (never readable)']),
    ]);
    const squadRef = {$ref: sid + '#/data/adsquads/0/adsquad/id'},
      own = ads.filter(a => a.ad_squad_id === s.id);
    if (!own.length) return;
    // One step for the squad's ads: a list longer than 25 is reviewed in parts behind one approval.
    steps.push(
      step(
        sid + '_ads',
        {
          action: 'snapchat_ad_create',
          path_params: {ad_squad_id: squadRef},
          payload: {ads: own.map(a => ({...pick(a, snapAdFields), ad_squad_id: squadRef, status: snapStatus(a)}))},
        },
        [sid],
      ),
    );
    note(sid + '_ads', [...new Set(own.flatMap(a => unpicked(a, snapAdFields, snapSystem)))]);
  });
  notes.push(...owned.notes);
  if (automatic.length)
    notes.push(
      automatic.join(', ') +
        (automatic.length === 1 ? ' is' : ' are') +
        ' created with placement_v2 {config: "AUTOMATIC"} set explicitly: Snapchat never returns an ad squad’s placement, so the source’s cannot be copied, and a placement cannot be changed with a PATCH afterwards. To use another, set it with changes.set of /payload/adsquads/0/placement_v2.',
    );
  return {
    steps,
    notCopied,
    source: {campaign_id: id, ad_squads: squads.length, ads: ads.length},
    ...(notes.length ? {notes} : {}),
  };
}
