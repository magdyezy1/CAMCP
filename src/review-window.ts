import {AsyncLocalStorage} from 'node:async_hooks';
import type {CompiledRequest} from './types.js';

/**
 * How long a prepared review can be executed (r25-review-window, friction 3; lead decision (b) of 2026-12-02 in impl\r25-snap-frictions-PLAN.md).
 * A single review keeps the five minutes it always had. A part of a group gets fifteen, so that a group of many parts can be sent before the
 * first part lapses. Safe because execute reads the state again and refuses on any change (STATE_CHANGED); approvals, `confirmed` flags, the
 * owner's caps (counted per part) and idempotency are per review and unchanged. `plan` is the request the review froze: no provider shortens
 * or lengthens its window today, so it is not read yet.
 */
export const singleReviewWindowMs = 5 * 60 * 1000;
export const groupReviewWindowMs = 15 * 60 * 1000;
export const reviewWindowMs = (_plan: CompiledRequest | undefined, isGroupPart: boolean): number =>
  isGroupPart ? groupReviewWindowMs : singleReviewWindowMs;
export const reviewWindowSeconds = (plan: CompiledRequest | undefined, isGroupPart: boolean): number =>
  reviewWindowMs(plan, isGroupPart) / 1000;

/**
 * Ownership must outlive the window. Where a group part observes a resource (a Snapchat creative, media or segment can be shared, so they keep the
 * store's five minutes in a single review), the observation lasts as long as the group window plus a minute for the prepare that follows it,
 * and only inside the calls a group makes for its parts. Kinds that never change account already keep six hours. The store raises a lifetime to
 * this floor and never lowers one.
 */
const inGroup = new AsyncLocalStorage<true>();
export const duringGroupPart = <T>(run: () => T): T => inGroup.run(true, run);
export const groupOwnershipFloorMs = (): number => (inGroup.getStore() ? groupReviewWindowMs + 60 * 1000 : 0);
