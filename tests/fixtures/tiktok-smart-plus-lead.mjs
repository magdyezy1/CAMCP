import {smartPlusWebAccount, smartPlusWebAdvertiser, smartPlusWebBriefs} from './tiktok-smart-plus-web.mjs';

/**
 * A synthetic TikTok advertiser for the Smart+ Instant Form packs (package r25-m4b-smartlead): the Smart+ website advertiser of
 * tests/fixtures/tiktok-smart-plus-web.mjs, with the advertiser's published Instant Forms listed by `/page/get/`, an ad's form kept as TikTok reads it
 * back, and a Search campaign read back with `is_search_campaign` true. Account 7001; nothing here reaches TikTok.
 */
export const smartPlusLeadAccount = smartPlusWebAccount;
/** The two packs' briefs: the Instant Form pack's, and the Search twin's with its keywords. */
export function smartPlusLeadBriefs(connectionId) {
  const {traffic} = smartPlusWebBriefs(connectionId);
  const {destination_url: _url, ...base} = traffic;
  const form = {...base, name: 'Synthetic Smart+ leads', page_id: '7700149'};
  return {
    form,
    search: {
      ...form,
      name: 'Synthetic Smart+ lead search',
      keywords: [
        {keyword: 'repair shop', match_type: 'PHRASE_WORD'},
        {keyword: 'phone repair', match_type: 'PRECISE_WORD'},
      ],
    },
  };
}
export function smartPlusLeadAdvertiser({forms = [{page_id: '7700149', status: 'PUBLISHED'}]} = {}) {
  const advertiser = smartPlusWebAdvertiser({
    routes: (method, path) =>
      method === 'GET' && path === '/v1.3/page/get/'
        ? Response.json({
            code: 0,
            message: 'OK',
            request_id: 'r',
            data: {list: forms, page_info: {page: 1, page_size: 100, total_number: forms.length, total_page: 1}},
          })
        : undefined,
  });
  const fetch = async (raw, init = {}) => {
    const out = await advertiser.fetch(raw, init);
    const post = init.method === 'POST' ? String(raw) : '';
    if (post.includes('/smart_plus/campaign/create/') && JSON.parse(String(init.body)).is_search_campaign)
      [...advertiser.campaigns.values()].at(-1).is_search_campaign = true;
    if (post.includes('/smart_plus/ad/create/')) {
      const body = JSON.parse(String(init.body)),
        row = [...advertiser.ads.values()].at(-1);
      if (body.page_list) Object.assign(row, {page_list: body.page_list, landing_page_url_list: []});
    }
    return out;
  };
  return {...advertiser, fetch};
}
