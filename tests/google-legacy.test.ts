import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../src/catalog.js';
import {Compiler} from '../src/compiler.js';
import {googleLegacyCoverage, validateGoogleMessage} from '../src/google-legacy.js';
import {adAsAdService, refuseAdMask} from '../src/google-ad-mask.js';
import {MirrorService, strictOptions} from '../src/service.js';
import {Store} from '../src/store.js';
import {NativeTransport} from '../src/transport.js';
import {assertRefused} from './helpers/assert-refused.js';
const registry = new Registry(),
  compiler = new Compiler(registry),
  gateway = 'google_ads_native_action';
const compile = (action: string, payload: Record<string, unknown>) =>
  compiler.compile(gateway, {action, account_id: '111', payload}, strictOptions);
test('legacy inventory classifies every captured alias exactly once without claiming behavior parity', () => {
  const c = googleLegacyCoverage(),
    names = registry.catalogs
      .get(gateway)!
      .actions.filter(a => !a.path)
      .map(a => a.name)
      .sort();
  assert.equal(c.total, 285);
  // Request messages of the 171 captured RPCs, less the two lifecycle goal methods Google Ads v25 removed.
  assert.equal(c.requestTypes, 169);
  assert.deepEqual(c.entries.map(e => e.action).sort(), names);
  assert.equal(c.exactBehaviorParityVerified, 0);
});
test('legacy reads use explicit resources, safe filters, exact IDs and bounded GAQL', () => {
  const p = compile('FETCH_CAMPAIGNS', {limit: 5});
  assert.equal(p.path, '/v25/customers/111/googleAds:search');
  assert.equal(p.readOnly, true);
  assert.match((p.body as any).query, /FROM campaign LIMIT 5$/);
  const k = compile('FETCH_KEYWORDS', {campaign_id: '123'});
  assert.match((k.body as any).query, /negative = FALSE/);
  assert.throws(() => compile('FETCH_KEYWORDS', {campaign_id: '1 OR 1=1'}), /decimal string/);
  assert.throws(() => compile('FETCH_CAMPAIGN_INSIGHTS', {}), /date range/i);
  assert.throws(() => compile('FETCH_CAMPAIGNS', {query: 'SELECT campaign.id FROM customer'}), /FROM/);
  assert.throws(() => compile('FETCH_CAMPAIGNS', {fields: ['campaign.id; DELETE']}), /GAQL field/);
});
test('native protobuf validation and legacy campaign creation enforce shape and pause', () => {
  const p = compile('CREATE_CAMPAIGN', {
    resource: {name: 'Draft', advertising_channel_type: 'SEARCH', campaign_budget: 'customers/111/campaignBudgets/222'},
  });
  assert.equal(p.path, '/v25/customers/111/campaigns:mutate');
  assert.equal((p.body as any).operations[0].create.status, 'PAUSED');
  assert.equal(p.readOnly, false);
  assert.throws(
    () =>
      compile('CREATE_CAMPAIGN', {
        resource: {
          name: 'Draft',
          advertising_channel_type: 'SEARCH',
          campaign_budget: 'customers/222/campaignBudgets/3',
        },
      }),
    /different Google customer/,
  );
  assert.throws(
    () =>
      compile('CREATE_CAMPAIGN', {
        resource: {
          name: 'Draft',
          advertising_channel_type: 'SEARCH',
          campaign_budget: 'customers/111/campaignBudgets/3',
          unknown: true,
        },
      }),
    /absent.*message/,
  );
  assert.throws(
    () =>
      validateGoogleMessage('google.ads.googleads.v25.services.CampaignOperation', {
        create: {name: 'a'},
        remove: 'customers/111/campaigns/2',
      }),
    /oneof/,
  );
});
test('legacy updates require explicit masks and preserve composite ad identity', () => {
  const p = compile('UPDATE_CAMPAIGN', {entity_id: '222', resource: {name: 'New'}, update_mask: 'name'});
  assert.equal((p.body as any).operations[0].update.resource_name, 'customers/111/campaigns/222');
  assert.throws(() => compile('UPDATE_CAMPAIGN', {entity_id: '222', resource: {name: 'New'}}), /update_mask/);
  assert.throws(
    () => compile('UPDATE_CAMPAIGN', {entity_id: '222', resource: {name: 'New'}, update_mask: 'status'}),
    /included in update_mask/,
  );
  const remove = compile('DELETE_AD', {ad_group_id: '222', ad_id: '333'});
  assert.equal((remove.body as any).operations[0].remove, 'customers/111/adGroupAds/222~333');
  assert.throws(() => compile('DELETE_AD', {entity_id: '333'}), /identity parts/);
  const status = compile('UPDATE_AD', {
    ad_group_id: '222',
    ad_id: '333',
    resource: {status: 'PAUSED'},
    update_mask: 'status',
  });
  assert.match(status.path, /adGroupAds:mutate$/);
  const creative = compile('UPDATE_AD', {
    ad_id: '333',
    resource: {final_urls: ['https://example.com/']},
    update_mask: 'final_urls',
  });
  assert.match(creative.path, /ads:mutate$/);
  assert.throws(
    () =>
      compile('UPDATE_AD', {
        ad_group_id: '222',
        ad_id: '333',
        resource: {status: 'PAUSED', final_urls: ['https://example.com/']},
        update_mask: 'status,final_urls',
      }),
    /Split mixed/,
  );
});
test('legacy UPDATE_AD of the ad as GAQL names it (resource.ad, mask ad.final_urls) is AdService on the ad itself', () => {
  const urls = ['https://example.com/landing'],
    // AdGroupAd.ad is Immutable in the pinned v25 document, so the ad's own field is updated on customers/C/ads/A, with the mask without its ad. prefix.
    expected = [{update: {resource_name: 'customers/111/ads/333', final_urls: urls}, update_mask: 'finalUrls'}];
  const named = compile('UPDATE_AD', {
    resource: {resource_name: 'customers/111/adGroupAds/222~333', ad: {final_urls: urls}},
    update_mask: 'ad.final_urls',
  });
  assert.match(named.path, /\/customers\/111\/ads:mutate$/);
  assert.deepEqual((named.body as any).operations, expected);
  // The ad's own name, the whole record masked as `ad`, the camelCase spelling and the ad id alone are the same change.
  const own = compile('UPDATE_AD', {
    resource: {resource_name: 'customers/111/ads/333', ad: {final_urls: urls}},
    update_mask: 'ad',
  });
  assert.deepEqual((own.body as any).operations, expected);
  const camel = compile('UPDATE_AD', {
    resource: {resourceName: 'customers/111/ads/333', ad: {finalUrls: urls}},
    updateMask: 'ad.finalUrls',
  });
  assert.deepEqual((camel.body as any).operations, expected);
  const byId = compile('UPDATE_AD', {ad_id: '333', resource: {ad: {final_urls: urls}}, update_mask: 'ad.final_urls'});
  assert.deepEqual((byId.body as any).operations, expected);
});
test('legacy UPDATE_AD that is more than the ad (a status beside it, an explicit association scope) is still judged as it always was', () => {
  const urls = ['https://example.com/landing'],
    group = 'customers/111/adGroupAds/222~333';
  assert.throws(
    () =>
      compile('UPDATE_AD', {
        resource: {resource_name: group, status: 'PAUSED', ad: {final_urls: urls}},
        update_mask: 'status,ad.final_urls',
      }),
    e => assertRefused(e, 'MIXED_AD_UPDATE', {message: /Split mixed/}),
  );
  assert.throws(
    () =>
      compile('UPDATE_AD', {
        scope: 'association',
        resource: {resource_name: group, ad: {final_urls: urls}},
        update_mask: 'ad.final_urls',
      }),
    e => assertRefused(e, 'MIXED_AD_UPDATE', {message: /conflict with explicit ad update scope/}),
  );
});
test('an update of an ad group ad that masks its ad is refused with the AdService call that makes the same change', () => {
  const urls = ['https://example.com/landing'],
    // Only a native request reaches the mask check with an ad path: UPDATE_AD takes the ad as AdService, and a status goes alone.
    update = (fields: Record<string, unknown>, update_mask: string) =>
      compile('CREATE_AD', {
        request: {operations: [{update: {resource_name: 'customers/111/adGroupAds/222~333', ...fields}, update_mask}]},
      });
  assert.throws(
    () => update({ad: {final_urls: urls}}, 'ad.final_urls'),
    (e: any) => {
      assertRefused(e, 'INVALID_UPDATE_MASK', {message: /AdGroupAd\.ad as Immutable/});
      assert.equal(e.details.field, 'update_mask');
      const [route, ...rest] = e.details.alternatives;
      assert.equal(rest.length, 0);
      assert.equal(route.kind, 'amcp_route');
      assert.equal(route.next_call.tool, 'amcp_write');
      assert.equal(route.next_call.arguments.action, 'prepare');
      assert.equal(route.next_call.arguments.gateway, 'google_ads_native_action');
      assert.deepEqual(route.next_call.arguments.arguments, {
        action: 'google_ads_v23_ad_mutate_ads',
        account_id: '111',
        payload: {
          operations: [{update: {resource_name: 'customers/111/ads/333', final_urls: urls}, update_mask: 'finalUrls'}],
        },
      });
      return true;
    },
  );
  // The other Immutable fields of the ad group ad keep the generic refusal, with no AdService remedy.
  assert.throws(
    () => update({ad_group: 'customers/111/adGroups/9'}, 'ad_group'),
    (e: any) =>
      assertRefused(e, 'INVALID_UPDATE_MASK', {message: /unknown, immutable or output-only/}) &&
      e.details.alternatives === undefined,
  );
});
test('the AdService form of an ad update is built only for an update that is one change to the ad', () => {
  const urls = ['https://example.com/landing'],
    ad = {final_urls: urls};
  assert.deepEqual(adAsAdService({ad}, 'ad.final_urls'), {resource: {final_urls: urls}, mask: ['final_urls']});
  assert.deepEqual(adAsAdService({ad}, ['ad.final_urls', 'ad.display_url']), {
    resource: {final_urls: urls},
    mask: ['final_urls', 'display_url'],
  });
  assert.deepEqual(adAsAdService({resource_name: 'customers/111/adGroupAds/222~333', ad}, 'ad'), {
    resource: {final_urls: urls, resource_name: 'customers/111/ads/333'},
    mask: ['final_urls'],
  });
  // Anything else is judged by the legacy compiler as before: no mask, a path that is not the ad's, a field beside the ad.
  assert.equal(adAsAdService({ad}, undefined), undefined);
  assert.equal(adAsAdService({ad}, 'ad.final_urls,status'), undefined);
  assert.equal(adAsAdService({ad, status: 'PAUSED'}, 'ad.final_urls'), undefined);
  assert.equal(adAsAdService({final_urls: urls}, 'final_urls'), undefined);
  // Without the ad's values or the ad group ad's name the refusal still says the route, and names what to fill in.
  assert.throws(
    () =>
      refuseAdMask({resource_name: 'customers/111/adGroupAds/222~333'}, 'ad.final_urls', 'operations[0].update_mask'),
    (e: any) => {
      assertRefused(e, 'INVALID_UPDATE_MASK');
      assert.equal(e.details.field, 'operations[0].update_mask');
      assert.equal(e.details.alternatives[0].next_call, undefined);
      assert.match(e.details.alternatives[0].text, /google_ads_v23_ad_mutate_ads/);
      assert.match(e.details.alternatives[0].text, /update_mask final_urls\./);
      return true;
    },
  );
});
test('keyword adapters keep negatives at an explicitly chosen hierarchy', () => {
  assert.throws(
    () => compile('ADD_NEGATIVE_KEYWORDS', {keywords: [{text: 'test', match_type: 'EXACT'}]}),
    /explicit keyword scope/,
  );
  const negative = compile('ADD_NEGATIVE_KEYWORDS', {
    scope: 'campaign',
    campaign_id: '222',
    keywords: [{text: 'test', match_type: 'EXACT'}],
  });
  assert.match(negative.path, /campaignCriteria:mutate$/);
  assert.equal((negative.body as any).operations[0].create.negative, true);
  const positive = compile('ADD_KEYWORDS', {ad_group_id: '222', keywords: [{text: 'test', match_type: 'EXACT'}]});
  assert.equal((positive.body as any).operations[0].create.status, 'PAUSED');
});
test('legacy MCP dry run completes through service without a token or vendor request', async () => {
  const store = new Store(':memory:');
  let calls = 0;
  try {
    const service = new MirrorService(
      registry,
      store,
      new NativeTransport((async () => {
        calls++;
        throw Error('unexpected');
      }) as typeof fetch),
    );
    const r = await service.call(
      gateway,
      {
        action: 'CREATE_CAMPAIGN',
        account_id: '111',
        payload: {
          resource: {
            name: 'Draft',
            advertising_channel_type: 'SEARCH',
            campaign_budget: 'customers/111/campaignBudgets/222',
          },
        },
        dry_run: true,
      },
      {tenantId: 't', userId: 'u', role: 'reader'},
    );
    assert.equal(r.success, true);
    assert.equal(r.data.executed, false);
    assert.equal(calls, 0);
    assert.equal(r.data.request.evidence, 'INDEPENDENT_DESIGN');
  } finally {
    store.close();
  }
});
