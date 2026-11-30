import type {ReviewedFamily} from './reviewed-family.js';
import type {JsonObject} from './types.js';
import {
  catalogFamily,
  catalogRole,
  checkIds,
  invalid,
  obj,
  requireCatalog,
  unverified,
  type Role,
  type Route,
} from './tiktok-catalog-kit.js';
import {tiktokCatalogIdPattern} from './tiktok-catalog-scope.js';
import {defineFamily, fail} from './family-kit.js';

/**
 * TikTok catalog videos: upload by a CSV file URL and delete one (r25-m4b-catalogs, stage E). Pages read 2026-11-29 on
 * business-api.tiktok.com (/portal/docs/<slug>/v1.3):
 *  - upload-catalog-videos-via-a-file-url: POST /v1.3/catalog/video/file/ `bc_id`, `catalog_id` (an E-commerce catalog that
 *    is not multi-country, with Catalog Management permission), `file_url` (the download URL of a CSV file whose rows hold
 *    `video_name`, `video_link`, `sku_id_list` and optional description fields: the page's "Catalog video parameters"),
 *    and optional `advertiser_ids` (at most 100 ad accounts to sync the videos to, within the Business Center). The
 *    answer is `data.feed_log_id`, whose result `/catalog/video/log/` gives.
 *  - get-the-catalog-video-handling-log: GET /catalog/video/log/ -> `data.video_feed_log.process_status` (PROCESSING,
 *    SUCCESS, FAILED, WAITING) and the add, delete, error and warning counts.
 *  - get-the-uploaded-catalog-videos-within-a-catalog: GET /catalog/video/get/ `catalog_video_ids` (50) -> `data.videos[]`
 *    (`catalog_video_id`).
 *  - delete-uploaded-catalog-videos: POST /catalog/video/delete/ `catalog_video_ids` ("Max size: 1"); `data` is empty.
 * The video fields live in the CSV at `file_url`, not in the request, so AMCP never sees a video's fields; the review shows
 * the file address and the accounts. AMCP syncs the videos only to the selected advertiser: another account's creative
 * library is not this login's to change here (the page allows up to 100). Uploading from `amcp_media`'s staging is not
 * built: the route takes a CSV address, and the media staging holds videos, not catalog files.
 */
const code = 'INVALID_TIKTOK_CATALOG_VIDEO',
  source = 'https://business-api.tiktok.com/portal/docs/';
const ctx = (b: JsonObject) => ({bc: b.bc_id, catalog: b.catalog_id});
const idOk = (v: unknown): v is string => typeof v === 'string' && tiktokCatalogIdPattern.test(v);

const roles: Record<string, Role> = {
  catalog: catalogRole,
  videos: {
    path: '/v1.3/catalog/video/get/',
    action: 'tiktok_catalog_video_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), catalog_video_ids: c.ids as string[]}),
    project(data) {
      if (!Array.isArray(data.videos)) unverified('TikTok did not list the catalog videos.');
      return {
        videos: (data.videos as unknown[])
          .filter(obj)
          .map(v => String(v.catalog_video_id))
          .sort(),
      };
    },
  },
  gone: {
    path: '/v1.3/catalog/video/get/',
    action: 'tiktok_catalog_video_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), catalog_video_ids: c.ids as string[]}),
    project(data) {
      if (!Array.isArray(data.videos)) unverified('TikTok did not list the catalog videos.');
      return {
        still_present: (data.videos as unknown[])
          .filter(obj)
          .map(v => String(v.catalog_video_id))
          .sort(),
      };
    },
  },
  log: {
    path: '/v1.3/catalog/video/log/',
    action: 'tiktok_catalog_video_log_get',
    query: c => ({bc_id: String(c.bc), catalog_id: String(c.catalog), feed_log_id: String(c.log)}),
    project(data) {
      const l = data.video_feed_log;
      if (!obj(l) || typeof l.process_status !== 'string') unverified('TikTok did not return the video handling log.');
      return {
        log: {process_status: l.process_status, error_count: typeof l.error_count === 'number' ? l.error_count : null},
      };
    },
  },
};

const routes: Record<string, Route> = {
  '/v1.3/catalog/video/file/': {
    kind: 'upload',
    operation: 'create',
    entity: 'catalog video upload',
    allowed: ['bc_id', 'catalog_id', 'file_url', 'advertiser_ids'],
    check(b, p) {
      checkIds(b, code);
      let url: URL | undefined;
      try {
        url = new URL(String(b.file_url));
      } catch {
        /* refused below */
      }
      if (
        typeof b.file_url !== 'string' ||
        !url ||
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password
      )
        invalid(
          code,
          'file_url',
          'file_url must be the http or https address of the CSV file, without a user name or password.',
        );
      if (b.advertiser_ids !== undefined) {
        const l = b.advertiser_ids;
        if (!Array.isArray(l) || !l.length || l.length > 100 || !l.every(idOk) || new Set(l).size !== l.length)
          invalid(code, 'advertiser_ids', 'advertiser_ids must list 1 to 100 unique ad account IDs (TikTok’s page).');
        if ((l as string[]).some(id => id !== p.accountId))
          invalid(code, 'advertiser_ids', 'Videos are synced only to the selected advertiser (' + p.accountId + ').');
      }
    },
    reads: b => [{role: 'catalog', ctx: ctx(b)}],
    prerequisites(b, states) {
      const c = requireCatalog(b, states);
      if (c.catalog_type !== 'ECOM')
        invalid(
          code,
          'catalog_id',
          'Catalog videos belong to E-commerce catalogs (ECOM); catalog ' +
            b.catalog_id +
            ' is ' +
            String(c.catalog_type) +
            '.',
        );
    },
    impact: b => ({
      provider: 'tiktok',
      scope: 'catalog_videos',
      operation: 'upload',
      catalog_id: b.catalog_id,
      file_url: b.file_url,
      sync_to_advertisers: b.advertiser_ids ?? [],
      may_affect_serving: false,
      effect:
        'TikTok downloads the CSV file and adds the videos it lists to the catalog, tied to the SKUs it names, asynchronously. With advertiser_ids the videos also appear in that ad account’s creative library. The video rows are in the file; AMCP does not read them.',
      verification: 'Reads the video handling log and expects it to end SUCCESS with no error.',
      source: source + 'upload-catalog-videos-via-a-file-url/v1.3',
    }),
    outcome: (_b, d) => idOk(d.feed_log_id),
    verification: (b, receipt) => [
      {
        role: 'log',
        ctx: {...ctx(b), log: receipt.feed_log_id},
        expected: {log: {process_status: 'SUCCESS', error_count: 0}},
        id: 'video handling ' + receipt.feed_log_id,
      },
    ],
  },
  '/v1.3/catalog/video/delete/': {
    kind: 'delete',
    operation: 'delete',
    entity: 'catalog video',
    allowed: ['bc_id', 'catalog_id', 'catalog_video_ids'],
    check(b) {
      checkIds(b, code);
      const l = b.catalog_video_ids;
      if (!Array.isArray(l) || l.length !== 1 || !idOk(l[0]))
        invalid(
          code,
          'catalog_video_ids',
          'catalog_video_ids must hold exactly one catalog video ID (TikTok’s page: max size 1).',
        );
    },
    reads: b => [
      {role: 'catalog', ctx: ctx(b)},
      {role: 'videos', ctx: {...ctx(b), ids: b.catalog_video_ids}},
    ],
    prerequisites(b, states) {
      requireCatalog(b, states);
      const have = states[1]?.videos;
      if (!Array.isArray(have)) unverified('Missing verified video state.');
      if (!have.includes((b.catalog_video_ids as string[])[0]))
        fail(
          'STATE_NOT_FOUND',
          'Catalog video ' + (b.catalog_video_ids as string[])[0] + ' is not in catalog ' + b.catalog_id + '.',
          {},
        );
    },
    impact: b => ({
      provider: 'tiktok',
      scope: 'catalog_videos',
      operation: 'delete',
      catalog_id: b.catalog_id,
      catalog_video_ids: b.catalog_video_ids,
      may_affect_serving: true,
      effect:
        'Deletes the catalog video. Ads that use it may stop showing it, and copies synced to ad accounts are not read here. A deletion cannot be undone.',
      verification: 'Reads the catalog videos again and expects it gone.',
      source: source + 'delete-uploaded-catalog-videos/v1.3',
    }),
    outcome: () => true,
    verification: b => [
      {
        role: 'gone',
        ctx: {...ctx(b), ids: b.catalog_video_ids},
        expected: {still_present: []},
        id: 'catalog video ' + (b.catalog_video_ids as string[])[0],
      },
    ],
    destructive: () => true,
    targets: b => (b.catalog_video_ids as string[]).map(id => ({id})),
  },
};

export const tiktokCatalogVideoFamily: ReviewedFamily = defineFamily(
  catalogFamily({
    name: 'tiktok_catalog_videos',
    module: 'src/tiktok-catalog-videos.ts',
    tests: ['tests/tiktok-catalog-videos.test.mjs'],
    code,
    roles,
    routes,
    retryReadAfterMs: 5000,
    verifyEveryTime: true,
  }),
);
