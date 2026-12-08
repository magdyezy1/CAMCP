import {familyCodeError} from './family-kit.js';
import {violationSet} from './violation-set.js';
import {object} from './write-common.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * What a raw ad squad create can get wrong without Snapchat refusing it (R2.5 M13; L4-33 and L4-34 of the Round 2.5 audit, lane L4): a placement left to
 * Snapchat, and SKAdNetwork settings that are not Snapchat's. The create is POST /v1/campaigns/{campaign_id}/adsquads with the records under `adsquads`.
 *
 * skadnetwork_properties is checked against what Snapchat's Ad Squads reference documents for it: https://developers.snap.com/api/marketing-api/Ads-API/ad-squads,
 * its SKAdNetwork section (the attributes row `skadnetwork_properties.status` and the create and update examples), read 2026-12-08. The page shows no
 * revision date; its newest SKAdNetwork note is dated December 2025. It lists no keys as such: they are those of that row and those examples.
 *  - `enroll_action` (OPT_IN or OPT_OUT; opting in is possible at creation only) and `enable_skoverlay` (true, in the create example with SKOverlay) go in a create;
 *  - `ecid_enroll_action` (DETACH or ATTACH) goes in an update of an enrolled ad squad;
 *  - `status` (ENROLLED, NEVER_ENROLLED, WITHDRAWN) and `ecid_enrollment_status` (DETACHED, ATTACHED) are only returned.
 * A key outside these five is refused. The three a create does not send are left to Snapchat, since a record copied from a read still holds `status`.
 * The page's other rules for an enrolled ad squad (iOS devices only, event_sources holding the Snap App ID, no APP_REENGAGE_OPEN or APP_REENGAGE_PURCHASE
 * goal, no MIN_ROAS or TARGET_COST bid strategy) are not checked here.
 */
const refuse = familyCodeError('INVALID_SNAPCHAT_AD_SQUAD');
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const skadnetworkKeys = ['enroll_action', 'enable_skoverlay', 'ecid_enroll_action', 'status', 'ecid_enrollment_status'];
const enrollActions = ['OPT_IN', 'OPT_OUT'];
const shortKey = (k: string) => (k.length > 40 ? k.slice(0, 40) + '...' : k);

/** The ad squad records of a create; none for any other request. */
function createdSquads(plan: CompiledRequest): JsonObject[] {
  const rows =
    plan.method === 'POST' && /^\/v1\/campaigns\/[^/]+\/adsquads$/.test(plan.path)
      ? object(plan.body).adsquads
      : undefined;
  return Array.isArray(rows) ? rows.map(row => object(row)) : [];
}

/** The rules of a create's SKAdNetwork settings, judged together with the rest of the request's (src/violation-set.ts): an object of Snapchat's keys and values. */
export function assertSnapSquadCreate(plan: CompiledRequest): void {
  const set = violationSet('INVALID_SNAPCHAT_AD_SQUAD');
  createdSquads(plan).forEach((row, i) => {
    if (!Object.hasOwn(row, 'skadnetwork_properties')) return;
    const field = 'adsquads[' + i + '].skadnetwork_properties',
      props = row.skadnetwork_properties;
    if (!isObject(props)) {
      set.rule(field, () => refuse(field + ' holds the ad squad’s SKAdNetwork settings as an object.', {field}));
      return;
    }
    set.rule(field, () => {
      const undocumented = Object.keys(props).filter(k => !skadnetworkKeys.includes(k));
      if (undocumented.length)
        refuse(
          field +
            ' holds ' +
            undocumented.slice(0, 5).map(shortKey).join(', ') +
            (undocumented.length > 5 ? ' and ' + (undocumented.length - 5) + ' more' : '') +
            ', which Snapchat does not document for it. Snapchat documents ' +
            skadnetworkKeys.join(', ') +
            '; a create sends enroll_action (OPT_IN to enroll) and enable_skoverlay (true or false).',
          {field, unknown_keys: undocumented.slice(0, 20).map(shortKey), allowed_keys: skadnetworkKeys},
        );
    });
    set.rule(field + '.enroll_action', () => {
      if (props.enroll_action !== undefined && !enrollActions.includes(props.enroll_action))
        refuse(field + '.enroll_action is OPT_IN or OPT_OUT.', {field: field + '.enroll_action'});
    });
    set.rule(field + '.enable_skoverlay', () => {
      if (props.enable_skoverlay !== undefined && typeof props.enable_skoverlay !== 'boolean')
        refuse(field + '.enable_skoverlay is true or false.', {field: field + '.enable_skoverlay'});
    });
  });
  set.done();
}

/**
 * What Snapchat's answer to a create shows of the skadnetwork_properties it was sent, in the answer's own shape (the reference's create examples, read
 * 2026-12-08): enroll_action OPT_IN comes back as status ENROLLED, enable_skoverlay as sent. `shown` is that part; `hidden` names the keys no answer is
 * documented to show (an OPT_OUT, ecid_enroll_action, anything else), which cannot be compared.
 */
export function skadnetworkEcho(sent: unknown): {shown: JsonObject; hidden: string[]} {
  const shown: JsonObject = {},
    hidden: string[] = [];
  for (const [key, value] of Object.entries(isObject(sent) ? sent : {}))
    if (key === 'enroll_action' && value === 'OPT_IN') shown.status = 'ENROLLED';
    else if (key === 'enable_skoverlay') shown[key] = value;
    else hidden.push('skadnetwork_properties.' + key);
  return {shown, hidden};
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
