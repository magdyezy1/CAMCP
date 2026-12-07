import {MirrorError} from './errors.js';
import {defaultCheckUnavailable} from './provider-validation.js';
import type {PrerequisiteLookup} from './provider-adapter.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest} from './types.js';

/**
 * The prerequisite a review reads before deciding (does the object a write names exist, is it this account's), when the provider itself would
 * refuse a wrong reference (r25-undecided-prereq, 2026-12-07; the claimed-name check of src/name-uniqueness.ts is the model).
 *
 * - A read that succeeded and PROVES the reference wrong refuses the prepare, as before; this module never turns that into a pass.
 * - A read that failed at the provider (not a 2xx, a refusal before sending, a lost reply) or whose answer cannot be read leaves the check
 *   UNDECIDED: the review says so in a sentence and nothing is refused on it, because the provider decides at execute.
 * - An AMCP authority refusal (access, grant, login, scope guard) is not a provider failure and is raised, as for any state read: this is no
 *   route for an access check, and the review's own state reads (its before_state) never come through it.
 */
export type PrerequisiteOutcome = {status: 'checked'} | {status: 'undecided'; reason: string};

/** The provider's own failure of a read, or the error raised again when it is AMCP's own refusal (shared with src/name-uniqueness.ts). */
export function providerReadFailure(e: unknown): MirrorError {
  // A provider's own refusal of the read (a denied permission, a code in an HTTP 200 body) carries its code and is no AMCP authority check; only a
  // credential failure (the login must be renewed) is raised with the rest of AMCP's own refusals (lead, 2026-12-07: TikTok 40001 on /offline/get/).
  if (e instanceof MirrorError && e.details.provider_code !== undefined && e.code !== 'AUTH_EXPIRED') return e;
  if (!defaultCheckUnavailable(e)) throw e;
  return e;
}
/** Digits only: what a provider's own error code may add to a sentence. */
const code = (e: MirrorError) => {
  const c = e.details.provider_code;
  return (typeof c === 'number' || typeof c === 'string') && /^[0-9]{1,8}$/.test(String(c)) ? String(c) : undefined;
};

/** Runs the lookup's reads once each through `read` (the review's guarded reader), then its decision. */
export async function checkPrerequisite(
  lookup: PrerequisiteLookup,
  read: (request: CompiledRequest) => Promise<TransportResult>,
): Promise<PrerequisiteOutcome> {
  const responses: TransportResult[] = [];
  try {
    // One attempt each: a failed read leaves the check undecided and the provider decides, so retrying only spends the review window.
    for (const request of lookup.reads) responses.push(await read({...request, singleAttempt: true}));
  } catch (e) {
    const failed = providerReadFailure(e),
      provider = code(failed);
    const denied =
      failed.code === 'PROVIDER_ACCESS_DENIED'
        ? '; the provider says the login lacks the permission for this read'
        : '';
    return {
      status: 'undecided',
      reason:
        'read_failed:' +
        failed.code +
        (provider ? ' (provider code ' + provider + denied + ')' : denied ? ' (' + denied.slice(2) + ')' : ''),
    };
  }
  try {
    lookup.decide(responses);
  } catch (e) {
    // A proven violation is the lookup's own refusal; any other failure is an answer it could not read.
    if (e instanceof MirrorError) throw e;
    return {status: 'undecided', reason: 'unreadable'};
  }
  return {status: 'checked'};
}

/** The sentence of an undecided check, for the review's reasons: what was checked, why it was not, that nothing was refused, who decides. */
export const prerequisiteUndecidedReason = (what: string, reason: string) =>
  'The ' +
  what +
  ' could not be checked against what the provider holds (' +
  reason +
  '). Nothing was refused on this: the provider decides when the write is sent, and if the reference is wrong it refuses the write, which is then reported as it is.';
