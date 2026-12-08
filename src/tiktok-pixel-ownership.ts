import {MirrorError} from './errors.js';
import {normalizeAccount} from './account-id.js';
import {object} from './write-common.js';
import {tiktokPixelListPath} from './tiktok-custom-conversions.js';
import {tiktokRead} from './tiktok-launch-recipes.js';
import {absentPixels, pixelNotOwned, type ListedPixel, type PixelList} from './pixel-ownership.js';
import type {CampaignPreflightContext, PrerequisiteLookup, StateReadBuilder} from './provider-adapter.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * The pixels a classic TikTok write names must be ones the advertiser lists (r25-pixel-ownership, 2026-12-08; the owner's rule of 2026-12-02: a fix found on
 * one platform is applied to every provider the API allows; src/pixel-ownership.ts holds the judgement and the refusal every provider shares). The fields:
 * `pixel_id` of an ad group create (a website conversion ad group) and `creatives[].tracking_pixel_id` of an ad create or update, which TikTok documents
 * for app promotion and Instant Form ads (the same pixel list serves both). The Upgraded Smart+ ad group and ad read the pixel in their own state
 * (src/tiktok-smart-plus-pixels.ts), the classic custom conversion must belong to the pixel it names (src/tiktok-adgroup-conversions.ts) and a pixel
 * management write reads its own pixel (src/tiktok-pixels.ts); this module covers the two classic fields nothing checked.
 *
 * The advertiser's list is "Get pixels", GET /v1.3/pixel/list/ (catalog action tiktok_pixel_list_get; advertiser_id, page from 1, page_size 1 to 20; the
 * answer is `data.pixels` with pixel_id, pixel_name, pixel_code and asset_ownership, and `data.page_info` with total_page and total_number: the shape
 * src/tiktok-pixels.ts reads, checked 2026-09-26, and TikTok's SDK file yml_files/pixel_list.yml, read 2026-12-08, which lists the request fields and
 * documents no answer or error). One page is read for the review. A pixel missing while TikTok says more pages follow, a row without an ID and any other
 * shape of the answer are UNDECIDED, never a refusal: the review says the check was not done and TikTok decides when the write is sent.
 *
 * A campaign clone reads its source in the same advertiser (src/tiktok-campaign-clone.ts), so the pixel it copies is this advertiser's own at the time of
 * the read; one TikTok no longer lists has no readable name, so no same-name replacement can be decided, and the step that copies it is refused by this
 * check at its own review, with the pixels the advertiser lists.
 */
export const tiktokPixelPageSize = 20;
const gateway = 'tiktok_native_action',
  classicAdPaths = ['/v1.3/ad/create/', '/v1.3/ad/update/'];
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const count = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && v !== '') ? Number(v) : NaN);

/** Where the request names a pixel: the field of each place and its well-formed ID (the shape rules refuse the rest). */
export function tiktokNamedPixels(plan: CompiledRequest): {field: string; id: string}[] {
  if (plan.gateway !== gateway || plan.method !== 'POST') return [];
  const b = object(plan.body);
  if (plan.path === '/v1.3/adgroup/create/') return numeric(b.pixel_id) ? [{field: 'pixel_id', id: b.pixel_id}] : [];
  if (!classicAdPaths.includes(plan.path)) return [];
  return (Array.isArray(b.creatives) ? b.creatives : []).flatMap((c: unknown, i: number) => {
    const id = object(c).tracking_pixel_id;
    return numeric(id) ? [{field: 'creatives[' + i + '].tracking_pixel_id', id}] : [];
  });
}

/**
 * The advertiser's pixels in one answer of the list (its `data`), or undefined when the answer cannot be read: no list, a row without an ID, an ID that
 * is a number too large to be exact. `more`: TikTok does not say the page is the last (one page in all, every row it holds, or a page that is not full).
 */
export function tiktokPixelList(data: unknown): PixelList | undefined {
  const rows = object(data).pixels,
    info = object(object(data).page_info);
  if (!Array.isArray(rows)) return undefined;
  const pixels: ListedPixel[] = [];
  for (const row of rows) {
    const id = object(row).pixel_id,
      name = object(row).pixel_name;
    if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) return undefined;
    pixels.push({id: String(id), name: typeof name === 'string' ? name : null});
  }
  const last =
    count(info.total_page) <= 1 || count(info.total_number) <= pixels.length || pixels.length < tiktokPixelPageSize;
  return {pixels, more: !last};
}

const refusal = (named: {field: string; id: string}[], absent: string[], list: PixelList) =>
  pixelNotOwned('TIKTOK_PIXEL_NOT_OWNED', 'advertiser', absent, list, {
    field: named.find(n => absent.includes(n.id))?.field ?? 'pixel_id',
    submission: 'not_sent',
  });

/**
 * The prerequisite lookup of a raw ad group or ad write (r25-undecided-prereq: asked at prepare only): the advertiser's pixel list is read once, and a
 * pixel it does not hold refuses the prepare with the pixels it lists. Composed with the offline event set lookup in the adapter's one hook slot.
 */
export function tiktokPixelLookups(plan: CompiledRequest, read: StateReadBuilder): PrerequisiteLookup[] {
  const named = tiktokNamedPixels(plan);
  if (!named.length || !plan.accountId) return [];
  const wanted = [...new Set(named.map(n => n.id))],
    list = read(tiktokPixelListPath, {
      advertiser_id: normalizeAccount(plan.gateway, plan.accountId),
      page: 1,
      page_size: tiktokPixelPageSize,
    });
  // The scope guard knows a TikTok read by the action it names (as the review's own state reads do).
  list.action = 'tiktok_pixel_list_get';
  return [
    {
      what: 'TikTok pixels named in pixel_id and tracking_pixel_id',
      reads: [list],
      decide(responses) {
        const pixels = tiktokPixelList(object(responses[0]?.data).data),
          absent = pixels && absentPixels(wanted, pixels);
        if (!pixels || !absent) throw new Error('unreadable');
        if (absent.length) throw refusal(named, absent, pixels);
      },
    },
  ];
}

/**
 * A plan step's pixel, read before any predecessor is created (src/campaign-preflight.ts; the adapter's `campaign.preflight.prerequisites`). A step that
 * declares the `tiktok_pixel` prerequisite has its pixel read by ID there and is left to that read. A pixel an earlier step creates is a stand-in the
 * preflight generated (`standIns`) and passes as pending; a literal pixel is compared like any other. The advertiser's list is read once for the plan.
 * A list that cannot be read, or that may hold the pixel on a page not read, is reported as not checked and nothing is refused: the step's own review
 * asks again when it is prepared.
 */
export async function tiktokPixelPrerequisites(
  plan: CompiledRequest,
  context: CampaignPreflightContext,
  declared: string[],
): Promise<JsonObject[]> {
  const named = declared.includes('tiktok_pixel') ? [] : tiktokNamedPixels(plan),
    real = named.filter(n => !context.standIns.has(n.id)),
    asset_type = 'TikTok pixel in the advertiser’s list',
    assets: JsonObject[] = named.length > real.length ? [{asset_type, status: 'dependency_pending'}] : [];
  if (!real.length) return assets;
  const key = 'pixels:' + context.connectionId + ':' + context.account;
  if (!context.cache.has(key)) {
    let listed: PixelList | undefined;
    try {
      const read = await tiktokRead(
        context.service,
        context.actor,
        {account_id: context.account, connection_id: context.connectionId},
        'tiktok_pixel_list_get',
        {advertiser_id: context.account, page: 1, page_size: tiktokPixelPageSize},
      );
      listed = tiktokPixelList(read.data);
    } catch (e) {
      // A read that failed or came back incomplete leaves the check undecided, as Snapchat's does (src/snapchat-preflight.ts); an AMCP refusal of this read
      // (grant, login, scope) is raised by the step's own account read, made first. This module may not import src/undecided-prerequisite.ts, which reaches
      // every provider through the validation registry and would put this one in a runtime import cycle (tools/architecture-map.mjs).
      if (!(e instanceof MirrorError)) throw e;
    }
    context.cache.set(key, listed ?? null);
  }
  const listed = context.cache.get(key) as PixelList | null,
    wanted = [...new Set(real.map(n => n.id))],
    absent = listed ? absentPixels(wanted, listed) : undefined;
  if (listed && absent?.length) throw refusal(real, absent, listed);
  return [
    ...assets,
    ...wanted.map(id =>
      absent
        ? {
            asset_type,
            asset_id: id,
            status: 'provider_read_checked',
            meaning: 'TikTok’s pixel list for the selected advertiser returned this pixel.',
          }
        : {
            asset_type,
            asset_id: id,
            status: 'not_checked',
            meaning:
              'The advertiser’s pixel list could not be read in full, so this pixel was not checked. Nothing was refused: the ad group or ad review asks again, and TikTok decides when it is created.',
          },
    ),
  ];
}
