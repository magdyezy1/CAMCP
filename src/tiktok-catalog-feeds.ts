import type {CompiledRequest, JsonObject} from './types.js';
import type {CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';
import {
  body,
  catalogFamily,
  catalogRole,
  checkIds,
  invalid,
  namedCreated,
  obj,
  requireCatalog,
  same,
  unverified,
  type Role,
  type Route,
} from './tiktok-catalog-kit.js';
import {tiktokCatalogIdPattern} from './tiktok-catalog-scope.js';
import type {ReviewedFamily} from './reviewed-family.js';
import {defineFamily, fail} from './family-kit.js';
import {violationSet} from './violation-set.js';

/**
 * TikTok catalog feeds: create, update, switch the schedule and delete (r25-m4b-catalogs, stage D). Pages read 2026-11-29
 * on business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - create-a-feed: POST /v1.3/catalog/feed/create/. `bc_id`, `catalog_id`, `feed_name` and `update_mode` (INCREMENTAL or
 *    OVERWRITE) are required; `feed_type` (DATA_FEED default, or COUNTRY_FEED for a multi-country catalog that already
 *    has products); `schedule_param` { `source` { `uri`, `username`, `password` }, `interval_type` (HOURLY, DAILY,
 *    MONTHLY), `interval_count` (HOURLY 1-23, DAILY 1-30, MONTHLY 1-12), `timezone`, `day_of_month`, `hour` 0-23,
 *    `minute` 0-59 }. `uri` (http, https, ftp or sftp; a file up to 8 GB as CSV, TSV or XML), `interval_type` and
 *    `timezone` are required together. The answer is `data.feed_id`, `feed_name`, `status` and `last_update_param`.
 *  - update-a-feed: POST /feed/update/ with `feed_id`, `update_mode` (also SUPPLEMENT) and `schedule_param`; same answer.
 *  - update-the-schedule-status-of-a-feed: POST /feed/switch/ `feed_id` and `status` (ON or OFF, always different from the
 *    current one; ON needs `uri`, `interval_type` and `timezone` set); the answer's `data` is empty.
 *  - delete-a-feed: POST /feed/delete/ `feed_id`; the answer is `data.feed_id`.
 *  - get-feeds: GET /feed/get/ -> `data.feed_list[]` (`feed_id`, `feed_name`, `feed_type`, `status`).
 * Not sent: `username` and `password` of a protected feed (a secret AMCP does not carry through a review), and a feed
 * `uri` with credentials in it. An OVERWRITE feed removes the products its file lacks at every run, so create and update
 * with OVERWRITE are destructive (allow_deletion). What a feed delete does to the products it brought is NOT documented:
 * the review says so. The read-back checks that the feed exists (or not) and its schedule status; the schedule fields are
 * not read back (the get page lists them only inside `last_update_param`, whose names the page does not give).
 */
const code = 'INVALID_TIKTOK_CATALOG_FEED',
  source = 'https://business-api.tiktok.com/portal/docs/',
  intervalCounts: Record<string, number> = {HOURLY: 23, DAILY: 30, MONTHLY: 12},
  scheduleKeys = ['source', 'interval_type', 'interval_count', 'timezone', 'day_of_month', 'hour', 'minute'];
const feedId = (v: unknown): v is string => typeof v === 'string' && tiktokCatalogIdPattern.test(v);
const int = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

const roles: Record<string, Role> = {
  catalog: catalogRole,
  feeds: {
    path: '/v1.3/catalog/feed/get/',
    action: 'tiktok_catalog_feed_get',
    query: ctx => ({bc_id: String(ctx.bc), catalog_id: String(ctx.catalog)}),
    project(data) {
      if (!Array.isArray(data.feed_list)) unverified('TikTok did not list the catalog’s feeds.');
      const feeds = (data.feed_list as unknown[])
        .filter(obj)
        .map(r => ({
          feed_id: String(r.feed_id),
          name: typeof r.feed_name === 'string' ? r.feed_name : null,
          status: typeof r.status === 'string' ? r.status : null,
        }))
        .sort((a, b) => a.feed_id.localeCompare(b.feed_id));
      return {feeds};
    },
  },
  // The read-backs: each projects exactly the facts its route expects.
  feed: {
    path: '/v1.3/catalog/feed/get/',
    action: 'tiktok_catalog_feed_get',
    query: ctx => ({bc_id: String(ctx.bc), catalog_id: String(ctx.catalog)}),
    project(data, ctx) {
      if (!Array.isArray(data.feed_list)) unverified('TikTok did not list the catalog’s feeds.');
      const row = (data.feed_list as unknown[]).filter(obj).find(r => String(r.feed_id) === String(ctx.feed));
      if (!row) return {feed: {present: false}};
      return {
        feed: {
          present: true,
          ...(ctx.name ? {name: row.feed_name ?? null} : {}),
          ...(ctx.status ? {status: row.status ?? null} : {}),
        },
      };
    },
  },
};
const read = (b: JsonObject) => ({bc: b.bc_id, catalog: b.catalog_id});
const feedsOf = (states: JsonObject[]): JsonObject[] => {
  const f = states[1]?.feeds;
  if (!Array.isArray(f)) unverified('Missing verified feed state.');
  return f as JsonObject[];
};
function checkSchedule(b: JsonObject): void {
  const s = b.schedule_param;
  if (s === undefined) return;
  // r25-violations-waves-2b (#62): every schedule rule is judged and the feed is refused once with all. Nothing runs on a schedule or a source
  // that is no object; the interval_count reads an interval_type that held.
  const set = violationSet(code);
  if (
    !set.rule('schedule_param', () => !obj(s) && invalid(code, 'schedule_param', 'schedule_param must be an object.'))
  )
    return set.done();
  const sp = s as JsonObject;
  for (const key of Object.keys(sp))
    set.rule('schedule_param.' + key, () => {
      if (!scheduleKeys.includes(key)) invalid(code, 'schedule_param.' + key, '"' + key + '" is not a schedule field.');
    });
  const src = sp.source;
  let uri: unknown;
  if (src !== undefined) {
    if (
      !set.rule(
        'schedule_param.source',
        () => !obj(src) && invalid(code, 'schedule_param.source', 'source must be an object.'),
      )
    )
      return set.done();
    const so = src as JsonObject;
    for (const key of Object.keys(so))
      set.rule('schedule_param.source.' + key, () => {
        if (key === 'username' || key === 'password')
          invalid(
            code,
            'schedule_param.source.' + key,
            'A password-protected feed is outside the reviewed contract: AMCP does not carry a feed password through a review. Host the feed without a password.',
          );
        else if (key !== 'uri')
          invalid(code, 'schedule_param.source.' + key, '"' + key + '" is not a feed source field.');
      });
    uri = so.uri;
    if (uri !== undefined)
      set.rule('schedule_param.source.uri', () => {
        let url: URL | undefined;
        try {
          url = new URL(String(uri));
        } catch {
          /* refused below */
        }
        if (typeof uri !== 'string' || !url || !['http:', 'https:', 'ftp:', 'sftp:'].includes(url.protocol))
          invalid(code, 'schedule_param.source.uri', 'uri must be a URL that starts with http, https, ftp or sftp.');
        if (url.username || url.password)
          invalid(code, 'schedule_param.source.uri', 'uri must not carry a user name or password.');
      });
  }
  const type = sp.interval_type;
  const typed = set.rule('schedule_param.interval_type', () => {
    if (type !== undefined && !Object.hasOwn(intervalCounts, String(type)))
      invalid(code, 'schedule_param.interval_type', 'interval_type must be HOURLY, DAILY or MONTHLY.');
  });
  if (typed)
    set.rule('schedule_param.interval_count', () => {
      if (
        sp.interval_count !== undefined &&
        !(typeof type === 'string' && int(sp.interval_count, 1, intervalCounts[type] ?? 0))
      )
        invalid(
          code,
          'schedule_param.interval_count',
          'interval_count must be 1 to 23 hourly, 1 to 30 daily or 1 to 12 monthly.',
        );
    });
  set.rule('schedule_param.timezone', () => {
    if (sp.timezone !== undefined && (typeof sp.timezone !== 'string' || !sp.timezone.trim()))
      invalid(code, 'schedule_param.timezone', 'timezone must be a time zone name such as Africa/Accra.');
  });
  set.rule('schedule_param.day_of_month', () => {
    if (sp.day_of_month !== undefined && !int(sp.day_of_month, 1, 31))
      invalid(code, 'schedule_param.day_of_month', 'day_of_month must be a day of the month.');
  });
  set.rule('schedule_param.hour', () => {
    if (sp.hour !== undefined && !int(sp.hour, 0, 23)) invalid(code, 'schedule_param.hour', 'hour must be 0 to 23.');
  });
  set.rule('schedule_param.minute', () => {
    if (sp.minute !== undefined && !int(sp.minute, 0, 59))
      invalid(code, 'schedule_param.minute', 'minute must be 0 to 59.');
  });
  set.rule('schedule_param', () => {
    const given = [uri, type, sp.timezone].filter(v => v !== undefined).length;
    if (given > 0 && given < 3)
      invalid(code, 'schedule_param', 'uri, interval_type and timezone are required together (TikTok’s page).');
  });
  set.done();
}
const overwrites = (b: JsonObject) => b.update_mode === 'OVERWRITE';
const scheduleView = (b: JsonObject) => {
  const s = obj(b.schedule_param) ? b.schedule_param : {};
  const src = obj(s.source) ? s.source : {};
  return {
    uri: src.uri ?? null,
    interval_type: s.interval_type ?? null,
    interval_count: s.interval_count ?? null,
    timezone: s.timezone ?? null,
  };
};
const unknownDelete =
  'TikTok’s page does not say what a feed delete does to the products the feed brought; AMCP does not read that.';
const mode = (b: JsonObject) =>
  b.update_mode === 'OVERWRITE'
    ? 'OVERWRITE: every run replaces the catalog’s products with the file’s, removing the ones the file lacks.'
    : b.update_mode === 'SUPPLEMENT'
      ? 'SUPPLEMENT: new products are created and only the given fields of existing ones are updated.'
      : 'INCREMENTAL: new products are created and existing ones updated; others stay.';

const routes: Record<string, Route> = {
  '/v1.3/catalog/feed/create/': {
    kind: 'create',
    operation: 'create',
    entity: 'catalog feed',
    allowed: ['bc_id', 'catalog_id', 'feed_name', 'update_mode', 'feed_type', 'schedule_param'],
    check(b) {
      checkIds(b, code);
      if (typeof b.feed_name !== 'string' || !b.feed_name.trim())
        invalid(code, 'feed_name', 'feed_name must be a non-empty name.');
      if (!['INCREMENTAL', 'OVERWRITE'].includes(b.update_mode as string))
        invalid(code, 'update_mode', 'update_mode must be INCREMENTAL or OVERWRITE when a feed is created.');
      if (b.feed_type !== undefined && !['DATA_FEED', 'COUNTRY_FEED'].includes(b.feed_type as string))
        invalid(code, 'feed_type', 'feed_type must be DATA_FEED or COUNTRY_FEED.');
      checkSchedule(b);
    },
    reads: b => [
      {role: 'catalog', ctx: read(b)},
      {role: 'feeds', ctx: read(b)},
    ],
    prerequisites(b, states) {
      requireCatalog(b, states);
      const taken = feedsOf(states).find(f => same(f.name, b.feed_name));
      if (taken)
        fail(
          'CONFIGURATION_EXISTS',
          'The catalog already has a feed named "' +
            String(taken.name) +
            '" (' +
            taken.feed_id +
            '). Update it or choose another name.',
          {feed_id: taken.feed_id},
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'catalog_feed',
      operation: 'create',
      catalog_id: b.catalog_id,
      feed_name: b.feed_name,
      feed_type: b.feed_type ?? 'DATA_FEED',
      update_mode: mode(b),
      schedule: scheduleView(b),
      existing_feeds: feedsOf(states).length,
      may_affect_serving: false,
      effect:
        'Creates a feed. With a schedule TikTok fetches the file at its address and changes the catalog’s products from it at each run; the feed address is shown here as given.',
      verification: 'Reads the catalog’s feeds again and expects the new feed.',
      source: source + 'create-a-feed/v1.3',
    }),
    outcome: (_b, d) => feedId(d.feed_id),
    verification: (b, receipt) => [
      {
        role: 'feed',
        ctx: {...read(b), feed: receipt.feed_id, name: true},
        expected: {feed: {present: true, name: b.feed_name}},
        id: 'feed ' + receipt.feed_id,
      },
    ],
    destructive: overwrites,
  },
  '/v1.3/catalog/feed/update/': {
    kind: 'update',
    operation: 'update',
    entity: 'catalog feed',
    allowed: ['bc_id', 'catalog_id', 'feed_id', 'update_mode', 'schedule_param'],
    check(b) {
      checkIds(b, code);
      if (!feedId(b.feed_id)) invalid(code, 'feed_id', 'feed_id must be the feed ID from /catalog/feed/get/.');
      if (!['INCREMENTAL', 'OVERWRITE', 'SUPPLEMENT'].includes(b.update_mode as string))
        invalid(code, 'update_mode', 'update_mode must be INCREMENTAL, OVERWRITE or SUPPLEMENT.');
      checkSchedule(b);
    },
    reads: b => [
      {role: 'catalog', ctx: read(b)},
      {role: 'feeds', ctx: read(b)},
    ],
    prerequisites(b, states) {
      requireCatalog(b, states);
      if (!feedsOf(states).some(f => f.feed_id === b.feed_id))
        fail('STATE_NOT_FOUND', 'Feed ' + b.feed_id + ' is not a feed of catalog ' + b.catalog_id + '.', {
          feed_id: b.feed_id,
        });
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'catalog_feed',
      operation: 'update',
      catalog_id: b.catalog_id,
      feed: feedsOf(states).find(f => f.feed_id === b.feed_id) ?? null,
      update_mode: mode(b),
      schedule: scheduleView(b),
      may_affect_serving: false,
      effect: 'Changes the feed’s update mode and schedule; TikTok applies them at the next run.',
      verification: 'Reads the feed again and expects it to exist (the schedule fields are not read back).',
      source: source + 'update-a-feed/v1.3',
    }),
    outcome: (b, d) => String(d.feed_id) === b.feed_id,
    verification: b => [
      {role: 'feed', ctx: {...read(b), feed: b.feed_id}, expected: {feed: {present: true}}, id: 'feed ' + b.feed_id},
    ],
    destructive: overwrites,
  },
  '/v1.3/catalog/feed/switch/': {
    kind: 'switch',
    operation: 'update',
    entity: 'catalog feed schedule',
    allowed: ['bc_id', 'catalog_id', 'feed_id', 'status'],
    check(b) {
      checkIds(b, code);
      if (!feedId(b.feed_id)) invalid(code, 'feed_id', 'feed_id must be the feed ID from /catalog/feed/get/.');
      if (!['ON', 'OFF'].includes(b.status as string)) invalid(code, 'status', 'status must be ON or OFF.');
    },
    reads: b => [
      {role: 'catalog', ctx: read(b)},
      {role: 'feeds', ctx: read(b)},
    ],
    prerequisites(b, states) {
      requireCatalog(b, states);
      const feed = feedsOf(states).find(f => f.feed_id === b.feed_id);
      if (!feed)
        fail('STATE_NOT_FOUND', 'Feed ' + b.feed_id + ' is not a feed of catalog ' + b.catalog_id + '.', {
          feed_id: b.feed_id,
        });
      if (feed.status === b.status)
        invalid(
          code,
          'status',
          'Feed ' + b.feed_id + ' already has its schedule ' + b.status + '; TikTok accepts only a different status.',
        );
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'catalog_feed',
      operation: 'switch',
      catalog_id: b.catalog_id,
      feed: feedsOf(states).find(f => f.feed_id === b.feed_id) ?? null,
      new_status: b.status,
      may_affect_serving: false,
      effect:
        b.status === 'ON'
          ? 'Turns the feed’s schedule on: TikTok fetches the file at its address and updates the catalog at each run. It fails unless the feed has uri, interval_type and timezone.'
          : 'Turns the feed’s schedule off: no further runs; the products stay.',
      verification: 'Reads the feed again and expects the new schedule status.',
      source: source + 'update-the-schedule-status-of-a-feed/v1.3',
    }),
    outcome: () => true,
    verification: b => [
      {
        role: 'feed',
        ctx: {...read(b), feed: b.feed_id, status: true},
        expected: {feed: {present: true, status: b.status}},
        id: 'feed ' + b.feed_id,
      },
    ],
  },
  '/v1.3/catalog/feed/delete/': {
    kind: 'delete',
    operation: 'delete',
    entity: 'catalog feed',
    allowed: ['bc_id', 'catalog_id', 'feed_id'],
    check(b) {
      checkIds(b, code);
      if (!feedId(b.feed_id)) invalid(code, 'feed_id', 'feed_id must be the feed ID from /catalog/feed/get/.');
    },
    reads: b => [
      {role: 'catalog', ctx: read(b)},
      {role: 'feeds', ctx: read(b)},
    ],
    prerequisites(b, states) {
      requireCatalog(b, states);
      if (!feedsOf(states).some(f => f.feed_id === b.feed_id))
        fail('STATE_NOT_FOUND', 'Feed ' + b.feed_id + ' is not a feed of catalog ' + b.catalog_id + '.', {
          feed_id: b.feed_id,
        });
    },
    impact: (b, states) => ({
      provider: 'tiktok',
      scope: 'catalog_feed',
      operation: 'delete',
      catalog_id: b.catalog_id,
      feed: feedsOf(states).find(f => f.feed_id === b.feed_id) ?? null,
      may_affect_serving: false,
      effect: 'Deletes the feed and its schedule. ' + unknownDelete + ' A deletion cannot be undone.',
      verification: 'Reads the catalog’s feeds again and expects the feed gone.',
      source: source + 'delete-a-feed/v1.3',
    }),
    outcome: (b, d) => String(d.feed_id) === b.feed_id,
    verification: b => [
      {role: 'feed', ctx: {...read(b), feed: b.feed_id}, expected: {feed: {present: false}}, id: 'feed ' + b.feed_id},
    ],
    destructive: () => true,
    targets: (b, states) => {
      const f = feedsOf(states).find(x => x.feed_id === b.feed_id);
      return [{id: String(b.feed_id), ...(typeof f?.name === 'string' ? {name: f.name} : {})}];
    },
  },
};

/** A lost feed create is looked up in the catalog's feed list by name (the list dates no feed). */
export function tiktokFeedCreated(plan: CompiledRequest, read_: StateReadBuilder, context: CreatedLookupContext) {
  const b = body(plan);
  if (plan.path !== '/v1.3/catalog/feed/create/' || typeof b.feed_name !== 'string') return undefined;
  if (typeof b.bc_id !== 'string' || typeof b.catalog_id !== 'string') return undefined;
  return namedCreated(plan, read_, context, {
    entity: 'catalog_feed',
    list: {
      path: '/v1.3/catalog/feed/get/',
      action: 'tiktok_catalog_feed_get',
      query: {bc_id: b.bc_id, catalog_id: b.catalog_id},
    },
    rows: d => (Array.isArray(d.feed_list) ? d.feed_list : []),
    idKey: 'feed_id',
    nameKey: 'feed_name',
    name: b.feed_name.trim(),
    parent: b.catalog_id,
    receipt: id => ({feed_id: id}),
  });
}

export const tiktokCatalogFeedFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_catalog_feeds',
    module: 'src/tiktok-catalog-feeds.ts',
    tests: ['tests/tiktok-catalog-feeds.test.mjs'],
    code,
    roles,
    routes,
  }),
);
