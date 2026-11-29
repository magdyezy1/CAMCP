/**
 * TikTok read-backs that share one request (R2.5 M5, package r25-m5-readbacks, L1-17): the get reads of one level, each for one ID, become
 * one get read with every ID in its `filtering.<level>_ids` list, and each item gets back only its own row. The list route and its
 * `filtering` ID list are the ones the reads already use (API for Business v1.3 "Get campaigns / ad groups / ads", and Upgraded Smart+).
 */
import type {VerificationBatch} from './reviewed-family.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * UNVERIFIED (the brief, 2026-11-29): TikTok's largest `filtering.*_ids` list per read is not pinned in the repository. Twenty is the most
 * a status or budget write names in one call (src/tiktok-entity-status.ts), so a read-back of it never needs more.
 */
export const tiktokBatchIds = 20;

/**
 * The batch of one TikTok get read for the entity `id`: `idsKey` is the filter field naming the IDs and `idField` the field of a row holding
 * its own. Reads share a request when they are of one path and one query that differs only in that list.
 */
export function tiktokBatch(read: CompiledRequest, idsKey: string, idField: string, id: string): VerificationBatch {
  const filtering = (read.query as JsonObject).filtering as JsonObject,
    {[idsKey]: _ids, ...rest} = filtering,
    {filtering: _f, ...query} = read.query as JsonObject;
  return {
    key: ['tiktok', read.path, idsKey, JSON.stringify([query, rest])].join('\0'),
    max: tiktokBatchIds,
    merge(reads) {
      const ids = [
        ...new Set(reads.flatMap(r => ((r.query as JsonObject).filtering as JsonObject)[idsKey] as string[])),
      ];
      return {...reads[0]!, query: {...reads[0]!.query, filtering: {...filtering, [idsKey]: ids}}};
    },
    find(data) {
      const rows: JsonObject[] = Array.isArray(data.data?.list) ? data.data.list : [];
      // An answer that is not a list stays whole: the item's own validation refuses it.
      if (!Array.isArray(data.data?.list)) return data;
      return {...data, data: {...data.data, list: rows.filter(row => String(row?.[idField]) === id)}};
    },
  };
}
