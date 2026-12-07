import type {ReviewedFamily} from './reviewed-family.js';
import type {CompiledRequest, JsonObject} from './types.js';
import type {CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';
import {normalizeAccount} from './account-id.js';
import {defineFamily, fail} from './family-kit.js';
import {tiktokPixelEventTermsSentence} from './tiktok-pixel-events.js';
import {
  body,
  catalogFamily,
  invalid,
  namedCreated,
  obj,
  same,
  unverified,
  type Role,
  type Route,
} from './tiktok-catalog-kit.js';

/**
 * Creating, changing and deleting TikTok offline event sets (r25-tiktok-offline-writes; owner scope: the Offline Events
 * Management scope was approved 2026-12-07). Pages read 2026-12-07 on business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - create-an-offline-event-set: POST /v1.3/offline/create/ `advertiser_id`, `name` (required, 40 characters, never one another
 *    set uses), `description`, `auto_tracking` (boolean: campaigns created afterwards under the advertiser use the set for
 *    tracking and attribution; at most 10 auto-tracking sets per advertiser). The answer carries `event_set_id`.
 *  - update-an-offline-event-set: POST /v1.3/offline/update/ `advertiser_id`, `event_set_id` (required), `name` and
 *    `auto_tracking`; the description cannot be changed. The answer echoes the set (advertiser_id, event_set_id, name,
 *    description, auto_tracking, create_time, update_time).
 *  - delete-an-offline-event-set: POST /v1.3/offline/delete/ `advertiser_id`, `event_set_id`; `data` is empty.
 *  - get-offline-event-sets: GET /v1.3/offline/get/ -> `data.event_set_list[]` (`advertiser_id`, `event_set_id`, `name`,
 *    `description`, `auto_tracking`, `create_time`, `update_time`), filters `event_set_ids` and `name`, no paging fields.
 * AMCP reads the advertiser's whole list (it is not paged), which proves a set belongs to the advertiser, finds a name another
 * set holds and counts the auto-tracking sets. None of the three spends money, starts delivery or changes a campaign.
 * Left out on purpose: /offline/track/ and /offline/batch/ (they send events about people; src/reviewed-routes.ts keeps them blocked).
 */
const code = 'INVALID_TIKTOK_OFFLINE_EVENT_SET',
  source = 'https://business-api.tiktok.com/portal/docs/',
  listPath = '/v1.3/offline/get/',
  listAction = 'tiktok_offline_get',
  nameLimit = 40,
  autoTrackingLimit = 10;
const setId = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const nameOk = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && [...v].length <= nameLimit;
const query = (c: JsonObject) => ({advertiser_id: String(c.account)});

type Row = {event_set_id: string; name: string | null; description: string | null; auto_tracking: boolean | null};
/** The advertiser's sets from `data.event_set_list`; a row without an ID, or no list, is not a verified state. */
function rowsOf(data: JsonObject): Row[] {
  const list = data.list ?? data.event_set_list;
  if (!Array.isArray(list)) unverified('TikTok did not list the offline event sets.');
  const rows = (list as unknown[]).map(r => {
    if (!obj(r) || !setId(String(r.event_set_id ?? ''))) unverified('An offline event set row is malformed.');
    return {
      event_set_id: String(r.event_set_id),
      name: typeof r.name === 'string' ? r.name : null,
      description: typeof r.description === 'string' ? r.description : null,
      auto_tracking: typeof r.auto_tracking === 'boolean' ? r.auto_tracking : null,
    };
  });
  if (new Set(rows.map(r => r.event_set_id)).size !== rows.length)
    unverified('TikTok listed an offline event set twice.');
  return rows.sort((a, b) => a.event_set_id.localeCompare(b.event_set_id));
}
const autoCount = (rows: Row[]) => rows.filter(r => r.auto_tracking === true).length;
// The list answer has no paging fields, so the kit's unpaged read hands the whole `data` to the projection; `list` is the paged spelling.
const roles: Record<string, Role> = {
  // The create's state: every set (names and IDs of the advertiser, and how many track automatically).
  sets: {
    path: listPath,
    action: listAction,
    query,
    project(data) {
      const rows = rowsOf(data);
      return {
        sets: rows.map(r => ({event_set_id: r.event_set_id, name: r.name, auto_tracking: r.auto_tracking})),
        auto_tracking_count: autoCount(rows),
      };
    },
  },
  // An update's or delete's state: the target, a set of the requested new name that is not it, and the auto-tracking count.
  set: {
    path: listPath,
    action: listAction,
    query,
    project(data, c) {
      const rows = rowsOf(data),
        row = rows.find(r => r.event_set_id === c.set),
        taken =
          typeof c.name === 'string' ? rows.find(r => r.event_set_id !== c.set && same(r.name, c.name)) : undefined;
      return {
        set: row ? {present: true, ...row} : {present: false, event_set_id: c.set},
        name_taken_by: taken?.event_set_id ?? null,
        auto_tracking_count: autoCount(rows),
      };
    },
  },
  // The read-backs project exactly the facts their route expects.
  set_after: {
    path: listPath,
    action: listAction,
    query,
    project(data, c) {
      const row = rowsOf(data).find(r => r.event_set_id === c.set);
      if (!row) return {set: {present: false}};
      return {
        set: {
          present: true,
          ...(c.name ? {name: row.name} : {}),
          ...(c.auto ? {auto_tracking: row.auto_tracking} : {}),
        },
      };
    },
  },
  created: {
    path: listPath,
    action: listAction,
    query,
    project(data, c) {
      const before = c.before as string[];
      const made = rowsOf(data).filter(
        r => same(r.name, c.name) && !before.includes(r.event_set_id) && (!c.id || r.event_set_id === c.id),
      );
      return {created: {count: made.length}};
    },
  },
};
const setOf = (states: JsonObject[]) => {
  const s = states[0]?.set;
  if (!obj(s)) unverified('Missing verified offline event set state.');
  return s;
};
const absent = (b: JsonObject): never =>
  fail(
    'STATE_NOT_FOUND',
    'Offline event set ' + b.event_set_id + ' is not an offline event set of the selected advertiser.',
    {
      event_set_id: b.event_set_id,
    },
  );
const limitReached = (): never =>
  invalid(
    code,
    'auto_tracking',
    'The advertiser already has ' +
      autoTrackingLimit +
      ' offline event sets with auto_tracking on, the most TikTok allows. Turn it off on one first.',
  );
const common = {
  provider: 'tiktok',
  scope: 'offline_event_set',
  may_affect_serving: false,
  terms: tiktokPixelEventTermsSentence,
};
const noSpend = 'It spends no money, starts no delivery and changes no campaign, ad group or ad.';
const autoTrackingNote =
  'auto_tracking true makes campaigns created afterwards under this advertiser use the set for tracking and attribution.';
const targets = (b: JsonObject, states: JsonObject[]) => {
  const s = states[0]?.set;
  return [{id: String(b.event_set_id), ...(obj(s) && typeof s.name === 'string' ? {name: s.name} : {})}];
};

const routes: Record<string, Route> = {
  '/v1.3/offline/create/': {
    kind: 'create',
    operation: 'create',
    entity: 'offline event set',
    allowed: ['advertiser_id', 'name', 'description', 'auto_tracking'],
    check(b) {
      if (!nameOk(b.name)) invalid(code, 'name', 'name is required: 1 to ' + nameLimit + ' characters.');
      if (b.description !== undefined && typeof b.description !== 'string')
        invalid(code, 'description', 'description must be text.');
      if (b.auto_tracking !== undefined && typeof b.auto_tracking !== 'boolean')
        invalid(code, 'auto_tracking', 'auto_tracking must be true or false.');
    },
    reads: b => [{role: 'sets', ctx: {account: b.advertiser_id}}],
    prerequisites(b, states) {
      const sets = states[0]?.sets;
      if (!Array.isArray(sets)) unverified('Missing verified offline event set state.');
      const taken = (sets as JsonObject[]).find(s => same(s.name, b.name));
      if (taken)
        fail(
          'CONFIGURATION_EXISTS',
          'The advertiser already has an offline event set named "' +
            String(taken.name) +
            '" (' +
            taken.event_set_id +
            '). Reuse it or choose another name.',
          {event_set_id: taken.event_set_id},
        );
      if (b.auto_tracking === true && Number(states[0]?.auto_tracking_count) >= autoTrackingLimit) limitReached();
    },
    impact: (b, states) => ({
      ...common,
      operation: 'create',
      name: b.name,
      description: b.description ?? null,
      auto_tracking: b.auto_tracking ?? null,
      existing_offline_event_sets: Array.isArray(states[0]?.sets) ? (states[0]!.sets as unknown[]).length : null,
      effect:
        'Creates an offline event set for the advertiser: a place for in-store or offline conversion events to be reported to later. ' +
        noSpend +
        (b.auto_tracking === true ? ' ' + autoTrackingNote : ''),
      verification: 'Lists the offline event sets again and expects one new set with this name.',
      source: source + 'create-an-offline-event-set/v1.3',
    }),
    outcome: (_b, d) => d.event_set_id === undefined || setId(String(d.event_set_id)),
    verification(b, receipt, before) {
      const ids = Array.isArray(before[0]?.sets)
          ? (before[0]!.sets as JsonObject[]).map(s => String(s.event_set_id))
          : [],
        id = receipt.event_set_id;
      if (id !== undefined && !setId(String(id)))
        fail('VERIFICATION_UNSUPPORTED', 'The creation receipt names no valid offline event set.');
      return [
        {
          role: 'created',
          ctx: {account: b.advertiser_id, name: b.name, before: ids, ...(id !== undefined ? {id: String(id)} : {})},
          expected: {created: {count: 1}},
          id: 'offline event set "' + b.name + '"',
        },
      ];
    },
  },
  '/v1.3/offline/update/': {
    kind: 'update',
    operation: 'update',
    entity: 'offline event set',
    allowed: ['advertiser_id', 'event_set_id', 'name', 'auto_tracking'],
    check(b) {
      if (!setId(b.event_set_id))
        invalid(code, 'event_set_id', 'event_set_id must be the numeric event_set_id from /offline/get/.');
      if (b.name === undefined && b.auto_tracking === undefined)
        invalid(code, 'name', 'An update changes name, auto_tracking or both (the description cannot be changed).');
      if (b.name !== undefined && !nameOk(b.name))
        invalid(code, 'name', 'name must be 1 to ' + nameLimit + ' characters.');
      if (b.auto_tracking !== undefined && typeof b.auto_tracking !== 'boolean')
        invalid(code, 'auto_tracking', 'auto_tracking must be true or false.');
    },
    reads: b => [{role: 'set', ctx: {account: b.advertiser_id, set: b.event_set_id, name: b.name ?? null}}],
    prerequisites(b, states) {
      const s = setOf(states);
      if (s.present !== true) absent(b);
      const renames = b.name !== undefined && s.name !== b.name,
        toggles = b.auto_tracking !== undefined && s.auto_tracking !== b.auto_tracking;
      if (!renames && !toggles)
        invalid(
          code,
          'name',
          'Offline event set ' + b.event_set_id + ' already has this name and auto_tracking setting.',
        );
      if (renames && states[0]?.name_taken_by)
        fail(
          'CONFIGURATION_EXISTS',
          'The advertiser already has an offline event set named "' + b.name + '" (' + states[0].name_taken_by + ').',
          {event_set_id: states[0].name_taken_by},
        );
      if (toggles && b.auto_tracking === true && Number(states[0]?.auto_tracking_count) >= autoTrackingLimit)
        limitReached();
    },
    impact: (b, states) => ({
      ...common,
      operation: 'update',
      offline_event_set: states[0]?.set ?? null,
      new_name: b.name ?? null,
      new_auto_tracking: b.auto_tracking ?? null,
      effect:
        'Changes the offline event set’s name, its auto_tracking setting or both; its description and the events already reported to it are unchanged. ' +
        noSpend +
        (b.auto_tracking === true ? ' ' + autoTrackingNote : ''),
      verification: 'Lists the offline event sets again and compares the changed fields.',
      source: source + 'update-an-offline-event-set/v1.3',
    }),
    outcome: (b, d) => d.event_set_id === undefined || String(d.event_set_id) === b.event_set_id,
    targets,
    verification: b => [
      {
        role: 'set_after',
        ctx: {
          account: b.advertiser_id,
          set: b.event_set_id,
          name: b.name !== undefined,
          auto: b.auto_tracking !== undefined,
        },
        expected: {
          set: {
            present: true,
            ...(b.name !== undefined ? {name: b.name} : {}),
            ...(b.auto_tracking !== undefined ? {auto_tracking: b.auto_tracking} : {}),
          },
        },
        id: 'offline event set ' + b.event_set_id,
      },
    ],
  },
  '/v1.3/offline/delete/': {
    kind: 'delete',
    operation: 'delete',
    entity: 'offline event set',
    allowed: ['advertiser_id', 'event_set_id'],
    check(b) {
      if (!setId(b.event_set_id))
        invalid(code, 'event_set_id', 'event_set_id must be the numeric event_set_id from /offline/get/.');
    },
    reads: b => [{role: 'set', ctx: {account: b.advertiser_id, set: b.event_set_id, name: null}}],
    prerequisites(b, states) {
      if (setOf(states).present !== true) absent(b);
    },
    impact: (b, states) => ({
      ...common,
      operation: 'delete',
      offline_event_set: states[0]?.set ?? null,
      effect:
        'Deletes the offline event set. ' +
        noSpend +
        ' AMCP cannot read which ads name the set for tracking, so offline conversions that would have been reported to it are no longer received. A deletion cannot be undone.',
      verification: 'Lists the offline event sets again and expects the set gone.',
      source: source + 'delete-an-offline-event-set/v1.3',
    }),
    outcome: () => true,
    destructive: () => true,
    targets,
    verification: b => [
      {
        role: 'set_after',
        ctx: {account: b.advertiser_id, set: b.event_set_id},
        expected: {set: {present: false}},
        id: 'offline event set ' + b.event_set_id,
      },
    ],
  },
};

/** A lost create is looked up in the advertiser's offline event set list by name (the list dates no set; prepare refused a name in use). */
export function tiktokOfflineEventSetCreated(
  plan: CompiledRequest,
  read_: StateReadBuilder,
  context: CreatedLookupContext,
) {
  const b = body(plan);
  if (plan.path !== '/v1.3/offline/create/' || typeof b.name !== 'string' || !plan.accountId) return undefined;
  const account = normalizeAccount(plan.gateway, plan.accountId);
  return namedCreated(plan, read_, context, {
    entity: 'tiktok_offline_event_set',
    list: {path: listPath, action: listAction, query: {advertiser_id: account}},
    rows: d => (Array.isArray(d.event_set_list) ? d.event_set_list : []),
    idKey: 'event_set_id',
    nameKey: 'name',
    name: b.name.trim(),
    parent: account,
    receipt: id => ({event_set_id: id}),
  });
}

export const tiktokOfflineEventSetFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_offline_event_sets',
    module: 'src/tiktok-offline-event-sets.ts',
    tests: ['tests/tiktok-offline-event-sets.test.mjs'],
    code,
    roles,
    routes,
    advertiserScoped: true,
  }),
);
