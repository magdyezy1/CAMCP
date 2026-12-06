import type {JsonObject} from './types.js';

/**
 * The Microsoft Advertising criteria AMCP reviews (package r25-ms-criteria), one row for each criterion type of the Campaign Management
 * API (bingads-13) that a Search campaign or ad group takes through AddCampaignCriterions / AddAdGroupCriterions: the type's name in a
 * written row (`type`), the CriterionType a read asks for (`read`; `Targets` is allowed on writes only), its required and optional
 * values with their rules (from each criterion's Microsoft Learn page), the bid multiplier range of the biddable criterion, and whether
 * the criterion limits delivery. A leaf: it imports nothing but a type, so microsoft-native.ts and the family can both read it.
 */
export interface CriterionKind {
  /** CriterionType of a read. */
  readonly read: string;
  /** `Criterion.Type` of a written row. */
  readonly type: string;
  /** Values every row names. */
  readonly fields: readonly string[];
  /** Values a row may name. */
  readonly optional: readonly string[];
  /** Values compared as numbers (the others as strings). */
  readonly numbers: readonly string[];
  /** The bid multiplier range of the biddable criterion, or null when the criterion takes none. */
  readonly bid: readonly [number, number] | null;
  /** A negative criterion of this type is documented for Search campaigns (Microsoft: locations only). */
  readonly negative: boolean;
  /**
   * What a positive criterion of this type limits: `geo` (locations and radii, which union), `time` (day and time ranges), or nothing.
   * Removing the last positive criterion of a group widens delivery; adding one to a group that holds none narrows it.
   */
  readonly group?: 'geo' | 'time';
  /** The reason of the first value that breaks the type's rules, or undefined. */
  check(criterion: JsonObject): string | undefined;
}

/** A numeric ID string, as every Microsoft ID is sent (int64). */
export const numericId = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const within = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const whole = (v: unknown, min: number, max: number): v is number => within(v, min, max) && Number.isInteger(v);
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);
const minutes = ['Zero', 'Fifteen', 'Thirty', 'FortyFive'];
const hours = (h: unknown, m: unknown) => (h as number) * 60 + minutes.indexOf(m as string) * 15;

export const intentOptions = ['PeopleInOrSearchingForOrViewingPages', 'PeopleIn'] as const;
export const ageRanges = [
  'EighteenToTwentyFour',
  'TwentyFiveToThirtyFour',
  'ThirtyFiveToFourtyNine',
  'FiftyToSixtyFour',
  'SixtyFiveAndAbove',
  'ThirtyFiveToFiftyFour',
  'FiftyFiveAndAbove',
  'Unknown',
] as const;
export const deviceNames = ['Computers', 'Smartphones', 'Tablets'] as const;
export const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export const criterionKinds: readonly CriterionKind[] = [
  {
    read: 'Location',
    type: 'LocationCriterion',
    fields: ['LocationId'],
    optional: [],
    numbers: [],
    bid: [-90, 900],
    negative: true,
    group: 'geo',
    check: c =>
      numericId(c.LocationId)
        ? undefined
        : 'LocationId must be a location ID string from Microsoft’s geographical locations file.',
  },
  {
    read: 'Radius',
    type: 'RadiusCriterion',
    fields: ['LatitudeDegrees', 'LongitudeDegrees', 'Radius', 'RadiusUnit'],
    optional: ['Name'],
    numbers: ['LatitudeDegrees', 'LongitudeDegrees', 'Radius'],
    bid: [-90, 900],
    negative: false,
    group: 'geo',
    check: c => {
      if (!within(c.LatitudeDegrees, -85, 85)) return 'LatitudeDegrees must be a number from -85 to 85.';
      if (!within(c.LongitudeDegrees, -180, 180)) return 'LongitudeDegrees must be a number from -180 to 180.';
      if (!oneOf(c.RadiusUnit, ['Miles', 'Kilometers'])) return 'RadiusUnit must be Miles or Kilometers.';
      if (!whole(c.Radius, 1, c.RadiusUnit === 'Miles' ? 500 : 800))
        return 'Radius must be a whole number from 1 to 500 miles or from 1 to 800 kilometers.';
      if (c.Name !== undefined && (typeof c.Name !== 'string' || !c.Name || c.Name.length > 50))
        return 'Name must be text of 1 to 50 characters.';
    },
  },
  {
    read: 'LocationIntent',
    type: 'LocationIntentCriterion',
    fields: ['IntentOption'],
    optional: [],
    numbers: [],
    bid: null,
    negative: false,
    check: c =>
      oneOf(c.IntentOption, intentOptions)
        ? undefined
        : 'IntentOption must be PeopleInOrSearchingForOrViewingPages or PeopleIn (PeopleSearchingForOrViewingPages is deprecated).',
  },
  {
    read: 'Age',
    type: 'AgeCriterion',
    fields: ['AgeRange'],
    optional: [],
    numbers: [],
    bid: [-90, 900],
    negative: false,
    check: c => (oneOf(c.AgeRange, ageRanges) ? undefined : 'AgeRange must be one of Microsoft’s AgeRange values.'),
  },
  {
    read: 'Gender',
    type: 'GenderCriterion',
    fields: ['GenderType'],
    optional: [],
    numbers: [],
    bid: [-90, 900],
    negative: false,
    check: c =>
      oneOf(c.GenderType, ['Male', 'Female']) ? undefined : 'GenderType must be Male or Female on a Search campaign.',
  },
  {
    read: 'Device',
    type: 'DeviceCriterion',
    fields: ['DeviceName'],
    optional: [],
    numbers: [],
    bid: [-100, 900],
    negative: false,
    check: c =>
      oneOf(c.DeviceName, deviceNames) ? undefined : 'DeviceName must be Computers, Smartphones or Tablets.',
  },
  {
    read: 'DayTime',
    type: 'DayTimeCriterion',
    fields: ['Day', 'FromHour', 'FromMinute', 'ToHour', 'ToMinute'],
    optional: [],
    numbers: ['FromHour', 'ToHour'],
    bid: [-90, 900],
    negative: false,
    group: 'time',
    check: c => {
      if (!oneOf(c.Day, days)) return 'Day must be Sunday to Saturday.';
      if (!whole(c.FromHour, 0, 23)) return 'FromHour must be a whole number from 0 to 23.';
      if (!whole(c.ToHour, 0, 24)) return 'ToHour must be a whole number from 0 to 24.';
      if (!oneOf(c.FromMinute, minutes) || !oneOf(c.ToMinute, minutes))
        return 'FromMinute and ToMinute must be Zero, Fifteen, Thirty or FortyFive.';
      if (c.ToHour === 24 && c.ToMinute !== 'Zero') return 'ToHour 24 needs ToMinute Zero.';
      if (hours(c.FromHour, c.FromMinute) >= hours(c.ToHour, c.ToMinute))
        return 'The time range must end after it starts.';
    },
  },
];

/** The type a row or a read names: by its written type (`LocationCriterion`) or its read type (`Location`). */
export const criterionKind = (name: unknown): CriterionKind | undefined =>
  criterionKinds.find(k => k.type === name || k.read === name);

/** The values that identify a criterion (the kind's required and optional values), in the form both sides of a comparison share. */
export function criterionValues(kind: CriterionKind, criterion: unknown): JsonObject {
  const c = criterion && typeof criterion === 'object' ? (criterion as JsonObject) : {},
    out: JsonObject = {};
  for (const k of [...kind.fields, ...kind.optional])
    if (c[k] !== undefined && c[k] !== null) out[k] = kind.numbers.includes(k) ? Number(c[k]) : String(c[k]);
  return out;
}

/** True when two criteria of one kind name the same targeting (the optional Name aside). */
export function sameCriterion(kind: CriterionKind, a: unknown, b: unknown): boolean {
  const x = criterionValues(kind, a),
    y = criterionValues(kind, b);
  return kind.fields.every(k => x[k] === y[k]);
}
