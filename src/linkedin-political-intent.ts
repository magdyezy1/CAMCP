import {fail} from './family-kit.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * LinkedIn's EU political advertising declaration (r25-provider-deadlines). The `politicalIntent` field of /adCampaigns is an
 * enum: POLITICAL, NOT_POLITICAL, or NOT_DECLARED ("hasn't been specified"); it "can be updated when the targeting of campaign
 * changes" (Create and Manage Campaigns, li-lms-2026-11, read 2026-11-30). "Starting December 15, 2026, EU-targeted campaigns
 * created without a political intent declaration are rejected with a 400" (Recent Marketing API changes, 202610 entry), and
 * the partner interface must show the advertiser the EU consent text before submitting a campaign that targets the EU.
 *
 * Which targeting "includes an EU location" cannot be read from the campaign: a location is an opaque geo URN
 * (urn:li:geo:<id>) and a campaign with no location clause serves everywhere, and no page read documents a country lookup. So,
 * as the package brief says, the declaration is asked for whenever the targeting can include an EU location, which is every
 * campaign create and every update that replaces the targeting. NOT_DECLARED is the same as no declaration. AMCP never picks
 * the value: the advertiser does.
 */
export const linkedinPoliticalIntentValues = ['NOT_POLITICAL', 'POLITICAL'];
const source =
  'https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns';
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

export function assertLinkedInPoliticalIntent(plan: CompiledRequest, body: JsonObject): void {
  if (
    plan.gateway !== 'linkedin_native_action' ||
    !/^\/rest\/adAccounts\/[^/]+\/adCampaigns(?:\/[^/]+)?$/.test(plan.path)
  )
    return;
  const creating = plan.method === 'POST' && !/\/adCampaigns\/[^/]+$/.test(plan.path),
    set = object(body.patch) && object(body.patch.$set) ? body.patch.$set : body;
  const retargets = Object.keys(set).some(k => k === 'targetingCriteria' || k.startsWith('targetingCriteria.'));
  if (!creating && !retargets) return;
  const given = set.politicalIntent;
  if (typeof given === 'string' && linkedinPoliticalIntentValues.includes(given)) return;
  fail(
    'LINKEDIN_POLITICAL_INTENT_REQUIRED',
    'LinkedIn rejects a campaign that can target the EU without a political intent declaration from 2026-12-15 (HTTP 400). ' +
      (creating ? 'A new campaign' : 'A change of targeting') +
      ' needs politicalIntent' +
      (creating ? '' : ' in the same patch.$set as targetingCriteria') +
      ': NOT_POLITICAL if the advertiser confirms the ads are not political advertising, or POLITICAL. NOT_DECLARED counts as no declaration. AMCP cannot tell from a location URN whether it is in the EU, so it asks for every new campaign and every targeting change.',
    {
      field: creating ? 'politicalIntent' : 'patch.$set.politicalIntent',
      allowed: linkedinPoliticalIntentValues,
      ...(typeof given === 'string' ? {received: given} : {}),
      source,
      next_action:
        'Ask the advertiser to confirm the declaration (LinkedIn requires the partner interface to show: "I confirm this is not political advertising. None of my ads qualify as political advertising under the law of the targeted countries, including EU law for ads targeted to the EU."), then prepare the write again with politicalIntent set. LinkedIn still prohibits political advertising.',
    },
  );
}
