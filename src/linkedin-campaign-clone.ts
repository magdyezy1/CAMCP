import {MirrorError} from './errors.js';
import type {Actor, JsonObject} from './types.js';
import {obj, type ToolCall} from './workspace-core.js';
import {pick, read, type Step} from './campaign-clone-core.js';
import {linkedinPoliticalIntentValues} from './linkedin-political-intent.js';
import {linkedinSystemFields, type LinkedinEntity} from './linkedin-fields.js';

// LinkedIn's campaign clone, its adapter's `campaign.clone` (ARC-01 phase B, wave 4c: moved verbatim from
// src/campaign-clone.ts, which keeps the checks every clone passes and the spec's changes).
// LinkedIn: the writable fields of the campaign group, campaign and creative schemas (Microsoft Learn, "Create and
// manage campaign groups / campaigns / creatives", li-lms-2026-05, read 2026-09-29), less the account, parent, name
// and status, which the clone sets. A creative keeps its content as read: a sponsored post is reused by reference.
const linkedinGroupFields = [
  'runSchedule',
  'totalBudget',
  'dailyBudget',
  'objectiveType',
  'budgetOptimization',
  'buyingType',
  'beneficiaryReference',
  'billingReference',
  'billingParentReference',
];
const linkedinCampaignFields = [
  'associatedEntity',
  'audienceExpansionEnabled',
  'costType',
  'creativeSelection',
  'dailyBudget',
  'locale',
  'objectiveType',
  'offsiteDeliveryEnabled',
  'offsitePreferences',
  'runSchedule',
  'targetingCriteria',
  'totalBudget',
  'type',
  'unitCost',
  'optimizationTargetType',
  'format',
  'pacingStrategy',
  'connectedTelevisionOnly',
  'optimizationPreference',
  'politicalIntent',
];
const linkedinCreativeFields = ['content', 'name', 'leadgenCallToAction'];
// The fields LinkedIn sets itself, which the clone never copies and never reports as left out, were this file's one mixed `linkedinSystem` list; they are
// one list per entity now, shared with the review of a direct create or update (src/linkedin-fields.ts, r25-m13-x-linkedin, L4-22).
/**
 * politicalIntent on every campaign create (r25-gatefix, from r25-provider-deadlines): the clone copies the value the source
 * campaign declares, says so, and is refused before it is saved when the source declares none (absent or NOT_DECLARED). AMCP
 * never picks a value. The check reads the steps after `changes.set`, so an override of the field wins.
 * The source read carries the field: adCampaigns "politicalIntent" (Create and Manage Campaigns, 202611, read 2026-11-30,
 * https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns).
 */
const isCampaignStep = (s: JsonObject) =>
  obj(s.arguments) && s.arguments.action === 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_post';
const intentOf = (s: JsonObject) =>
  obj(s.arguments) && obj(s.arguments.payload) ? s.arguments.payload.politicalIntent : undefined;
export function linkedinCloneFinish(steps: JsonObject[], built: JsonObject[]): string[] {
  const notes: string[] = [];
  for (const s of steps.filter(isCampaignStep)) {
    const value = intentOf(s),
      path = '/payload/politicalIntent',
      override =
        'changes: {set: [{step_id: "' + s.id + '", path: "' + path + '", value: "NOT_POLITICAL" or "POLITICAL"}]}';
    if (typeof value !== 'string' || !linkedinPoliticalIntentValues.includes(value))
      throw new MirrorError(
        'LINKEDIN_POLITICAL_INTENT_REQUIRED',
        'The source campaign declares no political intent (none, or NOT_DECLARED), and LinkedIn requires one on every new campaign from 2026-12-15. AMCP does not choose it. Ask the advertiser, then clone again with ' +
          override +
          '.',
        {
          field: 'changes.set',
          step_id: s.id,
          path,
          allowed: linkedinPoliticalIntentValues,
          source_value: value ?? null,
        },
      );
    const original = built.find(b => b.id === s.id);
    notes.push(
      original && intentOf(original) === value
        ? 'politicalIntent ' +
            value +
            ' on ' +
            s.id +
            ' is copied from the source campaign; change it with ' +
            override +
            '.'
        : 'politicalIntent ' + value + ' on ' + s.id + ' is set by changes.set, not copied from the source campaign.',
    );
  }
  return notes;
}
export async function linkedinClone(call: ToolCall, actor: Actor, input: JsonObject) {
  const account = String(input.account_id),
    id = String(input.source.campaign_id);
  if (!/^[1-9][0-9]{0,19}$/.test(id))
    throw new MirrorError('INVALID_ARGUMENT', 'source.campaign_id is the numeric LinkedIn campaign group ID.', {
      field: 'source.campaign_id',
    });
  const base = {connection_id: input.connection_id, account_id: account},
    groupUrn = 'urn:li:sponsoredCampaignGroup:' + id;
  // The group is read under the selected account's path: LinkedIn answers 404 for a group the account does not hold.
  const group = await read(call, actor, 'linkedin_native_action', {
    ...base,
    action: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaign_groups_ad_campaign_groups_id_get',
    path_params: {ad_campaign_groups_id: id},
  }).catch(e => {
    if (e instanceof MirrorError && e.details.http_status === 404) return undefined;
    throw e;
  });
  if (!obj(group) || String(group.id) !== id)
    throw new MirrorError('CLONE_SOURCE_NOT_FOUND', 'Campaign group ' + id + ' is not in this ad account.', {
      field: 'source.campaign_id',
    });
  const elements = (d: unknown) => (obj(d) && Array.isArray(d.elements) ? d.elements : []).filter(obj) as JsonObject[];
  const campaigns = elements(
    await read(call, actor, 'linkedin_native_action', {
      ...base,
      action: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_get',
      restli_method: 'FINDER',
      query: {q: 'search', search: {campaignGroup: {values: [groupUrn]}}, pageSize: 100},
      aggregate_pages: true,
    }),
  ).filter(c => c.campaignGroup === groupUrn);
  const urns = campaigns.map(c => 'urn:li:sponsoredCampaign:' + c.id);
  const creatives = urns.length
    ? elements(
        await read(call, actor, 'linkedin_native_action', {
          ...base,
          action: 'linkedin_rest_ad_accounts_ad_account_id_creatives_get',
          restli_method: 'FINDER',
          query: {q: 'criteria', campaigns: urns, pageSize: 100},
          aggregate_pages: true,
        }),
      ).filter(c => urns.includes(String(c.campaign)))
    : [];
  const step = (sid: string, action: string, payload: JsonObject, depends: string[] = []): Step => ({
    id: sid,
    kind: 'write',
    gateway: 'linkedin_native_action',
    connection_id: input.connection_id,
    account_id: account,
    arguments: {action, payload},
    depends_on: depends,
  });
  const notCopied: JsonObject[] = [];
  const note = (entity: string, kind: LinkedinEntity, row: JsonObject, keys: string[]) => {
    const system = linkedinSystemFields(kind),
      fields = Object.keys(row).filter(k => !keys.includes(k) && !system.includes(k));
    if (fields.length) notCopied.push({entity, fields});
  };
  // LinkedIn returns a new ID in x-restli-id (the receipt's created_id); children name their parent by URN.
  const steps: Step[] = [
    step('group', 'linkedin_rest_ad_accounts_ad_account_id_ad_campaign_groups_post', {
      ...pick(group, linkedinGroupFields),
      account: 'urn:li:sponsoredAccount:' + account,
      name: input.name,
      status: 'PAUSED',
    }),
  ];
  note('group', 'adCampaignGroups', group, linkedinGroupFields);
  campaigns.forEach((c, i) => {
    const sid = 'campaign_' + (i + 1);
    steps.push(
      step(
        sid,
        'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_post',
        {
          ...pick(c, linkedinCampaignFields),
          account: 'urn:li:sponsoredAccount:' + account,
          campaignGroup: {$ref: 'group#/created_id', prefix: 'urn:li:sponsoredCampaignGroup:'},
          name: c.name,
          status: 'PAUSED',
        },
        ['group'],
      ),
    );
    note(sid, 'adCampaigns', c, linkedinCampaignFields);
    const own = creatives.filter(cr => cr.campaign === 'urn:li:sponsoredCampaign:' + c.id);
    for (const cr of own.filter(cr => !obj(cr.content)))
      notCopied.push({entity: String(cr.id), fields: ['the whole creative: LinkedIn returned no content to reuse']});
    own
      .filter(cr => obj(cr.content))
      .forEach((cr, j) => {
        steps.push(
          step(
            sid + '_creative_' + (j + 1),
            'linkedin_rest_ad_accounts_ad_account_id_creatives_post',
            {
              ...pick(cr, linkedinCreativeFields),
              campaign: {$ref: sid + '#/created_id', prefix: 'urn:li:sponsoredCampaign:'},
              intendedStatus: 'PAUSED',
            },
            [sid],
          ),
        );
        note(sid + '_creative_' + (j + 1), 'creatives', cr, linkedinCreativeFields);
      });
  });
  return {
    steps,
    notCopied,
    source: {campaign_id: id, campaigns: campaigns.length, creatives: creatives.length},
  };
}
