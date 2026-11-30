import type {ReviewedFamily} from './reviewed-family.js';
import type {JsonObject} from './types.js';
import {catalogFamily, invalid, obj, same, unverified, type Role, type Route} from './tiktok-catalog-kit.js';
import {defineFamily, fail} from './family-kit.js';

/**
 * TikTok pixel events: create, update and delete a pixel's rule-based event (r25-m4b-catalogs, stage F; owner scope addition
 * 2026-11-30). Pages read 2026-11-30 on business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - create-pixel-events: POST /v1.3/pixel/event/create/ `advertiser_id`, `pixel_id` and `pixel_events[]` of `event_type`
 *    (required), `event_name` (40 characters, no emoji), `currency` (INR, JPY, USD; USD default), `currency_value`,
 *    `statistic_type` (EVERY_TIME default, ONCE), `event_code`, `event_id` and `rules[]` of `trigger`, `operator`, `variable`
 *    and `value`. The answer's `data` is empty.
 *  - supported-pixel-events: the `event_type` values are the "Event name for ad creation (optimization_event)" column:
 *    ON_WEB_DETAIL, ON_WEB_SEARCH, ON_WEB_ADD_TO_WISHLIST, ON_WEB_CART, INITIATE_ORDER, ADD_BILLING, SHOPPING, CONSULT,
 *    DOWNLOAD_START, FORM, ON_WEB_REGISTER and ON_WEB_SUBSCRIBE (the table's other rows have no such name).
 *  - the rule types: TRIGGERTYPE_CLICK takes OPERATORTYPE_EQUALS on ELEMENT (a CSS selector); TRIGGERTYPE_PAGEVIEW takes
 *    OPERATORTYPE_CONTAINS, OPERATORTYPE_EQUALS or OPERATORTYPE_DOES_NOT_EQUAL on PAGE_HOSTNAME, PAGE_PATH or PAGE_URL.
 *  - update-a-pixel-event: POST /pixel/event/update/ `event_id` and `event_name` (both required), `currency`,
 *    `currency_value`; the event's ID is the `event_id` of the /pixel/list/ answer.
 *  - delete-a-pixel-event: POST /pixel/event/delete/ `event_id`.
 *  - get-pixels: GET /pixel/list/ -> each pixel's `events[]` (`event_id`, `name`, `event_type` for a standard event,
 *    `custom_event_type` for a custom one, `optimization_event`, `currency`, `currency_value`, `statistic_type`, `rules`,
 *    `deprecated`); "Pixel Events data is refreshed every 2-4 hours", so a read-back right after a write may not show it yet.
 * FINDING (the page's own words): "You cannot create a Custom Pixel Event via /pixel/event/create/": this route creates
 * Standard Pixel Events by rule. A Custom Pixel Event exists only once an event of that name is SENT through the Events API
 * (/pixel/track/, /pixel/batch/, /event/track/), which the owner's 2026-09-30 decision keeps blocked. So this family
 * creates, renames and deletes what the pages let it; it cannot make a custom event, and it does not send visitor events.
 * Left out: `event_code` and `event_id` of a create (the page gives them no meaning), more than one event per create (the
 * page states no limit; one keeps the read-back exact), and any event rule beyond the page's matrix.
 * Use of these endpoints binds TikTok's Business Products (Data) Terms (the create page): the review says so in one fixed
 * sentence; AMCP accepts no terms for anyone. Delete reads the advertiser's ad groups and refuses while an enabled one
 * optimizes for the event; a custom event cannot be checked that way (no documented field names an ad group's custom
 * event), so its delete is refused.
 */
const code = 'INVALID_TIKTOK_PIXEL_EVENT',
  source = 'https://business-api.tiktok.com/portal/docs/';
export const tiktokPixelEventTermsSentence =
  'TikTok’s page says that using its Events API endpoints binds TikTok’s Business Products (Data) Terms: AMCP accepts no terms for anyone, so run this only once the account owner has accepted them.';
const eventTypes = [
  'ON_WEB_DETAIL',
  'ON_WEB_SEARCH',
  'ON_WEB_ADD_TO_WISHLIST',
  'ON_WEB_CART',
  'INITIATE_ORDER',
  'ADD_BILLING',
  'SHOPPING',
  'CONSULT',
  'DOWNLOAD_START',
  'FORM',
  'ON_WEB_REGISTER',
  'ON_WEB_SUBSCRIBE',
];
const currencies = ['INR', 'JPY', 'USD'];
const ruleMatrix: Record<string, {operators: string[]; variables: string[]}> = {
  TRIGGERTYPE_CLICK: {operators: ['OPERATORTYPE_EQUALS'], variables: ['ELEMENT']},
  TRIGGERTYPE_PAGEVIEW: {
    operators: ['OPERATORTYPE_CONTAINS', 'OPERATORTYPE_EQUALS', 'OPERATORTYPE_DOES_NOT_EQUAL'],
    variables: ['PAGE_HOSTNAME', 'PAGE_PATH', 'PAGE_URL'],
  },
};
const pixelId = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const eventId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const nameOk = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && [...v].length <= 40 && !/\p{Extended_Pictographic}/u.test(v);
const decimal = (v: unknown) => typeof v === 'string' && /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(v);

type EventRow = {
  event_id: string;
  name: string | null;
  event_type: string | null;
  optimization_event: string | null;
  currency: string | null;
  currency_value: string | null;
};
const project = (data: JsonObject) => {
  const pixels = (data.list as unknown[]).filter(obj).map(p => {
    const own = obj(p.asset_ownership) ? p.asset_ownership : {};
    const events: EventRow[] = (Array.isArray(p.events) ? p.events : []).filter(obj).map(e => ({
      event_id: String(e.event_id),
      name: typeof e.name === 'string' ? e.name : null,
      event_type: typeof e.event_type === 'string' ? e.event_type : null,
      optimization_event: typeof e.optimization_event === 'string' ? e.optimization_event : null,
      currency: typeof e.currency === 'string' ? e.currency : null,
      currency_value: typeof e.currency_value === 'string' ? e.currency_value : null,
    }));
    return {
      pixel_id: String(p.pixel_id),
      owned: own.ownership_status === true && !['SHARED', 'UNBOUND'].includes(own.asset_relation_status as string),
      events: events.sort((a, b) => a.event_id.localeCompare(b.event_id)),
    };
  });
  return pixels.sort((a, b) => a.pixel_id.localeCompare(b.pixel_id));
};
const pixelQuery = (c: JsonObject) => ({advertiser_id: String(c.account), page: 1, page_size: 20});
/** The enabled ad groups of a list, with the pixel and optimization event each optimizes for (classic and Smart+ ad groups carry both). */
const enabledGroups = (data: JsonObject) => ({
  enabled: (data.list as unknown[])
    .filter(obj)
    .filter(g => g.operation_status === 'ENABLE')
    .map(g => ({
      adgroup_id: String(g.adgroup_id),
      name: typeof g.adgroup_name === 'string' ? g.adgroup_name : null,
      pixel_id: g.pixel_id === undefined ? null : String(g.pixel_id),
      optimization_event: typeof g.optimization_event === 'string' ? g.optimization_event : null,
    }))
    .sort((a, b) => a.adgroup_id.localeCompare(b.adgroup_id)),
});
const roles: Record<string, Role> = {
  pixels: {
    path: '/v1.3/pixel/list/',
    action: 'tiktok_pixel_list_get',
    query: pixelQuery,
    paged: true,
    rows: 'pixels',
    project: data => ({pixels: project(data)}),
  },
  // The read-backs project exactly the facts their route expects.
  created: {
    path: '/v1.3/pixel/list/',
    action: 'tiktok_pixel_list_get',
    query: pixelQuery,
    paged: true,
    rows: 'pixels',
    project(data, c) {
      const pixel = project(data).find(p => p.pixel_id === c.pixel);
      const before = c.before as string[];
      return {
        created: {
          count: (pixel?.events ?? []).filter(
            e => e.name === c.name && e.event_type === c.type && !before.includes(e.event_id),
          ).length,
        },
      };
    },
  },
  event: {
    path: '/v1.3/pixel/list/',
    action: 'tiktok_pixel_list_get',
    query: pixelQuery,
    paged: true,
    rows: 'pixels',
    project(data, c) {
      const e = project(data)
        .flatMap(p => p.events)
        .find(x => x.event_id === c.event);
      if (!e) return {event: {present: false}};
      return {
        event: {
          present: true,
          ...(c.name ? {name: e.name} : {}),
          ...(c.currency ? {currency: e.currency} : {}),
          ...(c.currency_value ? {currency_value: e.currency_value} : {}),
        },
      };
    },
  },
  adgroups: {
    path: '/v1.3/adgroup/get/',
    action: 'tiktok_adgroup_get',
    query: c => ({advertiser_id: String(c.account), page: 1, page_size: 1000}),
    paged: true,
    project: enabledGroups,
  },
  // The Upgraded Smart+ ad groups, listed apart from the classic ones as the audience edits read them (review S2-1).
  smart_adgroups: {
    path: '/v1.3/smart_plus/adgroup/get/',
    action: 'tiktok_smart_plus_adgroup_get',
    query: c => ({advertiser_id: String(c.account), page: 1, page_size: 100}),
    paged: true,
    project: enabledGroups,
  },
};
const pixelsOf = (states: JsonObject[]) => {
  const p = states[0]?.pixels;
  if (!Array.isArray(p)) unverified('Missing verified pixel state.');
  return p as {pixel_id: string; owned: boolean; events: EventRow[]}[];
};
const eventOf = (states: JsonObject[], id: unknown) => {
  for (const p of pixelsOf(states)) {
    const e = p.events.find(x => x.event_id === id);
    if (e) return {pixel: p, event: e};
  }
  return undefined;
};
const eventTarget = (b: JsonObject, states: JsonObject[]) => {
  const e = eventOf(states, b.event_id)?.event;
  return [{id: String(b.event_id), ...(e?.name ? {name: e.name} : {})}];
};
/** A shared or unbound pixel is not the advertiser's to change (review S2-2; as src/tiktok-pixels.ts refuses a rename). */
const needOwned = (pixel: {pixel_id: string; owned: boolean}): void => {
  if (!pixel.owned)
    fail(
      'STATE_TARGET_MISMATCH',
      'Pixel ' +
        pixel.pixel_id +
        ' is shared with this advertiser, not owned by it; only its owner changes its events.',
      {pixel_id: pixel.pixel_id},
      409,
    );
};
const reads = (b: JsonObject) => [{role: 'pixels', ctx: {account: b.advertiser_id}}];
const absent = (b: JsonObject): never =>
  fail('STATE_NOT_FOUND', 'Event ' + b.event_id + ' is not an event of a pixel of the selected advertiser.', {
    event_id: b.event_id,
  });
function checkRules(rules: unknown): void {
  if (rules === undefined) return;
  if (!Array.isArray(rules) || !rules.length) invalid(code, 'rules', 'rules must list at least one rule.');
  (rules as unknown[]).forEach((r, i) => {
    const at = 'rules[' + i + ']';
    if (!obj(r)) return invalid(code, at, 'Each rule must be an object.');
    for (const key of Object.keys(r))
      if (!['trigger', 'operator', 'variable', 'value'].includes(key))
        invalid(code, at + '.' + key, '"' + key + '" is not a rule field.');
    const m = typeof r.trigger === 'string' && Object.hasOwn(ruleMatrix, r.trigger) ? ruleMatrix[r.trigger] : undefined;
    if (!m) return invalid(code, at + '.trigger', 'trigger must be TRIGGERTYPE_CLICK or TRIGGERTYPE_PAGEVIEW.');
    if (!m.operators.includes(r.operator as string))
      invalid(code, at + '.operator', r.trigger + ' takes ' + m.operators.join(', ') + '.');
    if (!m.variables.includes(r.variable as string))
      invalid(code, at + '.variable', r.trigger + ' takes ' + m.variables.join(', ') + '.');
    if (typeof r.value !== 'string' || !r.value.trim()) invalid(code, at + '.value', 'value must be a non-empty text.');
  });
}
const checkMoney = (e: JsonObject, at: string) => {
  if (e.currency !== undefined && !currencies.includes(e.currency as string))
    invalid(code, at + 'currency', 'currency must be INR, JPY or USD.');
  if (e.currency_value !== undefined && !decimal(e.currency_value))
    invalid(code, at + 'currency_value', 'currency_value must be a decimal text such as "5.5".');
};

const routes: Record<string, Route> = {
  '/v1.3/pixel/event/create/': {
    kind: 'create',
    operation: 'create',
    entity: 'pixel event',
    allowed: ['advertiser_id', 'pixel_id', 'pixel_events'],
    check(b) {
      if (!pixelId(b.pixel_id)) invalid(code, 'pixel_id', 'pixel_id must be the numeric pixel ID from /pixel/list/.');
      const list = b.pixel_events;
      if (!Array.isArray(list) || list.length !== 1 || !obj(list[0]))
        return invalid(code, 'pixel_events', 'pixel_events must hold exactly one event per review.');
      const e = list[0];
      for (const key of Object.keys(e)) {
        if (key === 'event_code' || key === 'event_id')
          invalid(
            code,
            'pixel_events[0].' + key,
            'TikTok’s page gives "' + key + '" no meaning, so it stays out of the reviewed contract.',
          );
        if (!['event_type', 'event_name', 'currency', 'currency_value', 'statistic_type', 'rules'].includes(key))
          invalid(code, 'pixel_events[0].' + key, '"' + key + '" is not an event field.');
      }
      if (!eventTypes.includes(e.event_type as string))
        invalid(
          code,
          'pixel_events[0].event_type',
          'event_type must be one of ' + eventTypes.join(', ') + ' (TikTok’s Supported Pixel events).',
        );
      // The name is what the read-back finds the new event by (review S3-8): TikTok’s default name would never match.
      if (!nameOk(e.event_name))
        invalid(code, 'pixel_events[0].event_name', 'event_name is required: 1 to 40 characters without emoji.');
      if (e.statistic_type !== undefined && !['EVERY_TIME', 'ONCE'].includes(e.statistic_type as string))
        invalid(code, 'pixel_events[0].statistic_type', 'statistic_type must be EVERY_TIME or ONCE.');
      checkMoney(e, 'pixel_events[0].');
      checkRules(e.rules);
    },
    reads,
    prerequisites(b, states) {
      const pixel = pixelsOf(states).find(p => p.pixel_id === b.pixel_id);
      if (!pixel)
        fail('STATE_NOT_FOUND', 'Pixel ' + b.pixel_id + ' is not a pixel of the selected advertiser.', {
          pixel_id: b.pixel_id,
        });
      needOwned(pixel);
      const e = (b.pixel_events as JsonObject[])[0]!;
      const taken = e.event_name !== undefined ? pixel.events.find(x => same(x.name, e.event_name)) : undefined;
      if (taken)
        fail(
          'CONFIGURATION_EXISTS',
          'Pixel ' + b.pixel_id + ' already has an event named "' + taken.name + '" (' + taken.event_id + ').',
          {
            event_id: taken.event_id,
          },
        );
    },
    impact(b, states) {
      const e = (b.pixel_events as JsonObject[])[0]!;
      return {
        provider: 'tiktok',
        scope: 'pixel_event',
        operation: 'create',
        pixel_id: b.pixel_id,
        event: e,
        existing_events: pixelsOf(states).find(p => p.pixel_id === b.pixel_id)?.events.length ?? null,
        may_affect_serving: false,
        effect:
          'Adds a Standard Pixel Event of this type to the pixel, counted when its rules match on the website. TikTok’s page says a Custom Pixel Event cannot be created through this route.',
        terms: tiktokPixelEventTermsSentence,
        verification:
          'Reads the pixel list and expects the new event. TikTok refreshes pixel events every 2 to 4 hours, so the read-back may stay inconclusive until then.',
        source: source + 'create-pixel-events/v1.3',
      };
    },
    outcome: () => true,
    verification: (b, _receipt, before) => {
      const e = (b.pixel_events as JsonObject[])[0]!,
        known =
          pixelsOf(before)
            .find(p => p.pixel_id === b.pixel_id)
            ?.events.map(x => x.event_id) ?? [];
      return [
        {
          role: 'created',
          ctx: {
            account: b.advertiser_id,
            pixel: b.pixel_id,
            name: e.event_name ?? null,
            type: e.event_type,
            before: known,
          },
          expected: {created: {count: 1}},
          id: 'pixel event ' + (e.event_name ?? e.event_type),
        },
      ];
    },
  },
  '/v1.3/pixel/event/update/': {
    kind: 'update',
    operation: 'update',
    entity: 'pixel event',
    allowed: ['advertiser_id', 'event_id', 'event_name', 'currency', 'currency_value'],
    check(b) {
      if (!eventId(b.event_id)) invalid(code, 'event_id', 'event_id must be the event_id of the /pixel/list/ answer.');
      if (!nameOk(b.event_name)) invalid(code, 'event_name', 'event_name must be 1 to 40 characters without emoji.');
      checkMoney(b, '');
    },
    reads,
    prerequisites(b, states) {
      const found = eventOf(states, b.event_id) ?? absent(b);
      needOwned(found.pixel);
      const same_ =
        found.event.name === b.event_name &&
        (b.currency === undefined || found.event.currency === b.currency) &&
        (b.currency_value === undefined || found.event.currency_value === b.currency_value);
      if (same_) invalid(code, 'event_name', 'Event ' + b.event_id + ' already has this name and value.');
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'pixel_event',
      operation: 'update',
      event: eventOf(states, b.event_id)?.event ?? null,
      new_name: b.event_name,
      new_currency: b.currency ?? null,
      new_currency_value: b.currency_value ?? null,
      may_affect_serving: false,
      effect: 'Renames the event and sets its conversion value; its rules and type are unchanged.',
      terms: tiktokPixelEventTermsSentence,
      verification: 'Reads the pixel list and compares the event’s name (TikTok refreshes events every 2 to 4 hours).',
      source: source + 'update-a-pixel-event/v1.3',
    }),
    outcome: () => true,
    targets: (b, states) => eventTarget(b, states),
    verification: b => [
      {
        role: 'event',
        ctx: {
          account: b.advertiser_id,
          event: b.event_id,
          name: true,
          currency: b.currency !== undefined,
          currency_value: b.currency_value !== undefined,
        },
        expected: {
          event: {
            present: true,
            name: b.event_name,
            ...(b.currency !== undefined ? {currency: b.currency} : {}),
            ...(b.currency_value !== undefined ? {currency_value: b.currency_value} : {}),
          },
        },
        id: 'pixel event ' + b.event_id,
      },
    ],
  },
  '/v1.3/pixel/event/delete/': {
    kind: 'delete',
    operation: 'delete',
    entity: 'pixel event',
    allowed: ['advertiser_id', 'event_id'],
    check(b) {
      if (!eventId(b.event_id)) invalid(code, 'event_id', 'event_id must be the event_id of the /pixel/list/ answer.');
    },
    reads: b => [
      ...reads(b),
      {role: 'adgroups', ctx: {account: b.advertiser_id}},
      {role: 'smart_adgroups', ctx: {account: b.advertiser_id}},
    ],
    prerequisites(b, states) {
      const found = eventOf(states, b.event_id) ?? absent(b);
      needOwned(found.pixel);
      if (!found.event.optimization_event)
        fail(
          'STATE_TARGET_MISMATCH',
          'Event ' +
            b.event_id +
            ' is not a Standard Pixel Event with an optimization event, so AMCP cannot read which ad groups optimize for it. Delete it in TikTok Events Manager.',
          {event_id: b.event_id},
          409,
        );
      const lists = [states[1]?.enabled, states[2]?.enabled];
      if (!lists.every(Array.isArray)) unverified('Missing verified ad group state.');
      const users = (lists.flat() as JsonObject[]).filter(
        g => g.pixel_id === found.pixel.pixel_id && g.optimization_event === found.event.optimization_event,
      );
      if (users.length)
        fail(
          'STATE_TARGET_MISMATCH',
          'An enabled ad group optimizes for event ' +
            b.event_id +
            ' (' +
            found.event.optimization_event +
            '): ' +
            users.map(g => g.adgroup_id).join(', ') +
            '. Pause or change it first (classic and Upgraded Smart+ ad groups are both read).',
          {event_id: b.event_id, adgroup_ids: users.map(g => g.adgroup_id)},
          409,
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'pixel_event',
      operation: 'delete',
      event: eventOf(states, b.event_id)?.event ?? null,
      enabled_ad_groups_using_it: 0,
      may_affect_serving: false,
      effect:
        'Deletes the pixel event. No enabled ad group of this advertiser optimizes for it (read first); a paused one that does cannot optimize for it once it is deleted. A deletion cannot be undone.',
      terms: tiktokPixelEventTermsSentence,
      verification: 'Reads the pixel list and expects the event gone (TikTok refreshes events every 2 to 4 hours).',
      source: source + 'delete-a-pixel-event/v1.3',
    }),
    outcome: () => true,
    verification: b => [
      {
        role: 'event',
        ctx: {account: b.advertiser_id, event: b.event_id},
        expected: {event: {present: false}},
        id: 'pixel event ' + b.event_id,
      },
    ],
    destructive: () => true,
    targets: (b, states) => eventTarget(b, states),
  },
};

export const tiktokPixelEventFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_pixel_events',
    module: 'src/tiktok-pixel-events.ts',
    tests: ['tests/tiktok-pixel-events.test.mjs'],
    code,
    roles,
    routes,
    advertiserScoped: true,
    retryReadAfterMs: 14400000,
    verifyEveryTime: true,
  }),
);
