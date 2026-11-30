import {fail} from './family-kit.js';
import {listPageSize, object, previewLinksOn, text} from './ad-preview-kit.js';
import type {
  AdPreviewHooks,
  AdPreviewPage,
  AdPreviewRequest,
  AdPreviewRow,
  AdPreviewSelection,
} from './provider-adapter.js';
import type {JsonObject} from './types.js';

/**
 * TikTok's part of amcp_ad_previews (src/ad-previews.ts; registered as the `previews` hooks of src/tiktok-adapter.ts):
 * `ad/get` with a `filtering` object (named IDs, parents, and a primary status of its own), paged by number, and each
 * ad's preview link from `POST creative/ads_preview/create/` (preview_type AD).
 */
/** Where TikTok's preview links live; a link elsewhere in a response (an ad's own copy, say) is not one. */
const linkHosts = /(^|\.)(tiktok\.com|tiktokv\.com|tiktokcdn\.com|byteoversea\.com)$/;

async function select(request: AdPreviewRequest): Promise<AdPreviewSelection> {
  const {account, wanted, statuses, campaigns, adsets, base, read, matches, pageSelection, notListed} = request;
  const primary =
    wanted || statuses.includes('all') || (statuses.includes('archived') && statuses.length > 1)
      ? 'STATUS_ALL'
      : statuses.includes('archived')
        ? 'STATUS_DELETE'
        : 'STATUS_NOT_DELETE';
  // R2.5 M5 (r25-m5-verify, L1-13): after the standard ads, the Upgraded Smart+ ads follow in the same list, as pages whose token is `sp:<page>`; each of
  // their rows says `smart_plus: true` and is previewed from the Smart+ route. Both lists page by number and keep TikTok's own paging checks.
  const smartPage = async (n: number, named?: string[]): Promise<AdPreviewPage> => {
    const size = named ? named.length : listPageSize,
      response = await read({
        action: 'tiktok_smart_plus_ad_get',
        ...base,
        query: {
          advertiser_id: account,
          filtering: {...(named ? {smart_plus_ad_ids: named} : {}), ...(adsets.length ? {adgroup_ids: adsets} : {})},
          page: n,
          page_size: size,
        },
      }),
      data = response?.data,
      p = data?.page_info;
    if (
      !Array.isArray(data?.list) ||
      data.list.length > size ||
      !object(p) ||
      p.page !== n ||
      p.page_size !== size ||
      !Number.isSafeInteger(p.total_number) ||
      !Number.isSafeInteger(p.total_page) ||
      (p.total_number === 0
        ? n !== 1 || data.list.length !== 0
        : p.total_page !== Math.ceil(p.total_number / size) ||
          n > p.total_page ||
          data.list.length !== Math.min(size, p.total_number - (n - 1) * size))
    )
      fail('REPORT_SHAPE_CHANGED', 'The platform returned an invalid preview list or continuation.');
    const rows: AdPreviewRow[] = data.list.map((row: JsonObject) => {
      if (!object(row) || typeof row.smart_plus_ad_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(row.smart_plus_ad_id))
        fail('REPORT_SHAPE_CHANGED', 'The platform returned an invalid preview list or continuation.');
      if (row.advertiser_id !== undefined && row.advertiser_id !== account)
        fail('ACCOUNT_SCOPE_MISMATCH', 'Not in this account');
      return {
        id: row.smart_plus_ad_id,
        key: 'smart_plus:' + row.smart_plus_ad_id,
        name: text(row.ad_name),
        campaign: row.campaign_id,
        adset: row.adgroup_id,
        fields: {smart_plus: true},
        status: ({ENABLE: 'active', DISABLE: 'paused'} as Record<string, string>)[row.operation_status],
      };
    });
    const more = n < p.total_page;
    return {rows, after: more ? 'sp:' + (n + 1) : null, more, byNumber: true};
  };
  const pageOf = async (after: string | null, page: number, named = false): Promise<AdPreviewPage> => {
    if (after !== null && /^sp:[1-9][0-9]{0,3}$/.test(after)) return smartPage(Number(after.slice(3)));
    const size = named ? wanted!.length : listPageSize,
      response = await read({
        action: 'tiktok_ad_list',
        ...base,
        query: {
          advertiser_id: account,
          fields: [
            'advertiser_id',
            'ad_id',
            'ad_name',
            'campaign_id',
            'adgroup_id',
            'operation_status',
            'secondary_status',
          ],
          filtering: {
            primary_status: primary,
            ...(named ? {ad_ids: wanted} : {}),
            ...(campaigns.length ? {campaign_ids: campaigns} : {}),
            ...(adsets.length ? {adgroup_ids: adsets} : {}),
          },
          page,
          page_size: size,
        },
      }),
      data = response?.data,
      p = data?.page_info;
    if (
      !Array.isArray(data?.list) ||
      data.list.length > size ||
      !object(p) ||
      p.page !== page ||
      p.page_size !== size ||
      !Number.isSafeInteger(p.total_number) ||
      p.total_number < 0 ||
      !Number.isSafeInteger(p.total_page) ||
      p.total_page < 0 ||
      (p.total_number === 0
        ? page !== 1 || data.list.length !== 0 || ![0, 1].includes(p.total_page)
        : p.total_page !== Math.ceil(p.total_number / size) ||
          page > p.total_page ||
          data.list.length !== Math.min(size, p.total_number - (page - 1) * size))
    )
      fail('REPORT_SHAPE_CHANGED', 'The platform returned an invalid preview list or continuation.');
    const rows: AdPreviewRow[] = data.list.map((row: JsonObject) => {
      if (!object(row) || typeof row.ad_id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(row.ad_id))
        fail('REPORT_SHAPE_CHANGED', 'The platform returned an invalid preview list or continuation.');
      if (row.advertiser_id !== undefined && row.advertiser_id !== account)
        fail('ACCOUNT_SCOPE_MISMATCH', 'Not in this account');
      return {
        id: row.ad_id,
        name: text(row.ad_name),
        campaign: row.campaign_id,
        adset: row.adgroup_id,
        status:
          primary === 'STATUS_DELETE' ||
          ['AD_STATUS_DELETE', 'AD_STATUS_CAMPAIGN_DELETE', 'AD_STATUS_ADGROUP_DELETE'].includes(row.secondary_status)
            ? 'archived'
            : ({ENABLE: 'active', DISABLE: 'paused'} as Record<string, string>)[row.operation_status],
      };
    });
    // The standard list's last page hands on to the Smart+ list.
    return page < p.total_page || named
      ? {rows, after: null, more: page < p.total_page, byNumber: true}
      : {rows, after: 'sp:1', more: true, byNumber: true};
  };
  let rows: AdPreviewRow[],
    paging: JsonObject = {},
    missing: string[] = [];
  if (wanted) {
    const page = await pageOf(null, 1, true),
      smart = await smartPage(1, [...wanted]);
    page.rows.push(...smart.rows);
    if (
      page.more ||
      smart.more ||
      new Set(page.rows.map(row => row.key ?? row.id)).size !== page.rows.length ||
      page.rows.some(row => !wanted.includes(row.id))
    )
      fail('REPORT_SHAPE_CHANGED', 'The platform returned an invalid preview list or continuation.');
    rows = page.rows.filter(row => matches(row, true));
    const found = new Set(page.rows.map(row => row.id));
    missing = wanted.filter(id => !found.has(id));
  } else {
    const selected = await pageSelection(pageOf);
    rows = selected.chosen;
    paging = selected.paging;
  }
  return {
    rows,
    preview: async row => {
      if (row.fields?.smart_plus === true) {
        // `POST smart_plus/ad/preview/` with preview_type AD (src/tiktok-preview-reads.ts); UNVERIFIED that its answer names the link `preview_link` as the standard route does.
        const r = await read({
            action: 'tiktok_smart_plus_ad_preview',
            ...base,
            payload: {advertiser_id: account, preview_type: 'AD', smart_plus_ad_id: row.id},
          }),
          link = r?.data?.preview_link;
        return {
          links: typeof link === 'string' ? previewLinksOn(linkHosts, link) : [],
          expires: 'TikTok keeps an ad preview link for 30 days.',
        };
      }
      const r = await read({
          action: 'tiktok_ad_preview',
          ...base,
          payload: {advertiser_id: account, preview_type: 'AD', ad_id: row.id},
        }),
        link = r?.data?.preview_link;
      return {
        links: typeof link === 'string' ? previewLinksOn(linkHosts, link) : [],
        expires: 'TikTok keeps an ad preview link for 30 days.',
      };
    },
    extra: {...paging, ...notListed(missing)},
  };
}

export const tiktokAdPreviews: AdPreviewHooks = Object.freeze({platform: 'tiktok', linkHosts, select});
