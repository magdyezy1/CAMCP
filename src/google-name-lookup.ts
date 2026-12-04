import type {CompiledRequest, JsonObject} from './types.js';
import type {NameHolder, NameLookup, StateReadBuilder} from './provider-adapter.js';
import {normalizeAccount} from './account-id.js';
import {googleAdsCustomers} from './google-version.js';
import {object} from './write-common.js';
import {frozen} from './created-agreement.js';
import {googleBuildLookup} from './google-atomic-builds.js';
import type {TransportResult} from './transport.js';

/**
 * Google Ads names that must be unique (r25-name-uniqueness, 2026-12-04). The pages, read 2026-12-04 at developers.google.com/google-ads/api/
 * reference/rpc/v21/ (the version AMCP sends is v25; the error enums name the same rules):
 * - CampaignErrorEnum.CampaignError DUPLICATE_CAMPAIGN_NAME: "Trying to modify the name of an active or paused campaign, where the name is already
 *   assigned": a campaign name is unique among the customer's enabled and paused campaigns.
 * - AdGroupErrorEnum.AdGroupError DUPLICATE_ADGROUP_NAME: "AdGroup with the same name already exists for the campaign.": unique within a campaign.
 * - AssetGroupErrorEnum.AssetGroupError DUPLICATE_NAME: "Each asset group in a single campaign must have a unique name.": unique within a campaign.
 * - CampaignBudgetErrorEnum.CampaignBudgetError DUPLICATE_NAME: "A campaign budget with this name already exists.": a named (shared) budget.
 * The Campaign resource's own `name` page says nothing on uniqueness, so the enums are the evidence. A removed object's name is free again (the
 * lookup of an uncertain create makes the same assumption, src/google-write-reconciliation.ts), so a campaign is judged among enabled and paused
 * ones and the others among those not removed. Names are compared exactly, as GAQL compares them: Google's own rule for case is not documented,
 * so a name that differs in case is left to Google.
 *
 * Checked: creates and renames of a campaign, an ad group, an asset group and a named budget through their mutate routes, and the same
 * creates inside a build (googleAds:mutate). An ad group or asset group under a campaign the build itself creates cannot clash and is not read.
 * A name with a quote, a backslash, a line break or more than 255 characters is not put into a query, so it is left to Google.
 */
type Resource = 'campaign' | 'campaign_budget' | 'ad_group' | 'asset_group';
interface Claim {
  resource: Resource;
  name: string;
  /** The campaign a create puts an ad group or asset group in. */
  parent?: string;
  /** The resource name a rename targets: never a holder of its own new name. */
  self?: string;
}
const routes: Record<string, Resource> = {
  campaigns: 'campaign',
  campaignBudgets: 'campaign_budget',
  adGroups: 'ad_group',
  assetGroups: 'asset_group',
};
const shownKind: Record<Resource, string> = {
  campaign: 'campaign',
  campaign_budget: 'budget',
  ad_group: 'ad group',
  asset_group: 'asset group',
};
const underCampaign = (r: Resource) => r === 'ad_group' || r === 'asset_group';
const searchLimit = 100;
const gaqlText = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 255 && !/['\\\n\r]/.test(v);
const campaignName = /^customers\/\d+\/campaigns\/\d+$/;
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const text = (row: JsonObject, field: string) => {
  const v = row[camel(field)] ?? row[field];
  return typeof v === 'string' ? v : undefined;
};
const rowsOf = (response: {data?: unknown} | undefined, resource: Resource): JsonObject[] => {
  const results = object(response?.data).results;
  return (Array.isArray(results) ? results : []).map(r => object(object(r)[camel(resource)]));
};
const livePart = (r: Resource) => (r === 'campaign' ? "IN ('ENABLED', 'PAUSED')" : "!= 'REMOVED'");
const list = (values: string[]) => values.map(v => "'" + v + "'").join(', ');

/**
 * What a write claims, and what its create's own lookup (src/google-write-reconciliation.ts) reads at prepare, in order: that lookup's answers
 * serve the check (review S3-1) unless its search was narrowed to the campaigns' budgets, which would hide a campaign of the name on another budget.
 */
interface Claims {
  claims: Claim[];
  /** The resources of the create's own lookup, one search each, in its order. */
  order: Resource[];
  /** The campaign search of that lookup is filtered by budget: its answer cannot show a campaign of the name on another budget. */
  campaignFiltered: boolean;
}
function claimsOf(plan: CompiledRequest): Claims | undefined {
  const route = /\/([A-Za-z]+):mutate$/.exec(plan.path)?.[1];
  if (plan.method !== 'POST') return undefined;
  if (route === 'googleAds') {
    const build = googleBuildLookup(plan);
    if (!build) return undefined;
    const campaigns = build.anchors.filter(a => a.resource === 'campaign');
    return {
      order: [...new Set(build.anchors.map(a => a.resource as Resource))],
      // The lookup filters campaigns by budget when every one names an existing budget (the same test as its own).
      campaignFiltered:
        campaigns.length > 0 &&
        campaigns.every(
          a =>
            !!a.parent &&
            !build.anchorTemps.includes(a.parent.ref) &&
            !/\/-\d+$/.test(a.parent.ref) &&
            gaqlText(a.parent.ref),
        ),
      claims: build.anchors.flatMap((a): Claim[] => {
        const resource = a.resource as Resource;
        if (!Object.hasOwn(shownKind, resource)) return [];
        if (!underCampaign(resource)) return [{resource, name: a.name}];
        // A parent the build itself creates is new, so nothing can be in it yet.
        return a.parent && campaignName.test(a.parent.ref) && !build.anchorTemps.includes(a.parent.ref)
          ? [{resource, name: a.name, parent: a.parent.ref}]
          : [];
      }),
    };
  }
  const resource = route ? routes[route] : undefined,
    operations = object(plan.body).operations;
  if (!resource || !Array.isArray(operations) || !operations.length) return undefined;
  const claims = direct(resource, operations);
  return {
    claims,
    order: [resource],
    campaignFiltered:
      resource === 'campaign' && operations.every(op => gaqlText(frozen(object(object(op).create), 'campaign_budget'))),
  };
}
function direct(resource: Resource, operations: unknown[]): Claim[] {
  return operations.flatMap((op): Claim[] => {
    const create = object(object(op).create),
      update = object(object(op).update);
    if (Object.keys(create).length) {
      const name = frozen(create, 'name'),
        parent = frozen(create, 'campaign');
      if (resource === 'campaign_budget' && frozen(create, 'explicitly_shared') === false) return [];
      if (underCampaign(resource))
        return typeof parent === 'string' && campaignName.test(parent)
          ? [{resource, name: name as string, parent}]
          : [];
      return [{resource, name: name as string}];
    }
    const mask = String(object(op).updateMask ?? object(op).update_mask ?? ''),
      name = frozen(update, 'name'),
      self = frozen(update, 'resource_name');
    return mask.split(',').includes('name') && typeof self === 'string' ? [{resource, name: name as string, self}] : [];
  });
}

export function googleNameLookup(
  plan: CompiledRequest,
  read: StateReadBuilder,
  prefetched?: TransportResult[],
): NameLookup | undefined {
  const found = claimsOf(plan),
    claims = found?.claims.filter(c => gaqlText(c.name));
  if (!found || !claims?.length || !plan.accountId) return undefined;
  // The answers of the create's own lookup of what exists, read once at this prepare (review S3-1): used as they are when they are one search per
  // resource, from a create (a rename's lookup is its own), and not narrowed by budget. Anything else is read again.
  const shared =
    prefetched !== undefined &&
    prefetched.length === found.order.length &&
    !found.campaignFiltered &&
    claims.every(c => c.self === undefined);
  const search = googleAdsCustomers + normalizeAccount(plan.gateway, plan.accountId) + '/googleAds:search',
    resources = [...new Set(claims.map(c => c.resource))],
    // The reads in order: for each resource the rows that hold its names, then (ad groups and asset groups renamed) the renamed rows' own campaigns.
    plans: {resource: Resource; role: 'names' | 'selves'}[] = shared
      ? found.order.map(resource => ({resource, role: 'names' as const}))
      : [],
    reads = (shared ? [] : resources).flatMap(resource => {
      const mine = claims.filter(c => c.resource === resource),
        parentCol = underCampaign(resource) ? 'campaign' : undefined,
        // A parent filter only where every claim names its parent (a rename's parent is read in the selves read).
        bound = parentCol !== undefined && mine.every(c => c.parent !== undefined),
        names = [...new Set(mine.map(c => c.name))],
        out = [
          read(
            search,
            {},
            {
              query:
                'SELECT ' +
                [
                  resource + '.resource_name',
                  resource + '.name',
                  resource + '.status',
                  ...(parentCol ? [resource + '.' + parentCol] : []),
                  ...(resource === 'campaign_budget' ? [resource + '.explicitly_shared'] : []),
                ].join(', ') +
                ' FROM ' +
                resource +
                ' WHERE ' +
                resource +
                '.name IN (' +
                list(names) +
                ') AND ' +
                resource +
                '.status ' +
                livePart(resource) +
                // A budget that is not explicitly shared takes its name from its campaign and holds none (CampaignBudget.explicitly_shared, review S2-1).
                (resource === 'campaign_budget' ? ' AND campaign_budget.explicitly_shared = TRUE' : '') +
                (bound
                  ? ' AND ' + resource + '.campaign IN (' + list([...new Set(mine.map(c => c.parent!))]) + ')'
                  : '') +
                ' LIMIT ' +
                searchLimit,
            },
            'POST',
          ),
        ];
      plans.push({resource, role: 'names'});
      const selves = [...new Set(mine.flatMap(c => (c.self && parentCol ? [c.self] : [])))];
      if (selves.length) {
        out.push(
          read(
            search,
            {},
            {
              query:
                'SELECT ' +
                resource +
                '.resource_name, ' +
                resource +
                '.campaign FROM ' +
                resource +
                ' WHERE ' +
                resource +
                '.resource_name IN (' +
                list(selves) +
                ') LIMIT ' +
                searchLimit,
            },
            'POST',
          ),
        );
        plans.push({resource, role: 'selves'});
      }
      return out;
    });
  return {
    reads,
    ...(shared ? {answered: prefetched} : {}),
    held(responses) {
      const holders: NameHolder[] = [];
      let whole = true;
      const answer = (resource: Resource, role: 'names' | 'selves') => {
        const at = plans.findIndex(p => p.resource === resource && p.role === role);
        return at < 0 ? undefined : responses[at];
      };
      for (const response of responses) {
        const data = object(response.data);
        if (data.nextPageToken || (Array.isArray(data.results) && data.results.length >= searchLimit)) whole = false;
      }
      for (const claim of claims) {
        const parentCol = underCampaign(claim.resource),
          selfRow = claim.self
            ? rowsOf(answer(claim.resource, 'selves'), claim.resource).find(
                r => text(r, 'resource_name') === claim.self,
              )
            : undefined,
          parent = claim.parent ?? (selfRow ? text(selfRow, 'campaign') : undefined);
        // A rename whose own parent could not be read cannot be judged: nothing is called taken, and the answer is not whole.
        if (parentCol && parent === undefined) {
          whole = false;
          continue;
        }
        for (const row of rowsOf(answer(claim.resource, 'names'), claim.resource)) {
          if (text(row, 'name') !== claim.name || text(row, 'resource_name') === claim.self) continue;
          if (parentCol && text(row, 'campaign') !== parent) continue;
          // The query says these too; a shared answer was read without them (review S2-1, S3-1): a budget holds a name only while explicitly shared,
          // and a campaign only while enabled or paused.
          if (claim.resource === 'campaign_budget' && (row.explicitlyShared ?? row.explicitly_shared) !== true)
            continue;
          const status = text(row, 'status');
          if (claim.resource === 'campaign' && status !== undefined && !['ENABLED', 'PAUSED'].includes(status))
            continue;
          holders.push({
            kind: shownKind[claim.resource],
            name: claim.name,
            id: text(row, 'resource_name') ?? '',
            status: text(row, 'status') ?? null,
          });
        }
      }
      return {holders, whole};
    },
  };
}
