import {MirrorError} from './errors.js';
import {violationSet} from './violation-set.js';
import {assertTiktokPhoneInfo, maskedPhone, tiktokLeadDestination} from './tiktok-smart-plus-adgroups.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * Smart+ lead generation ads for each destination (package r25-m4b-smartlead; matrix A8's `auto_message_list`, `phone_info` and
 * `multi_dest_list`, A13's `tracking_message_event_set_id`). The destination is the ad group's, which the review reads; what an ad of each
 * carries is what TikTok's guides and "Create an Upgraded Smart+ Ad" say (https://business-api.tiktok.com/portal/docs/<slug>/v1.3, read 2026-11-29):
 * - website form: `landing_page_url_list` of the page with the form, like a website ad (a TikTok Instant Page in `page_list` is left out);
 * - TikTok direct messages: `auto_message_list` (one welcome message, "Max size: 1"), `call_to_action_list` [{call_to_action: SEND_MESSAGE}], no
 *   `call_to_action_id`, no destination lists;
 * - instant messaging apps: a dynamic CTA, and no destination list, because "the system will automatically populate landing_page_url_list" from the
 *   ad group, except for IM_URL, where the ad names the URL (an Instant Page in `page_list` and the custom URL scheme `deeplink` are left out);
 *   `tracking_message_event_set_id` "Valid when" the ad group is instant messaging, CLICK, MESSENGER or WHATSAPP, and no `page_list`;
 * - phone call: `ad_configuration.phone_info` {phone_region_code, phone_region_calling_code, phone_number}, and `call_to_action_list`
 *   [{call_to_action: CALL_NOW}] (a TikTok Instant Page in `page_list` is left out);
 * - several destinations: `multi_dest_list`, one record per location of the ad group, `dest_type` EXTERNAL_WEBSITE with `landing_page_url` or
 *   INSTANT_PAGE with `page_id`, a dynamic CTA. The direct message destination type is spelled "TT_DIRECT_MESSAGAE" on the page, so it stays out.
 * The welcome message is read with `/creative/auto_message/get/` ("Get welcome messages within an ad account": `advertiser_id`,
 * `auto_message_type` WELCOME_MESSAGE, `auto_message_id`; the rows are `list` in the table and `auto_message_list` in the example, so both are read,
 * and `audit_status` is PASS, AUDITING or REJECTED).
 * A business phone number is the advertiser's own contact detail (the owner's O4, 2026-11-29: yes). The review shows it masked but for its last four
 * digits, and the read-back is compared on those only, so that no number is in a comparison, a log, an audit row or an error detail.
 */
export const autoMessagePath = '/v1.3/creative/auto_message/get/';
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const numeric = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const webUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > 2048 || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return ['http:', 'https:'].includes(u.protocol) && !!u.hostname;
  } catch {
    return false;
  }
};
type Fail = (field: string, message: string) => never;
type Rule = (fn: () => void) => boolean;
export interface LeadRead {
  path: string;
  query: JsonObject;
  action: string;
}

/** The one call to action a direct message or phone call ad has, when `call_to_action_list` is exactly that one record. */
export function leadCtaOnly(v: unknown): 'SEND_MESSAGE' | 'CALL_NOW' | undefined {
  const one = Array.isArray(v) && v.length === 1 && obj(v[0]) && Object.keys(v[0]).length === 1 ? v[0] : undefined;
  return one?.call_to_action === 'SEND_MESSAGE' || one?.call_to_action === 'CALL_NOW' ? one.call_to_action : undefined;
}

/** The shape rules of the lead ad keys; `rule` records a refusal and goes on (src/tiktok-smart-plus-ads.ts `collect`). */
export function assertLeadAdShape(b: JsonObject, rule: Rule, invalid: Fail): void {
  const ac = obj(b.ad_configuration) ? b.ad_configuration : {};
  if (b.auto_message_list !== undefined)
    rule(() => {
      const l = b.auto_message_list;
      if (
        !Array.isArray(l) ||
        l.length !== 1 ||
        !obj(l[0]) ||
        Object.keys(l[0]).some(k => k !== 'auto_message_id') ||
        !numeric(l[0].auto_message_id)
      )
        invalid(
          'auto_message_list',
          'auto_message_list must hold exactly one {auto_message_id}, the ID of a welcome message.',
        );
    });
  if (b.multi_dest_list !== undefined)
    rule(() => {
      const l = b.multi_dest_list;
      if (!Array.isArray(l) || l.length !== 2)
        invalid('multi_dest_list', 'multi_dest_list holds two destinations: the website URL and the Instant Form.');
      // Each destination is judged on its own (r25-violations-waves-1b); the once-each rule reads their types, so it runs only when all held.
      const types = new Set<string>(),
        set = violationSet('INVALID_TIKTOK_SMART_PLUS_AD');
      (l as unknown[]).forEach((d, i) => {
        const at = 'multi_dest_list/' + i;
        const held = set.rule(at, () => {
          if (!obj(d)) invalid(at, 'Each destination is an object.');
          const x = d as JsonObject;
          if (x.dest_type === 'EXTERNAL_WEBSITE') {
            if (
              Object.keys(x).some(k => !['dest_type', 'landing_page_url'].includes(k)) ||
              !webUrl(x.landing_page_url)
            )
              invalid(
                at,
                'A EXTERNAL_WEBSITE destination holds landing_page_url, an http or https URL, and nothing else.',
              );
          } else if (x.dest_type === 'INSTANT_PAGE') {
            if (Object.keys(x).some(k => !['dest_type', 'page_id'].includes(k)) || !numeric(x.page_id))
              invalid(
                at,
                'An INSTANT_PAGE destination holds page_id, the ID of a published Instant Form, and nothing else.',
              );
          } else
            invalid(
              at + '/dest_type',
              'dest_type is EXTERNAL_WEBSITE or INSTANT_PAGE: the direct message destination is not qualified (its type is spelled TT_DIRECT_MESSAGAE on TikTok’s page).',
            );
        });
        if (held) types.add((d as JsonObject).dest_type as string);
      });
      if (!set.found.length && types.size !== 2)
        set.rule('multi_dest_list', () =>
          invalid('multi_dest_list', 'The two destinations are the website URL and the Instant Form, once each.'),
        );
      set.done();
    });
  if (ac.phone_info !== undefined)
    rule(() => assertTiktokPhoneInfo(ac.phone_info, 'ad_configuration.phone_info', invalid));
  if (obj(ac.tracking_info) && ac.tracking_info.tracking_message_event_set_id !== undefined)
    rule(() => {
      if (!numeric((ac.tracking_info as JsonObject).tracking_message_event_set_id))
        invalid(
          'ad_configuration.tracking_info.tracking_message_event_set_id',
          'tracking_message_event_set_id must be the numeric ID of a message event set.',
        );
    });
  if (leadCtaOnly(b.call_to_action_list) !== undefined && ac.call_to_action_id !== undefined)
    rule(() =>
      invalid(
        'ad_configuration.call_to_action_id',
        'A direct message or phone call ad has call_to_action_list and no dynamic CTA (call_to_action_id).',
      ),
    );
}

/** The reads the ad's lead keys need: each welcome message it names. */
export function leadAdReads(advertiser: string | undefined, b: JsonObject): LeadRead[] {
  return Array.isArray(b.auto_message_list)
    ? b.auto_message_list
        .filter((m: JsonObject) => obj(m) && numeric(m.auto_message_id))
        .map((m: JsonObject) => ({
          path: autoMessagePath,
          query: {advertiser_id: advertiser, auto_message_type: 'WELCOME_MESSAGE', auto_message_id: m.auto_message_id},
          action: 'tiktok_creative_auto_message_get',
        }))
    : [];
}

/** Whether the ad names an Instant Form in `multi_dest_list` (the form is read as an Instant Form ad's is). */
export const multiInstantForm = (b: JsonObject): string | undefined =>
  Array.isArray(b.multi_dest_list)
    ? (b.multi_dest_list.find((d: JsonObject) => obj(d) && d.dest_type === 'INSTANT_PAGE') as JsonObject | undefined)
        ?.page_id
    : undefined;

/**
 * What the ad group says of the ads it takes, checked at review and again before execution (the state is read twice): each destination's own
 * keys are required and no other destination's is allowed. `group` is the ad group row, `data` the data of every state read.
 */
export function leadAdPrerequisites(b: JsonObject, group: JsonObject, data: JsonObject[], invalid: Fail): void {
  const d = tiktokLeadDestination(group);
  if (!d || d === 'instant_form') return;
  const ac = obj(b.ad_configuration) ? b.ad_configuration : {};
  const label = {
    website: 'website form',
    direct_message: 'TikTok direct message',
    im_app: 'instant messaging app',
    phone: 'phone call',
    multi: 'multiple destination',
    instant_form: 'Instant Form',
  }[d];
  const has: Record<string, boolean> = {
    landing_page_url_list: b.landing_page_url_list !== undefined,
    page_list: b.page_list !== undefined,
    auto_message_list: b.auto_message_list !== undefined,
    multi_dest_list: b.multi_dest_list !== undefined,
    call_to_action_list: b.call_to_action_list !== undefined,
    'ad_configuration.phone_info': ac.phone_info !== undefined,
  };
  const takes: Record<string, string[]> = {
    website: ['landing_page_url_list'],
    direct_message: ['auto_message_list', 'call_to_action_list'],
    im_app: [],
    phone: ['ad_configuration.phone_info', 'call_to_action_list'],
    multi: ['multi_dest_list'],
  };
  if (d === 'im_app') {
    // The ad's destination is the ad group's, except for IM_URL, where the ad names the URL (the guide's destination table).
    const type = group.messaging_app_type;
    if (typeof type !== 'string')
      invalid(
        'adgroup_id',
        'Ad group ' +
          b.adgroup_id +
          ' was read without its messaging app type, so its ads’ destination cannot be judged.',
      );
    if (type === 'IM_URL') takes.im_app = ['landing_page_url_list'];
    const sets = ac.tracking_info;
    if (obj(sets) && sets.tracking_message_event_set_id !== undefined) {
      if (group.optimization_goal !== 'CLICK' || !['MESSENGER', 'WHATSAPP'].includes(type) || has.page_list)
        invalid(
          'ad_configuration.tracking_info.tracking_message_event_set_id',
          'tracking_message_event_set_id is valid for an instant messaging ad group that optimizes for CLICK with MESSENGER or WHATSAPP, and for an ad with no page_list.',
        );
    }
  } else if (obj(ac.tracking_info) && ac.tracking_info.tracking_message_event_set_id !== undefined)
    invalid(
      'ad_configuration.tracking_info.tracking_message_event_set_id',
      'tracking_message_event_set_id belongs to the ads of instant messaging app ad groups.',
    );
  for (const key of Object.keys(has))
    if (has[key] && !takes[d]!.includes(key))
      invalid(
        key,
        'Ad group ' +
          b.adgroup_id +
          ' is a ' +
          label +
          ' ad group: its ads take no ' +
          key.replace('ad_configuration.', 'ad_configuration.') +
          '.',
      );
  for (const key of takes[d]!)
    if (!has[key]) invalid(key, 'Ad group ' + b.adgroup_id + ' is a ' + label + ' ad group: its ads need ' + key + '.');
  if (d === 'direct_message' && leadCtaOnly(b.call_to_action_list) !== 'SEND_MESSAGE')
    invalid(
      'call_to_action_list',
      'A TikTok direct message ad has call_to_action_list [{"call_to_action": "SEND_MESSAGE"}].',
    );
  if (d === 'phone' && leadCtaOnly(b.call_to_action_list) !== 'CALL_NOW')
    invalid('call_to_action_list', 'A phone call ad has call_to_action_list [{"call_to_action": "CALL_NOW"}].');
  if (d === 'multi') {
    // The destinations are the ad group's locations (the page: "make sure the destinations match your ad group level optimization location combination").
    const wanted = Array.isArray(group.optimization_locations)
      ? group.optimization_locations.map((l: JsonObject) => (obj(l) ? (l.promotion_target_type as string) : '')).sort()
      : undefined;
    const given = (b.multi_dest_list as JsonObject[]).map(x => x.dest_type as string).sort();
    if (wanted && JSON.stringify(wanted) !== JSON.stringify(given))
      invalid(
        'multi_dest_list',
        'The destinations must match the ad group’s optimization locations (' + wanted.join(' and ') + ').',
      );
  }
  // The welcome message the ad names exists for the advertiser and was not rejected.
  if (d === 'direct_message') {
    const id = (b.auto_message_list as JsonObject[])[0]!.auto_message_id as string;
    const rows = data.flatMap(x => (Array.isArray(x.auto_messages) ? x.auto_messages : [])) as JsonObject[];
    const row = rows.find(r => obj(r) && String(r.auto_message_id) === id);
    if (!row)
      throw new MirrorError(
        'STATE_TARGET_MISMATCH',
        'Welcome message ' + id + ' was not returned for the selected advertiser.',
        {
          auto_message_id: id,
        },
      );
    if (row.rejected === true)
      invalid('auto_message_list', 'Welcome message ' + id + ' was rejected in review and cannot be used.');
  }
}

/** What the review shows of an ad's destination, with a phone number masked but for its last four digits. */
export function leadAdImpact(b: JsonObject): JsonObject | undefined {
  const ac = obj(b.ad_configuration) ? b.ad_configuration : {};
  if (Array.isArray(b.auto_message_list))
    return {direct_message: {auto_message_id: (b.auto_message_list as JsonObject[])[0]!.auto_message_id}};
  if (obj(ac.phone_info))
    return {phone_call: {region: ac.phone_info.phone_region_code, number: maskedPhone(ac.phone_info.phone_number)}};
  if (Array.isArray(b.multi_dest_list))
    return {
      destinations: (b.multi_dest_list as JsonObject[]).map(x =>
        x.dest_type === 'INSTANT_PAGE' ? {instant_form: x.page_id} : {landing_page_url: x.landing_page_url},
      ),
    };
  if (b.page_list === undefined && b.landing_page_url_list === undefined)
    return {instant_messaging: 'the destination TikTok fills in from the ad group'};
  return undefined;
}

/** The lead keys of an ad read, in the comparable form (a phone number reduced to its region and last four digits). */
export function leadAdProjection(out: JsonObject, row: JsonObject): void {
  if (Array.isArray(row.auto_message_list))
    out.auto_message_list = row.auto_message_list
      .map((m: JsonObject) => (obj(m) ? String(m.auto_message_id ?? '') : ''))
      .sort();
  if (Array.isArray(row.call_to_action_list))
    out.call_to_action_list = row.call_to_action_list
      .map((c: JsonObject) => (obj(c) ? String(c.call_to_action ?? '') : ''))
      .sort();
  if (Array.isArray(row.multi_dest_list))
    out.multi_dest_list = row.multi_dest_list
      .map((x: JsonObject) =>
        obj(x) ? {dest_type: x.dest_type ?? null, target: String(x.landing_page_url ?? x.page_id ?? '')} : null,
      )
      .sort((p: unknown, q: unknown) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : 1));
  if (obj(out.ad_configuration) && obj(out.ad_configuration.phone_info)) {
    const p = out.ad_configuration.phone_info;
    out.ad_configuration = {
      ...out.ad_configuration,
      phone_info: Object.keys(p).length
        ? {
            region: p.phone_region_code ?? null,
            calling_code: p.phone_region_calling_code ?? null,
            number: maskedPhone(p.phone_number),
          }
        : {},
    };
  }
}
/**
 * The state read of a welcome message: TikTok confirms success and lists the messages of the advertiser (`list` in the page's table and
 * `auto_message_list` in its example, so either holds them). Whether the message the ad names is among them is the prerequisites' to say.
 */
export function validateTiktokAutoMessageState(read: CompiledRequest, data: JsonObject): boolean {
  if (read.path !== autoMessagePath) return false;
  const rows = obj(data.data)
    ? Array.isArray(data.data.list)
      ? data.data.list
      : data.data.auto_message_list
    : undefined;
  if (data.code !== 0 || !Array.isArray(rows))
    throw new MirrorError('STATE_READ_FAILED', 'TikTok state must confirm success and contain its welcome messages.');
  return true;
}
/**
 * The request of a lead create as a review shows it and its audit row keeps it (the adapter's `shownRequest`; the plan itself, which is sent, is
 * untouched): each `phone_info` holds its number masked but for the last four digits, so the approver can check which number it is and no review,
 * audit row or log carries the whole number (the owner's O4, 2026-11-29). A request with no `phone_info` is returned as it is.
 */
export function tiktokShownRequest(plan: CompiledRequest): unknown {
  const mask = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(mask);
    if (!obj(v)) return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        k === 'phone_info' && obj(x) && x.phone_number !== undefined
          ? {...x, phone_number: maskedPhone(x.phone_number)}
          : mask(x),
      ]),
    );
  };
  return obj(plan.body) && JSON.stringify(plan.body).includes('"phone_info"') ? {...plan, body: mask(plan.body)} : plan;
}
/**
 * What a review keeps of the welcome messages a read returned: each ID and whether TikTok rejected it. The review state drops `audit_status` by name (it
 * moves by itself, src/tiktok-adapter.ts `tiktokReviewVolatile`), so a gate that needs it keeps it as this fact, which does not move when a message
 * goes from AUDITING to PASS.
 */
export function tiktokAutoMessageState(read: CompiledRequest, d: JsonObject): JsonObject | undefined {
  if (read.path !== autoMessagePath || !obj(d.data)) return undefined;
  const rows = Array.isArray(d.data.list)
    ? d.data.list
    : Array.isArray(d.data.auto_message_list)
      ? d.data.auto_message_list
      : undefined;
  if (!rows) return undefined;
  return {
    data: {
      auto_messages: rows
        .filter((r: JsonObject) => obj(r))
        .map((r: JsonObject) => ({auto_message_id: String(r.auto_message_id), rejected: r.audit_status === 'REJECTED'}))
        .sort((a: JsonObject, b: JsonObject) => (a.auto_message_id < b.auto_message_id ? -1 : 1)),
    },
  };
}
