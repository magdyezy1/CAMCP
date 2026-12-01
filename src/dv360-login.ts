import type {AssetGroup, DiscoveryContext, DiscoveryParents, ProviderLogin, WorkspaceAsset} from './provider-login.js';
import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {attachedAsset, attachedId, perAccount} from './attached-assets.js';
import {googleOAuth} from './google-oauth.js';

/**
 * Display & Video 360's website login steps (ARC-01 phase B; registered in src/provider-logins.ts). Discovery: the
 * advertisers of each partner the login reaches. It authorizes with Google's OAuth steps (src/google-oauth.ts), by
 * default with the shared Google client.
 */
const dv360Parents: DiscoveryParents = Object.freeze({
  parents: () => ({path: '/v4/partners', query: {pageSize: 200}, extract: (d: JsonObject) => d.partners ?? []}),
  parentId: (parent: JsonObject) => String(parent.partnerId ?? ''),
  parentPattern: /^\d{1,20}$/,
  accounts: (id: string) => ({
    path: '/v4/advertisers',
    query: {partnerId: id, pageSize: 200},
    extract: (d: JsonObject) => d.advertisers ?? [],
  }),
  accountId: (row: JsonObject) => row.advertiserId,
  accountParent: (row: JsonObject) => row.partnerId,
  accountPattern: /^\d{1,20}$/,
  fields: (row: JsonObject) => ({
    name: row.displayName,
    currency: row.generalConfig?.currencyCode,
    timezone: row.generalConfig?.timeZone,
    status: row.entityStatus,
  }),
});

/**
 * The account-scoped kinds (r25-auto-attach, owner 2026-12-01), for each selected advertiser. Read 2026-12-01 from the
 * pinned v4 discovery document (.mirror/VENDOR/dv360-v4.json, captured 2026-09-28):
 * - channels: advertisers.channels.list, GET /v4/advertisers/{advertiserId}/channels (pageSize, nextPageToken; a
 *   Channel carries advertiserId, "the ID of the advertiser that owns the channel"). Partner-owned channels
 *   (/v4/partners/{id}/channels) are not the advertiser's and are not read.
 * - floodlight_activities: floodlightGroups.floodlightActivities.list, GET /v4/floodlightGroups/{id}/floodlightActivities
 *   ?partnerId=. FloodlightActivity.advertiserIds are the "advertisers that have access to the parent Floodlight group":
 *   an activity is attached to the advertiser only when its own advertiserIds names it.
 * - floodlight_groups: a group is attached only when one of its activities names the advertiser the same way. The group
 *   to read is the one the advertiser's own record names, advertisers.get adServerConfig.cmHybridConfig.
 *   cmFloodlightConfigId (UNVERIFIED: that this CM360 configuration ID is the Floodlight group ID: the pinned document
 *   does not say so; a wrong guess finds no group, never a foreign one). v4 has no list of groups, only get and patch,
 *   and a third-party-only advertiser (thirdPartyOnlyConfig) names none: both are API limits.
 */
const dv360Page = 200;
async function dv360Advertiser(c: DiscoveryContext, advertiser: string) {
  const record = (await c.read(c.plan('/v4/advertisers/' + encodeURIComponent(advertiser)))) as JsonObject;
  if (String(record.advertiserId) !== advertiser)
    throw new MirrorError('ASSET_RESPONSE_INVALID', 'DV360 returned another advertiser.', {}, 502);
  return record;
}
/** The advertiser's Floodlight group and the activities of it that name the advertiser, or none. */
async function dv360Floodlight(c: DiscoveryContext, advertiser: string) {
  const record = await dv360Advertiser(c, advertiser);
  const group = record.adServerConfig?.cmHybridConfig?.cmFloodlightConfigId;
  if (group === undefined || !/^[1-9]\d{0,19}$/.test(String(group))) return undefined;
  const partnerId = attachedId(record.partnerId, 'partner');
  const groupRecord = (await c.read(c.plan('/v4/floodlightGroups/' + group, {partnerId}))) as JsonObject;
  const activities = (
    await c.pages(
      '/v4/floodlightGroups/' + group + '/floodlightActivities',
      {partnerId, pageSize: 100},
      d => d.floodlightActivities ?? [],
    )
  ).filter(a => Array.isArray(a.advertiserIds) && a.advertiserIds.map(String).includes(advertiser));
  return {group: String(group), name: groupRecord.displayName, activities};
}
async function dv360AccountKind(kind: string, c: DiscoveryContext): Promise<WorkspaceAsset[] | AssetGroup> {
  return perAccount(c, 'dv360', kind, async advertiser => {
    if (kind === 'channels') {
      const rows = await c.pages(
        '/v4/advertisers/' + encodeURIComponent(advertiser) + '/channels',
        {pageSize: dv360Page},
        d => d.channels ?? [],
      );
      return rows.map(r => {
        if (r.advertiserId !== undefined && String(r.advertiserId) !== advertiser)
          throw new MirrorError('ASSET_ID_INVALID', 'DV360 returned a channel of another advertiser.', {}, 502);
        const id = attachedId(r.channelId, 'channel');
        return attachedAsset(c, {id, name: r.displayName ?? id}, kind, advertiser, 'GET /v4/advertisers/{id}/channels');
      });
    }
    const found = await dv360Floodlight(c, advertiser);
    if (!found?.activities.length) return [];
    const proof = 'GET /v4/floodlightGroups/{id}/floodlightActivities (advertiserIds)';
    if (kind === 'floodlight_groups')
      return [
        attachedAsset(
          c,
          {id: found.group, name: found.name ?? 'Floodlight group ' + found.group},
          kind,
          advertiser,
          proof,
          true,
        ),
      ];
    return found.activities.map(a =>
      attachedAsset(
        c,
        {id: attachedId(a.floodlightActivityId, 'activity'), name: a.displayName, status: a.servingStatus},
        kind,
        advertiser,
        proof,
        true,
      ),
    );
  });
}

export const dv360Login: ProviderLogin = Object.freeze({
  gateway: 'dv360_native_action',
  oauth: googleOAuth,
  discovery: Object.freeze({
    kind: (kind: string, c: DiscoveryContext) =>
      kind === 'advertisers' ? c.parents(kind, dv360Parents) : dv360AccountKind(kind, c),
  }),
});
