import {MirrorError} from './errors.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * LinkedIn's read-only fields of the three entities under an ad account, one list each (r25-m13-x-linkedin, L4-22). They were one mixed list of "system"
 * fields inside the campaign clone (src/linkedin-campaign-clone.ts, which now takes them from here), and a direct create or update that carried one passed
 * AMCP's review and failed at LinkedIn as "Platform returned HTTP 4xx". Sources: Microsoft Learn, "Create and manage campaign groups / campaigns / creatives"
 * (view li-lms-2026-11, read 2026-12-08; docs/records/X-LINKEDIN-M13-PIN-2026-12-08.md pins each page's date):
 *   - campaign groups: `id`, `backfilled`, `servingStatuses`, `allowedCampaignTypes`, `test` and `accountInfo` are read-only; `changeAuditStamps` is in the
 *     response only;
 *   - campaigns: `servingStatuses`, `test`, `accountInfo`, `campaignGroupInfo` and `associatedEntityInfo` are read-only; `id`, `changeAuditStamps` and `version`
 *     are in sample responses only and `versionTag` is system-managed;
 *   - creatives: `account`, `id`, `isServing`, `review` and `metadata` are read-only; the audit fields and `servingHoldReasons` are in the response only, and the
 *     update list names none of them.
 * A field the pages do not list for an entity but that another entity's row carries (`isTest`, a creative's `isServing` on a campaign, ...) is `uncertain` for it.
 */
export type LinkedinEntity = 'adCampaignGroups' | 'adCampaigns' | 'creatives';
const entities: readonly LinkedinEntity[] = ['adCampaignGroups', 'adCampaigns', 'creatives'];
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/** What LinkedIn sets itself, by entity: a create or update that carries one has it left out, and the review says so (`withoutLinkedinReadOnly`). */
export const linkedinReadOnly: Readonly<Record<LinkedinEntity, readonly string[]>> = Object.freeze({
  adCampaignGroups: Object.freeze([
    'id',
    'backfilled',
    'servingStatuses',
    'allowedCampaignTypes',
    'test',
    'accountInfo',
    'changeAuditStamps',
  ]),
  adCampaigns: Object.freeze([
    'id',
    'servingStatuses',
    'test',
    'accountInfo',
    'campaignGroupInfo',
    'associatedEntityInfo',
    'changeAuditStamps',
    'version',
    'versionTag',
  ]),
  creatives: Object.freeze([
    'id',
    'account',
    'isServing',
    'review',
    'metadata',
    'servingHoldReasons',
    'createdAt',
    'createdBy',
    'lastModifiedAt',
    'lastModifiedBy',
  ]),
});
/** The fields a write names itself, which the clone sets for each entity it creates: they are writable, never read-only. */
export const linkedinSetFields: readonly string[] = Object.freeze([
  'account',
  'campaignGroup',
  'campaign',
  'name',
  'status',
  'intendedStatus',
]);
/** Fields the clone's old list held as system fields; the ones an entity's page does not list as its own are uncertain for it (see the header). */
const legacySystem = [
  'id',
  'accountInfo',
  'backfilled',
  'servingStatuses',
  'test',
  'allowedCampaignTypes',
  'campaignGroupInfo',
  'associatedEntityInfo',
  'version',
  'versionTag',
  'isTest',
  'isServing',
  'review',
  'createdAt',
  'createdBy',
  'lastModifiedAt',
  'lastModifiedBy',
  'servingHoldReasons',
  'changeAuditStamps',
];
/** Fields that look like LinkedIn's own but that the entity's page does not list: a write that carries one is refused, with the request without it. */
export const linkedinUncertain: Readonly<Record<LinkedinEntity, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    entities.map(e => [e, Object.freeze(legacySystem.filter(f => !linkedinReadOnly[e].includes(f)))]),
  ) as Record<LinkedinEntity, readonly string[]>,
);
/** Every field of an entity's row that is not a field to copy (the campaign clone reports what it leaves out beyond these). */
export const linkedinSystemFields = (entity: LinkedinEntity): string[] => [
  ...linkedinReadOnly[entity],
  ...linkedinUncertain[entity],
  ...linkedinSetFields,
];

const route = /^\/rest\/adAccounts\/[^/]+\/(adCampaignGroups|adCampaigns|creatives)(\/[^/]+)?$/;
/** The values of a route's `{name}` segments in its path, decoded: the `path_params` of the call that sends it. */
function pathParams(plan: CompiledRequest): JsonObject | undefined {
  const template = (plan.pathTemplate ?? '').split('/'),
    path = plan.path.split('/');
  if (template.length !== path.length) return undefined;
  const params: JsonObject = {};
  template.forEach((part, i) => {
    const name = /^\{(.+)\}$/.exec(part)?.[1];
    if (name !== undefined) params[name] = decodeURIComponent(path[i]!);
  });
  return Object.keys(params).length ? params : undefined;
}
const without = (fields: JsonObject, left: readonly string[]): JsonObject =>
  Object.fromEntries(Object.entries(fields).filter(([k]) => !left.includes(k)));

/**
 * A LinkedIn create or update of a campaign group, campaign or creative, without the fields LinkedIn sets itself (r25-m13-x-linkedin, L4-22): the compile hook
 * `withoutReadOnly` (src/compiler.ts, after the plain update is made a native patch), so the body the review shows and the person approves is the body that is
 * sent. The fields left out are named in `strippedFields` (the review's `stripped_fields`) and in a warning, and the read-back compares the body that was sent.
 * A field that looks like LinkedIn's but is not listed for that entity (`linkedinUncertain`) is not guessed at: the write is refused, with `suggested_request`,
 * the call without it. An update left with nothing to change is refused. Undefined when the request is no create or update of those entities, or carries none.
 */
export function withoutLinkedinReadOnly(plan: CompiledRequest): CompiledRequest | undefined {
  const match = plan.method === 'POST' ? route.exec(plan.path) : null,
    body = plan.body;
  if (!match || !object(body)) return undefined;
  const entity = match[1] as LinkedinEntity,
    update = match[2] !== undefined,
    // An update is a native patch by now: its `$set` names the fields.
    patch = update && object(body.patch) ? body.patch : undefined,
    fields = update ? (patch && object(patch.$set) ? patch.$set : undefined) : body;
  if (!fields) return undefined;
  const keys = Object.keys(fields),
    readOnly = keys.filter(k => linkedinReadOnly[entity].includes(k)),
    uncertain = keys.filter(k => linkedinUncertain[entity].includes(k));
  if (!readOnly.length && !uncertain.length) return undefined;
  const kept = without(fields, [...readOnly, ...uncertain]),
    request = (payload: JsonObject) => {
      const params = pathParams(plan);
      return {
        action: plan.action,
        account_id: plan.accountId,
        ...(update && params ? {path_params: params} : {}),
        ...(update ? {restli_method: 'PARTIAL_UPDATE'} : {}),
        payload,
      };
    };
  if (uncertain.length)
    throw new MirrorError(
      'INVALID_PARAMETER',
      uncertain.join(', ') +
        (uncertain.length > 1 ? ' are' : ' is') +
        ' not a documented field of ' +
        entity +
        ' that a write may carry, and AMCP cannot tell whether LinkedIn sets ' +
        (uncertain.length > 1 ? 'them' : 'it') +
        ' itself. Send the request without ' +
        (uncertain.length > 1 ? 'them' : 'it') +
        ' (suggested_request).',
      {
        field: uncertain[0]!,
        fields: uncertain,
        suggested_request: request(update ? {patch: {...patch, $set: kept}} : kept),
      },
    );
  if (update && !Object.keys(kept).length && !(Array.isArray(patch?.$delete) && patch.$delete.length))
    throw new MirrorError(
      'INVALID_PARAMETER',
      'Every field of this update is one LinkedIn sets itself (' +
        readOnly.join(', ') +
        '), so it would change nothing. Name a field to change.',
      {field: readOnly[0]!, fields: readOnly},
    );
  return {
    ...plan,
    body: update ? {...body, patch: {...patch, $set: kept}} : kept,
    strippedFields: readOnly,
    warnings: [
      ...plan.warnings,
      'Left out of the request, because LinkedIn sets ' +
        (readOnly.length > 1 ? 'them' : 'it') +
        ' itself: ' +
        readOnly.join(', ') +
        '. The body shown is the body sent.',
    ],
  };
}
