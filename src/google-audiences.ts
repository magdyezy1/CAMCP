import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';
import {violationSet} from './violation-set.js';

/**
 * Google Ads audiences, per the v23 Audience resource in the pinned Discovery document (captured 2026-09-17) and
 * the v23 GAQL field reference (checked 2026-09-26). A customer-scoped audience combines demographic dimensions and
 * audience segments and is used as a Performance Max or Demand Gen signal. Asset-group-scoped audiences, which
 * cannot carry a name, stay outside this contract; the service exposes no remove.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
function invalid(message: string): never {
  throw new MirrorError('INVALID_GOOGLE_AUDIENCE', message);
}
const minAges = [18, 25, 35, 45, 55, 65],
  maxAges = [24, 34, 44, 54, 64];
const enums: Record<string, [string, string[]]> = {
  gender: ['genders', ['MALE', 'FEMALE', 'UNDETERMINED']],
  householdIncome: [
    'incomeRanges',
    [
      'INCOME_RANGE_0_50',
      'INCOME_RANGE_50_60',
      'INCOME_RANGE_60_70',
      'INCOME_RANGE_70_80',
      'INCOME_RANGE_80_90',
      'INCOME_RANGE_90_UP',
      'INCOME_RANGE_UNDETERMINED',
    ],
  ],
  parentalStatus: ['parentalStatuses', ['PARENT', 'NOT_A_PARENT', 'UNDETERMINED']],
};
// Segment oneof member -> [resource field, customer-scoped collection].
const segments: Record<string, [string, string]> = {
  userList: ['userList', 'userLists'],
  userInterest: ['userInterestCategory', 'userInterests'],
  lifeEvent: ['lifeEvent', 'lifeEvents'],
  detailedDemographic: ['detailedDemographic', 'detailedDemographics'],
  customAudience: ['customAudience', 'customAudiences'],
};
const dimensionKinds = ['age', 'gender', 'householdIncome', 'parentalStatus', 'audienceSegments'];

function keys(v: JsonObject, allowed: string[], path: string) {
  const extra = Object.keys(v).find(k => !allowed.includes(k));
  if (extra) invalid('"' + path + extra + '" is outside the qualified audience contract.');
}
function flag(v: unknown, path: string) {
  if (v !== undefined && typeof v !== 'boolean') invalid(path + 'includeUndetermined must be true or false.');
}
function list(v: unknown, allowed: string[], path: string) {
  if (!Array.isArray(v) || !v.length || new Set(v).size !== v.length || !v.every(x => allowed.includes(x)))
    invalid(path + ' must list unique values from: ' + allowed.join(', ') + '.');
}
type RuleSet = ReturnType<typeof violationSet>;
/** One audience segment; the object and the single member are guards of the rules that read them. */
function segment(s: unknown, customer: string, path: string, set: RuleSet): void {
  if (!set.rule(path, () => !obj(s) && invalid(path + ' must be an object.'))) return;
  const seg = s as JsonObject,
    kind = Object.keys(seg);
  if (
    !set.rule(path, () => {
      if (kind.length !== 1 || !segments[kind[0]!])
        invalid(path + ' must set exactly one of ' + Object.keys(segments).join(', ') + '.');
    })
  )
    return;
  const [field, collection] = segments[kind[0]!]!,
    inner = seg[kind[0]!];
  if (!set.rule(path + '.' + kind[0], () => !obj(inner) && invalid(path + '.' + kind[0] + ' must be an object.')))
    return;
  const o = inner as JsonObject;
  set.rule(path + '.' + kind[0], () => keys(o, [field], path + '.' + kind[0] + '.'));
  set.rule(path + '.' + kind[0] + '.' + field, () => {
    if (
      typeof o[field] !== 'string' ||
      !new RegExp('^customers/' + customer + '/' + collection + '/[1-9][0-9]*$').test(o[field])
    )
      invalid(path + '.' + kind[0] + '.' + field + ' must be a ' + collection + ' resource in the selected customer.');
  });
}

/** One dimension of the audience: its shape and kind guard the rules of that kind. */
function dimension(d: unknown, i: number, customer: string, seen: Set<string>, set: RuleSet): void {
  const path = 'dimensions[' + i + ']';
  if (!set.rule(path, () => !obj(d) && invalid(path + ' must be an object.'))) return;
  const dim = d as JsonObject,
    kind = Object.keys(dim);
  if (
    !set.rule(path, () => {
      if (kind.length !== 1 || !dimensionKinds.includes(kind[0]!))
        invalid(path + ' must set exactly one of ' + dimensionKinds.join(', ') + '.');
    })
  )
    return;
  const k = kind[0]!,
    v = dim[k];
  set.rule(path, () => {
    if (seen.has(k)) invalid('Each dimension type may appear once; ' + k + ' repeats.');
  });
  seen.add(k);
  if (!set.rule(path + '.' + k, () => !obj(v) && invalid(path + '.' + k + ' must be an object.'))) return;
  const o = v as JsonObject;
  if (k === 'age') {
    set.rule(path + '.age', () => keys(o, ['ageRanges', 'includeUndetermined'], path + '.age.'));
    set.rule(path + '.age.includeUndetermined', () => flag(o.includeUndetermined, path + '.age.'));
    if (
      !set.rule(path + '.age.ageRanges', () => {
        if (!Array.isArray(o.ageRanges) || !o.ageRanges.length)
          invalid(path + '.age.ageRanges must list at least one range.');
      })
    )
      return;
    (o.ageRanges as unknown[]).forEach((range: unknown, r: number) => {
      const at = path + '.age.ageRanges[' + r + ']';
      if (!set.rule(at, () => !obj(range) && invalid(path + '.age.ageRanges entries must be objects.'))) return;
      const g = range as JsonObject;
      set.rule(at, () => keys(g, ['minAge', 'maxAge'], path + '.age.ageRanges.'));
      const minHeld = set.rule(at + '.minAge', () => {
        if (!minAges.includes(g.minAge)) invalid('minAge must be one of ' + minAges.join(', ') + '.');
      });
      // The ordering reads minAge, so it runs only when minAge held; the allowed list is judged either way.
      set.rule(at + '.maxAge', () => {
        if (g.maxAge !== undefined && !maxAges.includes(g.maxAge))
          invalid('maxAge must be one of ' + maxAges.join(', ') + ' and greater than minAge.');
      });
      if (minHeld && g.maxAge !== undefined && maxAges.includes(g.maxAge))
        set.rule(at + '.maxAge', () => {
          if (g.maxAge <= g.minAge)
            invalid('maxAge must be one of ' + maxAges.join(', ') + ' and greater than minAge.');
        });
    });
  } else if (k === 'audienceSegments') {
    set.rule(path + '.audienceSegments', () => keys(o, ['segments'], path + '.audienceSegments.'));
    if (
      !set.rule(path + '.audienceSegments.segments', () => {
        if (!Array.isArray(o.segments) || !o.segments.length)
          invalid(path + '.audienceSegments.segments must list at least one segment.');
      })
    )
      return;
    (o.segments as unknown[]).forEach((s: unknown, j: number) =>
      segment(s, customer, path + '.audienceSegments.segments[' + j + ']', set),
    );
    set.rule(path + '.audienceSegments.segments', () => {
      if (new Set((o.segments as unknown[]).map(s => JSON.stringify(s))).size !== (o.segments as unknown[]).length)
        invalid('Audience segments must be unique.');
    });
  } else {
    const [field, allowed] = enums[k]!;
    set.rule(path + '.' + k, () => keys(o, [field, 'includeUndetermined'], path + '.' + k + '.'));
    set.rule(path + '.' + k + '.includeUndetermined', () => flag(o.includeUndetermined, path + '.' + k + '.'));
    set.rule(path + '.' + k + '.' + field, () => list(o[field], allowed, path + '.' + k + '.' + field));
  }
}

/** Validates a create or update record before review; the resource names must use the selected customer. */
export function assertGoogleAudienceRecord(r: JsonObject, creating: boolean, customer: string): void {
  // r25-violations-waves-2a: every broken rule at once; a dimension list or entry that is not what it must be stops the rules inside it.
  const set = violationSet('INVALID_GOOGLE_AUDIENCE');
  set.rule('scope', () => {
    if (r.scope !== undefined && r.scope !== 'CUSTOMER')
      invalid('Only CUSTOMER-scoped audiences are qualified; asset-group audiences cannot carry a name.');
  });
  set.rule('assetGroup', () => {
    if (r.assetGroup !== undefined)
      invalid('assetGroup applies only to asset-group audiences, which are not qualified.');
  });
  set.rule('name', () => {
    if (creating && typeof r.name !== 'string') invalid('A customer-scoped audience needs a name.');
  });
  set.rule('description', () => {
    if (
      r.description !== undefined &&
      (typeof r.description !== 'string' || [...r.description].length > 1024 || /[\u0000]/.test(r.description))
    )
      invalid('description must be text.');
  });
  set.rule('dimensions', () => {
    if (creating && r.dimensions === undefined) invalid('An audience needs at least one dimension.');
  });
  if (r.dimensions !== undefined) {
    const listed = set.rule('dimensions', () => {
      if (!Array.isArray(r.dimensions) || !r.dimensions.length) invalid('dimensions must list at least one dimension.');
    });
    if (listed) {
      const seen = new Set<string>();
      r.dimensions.forEach((d: unknown, i: number) => dimension(d, i, customer, seen, set));
    }
  }
  if (r.exclusionDimension !== undefined) {
    const x = r.exclusionDimension;
    if (set.rule('exclusionDimension', () => !obj(x) && invalid('exclusionDimension must be an object.'))) {
      const ex = x as JsonObject;
      set.rule('exclusionDimension', () => keys(ex, ['exclusions'], 'exclusionDimension.'));
      const listed = set.rule('exclusionDimension.exclusions', () => {
        if (!Array.isArray(ex.exclusions) || !ex.exclusions.length)
          invalid('exclusionDimension.exclusions must list at least one user list.');
      });
      if (listed)
        ex.exclusions.forEach((e: unknown, j: number) => {
          const held = set.rule('exclusionDimension.exclusions[' + j + ']', () => {
            if (!obj(e) || Object.keys(e).join() !== 'userList')
              invalid('exclusionDimension.exclusions[' + j + '] must be a userList segment.');
          });
          if (held) segment(e, customer, 'exclusionDimension.exclusions[' + j + ']', set);
        });
    }
  }
  set.done();
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    obj(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map(k => [k, x[k]]),
        )
      : x,
  );
const sorted = <T>(values: T[]) =>
  [...values].sort((a, b) => {
    const x = stable(a),
      y = stable(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
function canonicalDimension(d: JsonObject): JsonObject {
  const k = Object.keys(d)[0]!,
    v = obj(d[k]) ? d[k] : {},
    out: JsonObject = {};
  // ProtoJSON omits false booleans and empty lists; the request may state them explicitly.
  if (v.includeUndetermined === true) out.includeUndetermined = true;
  if (k === 'age')
    out.ageRanges = sorted(
      (v.ageRanges ?? []).map((r: JsonObject) => ({
        minAge: Number(r.minAge),
        ...(r.maxAge !== undefined ? {maxAge: Number(r.maxAge)} : {}),
      })),
    );
  else if (k === 'audienceSegments') out.segments = sorted(v.segments ?? []);
  else {
    const field = enums[k]![0];
    out[field] = [...(v[field] ?? [])].sort();
  }
  return {[k]: out};
}
/**
 * Configuration as compared on read-back: dimensions, ranges, segments and exclusions sorted, default booleans
 * dropped. Order carries no meaning in the documented schema, and ProtoJSON may reorder or omit defaults.
 */
export function googleAudienceCanonical(value: JsonObject): JsonObject {
  const out: JsonObject = {...value};
  if (Array.isArray(value.dimensions)) out.dimensions = sorted(value.dimensions.filter(obj).map(canonicalDimension));
  if (obj(value.exclusionDimension))
    out.exclusionDimension = {exclusions: sorted(value.exclusionDimension.exclusions ?? [])};
  return out;
}
