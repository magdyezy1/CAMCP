/**
 * The targeting an ad set read shows, in the shape its write sent it, where Meta's own documentation makes the two the same
 * (r25-meta-build-frictions, the owner's live build of 2026-12-07: the check stayed "checking" on cities, location_types and interests).
 * Meta's reads add the descriptive fields of a location (name, region, country) and an interest (name), so a list compared whole never
 * equals what was sent. Each rule here is one the pages state; a piece it does not cover is left as Meta returned it, so a value Meta did
 * not apply is still a difference:
 * - Basic targeting (https://developers.facebook.com/docs/marketing-api/audiences/reference/basic-targeting, read 2026-12-07): countries,
 *   regions (`key`), cities (`key`, `radius`, `distance_unit`) and zips (`key`) name a place by its key; location_types defaults to
 *   ["home", "recent"] when none is sent, and that is the only value it takes.
 * - Flexible targeting (https://developers.facebook.com/docs/marketing-api/audiences/reference/flexible-targeting, read 2026-12-07):
 *   flexible_spec's groups are ANDed and the items of a group ORed, so neither order means anything; an item is an object with an `id`.
 * Not documented, so not normalized: top-level interests or behaviors that Meta returns inside flexible_spec, and any other key.
 */
import type {JsonObject} from './types.js';

const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v));
/** The detailed targeting lists whose items are named by an `id` (Meta adds a name on read). */
const idLists = [
  'custom_audiences',
  'excluded_custom_audiences',
  'interests',
  'behaviors',
  'life_events',
  'industries',
  'income',
  'family_statuses',
  'work_positions',
  'work_employers',
  'education_schools',
  'education_majors',
  'education_statuses',
  'relationship_statuses',
];
/** Places named by `key`; every other field a sent item holds (radius, distance_unit) must come back as it was sent. */
const keyedPlaces = ['regions', 'cities', 'zips'];

/** The same items as a set, by `id` (or `key`): the read may add descriptive fields, and the lists hold no order. */
function sameItems(sent: unknown, read: unknown, by: 'id' | 'key', compareRest: boolean): boolean {
  if (!Array.isArray(sent) || !Array.isArray(read) || sent.length !== read.length) return false;
  const left = new Set<string>();
  const pool = new Map<string, JsonObject>();
  for (const item of read) {
    if (!isObject(item) || item[by] === undefined) return false;
    pool.set(String(item[by]), item);
  }
  for (const item of sent) {
    if (!isObject(item) || item[by] === undefined) return false;
    const key = String(item[by]);
    if (left.has(key)) return false;
    left.add(key);
    const found = pool.get(key);
    if (!found) return false;
    if (compareRest)
      for (const [field, value] of Object.entries(item))
        if (field !== by && text(value) !== text(found[field])) return false;
  }
  return left.size === pool.size;
}
const sameSet = (a: unknown, b: unknown) =>
  Array.isArray(a) &&
  Array.isArray(b) &&
  a.length === b.length &&
  [...a.map(String)].sort().join('\n') === [...b.map(String)].sort().join('\n');

/** A flexible_spec group is the same group when its lists match by id, as sets. */
const sameGroup = (sent: unknown, read: unknown) =>
  isObject(sent) &&
  isObject(read) &&
  Object.keys(sent).length === Object.keys(read).length &&
  Object.entries(sent).every(([field, list]) => sameItems(list, read[field], 'id', false));
function sameFlexibleSpec(sent: unknown, read: unknown): boolean {
  if (!Array.isArray(sent) || !Array.isArray(read) || sent.length !== read.length) return false;
  const free = [...read];
  for (const group of sent) {
    const at = free.findIndex(candidate => sameGroup(group, candidate));
    if (at < 0) return false;
    free.splice(at, 1);
  }
  return true;
}

/** `read` targeting with each piece that equals what `sent` asked for, by the rules above, replaced by what was sent. */
export function metaTargetingAsSent(sent: unknown, read: unknown): unknown {
  if (!isObject(sent) || !isObject(read)) return read;
  const out: JsonObject = {...read};
  for (const field of idLists) if (sameItems(sent[field], read[field], 'id', false)) out[field] = sent[field];
  if (sameFlexibleSpec(sent.flexible_spec, read.flexible_spec)) out.flexible_spec = sent.flexible_spec;
  if (isObject(sent.geo_locations) && isObject(read.geo_locations)) {
    const geo: JsonObject = {...read.geo_locations};
    for (const field of keyedPlaces)
      if (sameItems(sent.geo_locations[field], geo[field], 'key', true)) geo[field] = sent.geo_locations[field];
    if (sameSet(sent.geo_locations.countries, geo.countries)) geo.countries = sent.geo_locations.countries;
    const types = sent.geo_locations.location_types;
    if (sameSet(types, geo.location_types)) geo.location_types = types;
    // The documented default: ["home", "recent"] sent explicitly is the same as the field a read leaves out.
    else if (geo.location_types === undefined && sameSet(types, ['home', 'recent'])) geo.location_types = types;
    // Live-observed provider behaviour (Meta v26.0, the lead's read of the owner's ad sets, 2026-12-07; not documented: the basic targeting page says
    // ["home", "recent"] is the only option and never names frequently_in): Meta adds "frequently_in" to a sent ["home", "recent"], also on an ad set
    // that targets only countries. Only exactly that pair is the same; any other sent set with an extra read value stays a difference.
    else if (sameSet(types, ['home', 'recent']) && sameSet(geo.location_types, ['frequently_in', 'home', 'recent']))
      geo.location_types = types;
    out.geo_locations = geo;
  }
  return out;
}
