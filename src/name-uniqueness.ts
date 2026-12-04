import {MirrorError} from './errors.js';
import {defaultCheckUnavailable} from './provider-validation.js';
import type {NameHolder, NameLookup} from './provider-adapter.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * Names the provider keeps unique, checked before anything is sent (r25-name-uniqueness; live finding 2026-12-04: TikTok refused a campaign
 * create with code 40002, "Campaign name already exists", after the review had passed). A provider whose own documentation says it refuses a
 * duplicate name declares `writes.nameLookup`: the bounded read that lists who holds the claimed names. This module runs it; it names no provider.
 *
 * - A holder found is evidence, whether or not the list was whole: the prepare is refused (NAME_ALREADY_USED) before anything is stored or sent,
 *   naming the holder's ID and status and a free-looking name to try; at execute the same read runs again and a name taken since the review was
 *   prepared is STATE_CHANGED, as any other state that moved.
 * - A list that was capped (a page limit, a page not read) or a read that failed at the provider leaves the check `unknown`, and the provider decides:
 *   AMCP never refuses on an unknown. An AMCP authority refusal (access, grant, login) is not a provider failure and is raised as for any state read.
 */
/** The most batches of reads one check makes: the first, and a page after it for each list that says more follows. */
export const nameCheckBatches = 5;
export interface NameCheck {
  status: 'free' | 'unknown' | 'warning';
  checked_at: number;
  /** Why the check is unknown: the list was not whole, or the read failed (with its error code). */
  reason?: string;
  /** For a warning: the objects that hold the name, which the provider's documentation does not say it refuses. */
  existing?: JsonObject[];
  /** For an unknown check of an advisory lookup: the provider's documentation does not say it refuses a duplicate. */
  advisory?: boolean;
}
/** What the reads came to: the holders found, and a reason the answer is not whole. */
export interface NameReading {
  holders: NameHolder[];
  /** Undefined when every list was read whole. */
  incomplete?: string;
  /** The lookup is advisory: its holders warn and never refuse. */
  advisory?: boolean;
}
type Read = (request: CompiledRequest) => Promise<TransportResult>;

/** Runs the lookup's reads (bounded) through `read`, the review's guarded reader. */
export async function readNames(lookup: NameLookup, read: Read): Promise<NameReading> {
  const reading = await readNamesOf(lookup, read);
  return lookup.advisory ? {...reading, advisory: true} : reading;
}
async function readNamesOf(lookup: NameLookup, read: Read): Promise<NameReading> {
  // The answers a create's own lookup already read at prepare (review S3-1) count as read: nothing asks the provider again for them.
  const responses: TransportResult[] = [...(lookup.answered ?? [])];
  let incomplete: string | undefined,
    batch = lookup.reads;
  try {
    for (let i = 0; batch.length && i < nameCheckBatches; i++) {
      for (const request of batch) responses.push(await read(request));
      batch = lookup.more?.(responses) ?? [];
    }
    if (batch.length) incomplete = 'list_not_whole';
  } catch (e) {
    // Only the provider's own answers leave the check unknown; AMCP's authority refusals are raised.
    if (!defaultCheckUnavailable(e)) throw e;
    incomplete = 'read_failed:' + e.code;
  }
  if (!responses.length) return {holders: [], incomplete: incomplete ?? 'read_failed'};
  try {
    const found = lookup.held(responses);
    const why = incomplete ?? (found.whole ? undefined : 'list_not_whole');
    return {holders: found.holders, ...(why ? {incomplete: why} : {})};
  } catch {
    // An answer the lookup cannot read (an unknown shape) is unknown, never a clash.
    return {holders: [], incomplete: 'unreadable'};
  }
}

/** "Name (2)", or the next number of a name that already ends in one: a name to try, which AMCP has not found free. */
export function suggestName(name: string): string {
  const m = /^(.*) \((\d{1,4})\)$/.exec(name);
  return m ? m[1] + ' (' + (Number(m[2]) + 1) + ')' : name + ' (2)';
}
const shown = (v: string | null) => (v === null ? null : v.replace(/[^\w .:-]/g, '').slice(0, 64));
const holderView = (h: NameHolder): JsonObject => ({kind: h.kind, id: shown(h.id), status: shown(h.status)});

/**
 * The holders a refusal may name: none for an advisory lookup, and for any other the holders the provider's documentation backs (a holder
 * marked `warn` is shown as a warning, never refused: review S2-2).
 */
export const refusingHolders = (reading: NameReading): NameHolder[] =>
  reading.advisory ? [] : reading.holders.filter(h => !h.warn);

/** The check's answer, as stored with the review and shown by it. */
export function nameCheckOf(reading: NameReading, now = Date.now()): NameCheck {
  if (reading.holders.length && !refusingHolders(reading).length)
    return {status: 'warning', checked_at: now, existing: reading.holders.slice(0, 5).map(holderView)};
  return reading.incomplete === undefined
    ? {status: 'free', checked_at: now}
    : {
        status: 'unknown',
        checked_at: now,
        reason: reading.incomplete,
        ...(reading.advisory ? {advisory: true} : {}),
      };
}
/**
 * The sentence of an unknown check, for the review's reasons: the provider decides. Where the provider's documentation says it refuses a duplicate
 * the sentence says so; for an advisory lookup (one whose documentation is silent) it does not (review S4-3).
 */
export const nameUnknownReason = (check: NameCheck) =>
  'The claimed name could not be checked against what already exists (' +
  check.reason +
  (check.advisory
    ? '), so the provider decides. Nothing was refused on this.'
    : '), so the provider decides: if the name is already taken it refuses the write, which is then reported as it is. Nothing was refused on this.');

/** The sentence of a warning: the name is held, and the provider's documentation does not say it refuses that. */
export const nameWarningReason = (check: NameCheck) =>
  'An existing object already holds the name this write sets (' +
  JSON.stringify(check.existing) +
  '). The provider’s documentation does not say it refuses a duplicate here, so AMCP warns and does not refuse: the provider decides.';

/** The refusal of a prepare whose claimed name is already held: nothing is stored and nothing is sent. */
export function nameRefusal(holders: NameHolder[]): MirrorError {
  const first = holders[0]!,
    suggested = suggestName(first.name);
  return new MirrorError(
    'NAME_ALREADY_USED',
    'A ' +
      first.kind +
      ' named "' +
      first.name +
      '" already exists (id ' +
      shown(first.id) +
      ', status ' +
      (shown(first.status) ?? 'unknown') +
      '), and the provider keeps these names unique, so it would refuse this write. Nothing was sent. Choose another name, for example "' +
      suggested +
      '" (AMCP has not checked that this one is free; the next prepare does), or change the existing ' +
      first.kind +
      ' instead.',
    {
      name: first.name,
      existing: holders.slice(0, 5).map(holderView),
      suggested_name: suggested,
      submission: 'not_sent',
    },
    409,
  );
}
/** The details a STATE_CHANGED of an execute carries when a claimed name was taken after the review was prepared. */
export const nameTakenDetails = (holders: NameHolder[]): JsonObject => ({
  name: holders[0]!.name,
  existing: holders.slice(0, 5).map(holderView),
  suggested_name: suggestName(holders[0]!.name),
});
