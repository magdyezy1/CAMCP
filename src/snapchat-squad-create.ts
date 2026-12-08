import {familyCodeError} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {object} from './write-common.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * What a raw ad squad create can get wrong without Snapchat refusing it (R2.5 M13; L4-33 and L4-34 of the Round 2.5 audit, lane L4): a placement left to
 * Snapchat, and SKAdNetwork settings it may ignore. The create is POST /v1/campaigns/{campaign_id}/adsquads with the records under `adsquads`.
 *
 * Not done here, on purpose: refusing a key of `skadnetwork_properties` that Snapchat's own field list does not name (the brief asks for it, naming the
 * allowed keys). No such list is in this repository and the documentation page was not read for this package, so only the shape every reading shares is
 * enforced (an object); the list is a follow-up that needs its source and date pinned here.
 */
const refuse = familyCodeError('INVALID_SNAPCHAT_AD_SQUAD');
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/** The ad squad records of a create; none for any other request. */
function createdSquads(plan: CompiledRequest): JsonObject[] {
  const rows =
    plan.method === 'POST' && /^\/v1\/campaigns\/[^/]+\/adsquads$/.test(plan.path)
      ? object(plan.body).adsquads
      : undefined;
  return Array.isArray(rows) ? rows.map(row => object(row)) : [];
}

/** The rules of a create's SKAdNetwork settings, judged together with the rest of the request's (src/violation-set.ts): an object, nothing else. */
export function assertSnapSquadCreate(plan: CompiledRequest): void {
  const set = violationSet('INVALID_SNAPCHAT_AD_SQUAD');
  createdSquads(plan).forEach((row, i) => {
    const field = 'adsquads[' + i + '].skadnetwork_properties';
    if (Object.hasOwn(row, 'skadnetwork_properties'))
      set.rule(field, () => {
        if (!isObject(row.skadnetwork_properties))
          refuse(field + ' holds the ad squad’s SKAdNetwork settings as an object.', {field});
      });
  });
  set.done();
}

/**
 * An app goal (APP_INSTALLS, APP_PURCHASE and the like) with no device target that leaves iOS out: the ad squad SKAdNetwork settings are meant for, as far
 * as AMCP can tell. Whether Snapchat uses them anywhere else is not established ("the semantics need a live check", L4-34), so an ad squad outside this
 * shape is warned about, never refused.
 */
function iosAppInstall(row: JsonObject): boolean {
  if (typeof row.optimization_goal !== 'string' || !row.optimization_goal.startsWith('APP_')) return false;
  const devices = object(row.targeting).devices;
  return (
    !Array.isArray(devices) ||
    !devices.length ||
    devices.some(d => {
      const os = object(d).os_type;
      return os === undefined || String(os).toLowerCase() === 'ios';
    })
  );
}

/**
 * What prepare says of a create that is valid but may not do what its author expects: one notice for each (`effect`, `reason`, and `next_action` where
 * a step remedies it), which the review shows beside its other reasons. They ask for no flag: nothing here is refused or held back.
 */
export function snapchatSquadCreateNotices(plan: CompiledRequest): JsonObject[] {
  const rows = createdSquads(plan),
    where = (found: number[]) =>
      rows.length > 1 ? ' This is so for ' + found.map(i => 'adsquads[' + i + ']').join(', ') + '.' : '',
    unplaced = rows.flatMap((row, i) => (isObject(row.placement_v2) ? [] : [i])),
    skadnetwork = rows.flatMap((row, i) => (isObject(row.skadnetwork_properties) && !iosAppInstall(row) ? [i] : []));
  return [
    ...(unplaced.length
      ? [
          {
            effect: 'placement_default',
            reason:
              'Snapchat applies its default placement to an ad squad created without placement_v2, and the placement cannot be changed with a PATCH afterwards.' +
              where(unplaced),
            next_action:
              'To choose the placement, prepare the create again with placement_v2 on the ad squad; {config: "AUTOMATIC"} states Snapchat’s automatic placement explicitly.',
          },
        ]
      : []),
    ...(skadnetwork.length
      ? [
          {
            effect: 'skadnetwork_may_be_ignored',
            reason:
              'Snapchat may ignore skadnetwork_properties on an ad squad that is not an iOS app-install ad squad (an APP_ optimization goal, and iOS among its devices); it is sent as written.' +
              where(skadnetwork),
          },
        ]
      : []),
  ];
}
