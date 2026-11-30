import {setTimeout as delay} from 'node:timers/promises';
import {MirrorError} from './errors.js';
import {stable as canonical} from './security.js';
/**
 * Only read callbacks belong here. A successful write is never resubmitted. `stable` says every one of the three
 * reads returned the same state: a disagreement that does not move, rather than one still propagating (Snapchat S5).
 */
export async function readConsistently<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  sleep: (ms: number) => Promise<unknown> = delay,
): Promise<{value?: T; attempts: number; consistent: boolean; stable?: boolean}> {
  let value: T | undefined;
  const seen = new Set<string>();
  let reads = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await sleep((attempt - 1) * 250);
    try {
      value = await read();
      if (matches(value)) return {value, attempts: attempt, consistent: true};
      reads++;
      seen.add(canonical(value ?? null));
    } catch (e) {
      if (
        !(e instanceof MirrorError) ||
        (e.status !== 404 && !['STATE_NOT_FOUND', 'STATE_TARGET_MISMATCH'].includes(e.code))
      )
        throw e;
    }
  }
  return {value, attempts: 3, consistent: false, stable: reads === 3 && seen.size === 1};
}

/**
 * `readConsistently` for one shared read of several items (R2.5 M5, r25-m5-readbacks): `read` answers each item's value, or undefined when the
 * answer leaves that item out, and the read repeats until every item agrees or the attempts run out. Each item ends as it would have alone: an item
 * that agreed keeps the attempt it agreed at; one that never did is not consistent, and an item the answer never showed has no value at all.
 */
export async function readEachConsistently<T>(
  count: number,
  read: () => Promise<(T | undefined)[]>,
  matches: (index: number, value: T) => boolean,
  sleep: (ms: number) => Promise<unknown> = delay,
): Promise<{value?: T; attempts: number; consistent: boolean; stable?: boolean}[]> {
  const items = Array.from({length: count}, () => ({
    value: undefined as T | undefined,
    attempts: 0,
    consistent: false,
    reads: 0,
    seen: new Set<string>(),
  }));
  for (let attempt = 1; attempt <= 3 && items.some(i => !i.consistent); attempt++) {
    if (attempt > 1) await sleep((attempt - 1) * 250);
    let values: (T | undefined)[] = [];
    try {
      values = await read();
    } catch (e) {
      if (
        !(e instanceof MirrorError) ||
        (e.status !== 404 && !['STATE_NOT_FOUND', 'STATE_TARGET_MISMATCH'].includes(e.code))
      )
        throw e;
    }
    items.forEach((item, i) => {
      const value = values[i];
      if (item.consistent || value === undefined) return;
      item.value = value;
      if (matches(i, value)) {
        item.consistent = true;
        item.attempts = attempt;
      } else {
        item.reads++;
        item.seen.add(canonical(value));
      }
    });
  }
  return items.map(i =>
    i.consistent
      ? {value: i.value, attempts: i.attempts, consistent: true}
      : {value: i.value, attempts: 3, consistent: false, stable: i.reads === 3 && i.seen.size === 1},
  );
}
