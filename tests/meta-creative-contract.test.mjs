// always-run: pure contract checks, no service or network
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {MirrorError} from '../dist/src/errors.js';
import {metaCreativeCopyBody, metaCreativeReadOnlyFields} from '../dist/src/creative-validation.js';

/**
 * r25-meta-creative-contract (owner frictions F1 and F2, 2026-11-30): a catalog creative with its intro card, the
 * format-automation feed, contextual_multi_ads and creative_sourcing_spec passes the contract, a creative read can be sent
 * back as a create, and a refusal names the exact path. Every ID is synthetic.
 */
const plan = body => ({
  gateway: 'meta_native_action',
  accountId: '123',
  action: 'meta_ad_account_id_adcreatives_create',
  method: 'POST',
  path: '/v26.0/act_123/adcreatives',
  query: {},
  headers: {},
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const HASH = 'abcdef0123456789abcdef0123456789';
const card = (over = {}) => ({
  image_hash: HASH,
  link: 'https://example.test/shop',
  name: 'Shop now',
  description: 'All products',
  call_to_action: {type: 'SHOP_NOW', value: {link: 'https://example.test/shop'}},
  static_card: true,
  ...over,
});
/** A catalog creative as a read of it returns it, read-only fields included. */
const read = () => ({
  id: '900',
  account_id: '123',
  status: 'ACTIVE',
  effective_object_story_id: '500_600',
  thumbnail_url: 'https://example.test/t.jpg',
  object_story_id: null,
  name: 'Catalog copy',
  product_set_id: '777',
  object_story_spec: {
    page_id: '500',
    instagram_user_id: '888',
    template_data: {
      link: 'https://example.test/',
      message: 'Hello',
      child_attachments: [card(), card({static_card: false, picture: 'https://example.test/p.jpg'})],
    },
  },
  asset_feed_spec: {optimization_type: 'FORMAT_AUTOMATION', ad_formats: ['CAROUSEL', 'COLLECTION']},
  degrees_of_freedom_spec: {
    creative_features_spec: {
      standard_enhancements_catalog: {enroll_status: 'OPT_OUT'},
      advantage_plus_creative: {enroll_status: 'OPT_OUT'},
    },
  },
  contextual_multi_ads: {enroll_status: 'OPT_OUT'},
  creative_sourcing_spec: {associated_product_set_id: '777'},
});
const refused = (body, check) =>
  assert.throws(
    () => assertWriteShape(plan(body)),
    e => e instanceof MirrorError && check(e),
  );

test('a catalog creative with its intro card, the format-automation feed, contextual_multi_ads and creative_sourcing_spec passes', () => {
  const {id, account_id, status, effective_object_story_id, thumbnail_url, object_story_id, ...rest} = read();
  assertWriteShape(plan(rest));
  // The format-automation feed alone, with no images, beside a plain story creative is still refused as a source mix.
  assert.ok(!('images' in rest.asset_feed_spec));
});

test('a feed without images needs FORMAT_AUTOMATION and ad_formats (negative: the old refusal stays)', () => {
  const story = {page_id: '500'};
  refused(
    {name: 'n', object_story_spec: story, asset_feed_spec: {ad_formats: ['CAROUSEL']}},
    e => e.code === 'CREATIVE_INPUT_REQUIRED',
  );
  refused(
    {name: 'n', object_story_spec: story, asset_feed_spec: {optimization_type: 'FORMAT_AUTOMATION'}},
    e => e.code === 'CREATIVE_INPUT_REQUIRED',
  );
  // A story with content is not a feed creative.
  refused(
    {
      name: 'n',
      object_story_spec: {page_id: '500', link_data: {link: 'https://example.test/'}},
      asset_feed_spec: {optimization_type: 'FORMAT_AUTOMATION', ad_formats: ['CAROUSEL']},
    },
    e => e.code === 'CREATIVE_INPUT_REQUIRED',
  );
  // A catalog creative still refuses a feed that carries assets.
  const {id, account_id, status, effective_object_story_id, thumbnail_url, object_story_id, ...rest} = read();
  refused({...rest, asset_feed_spec: {images: [{hash: HASH}]}}, e => e.code === 'CREATIVE_INPUT_REQUIRED');
});

test('a refused intro-card field names its exact path and why', () => {
  const base = read();
  const body = card2 => {
    const {id, account_id, status, effective_object_story_id, thumbnail_url, object_story_id, ...rest} = base;
    return {
      ...rest,
      object_story_spec: {
        ...rest.object_story_spec,
        template_data: {link: 'https://example.test/', child_attachments: card2},
      },
    };
  };
  refused(
    body([card(), card({image_hash: 'x'})]),
    e =>
      e.details.field === 'object_story_spec.template_data.child_attachments[1].image_hash' && /hash/.test(e.message),
  );
  refused(
    body([card({link: 'http://example.test/'})]),
    e => e.details.field === 'object_story_spec.template_data.child_attachments[0].link',
  );
  refused(
    body([card({bogus: 1})]),
    e => e.details.unsupported_fields.join() === 'object_story_spec.template_data.child_attachments[0].bogus',
  );
  refused(
    body([card({static_card: 'yes'})]),
    e => e.details.field === 'object_story_spec.template_data.child_attachments[0].static_card',
  );
  refused(body('card'), e => e.details.field === 'object_story_spec.template_data.child_attachments');
});

test('contextual_multi_ads and creative_sourcing_spec are objects', () => {
  const {id, account_id, status, effective_object_story_id, thumbnail_url, object_story_id, ...rest} = read();
  refused({...rest, contextual_multi_ads: 'OPT_OUT'}, e => e.details.field === 'contextual_multi_ads');
  refused({...rest, creative_sourcing_spec: [1]}, e => e.details.field === 'creative_sourcing_spec');
});

test('creative_sourcing_spec and contextual_multi_ads take only their documented sub-fields; every other path is refused by name', () => {
  const {id, account_id, status, effective_object_story_id, thumbnail_url, object_story_id, ...rest} = read();
  assertWriteShape(plan({...rest, creative_sourcing_spec: {associated_product_set_id: '777'}}));
  assertWriteShape(plan({...rest, contextual_multi_ads: {enroll_status: 'OPT_IN'}}));
  // An unknown key is refused with its path. product_media_metadata_spec and promotion_metadata_spec were pinned here as
  // refused; r25-meta-creative-coverage (owner 2026-11-30) opens them (image_template_id with a product set, the promotion
  // fields but not its id), and tests/meta-creative-nested-ids.test.mjs pins their checks and the id refusal.
  for (const key of ['source'])
    refused(
      {...rest, creative_sourcing_spec: {[key]: 'x'}},
      e =>
        e.code === 'WRITE_CONTRACT_UNAVAILABLE' &&
        e.details.unsupported_fields.join() === 'creative_sourcing_spec.' + key,
    );
  refused(
    {...rest, creative_sourcing_spec: {associated_product_set_id: 777}},
    e => e.details.field === 'creative_sourcing_spec.associated_product_set_id',
  );
  refused(
    {...rest, contextual_multi_ads: {enroll_status: 'OPT_OUT', extra: 1}},
    e => e.details.unsupported_fields.join() === 'contextual_multi_ads.extra',
  );
  refused(
    {...rest, contextual_multi_ads: {enroll_status: 'MAYBE'}},
    e => e.details.field === 'contextual_multi_ads.enroll_status',
  );
});

test('template_data and card fields that name another Page, event, offer or referral are refused by path', () => {
  const {id, account_id, status, effective_object_story_id, thumbnail_url, object_story_id, ...rest} = read();
  const withData = over => ({
    ...rest,
    object_story_spec: {...rest.object_story_spec, template_data: {...rest.object_story_spec.template_data, ...over}},
  });
  for (const key of ['branded_content_sponsor_page_id', 'event_id', 'offer_id'])
    refused(
      withData({[key]: '999'}),
      e => e.details.unsupported_fields.join() === 'object_story_spec.template_data.' + key,
    );
  for (const key of ['referral_id', 'caption_ids'])
    refused(
      withData({child_attachments: [card({[key]: key === 'caption_ids' ? ['1'] : '1'})]}),
      e => e.details.unsupported_fields.join() === 'object_story_spec.template_data.child_attachments[0].' + key,
    );
  refused(
    withData({boosted_product_set_id: 7}),
    e => e.details.field === 'object_story_spec.template_data.boosted_product_set_id',
  );
  refused(
    withData({child_attachments: [card({video_id: 7})]}),
    e => e.details.field === 'object_story_spec.template_data.child_attachments[0].video_id',
  );
});

test('a creative read goes back as a create minus its read-only fields, and passes the contract', () => {
  const copy = metaCreativeCopyBody(read());
  for (const key of metaCreativeReadOnlyFields) assert.ok(!(key in copy), key);
  assert.ok(!('object_story_id' in copy), 'a null object_story_id would clash with the story');
  assert.equal(copy.product_set_id, '777');
  assertWriteShape(plan(copy));
  // Negative: the unstripped read is refused, naming the read-only fields.
  refused(read(), e => e.code === 'WRITE_CONTRACT_UNAVAILABLE' && e.details.unsupported_fields.includes('id'));
});
