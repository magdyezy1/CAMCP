import type {MirrorService} from './service.js';
import type {Actor, CompiledRequest, JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {metaPrefix} from './meta-version.js';
import {metaAdSetPixel} from './meta-contracts.js';

export async function metaPrerequisites(
  service: MirrorService,
  actor: Actor,
  plan: CompiledRequest,
  connectionId: string,
  deferredPaths: string[] = [],
  required: string[] = [],
) {
  if (plan.gateway !== 'meta_native_action') return;
  const body = (plan.body ?? {}) as JsonObject,
    story = body.object_story_spec ?? {},
    checks: JsonObject[] = [];
  // `informing`: a check that only informs (an ad set's pixel under a goal that is no conversion goal, r25-pixel-ownership, 2026-12-08) leaves a list it could
  // not read in full undecided and says so, as the ad set's own review does; a check that gates (the conversion goals, the Page, Instagram) refuses, as before.
  const requireAsset = async (edge: string, id: string, label: string, informing = false) => {
    if (
      deferredPaths.some(p =>
        p.endsWith(
          '/' +
            ({promote_pages: 'page_id', adspixels: 'pixel_id', instagram_accounts: 'instagram_user_id'} as JsonObject)[
              edge
            ],
        ),
      )
    ) {
      checks.push({asset_type: label, status: 'dependency_pending'});
      return;
    }
    if (!/^[1-9][0-9]*$/.test(id))
      throw new MirrorError('PREFLIGHT_ID_REQUIRED', 'Use an explicit ' + label + ' identifier.');
    let result: JsonObject | undefined;
    try {
      result = (await service.runPlan(
        {
          ...plan,
          method: 'GET',
          path: metaPrefix + 'act_' + plan.accountId + '/' + edge,
          body: undefined,
          query: {fields: 'id', limit: 100},
          readOnly: true,
          destructive: false,
          requiresConfirmation: false,
        },
        {connection_id: connectionId, aggregate_pages: true, max_pages: 25},
        actor,
      )) as JsonObject;
    } catch (e) {
      // An informing read that failed leaves the check undecided (any refusal of AMCP's own was raised by the account read of this preflight, made first).
      // No import of src/undecided-prerequisite.ts here: it reaches every provider through the validation registry (a runtime import cycle).
      if (!informing || !(e instanceof MirrorError)) throw e;
    }
    const complete = !!result && !result.truncated && Array.isArray(result.data?.data);
    if (informing && !complete) {
      checks.push({
        asset_type: label,
        asset_id: id,
        status: 'not_checked',
        meaning:
          'The ad account’s list could not be read in full, so this ' +
          label +
          ' was not checked. Nothing was refused: the ad set review asks again, and Meta decides when it is created.',
      });
      return;
    }
    if (!complete || !result!.data.data.some((v: JsonObject) => v.id === id))
      throw new MirrorError(
        'CAMPAIGN_PREREQUISITE_REQUIRED',
        'The selected account did not confirm access to the requested ' +
          label +
          '. Fix this before creating the campaign hierarchy.',
        {asset_type: label, asset_id: id, account_id: plan.accountId, missing_fields: [label + ' access']},
      );
    checks.push({asset_type: label, asset_id: id, status: 'provider_read_checked'});
  };
  if (plan.path.endsWith('/adcreatives')) {
    const page = story.page_id ?? body.object_story_id?.split('_')[0];
    if (page) await requireAsset('promote_pages', page, 'Facebook Page');
    const instagram = story.instagram_user_id ?? story.instagram_actor_id ?? body.instagram_user_id;
    if (instagram) await requireAsset('instagram_accounts', instagram, 'Instagram account');
    // An image already in the ad account (CMP-06): when the step asks for it, the account's image list must return
    // this exact hash.
    const hash = story.link_data?.image_hash;
    if (
      required.includes('meta_image_hash') &&
      typeof hash === 'string' &&
      !deferredPaths.some(p => p.endsWith('/image_hash'))
    ) {
      if (!/^[A-Za-z0-9]{8,64}$/.test(hash))
        throw new MirrorError('PREFLIGHT_ID_REQUIRED', 'Use the exact image hash Meta returned for this ad account.');
      const images = (await service.runPlan(
        {
          ...plan,
          method: 'GET',
          path: metaPrefix + 'act_' + plan.accountId + '/adimages',
          body: undefined,
          query: {hashes: JSON.stringify([hash]), fields: 'hash,account_id'},
          readOnly: true,
          destructive: false,
          requiresConfirmation: false,
        },
        {connection_id: connectionId},
        actor,
      )) as JsonObject;
      const found =
        Array.isArray(images.data?.data) &&
        images.data.data.some(
          (v: JsonObject) =>
            v.hash === hash && (v.account_id === undefined || String(v.account_id) === String(plan.accountId)),
        );
      if (!found)
        throw new MirrorError(
          'CAMPAIGN_PREREQUISITE_REQUIRED',
          'The selected account did not return this image hash. Use an image uploaded to this ad account, or choose another image source.',
          {asset_type: 'Meta image', asset_id: hash, account_id: plan.accountId, missing_fields: ['image_hash']},
        );
      checks.push({asset_type: 'Meta image', asset_id: hash, status: 'provider_read_checked'});
    }
    const link = story.link_data?.link ?? story.video_data?.call_to_action?.value?.link;
    if (link) {
      let url: URL;
      try {
        url = new URL(link);
      } catch {
        throw new MirrorError('DESTINATION_REQUIRED', 'Use a full HTTPS destination URL.');
      }
      if (url.protocol !== 'https:' || url.username || url.password)
        throw new MirrorError('DESTINATION_REQUIRED', 'Use an HTTPS destination without embedded credentials.');
      checks.push({
        asset_type: 'destination',
        status: 'syntax_checked',
        meaning: 'Provider policy and public landing-page availability still require validation.',
      });
    }
  }
  if (plan.path.endsWith('/adsets') && ['OFFSITE_CONVERSIONS', 'VALUE'].includes(body.optimization_goal)) {
    const promoted = body.promoted_object;
    if (!promoted?.pixel_id || (!promoted.custom_event_type && !promoted.custom_conversion_id))
      throw new MirrorError(
        'CONVERSION_SETUP_REQUIRED',
        'Website conversion optimization requires the actual pixel and conversion event.',
        {missing_fields: ['promoted_object.pixel_id', 'promoted_object.custom_event_type or custom_conversion_id']},
      );
    await requireAsset('adspixels', promoted.pixel_id, 'Meta pixel');
  } else {
    // Any other ad set that names a pixel has it checked against the ad account's list too, as a raw write is at its review (r25-pixel-ownership, 2026-12-08).
    const pixel = metaAdSetPixel(plan);
    if (pixel) await requireAsset('adspixels', pixel, 'Meta pixel', true);
  }
  return checks;
}
