import {snapSegmentImpact} from './snapchat-segments.js';
import {campaignFields, metadata as snapMetadata, snapSettlePlain} from './snapchat-nested-updates.js';
import {MirrorError} from './errors.js';
import {stable} from './security.js';
import {isReviewVolatile} from './review-state-core.js';
import {snapchatReviewVolatile} from './snapchat-review-volatile.js';
import {servingChildImpact} from './paused-parents.js';
import {snapchatSquadCreateNotices} from './snapchat-squad-create.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * What a Snapchat write changes beyond its target (ARC-01 phase B, wave 4c: its adapter's `writes.impact`, moved
 * verbatim from src/write-impact.ts, which asks it after a family's own impact, where it named Snapchat): a creative
 * edit changes every ad that uses the creative, and a PUT must be a complete replacement; a segment replacement's
 * impact is the segment module's.
 */
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * PUT resets omitted configuration, so the PUT that is sent is complete: every field of the creative's live read that the caller left out is put
 * back at its read value, nested objects included (r25-restate-verbatim, theme A; owner 2026-12-02), and the review shows what differs from the
 * read. Only what the read returned is filled, never a guess. The body is replaced, not changed, so the caller's arguments stay as sent. The
 * creative's ID must be named; its account and type are the read's.
 */
function restateSnapchatReplacement(plan: CompiledRequest, state: unknown[]) {
  const rows = (plan.body as JsonObject).creatives as JsonObject[];
  const complete = (old: JsonObject, next: JsonObject, top: boolean): JsonObject => {
    const out: JsonObject = {...next};
    for (const [key, value] of Object.entries(old)) {
      // A creative's creation time never changes, and its update time, media packaging and review are Snapchat's own
      // telemetry (its review table): a complete PUT need not carry them.
      if (top && (key === 'created_at' || isReviewVolatile(snapchatReviewVolatile, key))) continue;
      if (!Object.hasOwn(next, key)) out[key] = structuredClone(value);
      else if (object(value) && object(next[key])) out[key] = complete(value, next[key] as JsonObject, false);
    }
    return out;
  };
  const filled = rows.map(row => {
    const before = state
      .flatMap(s => (object(s) ? (s.creatives ?? []) : []))
      .map(r => r.creative)
      .find(r => r?.id === row.id);
    if (!before || before.ad_account_id !== plan.accountId)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'The creative replacement requires its exact selected-account state.',
      );
    for (const field of ['id', 'ad_account_id', 'type'])
      if ((row[field] !== undefined && row[field] !== before[field]) || (field === 'id' && row.id === undefined))
        throw new MirrorError(
          'INVALID_CREATIVE_REPLACEMENT',
          'Name the exact creative ID; its account and immutable type are the live read’s.',
          {field},
        );
    for (const field of ['skippable', 'collection_properties'])
      if (Object.hasOwn(row, field) && stable(row[field]) !== stable(before[field]))
        throw new MirrorError('INVALID_CREATIVE_REPLACEMENT', 'This creative field is immutable.', {field});
    return complete(before, row, true);
  });
  plan.body = {...(plan.body as JsonObject), creatives: filled};
  // What each creative keeps and what it changes, for the review: a field equal to the read is `unchanged`, whoever named it.
  return Object.fromEntries(
    filled.map((row, i) => {
      const before = state
        .flatMap(s => (object(s) ? (s.creatives ?? []) : []))
        .map(r => r.creative)
        .find(r => r?.id === rows[i]!.id);
      const keys = Object.keys(row);
      return [
        String(row.id),
        {
          unchanged: keys.filter(f => stable(row[f] ?? null) === stable(before?.[f] ?? null)),
          changed: keys.filter(f => stable(row[f] ?? null) !== stable(before?.[f] ?? null)),
        },
      ];
    }),
  );
}
/**
 * The money a campaign PUT clears by leaving it out (its adapter's `writes.omittedMoney`, r25-mf-caps). PUT /v1/adaccounts/{id}/campaigns
 * replaces whole records, and the audit could not confirm that Snapchat keeps an omitted cap, so a cap the request leaves out of a campaign
 * that holds one is judged as cleared, which fails closed whichever it does. A reviewed PUT has been through the impact hook first
 * (`restateCampaigns`, below), which puts back every cap the campaign's live read holds (r25-restate-verbatim): for a campaign the state shows
 * this then finds nothing. What it still names is a cap left out of a campaign the state does not show (judged as holding both caps) and the caps
 * of a body that has not been through that hook (the spending policy's own tests). A campaign whose state shows no value for a cap has none to
 * lose. Only the two money caps are judged here; the rest of a campaign the state shows is restated by `restateCampaigns`.
 */
const campaignCaps = ['daily_budget_micro', 'lifetime_spend_cap_micro'];
export function snapchatOmittedMoney(plan: CompiledRequest, state: unknown): string[] {
  if (plan.method !== 'PUT' || !/^\/v1\/adaccounts\/[^/]+\/campaigns$/.test(plan.path)) return [];
  const rows: unknown[] = object(plan.body) && Array.isArray(plan.body.campaigns) ? plan.body.campaigns : [],
    held = (Array.isArray(state) ? state : [])
      .flatMap(s => (object(s) && Array.isArray(s.campaigns) ? s.campaigns : []))
      .map(wrapped => (object(wrapped) && object(wrapped.campaign) ? wrapped.campaign : wrapped));
  return rows.flatMap((row, i) => {
    const current = object(row) ? held.find(c => object(c) && c.id === row.id) : undefined;
    return campaignCaps
      .filter(field => !(object(row) && Object.hasOwn(row, field)))
      .filter(field => !current || (current[field] !== undefined && current[field] !== null))
      .map(field => '/body/campaigns/' + i + '/' + field);
  });
}
const heldCampaigns = (state: unknown): JsonObject[] =>
  (Array.isArray(state) ? state : [])
    .flatMap(s => (object(s) && Array.isArray(s.campaigns) ? s.campaigns : []))
    .map(wrapped => (object(wrapped) && object(wrapped.campaign) ? wrapped.campaign : wrapped))
    .filter(object);
/**
 * A campaign PUT replaces the record, so the one that is sent is complete (r25-restate-verbatim, theme A; review S3-5): every field of the campaign's
 * live read, projected to the fields of a campaign (`campaignFields`) that the request leaves out, is put back at its read value, as for an ad squad.
 * A campaign whose read holds a field outside that list and outside Snapchat's own telemetry is refused (a PUT could clear it), as an ad squad is.
 * Returns, per campaign, what stays and what differs, for the review. The body is replaced, not changed.
 */
function restateCampaigns(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  if (!object(plan.body) || !Array.isArray(plan.body.campaigns)) return undefined;
  const held = heldCampaigns(state),
    shown: JsonObject = {};
  const campaigns = plan.body.campaigns.map((row: unknown) => {
    const current = object(row) ? held.find(c => c.id === row.id) : undefined;
    if (!object(row) || !object(current)) return row;
    const extra = Object.keys(current).filter(k => !campaignFields.includes(k) && !snapMetadata(k));
    if (extra.length)
      throw new MirrorError(
        'SNAPCHAT_UPDATE_STATE_UNVERIFIED',
        'The provider returned additional campaign configuration that a complete PUT does not cover, so a PUT could clear it. Use a qualified PATCH instead.',
        {resource_id: row.id, fields: extra.map(k => (/^[a-z][a-z0-9_]{0,63}$/.test(k) ? k : 'a field'))},
        502,
      );
    const full: JsonObject = {
      ...Object.fromEntries(
        campaignFields.filter(k => current[k] !== undefined && !Object.hasOwn(row, k)).map(k => [k, current[k]]),
      ),
      ...row,
    };
    const same = Object.keys(full).filter(k => stable(full[k] ?? null) === stable(current[k] ?? null));
    shown[String(row.id)] = {unchanged: same, changed: Object.keys(full).filter(k => !same.includes(k))};
    return full;
  });
  plan.body = {...plan.body, campaigns};
  // Only when a field was actually filled (a read with an empty state fills none).
  if (Object.keys(shown).length) plan.readRestated = true;
  return shown;
}
/**
 * The delivery fields of a campaign PUT whose value is the campaign's own (the spend confirmation reads them as edits otherwise, preflight.ts): the
 * fields every campaign of the request holds at the value the reviewed state reads, snake_case.
 */
export function snapchatUnchangedFields(plan: CompiledRequest, state: unknown): string[] {
  if (plan.method !== 'PUT' || !/^\/v1\/adaccounts\/[^/]+\/campaigns$/.test(plan.path) || !object(plan.body)) return [];
  const held = heldCampaigns(state),
    rows: unknown[] = Array.isArray(plan.body.campaigns) ? plan.body.campaigns : [],
    names = new Set(rows.flatMap(r => (object(r) ? Object.keys(r) : [])));
  return [...names].filter(k =>
    rows.every(r => {
      if (!object(r) || !Object.hasOwn(r, k)) return true;
      const current = held.find(c => c.id === r.id);
      return !!current && current[k] !== undefined && stable(r[k] ?? null) === stable(current[k] ?? null);
    }),
  );
}
/** The campaign PUT without the fields every campaign holds at the reviewed value (their ids stay): what the spend and activation scans read. */
export function snapchatWithoutUnchanged(plan: CompiledRequest, state: unknown): CompiledRequest {
  const same = new Set(snapchatUnchangedFields(plan, state));
  if (!same.size || !object(plan.body) || !Array.isArray(plan.body.campaigns)) return plan;
  const campaigns = plan.body.campaigns.map((r: unknown) =>
    object(r) ? Object.fromEntries(Object.entries(r).filter(([k]) => k === 'id' || !same.has(k))) : r,
  );
  return {...plan, body: {...plan.body, campaigns}};
}
/**
 * A plain-object PATCH of an account-level campaign or creative (src/plain-update.ts) settles each operation from the review's read of the record:
 * `replace` where it holds the field, `add` where it does not (r25-update-shapes). The body is replaced before it is fingerprinted, so the approval
 * sees what is sent; a record the state does not show leaves the operations as compiled.
 */
function settlePlainPatch(plan: CompiledRequest, state: unknown[]) {
  const match = /^\/v1\/adaccounts\/[^/]+\/(campaigns|adsquads|ads|creatives)\/([^/]+)$/.exec(plan.path);
  if (!match || !Array.isArray(plan.body)) return;
  const singular = match[1] === 'adsquads' ? 'adsquad' : match[1]!.slice(0, -1);
  const record = state
    .flatMap(s => (object(s) && Array.isArray(s[match[1]!]) ? (s[match[1]!] as unknown[]) : []))
    .map(row => (object(row) && object(row[singular]) ? row[singular] : row))
    .find(row => object(row) && row.id === decodeURIComponent(match[2]!));
  snapSettlePlain(plan, record);
}
/** The impact of a Snapchat creative edit or segment replacement, or undefined for another Snapchat write. */
export function snapchatWriteImpact(plan: CompiledRequest, state: unknown[]): JsonObject | undefined {
  if (plan.method === 'PATCH' && plan.plainFields) settlePlainPatch(plan, state);
  if (plan.method === 'PUT' && /^\/v1\/adaccounts\/[^/]+\/campaigns$/.test(plan.path)) {
    const fields = restateCampaigns(plan, state);
    return {
      ...(servingChildImpact('snapchat', plan, state) ?? {provider: 'snapchat'}),
      ...(fields
        ? {
            fields,
            fields_meaning:
              'Fields under unchanged are the campaign’s own, at the values its live read returned (a PUT replaces the record, so AMCP sends every field the request left out); those under changed differ from it.',
          }
        : {}),
    };
  }
  if (['PUT', 'PATCH'].includes(plan.method) && /\/creatives(?:\/[^/]+)?$/.test(plan.path)) {
    const restated = plan.method === 'PUT' ? restateSnapchatReplacement(plan, state) : undefined;
    const rows = (plan.body as JsonObject)?.creatives;
    return {
      provider: 'snapchat',
      effect:
        'All ads referencing an edited creative use the changed creative. Reviewable creative edits can pause delivery during provider re-review. A PUT is complete: every field the request left out is restated from the live read, and omitted fields are never left to reset.',
      ...(restated
        ? {
            fields: restated,
            fields_meaning:
              'Fields under unchanged are the creative’s own, at the values its live read returned; those under changed differ from it.',
          }
        : {}),
      affected_creative_ids: Array.isArray(rows) ? rows.map(r => r.id) : [plan.path.split('/').at(-1)],
      affected_ad_ids: null,
      enumeration: 'not_available_in_this_contract',
      source: 'https://developers.snap.com/marketing-api/Ads-API/creatives',
      recovery:
        'Inspect the ads sharing this creative before execution. Use a new creative and separately reviewed ad attachment when the change must affect only selected ads. No automatic ad replay is performed.',
    };
  }
  if (plan.method === 'PUT' && /^\/v1\/adaccounts\/[^/]+\/segments$/.test(plan.path))
    return snapSegmentImpact(plan, state);
  // r25-snap-shapes item 4: an ad squad or ad created ACTIVE under parents the review reads as serving. An ad squad create that may not do what its
  // author expects (a placement left to Snapchat, SKAdNetwork settings it may ignore) carries its notices (r25-m13-snapchat-safety, L4-33 and L4-34).
  const serving = servingChildImpact('snapchat', plan, state),
    notices = snapchatSquadCreateNotices(plan);
  return notices.length ? {...(serving ?? {provider: 'snapchat'}), notices} : serving;
}
