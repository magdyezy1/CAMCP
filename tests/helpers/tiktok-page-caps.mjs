/**
 * TikTok answers HTTP 200 with code 40002 ("page_size: number must be most N") when a list read asks for more than its cap (seen
 * live 2026-12-01). The caps are the documentation's (read 2026-12-01), never the code's:
 *   bc/get 1-50        https://business-api.tiktok.com/portal/docs/get-business-centers/v1.3
 *   bc/asset/get 1-50  https://business-api.tiktok.com/portal/docs/get-assets/v1.3
 *   pixel/list 1-20    https://business-api.tiktok.com/portal/docs/get-pixels/v1.3
 *   bc/asset/advertiser/assigned: UNVERIFIED, 20 (the smallest documented TikTok list cap)
 */
export const caps = {
  '/v1.3/bc/get/': 50,
  '/v1.3/bc/asset/get/': 50,
  '/v1.3/pixel/list/': 20,
  '/v1.3/bc/asset/advertiser/assigned/': 20,
};

/** The refusal a too-large page_size gets, or undefined when the read is within its cap. */
export function overCap(path, query) {
  const cap = caps[path];
  return cap !== undefined && Number(query.page_size) > cap
    ? {code: 40002, message: 'page_size: number must be most ' + cap, request_id: 'synthetic'}
    : undefined;
}

/** One page of `rows`, in TikTok's envelope, honoring page and page_size. */
export function pageOf(rows, query, field = 'list') {
  const size = Number(query.page_size),
    page = Number(query.page);
  return {
    code: 0,
    data: {
      [field]: rows.slice((page - 1) * size, page * size),
      page_info: {
        page,
        page_size: size,
        total_number: rows.length,
        total_page: Math.max(1, Math.ceil(rows.length / size)),
      },
    },
  };
}
