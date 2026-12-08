import type {CompiledRequest, JsonObject} from './types.js';
import {object} from './write-common.js';
import {metaOperation} from './meta-state-reads.js';

/**
 * What a Meta review says of the ad account's status (r25-live63-fixes item 3). Gate 63's live check of 2026-12-08: an ad account Meta reported as UNSETTLED
 * (`account_status` 3) accepted every create and refused every later edit and delete (code 200, subcodes 2490592 and 4841021, which AMCP classifies as
 * PROVIDER_ACCOUNT_NOT_WRITABLE), so what the check created could not be removed, and the review that had read the status said nothing. Every create on an
 * account edge reads the account with its `account_status` (src/meta-state-reads.ts), and so does the account settings edit, so the review can say it
 * with no request added: a notice, never a refusal, since Meta accepted the creates.
 *
 * The values are the Marketing API AdAccount reference's (https://developers.facebook.com/docs/marketing-api/reference/ad-account/, read 2026-12-08): 1 ACTIVE,
 * 2 DISABLED, 3 UNSETTLED, 7 PENDING_RISK_REVIEW, 8 PENDING_SETTLEMENT, 9 IN_GRACE_PERIOD, 100 PENDING_CLOSURE, 101 CLOSED, 201 ANY_ACTIVE, 202 ANY_CLOSED. The page
 * does not say which of them refuse edits; only 3 was seen to. The statuses below are the package brief's, the ones that are no working account. 1 and 9 are
 * left out, and so are 201 and 202, which are filters ("any active", "any closed") and never a status an account has. The page lists 8 with 1 and 9 as the
 * statuses in which an ad can run, so if 8 proves to allow edits, take it out of this table.
 */
const refusing: ReadonlyMap<number, string> = new Map([
  [2, 'DISABLED'],
  [3, 'UNSETTLED'],
  [7, 'PENDING_RISK_REVIEW'],
  [8, 'PENDING_SETTLEMENT'],
  [100, 'PENDING_CLOSURE'],
  [101, 'CLOSED'],
]);

/** The review's read of the plan's own ad account (`act_` and its digits), where it holds a numeric status; undefined for any other state. */
function accountRow(plan: CompiledRequest, state: readonly unknown[]): JsonObject | undefined {
  const own = 'act_' + String(plan.accountId ?? '').replace(/^act_/, '');
  return state.map(row => object(row)).find(row => row.id === own && Number.isInteger(row.account_status));
}

/**
 * The notice of a write under an ad account in one of those statuses, worded for a create, an edit or a delete (the provider's `writes.accountNotices`),
 * or undefined. A review that reads no account (an edit or delete of a campaign, ad set or ad reads only that node) has none to give, and no read is
 * added for it.
 */
export function metaAccountNotices(plan: CompiledRequest, state: readonly unknown[]): JsonObject[] | undefined {
  const status = accountRow(plan, state)?.account_status,
    name = typeof status === 'number' ? refusing.get(status) : undefined;
  if (!name) return undefined;
  const operation = plan.method === 'DELETE' ? 'delete' : metaOperation(plan) ? 'create' : 'edit';
  return [
    {
      effect: 'account_status_may_refuse_edits',
      reason:
        'Meta reports this ad account as ' +
        name +
        '; ' +
        (operation === 'create'
          ? 'Meta may refuse later edits and deletes until that is resolved, so what this creates may not be removable.'
          : 'Meta is expected to refuse this ' + operation + ' until that is resolved.'),
      next_action:
        'Have the ad account’s administrator or billing owner resolve the account status in Meta (billing or account quality); reauthorizing does not change it.',
    },
  ];
}
