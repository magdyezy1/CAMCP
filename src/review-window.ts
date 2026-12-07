import {AsyncLocalStorage} from 'node:async_hooks';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * How long a prepared review can be executed (r25-review-window, friction 3; lead decision (b) of 2026-12-02 in impl\r25-snap-frictions-PLAN.md;
 * owner decision P5, docs/DECISIONS.md, reopened for group reviews on 2026-12-02 and for every review on 2026-12-07). A single review and a part of a
 * group both get thirty minutes, so that a group of many parts can be sent before the first part lapses. Safe because execute reads the state again and refuses on
 * any change (STATE_CHANGED); approvals, `confirmed` flags, the owner's caps (counted per part) and idempotency are per review and unchanged.
 * `plan` is the request the review froze: no provider shortens or lengthens its window today, so it is not read yet.
 */
// Owner decision P5 was reopened again on 2026-12-07 ("make it 30 mins as well as grouped"): single and group reviews both last 30 minutes.
// The two names stay so that callers, and a later split, keep working.
export const singleReviewWindowMs = 30 * 60 * 1000;
export const groupReviewWindowMs = 30 * 60 * 1000;
export const reviewWindowMs = (_plan: CompiledRequest | undefined, isGroupPart: boolean): number =>
  isGroupPart ? groupReviewWindowMs : singleReviewWindowMs;
export const reviewWindowSeconds = (plan: CompiledRequest | undefined, isGroupPart: boolean): number =>
  reviewWindowMs(plan, isGroupPart) / 1000;

/**
 * Ownership must outlive the window, and the store keeps the last writer's lifetime, so it is not lengthened (friction 1, step B). Inside the calls
 * a group makes for its parts, a read refused only because this login's observation lapsed is renewed from the account's own list narrowed to that
 * ID, and read again once (src/write-review.ts `renewing`, src/service.ts `renewOwnership`). Only reads are renewed; no write is re-sent.
 */
export type OwnershipRenewer = (details: JsonObject, connectionId: unknown) => Promise<boolean>;
const inGroup = new AsyncLocalStorage<OwnershipRenewer>();
export const duringGroupPart = <T>(renew: OwnershipRenewer, run: () => T): T => inGroup.run(renew, run);
export const groupRenewer = (): OwnershipRenewer | undefined => inGroup.getStore();
