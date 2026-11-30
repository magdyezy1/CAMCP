// always-run: a catalog creative's nested fields. Every accepted value is shape-checked or its IDs are read against the account.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {metaAppStoreKeys, metaCreativeAssetIds} from '../dist/src/meta-creative-assets.js';
import {metaPreflight} from '../dist/src/meta-preflight.js';
import {metaCreativeCopyBody, metaCreativeReadOnlyFields} from '../dist/src/creative-validation.js';

/**
 * r25-meta-creative-contract, lead review of 2026-11-30 (S1-1 to S1-4, S2-1 to S2-5, S3-5): the reviewer's probes as tests.
 * A request carried a foreign video, foreign image hashes, another Page's call to action, a lead form, an app and a
 * `javascript:` link inside template_data fields that were accepted by key name alone. Every ID is synthetic.
 */
const actor = {tenantId: 'nested', userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  gateway = 'meta_native_action',
  OWN = 'a1b2c3d4e5f6a7b8',
  FOREIGN_HASH = 'ffffffffffffffff',
  FOREIGN_VIDEO = '9999';
const plan = body => ({
  gateway,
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
const catalog = (td = {}, over = {}) => ({
  name: 'Nested',
  product_set_id: '777',
  object_story_spec: {page_id: '500', template_data: {link: 'https://example.test/', message: 'Hi', ...td}},
  ...over,
});
const TD = 'object_story_spec.template_data.';
const refused = (body, code, check = () => true) =>
  assert.throws(
    () => assertWriteShape(plan(body)),
    e => e.code === code && check(e),
    JSON.stringify(body).slice(0, 200),
  );
const passes = body => assert.doesNotThrow(() => assertWriteShape(plan(body)), JSON.stringify(body).slice(0, 200));

function fixture(over = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 79).toString('base64')),
    connection = {
      id: 'nested-login',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['ads_management', 'pages_show_list', 'pages_read_engagement'],
    };
  store.putConnection(admin, connection, {accessToken: 'synthetic-user-token'});
  // Set 777 is in catalog 888 (business b1, the account's); set 778 is in catalog 999 (business other-business).
  const state = {hashes: [OWN], videos: ['7001'], ...over};
  const sent = [],
    reads = [],
    queries = [];
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init) => {
      const u = new URL(String(url)),
        path = u.pathname;
      if (init?.method !== 'GET') {
        const raw = String(init.body);
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = Object.fromEntries(
            [...new URLSearchParams(raw)].map(([k, v]) => {
              try {
                return [k, JSON.parse(v)];
              } catch {
                return [k, v];
              }
            }),
          );
        }
        sent.push(parsed);
        return Response.json({id: '900'});
      }
      reads.push(path);
      if (path === '/v26.0/act_123')
        return Response.json({id: 'act_123', currency: 'USD', account_status: 1, business: {id: 'b1'}});
      if (path.endsWith('/promote_pages')) return Response.json({data: state.pages ?? [{id: '500'}]});
      if (path === '/v26.0/act_123/instagram_accounts')
        return Response.json({data: (state.igAccounts ?? ['888']).map(id => ({id}))});
      if (path === '/v26.0/act_123/adimages') {
        const asked = JSON.parse(u.searchParams.get('hashes') ?? '[]');
        return Response.json({
          data: asked.filter(h => state.hashes.includes(h)).map(hash => ({hash, account_id: '123'})),
        });
      }
      if (path === '/v26.0/act_123/advideos') return Response.json({data: state.videos.map(id => ({id}))});
      if (path === '/v26.0/b1/client_product_catalogs')
        return state.clientCatalogs
          ? Response.json(state.clientCatalogs)
          : Response.json({error: {message: 'Unsupported get request.', code: 100, error_subcode: 33}}, {status: 400});
      if (path === '/v26.0/500/leadgen_forms') {
        queries.push({path});
        return Response.json({data: (state.forms ?? ['4242']).map(id => ({id}))});
      }
      if (path === '/v26.0/act_123/advertisable_applications') {
        queries.push({apps: true, ...Object.fromEntries(u.searchParams)});
        if (state.appsFail) return Response.json({error: {message: 'boom', code: 1}}, {status: 500});
        return Response.json({
          data: state.apps ?? [
            {
              id: '3001',
              object_store_urls: {
                itunes: 'https://apps.apple.com/us/app/example/id123456789',
                google_play: 'https://play.google.com/store/apps/details?id=com.example.app',
              },
            },
          ],
        });
      }
      if (path === '/v26.0/888/products' || path === '/v26.0/999/products') {
        const want = String(JSON.parse(u.searchParams.get('filter') ?? '{}')?.id?.eq);
        queries.push({path, ...Object.fromEntries(u.searchParams)});
        if (state.productsError)
          return Response.json({error: {code: 100, message: 'Invalid parameter'}}, {status: 400});
        const own = path.includes('999') ? (state.products999 ?? ['5002']) : (state.products ?? ['5001']);
        return Response.json({data: (state.ignoreFilter ? own : own.filter(id => id === want)).map(id => ({id}))});
      }
      if (path === '/v26.0/777') return Response.json({id: '777', product_catalog: {id: '888'}});
      if (path === '/v26.0/778') return Response.json({id: '778', product_catalog: {id: '999'}});
      if (path === '/v26.0/888') return Response.json({id: '888', business: {id: 'b1'}});
      if (path === '/v26.0/999') return Response.json({id: '999', business: {id: 'other-business'}});
      throw Error('Unexpected synthetic route ' + path);
    }),
    undefined,
    {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  );
  const call = (action, extra) => service.call('amcp_write', {action, ...extra}, actor);
  return {
    store,
    state,
    sent,
    reads,
    queries,
    execute: r =>
      call('execute', {review_id: r.data.review_id, idempotency_key: r.data.idempotency_key, confirmed: true}),
    prepare: payload =>
      call('prepare', {
        gateway,
        connection_id: connection.id,
        arguments: {action: 'meta_creative_create', account_id: '123', payload},
      }),
  };
}
const withFixture = async (over, run) => {
  const f = fixture(over);
  try {
    await run(f);
  } finally {
    f.store.close();
  }
};

// ---- S1-1, S1-4, S2-3: fields no ownership read covers are refused by path ----
// app_link_spec and sponsorship_info were refused here; the addendum of 2026-11-30 opens them (tests at the end).

// ---- S1-2: static_fallback_spec ----
test('static_fallback_spec: a javascript: link, another Page, lead form or app in its call to action and unknown keys are refused', () => {
  const ok = {image_hash: OWN, link: 'https://example.test/s', message: 'm', name: 'n', description: 'd'};
  passes(catalog({static_fallback_spec: ok}));
  passes(
    catalog({
      static_fallback_spec: {...ok, call_to_action: {type: 'SHOP_NOW', value: {link: 'https://example.test/'}}},
    }),
  );
  refused(
    catalog({static_fallback_spec: {...ok, link: 'javascript:alert(1)'}}),
    'DESTINATION_REQUIRED',
    e => e.details.field === TD + 'static_fallback_spec.link',
  );
  refused(catalog({static_fallback_spec: {...ok, link: 'http://example.test/'}}), 'DESTINATION_REQUIRED');
  refused(
    catalog({
      static_fallback_spec: {
        call_to_action: {type: 'SIGN_UP', value: {lead_gen_form_id: '4242', page: '4343', application: '4444'}},
      },
    }),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === TD + 'static_fallback_spec.call_to_action.value',
  );
  refused(
    catalog({static_fallback_spec: {...ok, page_id: '1'}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === TD + 'static_fallback_spec.page_id',
  );
  refused(
    catalog({static_fallback_spec: {...ok, image_hash: 'x'}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === TD + 'static_fallback_spec.image_hash',
  );
});

// ---- S1-3: image_layer_specs ----
test('image_layer_specs: only the SDK keys, the frame image through a hash, enums and whole numbers; content is refused', () => {
  const layer = {
    layer_type: 'frame_overlay',
    frame_source: 'custom',
    frame_image_hash: OWN,
    opacity: 50,
    scale: 100,
    overlay_position: 'top_left',
  };
  passes(catalog({image_layer_specs: [layer]}));
  refused(
    catalog({image_layer_specs: [{...layer, content: {text: 'x'}}]}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === TD + 'image_layer_specs[0].content',
  );
  refused(
    catalog({image_layer_specs: [{...layer, frame_image_hash: '!'}]}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === TD + 'image_layer_specs[0].frame_image_hash',
  );
  refused(
    catalog({image_layer_specs: [{...layer, layer_type: 'ARE YOU SURE'}]}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === TD + 'image_layer_specs[0].layer_type',
  );
  refused(
    catalog({image_layer_specs: [{...layer, opacity: '50'}]}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === TD + 'image_layer_specs[0].opacity',
  );
});

// ---- S2-3: the ID-free fields are value-checked ----
test('the ID-free template_data fields and a card’s image_crops are value-checked, not passed by name', () => {
  passes(
    catalog({
      page_welcome_message: 'Hello',
      ad_context: 'ctx',
      additional_image_index: 1,
      use_flexible_image_aspect_ratio: true,
      format_option: 'carousel_images_multi_items',
      attachment_style: 'default',
      retailer_item_ids: ['sku-1'],
      preferred_image_tags: ['beach'],
      preferred_video_tags: ['beach'],
      image_crops: {
        '191x100': [
          [0, 0],
          [600, 314],
        ],
      },
    }),
  );
  const bad = {
    page_welcome_message: {not: 'a string'},
    ad_context: 5,
    additional_image_index: -1,
    use_flexible_image_aspect_ratio: 'yes',
    format_option: 'not_an_option',
    attachment_style: 'ARE YOU SURE',
    retailer_item_ids: 'not-a-list',
    preferred_image_tags: [{}],
    preferred_video_tags: [],
    image_crops: {'191x100': 'x'},
  };
  for (const [key, value] of Object.entries(bad))
    refused(catalog({[key]: value}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field.startsWith(TD + key));
  refused(
    catalog({child_attachments: [{image_hash: OWN, link: 'https://example.test/', image_crops: {anything: 1}}]}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field.startsWith(TD + 'child_attachments[0].image_crops'),
  );
});

// ---- the IDs collected for the reads, each with its path ----
test('every hash, video and product set a creative names is collected with its exact path', () => {
  const ids = metaCreativeAssetIds(
    catalog(
      {
        image_hash: OWN,
        child_attachments: [{image_hash: 'aaaaaaaa11'}, {image_hash: OWN, video_id: '7001'}],
        static_fallback_spec: {image_hash: 'bbbbbbbb22'},
        image_layer_specs: [{frame_image_hash: 'cccccccc33'}],
        boosted_product_set_id: '778',
      },
      {
        creative_sourcing_spec: {
          associated_product_set_id: '779',
          selected_video_id: '7002',
          site_links_spec: [{site_link_image_hash: 'dddddddd44'}],
        },
      },
    ),
  );
  assert.deepEqual(ids.hashes, [OWN, 'aaaaaaaa11', 'bbbbbbbb22', 'cccccccc33', 'dddddddd44']);
  assert.deepEqual(ids.videos, ['7001', '7002']);
  assert.deepEqual(ids.sets, ['777', '778', '779']);
  assert.deepEqual(ids.paths['hash:' + OWN], [TD + 'image_hash', TD + 'child_attachments[1].image_hash']);
  assert.deepEqual(ids.paths['hash:cccccccc33'], [TD + 'image_layer_specs[0].frame_image_hash']);
  assert.deepEqual(ids.paths['set:778'], [TD + 'boosted_product_set_id']);
});

// ---- the ownership reads, end to end ----
test('end to end: a foreign image in static_fallback_spec, an image layer or a site link, and a foreign video, are refused naming their path', async () => {
  const cases = [
    [
      catalog({static_fallback_spec: {image_hash: FOREIGN_HASH}}),
      'CAMPAIGN_PREREQUISITE_REQUIRED',
      TD + 'static_fallback_spec.image_hash',
    ],
    [
      catalog({image_layer_specs: [{frame_image_hash: FOREIGN_HASH}]}),
      'CAMPAIGN_PREREQUISITE_REQUIRED',
      TD + 'image_layer_specs[0].frame_image_hash',
    ],
    [
      catalog(
        {},
        {
          creative_sourcing_spec: {
            site_links_spec: [{site_link_url: 'https://example.test/', site_link_image_hash: FOREIGN_HASH}],
          },
        },
      ),
      'CAMPAIGN_PREREQUISITE_REQUIRED',
      'creative_sourcing_spec.site_links_spec[0].site_link_image_hash',
    ],
    [
      catalog({}, {creative_sourcing_spec: {selected_video_id: FOREIGN_VIDEO}}),
      'CAMPAIGN_PREREQUISITE_REQUIRED',
      'creative_sourcing_spec.selected_video_id',
    ],
    // A card's image beside a FORMAT_AUTOMATION feed is the card's path, not the feed's.
    [
      catalog(
        {
          child_attachments: [
            {image_hash: OWN, link: 'https://example.test/c'},
            {image_hash: FOREIGN_HASH, link: 'https://example.test/c'},
          ],
        },
        {asset_feed_spec: {optimization_type: 'FORMAT_AUTOMATION', ad_formats: ['CAROUSEL']}},
      ),
      'CAMPAIGN_PREREQUISITE_REQUIRED',
      TD + 'child_attachments[1].image_hash',
    ],
  ];
  for (const [body, code, field] of cases)
    await withFixture({}, async f => {
      const r = await f.prepare(body);
      assert.equal(r.error?.code, code, JSON.stringify(r).slice(0, 500));
      assert.deepEqual(r.error.details.missing_fields, [field]);
      assert.equal(f.sent.length, 0);
    });
  // Own assets pass the same reads.
  await withFixture({}, async f => {
    const r = await f.prepare(
      catalog(
        {static_fallback_spec: {image_hash: OWN}, image_layer_specs: [{frame_image_hash: OWN}]},
        {creative_sourcing_spec: {selected_video_id: '7001', site_links_spec: [{site_link_image_hash: OWN}]}},
      ),
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  });
});

// ---- S2-1: distinct foreign set IDs (the earlier test reused 777 and let a deleted read pass) ----
test('end to end: a boosted or associated set of another business, distinct from product_set_id, is refused naming its path', async () => {
  await withFixture({}, async f => {
    const r = await f.prepare(catalog({boosted_product_set_id: '778'}));
    assert.equal(r.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 500));
    assert.equal(r.error.details.field, TD + 'boosted_product_set_id');
    assert.equal(f.sent.length, 0);
  });
  await withFixture({}, async f => {
    const r = await f.prepare(catalog({}, {creative_sourcing_spec: {associated_product_set_id: '778'}}));
    assert.equal(r.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 500));
    assert.equal(r.error.details.field, 'creative_sourcing_spec.associated_product_set_id');
    assert.equal(f.sent.length, 0);
  });
});

// ---- S2-2 and S3-7: the review names the other sets, their owner and a contextual OPT_IN ----
test('the review names a shared-in boosted set with its owning business, and an OPT_IN to contextual multi-advertiser ads', async () => {
  await withFixture({clientCatalogs: {data: [{id: '999'}]}}, async f => {
    const r = await f.prepare(
      catalog({boosted_product_set_id: '778'}, {contextual_multi_ads: {enroll_status: 'OPT_IN'}}),
    );
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    const impact = r.data.creative_impact;
    assert.equal(impact.related_product_sets[0].product_set_id, '778');
    assert.match(impact.related_product_sets[0].note, /shared in.*other-business/);
    assert.match(impact.contextual_multi_ads, /multi-advertiser/);
    assert.match(impact.catalog_creative.note, /ad account’s business/);
  });
});

// ---- S2-5: creative_sourcing_spec per field ----
test('creative_sourcing_spec: documented fields take their checks, an ID-shaped value or an unqualified field is refused by path', () => {
  const spec = over => catalog({}, {creative_sourcing_spec: over});
  passes(
    spec({
      associated_product_set_id: '777',
      duplication_source: 'DUPLICATED_AD',
      source_url: 'https://example.test/',
      enable_social_feedback_preservation: false,
      site_links_spec: [
        {
          is_site_link_sticky: true,
          site_link_image_hash: OWN,
          site_link_image_url: 'https://example.test/i.png',
          site_link_title: 'Sale',
          site_link_url: 'https://example.test/sale',
        },
      ],
      intent: {enroll_status: 'OPT_IN', score: 3},
      site_links_data_consented: {consented: true},
    }),
  );
  const at = 'creative_sourcing_spec.';
  refused(
    spec({duplication_source: '123456'}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + 'duplication_source',
  );
  refused(
    spec({enable_social_feedback_preservation: true}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + 'enable_social_feedback_preservation',
  );
  refused(spec({source_url: 'http://example.test/'}), 'DESTINATION_REQUIRED');
  refused(spec({selected_video_id: 12}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at + 'selected_video_id');
  // promotion_metadata_spec is open except its id and product_media_metadata_spec needs a product set (tests at the end).
  for (const key of ['not_a_field'])
    refused(
      spec({[key]: {image_template_id: '55'}}),
      'WRITE_CONTRACT_UNAVAILABLE',
      e => e.details.unsupported_fields.join() === at + key,
    );
  refused(
    spec({site_links_spec: [{site_link_hash: 'abc12345'}]}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === at + 'site_links_spec[0].site_link_hash',
  );
  refused(spec({site_links_spec: [{site_link_url: 'http://example.test/'}]}), 'DESTINATION_REQUIRED');
  // The opaque-spec rule: an ID-shaped leaf, an http URL, a deep or long value is refused with its path.
  // An ID-shaped string inside a list, and a whole number above the small-number bound, are refused at the leaf path.
  refused(
    spec({pca_spec: [{x: '123456789'}]}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + 'pca_spec[0].x',
  );
  refused(spec({pca_spec: {id: 123456789012}}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at + 'pca_spec.id');
  refused(spec({pca_spec: {page: '4343'}}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at + 'pca_spec.page');
  refused(spec({website_media_spec: {url: 'http://example.test/'}}), 'DESTINATION_REQUIRED');
  refused(spec({intent: {a: {b: {c: {d: {e: true}}}}}}), 'CREATIVE_INPUT_REQUIRED');
  refused(
    spec({intent: Object.fromEntries(Array.from({length: 51}, (_, i) => ['k' + i, true]))}),
    'CREATIVE_INPUT_REQUIRED',
  );
  refused(spec({intent: {Bad: true}}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at + 'intent.Bad');
});

// ---- the asset-free feed needs its set ----
test('the asset-free FORMAT_AUTOMATION feed needs product_set_id', () => {
  const feed = {optimization_type: 'FORMAT_AUTOMATION', ad_formats: ['CAROUSEL']};
  refused(
    {name: 'n', object_story_spec: {page_id: '500'}, asset_feed_spec: feed},
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === 'product_set_id',
  );
  passes(catalog({}, {asset_feed_spec: feed}));
});

// ---- S3-6: a cap on the names ----
test('creative_features_spec lists at most 200 features', () => {
  const names = n =>
    Object.fromEntries(Array.from({length: n}, (_, i) => ['feature_' + i, {enroll_status: 'OPT_OUT'}]));
  passes(catalog({}, {degrees_of_freedom_spec: {creative_features_spec: names(200)}}));
  refused(
    catalog({}, {degrees_of_freedom_spec: {creative_features_spec: names(201)}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.limit === 200,
  );
});

// ---- S3-5: the copy helper ----
test('the copy helper strips every SDK read-only field and the nested ones, so a full read goes back as a create', () => {
  for (const key of [
    'auto_update',
    'call_to_action_type',
    'enable_direct_install',
    'collaborative_ads_lsb_image_bank_id',
    'photo_album_source_object_story_id',
    'link_deep_link_url',
    'link_destination_display_url',
    'messenger_sponsored_message',
    'object_store_url',
    'product_data',
  ])
    assert.ok(metaCreativeReadOnlyFields.includes(key), key);
  const read = {
    id: '900',
    name: 'Copy',
    product_set_id: '777',
    auto_update: false,
    product_data: [],
    object_story_spec: {
      page_id: '500',
      template_data: {
        link: 'https://example.test/',
        message: null,
        child_attachments: [{image_hash: OWN, link: 'https://example.test/c', name: null}],
      },
    },
    creative_sourcing_spec: {
      site_links_spec: [{site_link_hash: 'abc12345', site_link_url: 'https://example.test/s', site_link_title: 'T'}],
    },
  };
  const copy = metaCreativeCopyBody(read);
  assert.deepEqual(Object.keys(copy).sort(), ['creative_sourcing_spec', 'name', 'object_story_spec', 'product_set_id']);
  assert.equal('site_link_hash' in copy.creative_sourcing_spec.site_links_spec[0], false);
  assert.equal('message' in copy.object_story_spec.template_data, false);
  assert.equal('name' in copy.object_story_spec.template_data.child_attachments[0], false);
  passes(copy);
});

// ================= r25-meta-creative-coverage (2026-11-30): the four fields opened =================

test('image_overlay_spec: the 8 SDK keys, enums, a boolean and string tags; anything else is refused at its path', () => {
  const ok = {
    // SDK 26.0.2 values; theme_color has a 6-digit run, so no digit-run rule may ever apply to it.
    custom_text_type: 'free_shipping',
    float_with_margin: true,
    overlay_template: 'pill_with_text',
    position: 'top_left',
    text_font: 'open_sans_bold',
    text_template_tags: ['{{product.price}}'],
    text_type: 'strikethrough_price',
    theme_color: 'background_000000_text_ffffff',
  };
  passes(catalog({image_overlay_spec: ok}));
  const at = TD + 'image_overlay_spec';
  refused(
    catalog({image_overlay_spec: {...ok, page_id: '7777'}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === at + '.page_id',
  );
  for (const [key, value] of [
    ['position', 'ARE YOU SURE'],
    ['position', ['top_left']],
    ['custom_text_type', true],
    ['text_font', 12],
    ['float_with_margin', 'yes'],
    ['text_template_tags', 'price'],
    ['text_template_tags', [{}]],
  ])
    refused(catalog({image_overlay_spec: {...ok, [key]: value}}), 'CREATIVE_INPUT_REQUIRED', e =>
      e.details.field.startsWith(at + '.' + key),
    );
  refused(catalog({image_overlay_spec: [ok]}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at);
});

test('post_click_configuration: its 2 text fields; another key or a non-text value is refused at its path', () => {
  const ok = {post_click_item_headline: 'Sale', post_click_item_description: 'Ends soon'};
  passes(catalog({post_click_configuration: ok}));
  const at = TD + 'post_click_configuration';
  refused(
    catalog({post_click_configuration: {...ok, instagram_user_id: '8888'}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === at + '.instagram_user_id',
  );
  refused(
    catalog({post_click_configuration: {post_click_item_headline: 5}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + '.post_click_item_headline',
  );
});

const rule = over => ({
  image_hash: OWN,
  video_id: '7001',
  link: 'https://example.test/r',
  message: 'm',
  name: 'n',
  description: 'd',
  caption: 'c',
  priority: 1,
  customization_spec: {publisher_platforms: ['facebook'], facebook_positions: ['feed']},
  ...over,
});
const CR = TD + 'customization_rules_spec';
test('customization_rules_spec: each item is shape-checked; a video may be a whole number; template_url_spec stays refused', () => {
  passes(catalog({customization_rules_spec: [rule(), rule({video_id: 7001, priority: 2})]}));
  const bad = [
    ['link', 'http://evil.test/', 'DESTINATION_REQUIRED'],
    ['link', 'javascript:alert(1)', 'DESTINATION_REQUIRED'],
    ['image_hash', '!', 'CREATIVE_INPUT_REQUIRED'],
    ['video_id', '0', 'CREATIVE_INPUT_REQUIRED'],
    ['video_id', 1.5, 'CREATIVE_INPUT_REQUIRED'],
    ['video_id', -3, 'CREATIVE_INPUT_REQUIRED'],
    ['video_id', 'abc', 'CREATIVE_INPUT_REQUIRED'],
    ['priority', 0, 'CREATIVE_INPUT_REQUIRED'],
    ['priority', '1', 'CREATIVE_INPUT_REQUIRED'],
    ['message', {}, 'CREATIVE_INPUT_REQUIRED'],
    ['customization_spec', {publisher_platforms: ['nowhere']}, 'CREATIVE_INPUT_REQUIRED'],
    [
      'customization_spec',
      {publisher_platforms: ['facebook'], facebook_positions: ['no_such_position']},
      'CREATIVE_INPUT_REQUIRED',
    ],
    ['customization_spec', {publisher_platforms: ['facebook'], facebook_positions: ['feed'], page_id: '1'}, null],
  ];
  for (const [key, value, code] of bad) {
    if (code)
      refused(catalog({customization_rules_spec: [rule({[key]: value})]}), code, e =>
        e.details.field.startsWith(CR + '[0].' + key),
      );
    else
      refused(
        catalog({customization_rules_spec: [rule({[key]: value})]}),
        'WRITE_CONTRACT_UNAVAILABLE',
        e => e.details.unsupported_fields.join() === CR + '[0].customization_spec.page_id',
      );
  }
  refused(
    catalog({customization_rules_spec: [rule({template_url_spec: {facebook: {}}})]}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === CR + '[0].template_url_spec',
  );
  refused(
    catalog({customization_rules_spec: [rule({page_id: '1'})]}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === CR + '[0].page_id',
  );
  refused(catalog({customization_rules_spec: []}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === CR);
  refused(catalog({customization_rules_spec: {}}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === CR);
});

test('customization_rules_spec: its hashes and videos are collected, a numeric video as text', () => {
  const ids = metaCreativeAssetIds(
    catalog({customization_rules_spec: [rule({image_hash: 'aaaaaaaa11', video_id: 7002}), rule({video_id: '7003'})]}),
  );
  assert.deepEqual(ids.hashes, ['aaaaaaaa11', OWN]);
  assert.deepEqual(ids.videos, ['7002', '7003']);
  assert.deepEqual(ids.paths['video:7002'], [CR + '[0].video_id']);
  assert.deepEqual(ids.paths['hash:' + OWN], [CR + '[1].image_hash']);
});

test('end to end: a foreign hash or video inside customization_rules_spec is refused naming its path; own assets pass', async () => {
  const cases = [
    [rule({image_hash: FOREIGN_HASH}), CR + '[0].image_hash'],
    [rule({video_id: FOREIGN_VIDEO}), CR + '[0].video_id'],
    [rule({video_id: 9999}), CR + '[0].video_id'],
  ];
  for (const [item, field] of cases)
    await withFixture({}, async f => {
      const r = await f.prepare(catalog({customization_rules_spec: [item]}));
      assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
      assert.deepEqual(r.error.details.missing_fields, [field]);
      assert.equal(f.sent.length, 0);
    });
  await withFixture({}, async f => {
    const r = await f.prepare(catalog({customization_rules_spec: [rule({video_id: 7001})]}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  });
});

const CT = TD + 'collection_thumbnails';
const cards = n =>
  Array.from({length: n}, (_, i) => ({image_hash: OWN, link: 'https://example.test/c' + i, name: 'Card ' + i}));
const crop = {
  '191x100': [
    [0, 0],
    [600, 314],
  ],
};
test('collection_thumbnails: index below the card count, crops checked, element_id numeric; unknown keys refused', () => {
  const thumb = over => ({element_child_index: 1, element_crops: crop, element_id: '5001', ...over});
  passes(catalog({child_attachments: cards(2), collection_thumbnails: [thumb(), thumb({element_id: undefined})]}));
  const bad = [
    ['element_child_index', 2],
    ['element_child_index', -1],
    ['element_child_index', '1'],
    ['element_crops', {'191x100': 'x'}],
    ['element_id', 5001],
    ['element_id', 'abc'],
  ];
  for (const [key, value] of bad)
    refused(
      catalog({child_attachments: cards(2), collection_thumbnails: [thumb({[key]: value})]}),
      'CREATIVE_INPUT_REQUIRED',
      e => e.details.field.startsWith(CT + '[0].' + key),
    );
  refused(
    catalog({child_attachments: cards(2), collection_thumbnails: [thumb({page_id: '1'})]}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === CT + '[0].page_id',
  );
  // No cards, no index to point at.
  refused(
    catalog({collection_thumbnails: [thumb({element_child_index: 0})]}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === CT + '[0].element_child_index',
  );
  refused(catalog({child_attachments: cards(2), collection_thumbnails: []}), 'CREATIVE_INPUT_REQUIRED');
});

test('end to end: a collection thumbnail element_id must be a product of the set’s catalog, read filtered by id', async () => {
  const body = id =>
    catalog({
      child_attachments: cards(2),
      collection_thumbnails: [{element_child_index: 0, element_id: id}],
    });
  await withFixture({}, async f => {
    const r = await f.prepare(body('5001'));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.equal(f.queries.length, 1);
    assert.deepEqual(JSON.parse(f.queries[0].filter), {id: {eq: '5001'}});
  });
  await withFixture({}, async f => {
    const r = await f.prepare(body('6666'));
    assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    assert.deepEqual(r.error.details.missing_fields, [CT + '[0].element_id']);
    assert.equal(f.sent.length, 0);
  });
  // A Graph answer that ignores the filter must not let a foreign product through.
  await withFixture({ignoreFilter: true}, async f => {
    const r = await f.prepare(body('6666'));
    assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
});

test('creative_sourcing_spec opaque leaves, keys and duplication_source refuse an uppercase-hex hash or a long digit run', () => {
  const at = 'creative_sourcing_spec.';
  // Each value trips one rule only: a hex run without a 6-digit run, and a digit run too short to be a hash.
  for (const v of [
    'ABCDEF0123456789ABCDEF0123456789',
    'A1234567890123456',
    'ABCDEF0123456789',
    'ABCDEFABCDEF1234',
    'A1234567',
    'X_ABCDEFABCDEFABCDEFABCD',
  ])
    refused(
      catalog({}, {creative_sourcing_spec: {pca_spec: {x: v}}}),
      'CREATIVE_INPUT_REQUIRED',
      e => e.details.field === at + 'pca_spec.x',
    );
  refused(
    catalog({}, {creative_sourcing_spec: {duplication_source: 'ABCDEF0123456789ABCDEF0123456789'}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + 'duplication_source',
  );
  passes(catalog({}, {creative_sourcing_spec: {pca_spec: {x: 'OPT_IN', y: 'DUPLICATED_AD', z: 'V2_FEED'}}}));
});

// ================= r25-meta-creative-coverage addendum (2026-11-30): app_link_spec, sponsorship_info, promotion_metadata_spec =================

const AL = TD + 'app_link_spec';
const app = {
  ios: [{app_name: 'Example', app_store_id: '123456789', url: 'myapp://item/1'}],
  iphone: [{app_store_id: '123456789', url: 'https://example.test/app'}],
  android: [{app_name: 'Example', package: 'com.example.app', class: 'com.example.app.Main', url: 'myapp://item/1'}],
};
test('app_link_spec: the SDK keys and an app identity per item; javascript:, data:, vbscript:, file: and http: urls are refused', () => {
  passes(catalog({app_link_spec: app}));
  const badUrls = [
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'DATA:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
    'http://example.test/',
    'java\tscript:alert(1)',
    'https://user:pw@example.test/',
    'no scheme',
    5,
  ];
  for (const url of badUrls)
    refused(
      catalog({app_link_spec: {ios: [{app_store_id: '123456789', url}]}}),
      'DESTINATION_REQUIRED',
      e => e.details.field === AL + '.ios[0].url',
    );
  const ios = over => catalog({app_link_spec: {ios: [{app_store_id: '123456789', ...over}]}});
  refused(
    ios({app_store_id: undefined}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === AL + '.ios[0].app_store_id',
  );
  refused(ios({app_store_id: 'abc'}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === AL + '.ios[0].app_store_id');
  refused(
    ios({app_store_id: 123456789}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === AL + '.ios[0].app_store_id',
  );
  // An array would coerce to the same text with String(); it must be refused as not a string.
  refused(
    ios({app_store_id: ['123456789']}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === AL + '.ios[0].app_store_id',
  );
  refused(
    catalog({app_link_spec: {android: [{package: ['com.example.app']}]}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === AL + '.android[0].package',
  );
  refused(
    ios({package: 'com.example.app'}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === AL + '.ios[0].package',
  );
  const android = over => catalog({app_link_spec: {android: [{package: 'com.example.app', ...over}]}});
  refused(android({package: 'nodots'}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === AL + '.android[0].package');
  refused(
    android({package: undefined}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === AL + '.android[0].package',
  );
  refused(
    android({app_store_id: '123456789'}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === AL + '.android[0].app_store_id',
  );
  refused(
    catalog({app_link_spec: {windows: []}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === AL + '.windows',
  );
  refused(catalog({app_link_spec: {ios: []}}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === AL + '.ios');
});

test('every app an app_link_spec names is collected with its exact path (ipad and iphone are iOS)', () => {
  const ids = metaCreativeAssetIds(catalog({app_link_spec: app}));
  assert.deepEqual(ids.apps, ['android:com.example.app', 'ios:123456789']);
  assert.deepEqual(ids.paths['app:ios:123456789'], [AL + '.ios[0].app_store_id', AL + '.iphone[0].app_store_id']);
  assert.deepEqual(ids.paths['app:android:com.example.app'], [AL + '.android[0].package']);
});

test('end to end: an app of the ad account passes and joins the review state; a foreign app or a failed read is refused at its path', async () => {
  await withFixture({}, async f => {
    const r = await f.prepare(catalog({app_link_spec: app}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.ok(f.queries.some(q => q.apps && q.fields === 'id,object_store_urls'));
    assert.deepEqual(r.data.creative_impact.apps, [
      'android:com.example.app is application 3001 of the ad account',
      'ios:123456789 is application 3001 of the ad account',
    ]);
  });
  for (const [spec, field] of [
    [{ios: [{app_store_id: '987654321'}]}, AL + '.ios[0].app_store_id'],
    [{iphone: [{app_store_id: '987654321'}]}, AL + '.iphone[0].app_store_id'],
    [{android: [{package: 'com.other.app'}]}, AL + '.android[0].package'],
  ])
    await withFixture({}, async f => {
      const r = await f.prepare(catalog({app_link_spec: spec}));
      assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
      assert.deepEqual(r.error.details.missing_fields, [field]);
      assert.equal(f.sent.length, 0);
    });
  // No match by prefix or substring: an App Store ID that only contains an own ID is another app.
  await withFixture({}, async f => {
    const r = await f.prepare(catalog({app_link_spec: {ios: [{app_store_id: '12345678'}]}}));
    assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
  });
  // Only the documented keys count: an App Store URL under another key (here fb_canvas) is no iOS identity.
  await withFixture(
    {
      apps: [
        {
          id: '3002',
          object_store_urls: {fb_canvas: 'https://apps.apple.com/us/app/example/id555555555', amazon_app_store: 'x'},
        },
      ],
    },
    async f => {
      const r = await f.prepare(catalog({app_link_spec: {ios: [{app_store_id: '555555555'}]}}));
      assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    },
  );
  await withFixture(
    {apps: [{id: '3003', object_store_urls: {itunes_ipad: 'https://itunes.apple.com/app/id777777777?mt=8'}}]},
    async f => {
      const r = await f.prepare(catalog({app_link_spec: {ipad: [{app_store_id: '777777777'}]}}));
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    },
  );
  // A read that fails, or an account with no applications, admits nothing.
  await withFixture({appsFail: true}, async f => {
    const r = await f.prepare(catalog({app_link_spec: app}));
    assert.notEqual(r.success, true);
    // The failed read names every app path, as a missing app does (phase-2 review S2-1).
    assert.deepEqual(r.error?.details?.missing_fields, [
      AL + '.android[0].package',
      AL + '.ios[0].app_store_id',
      AL + '.iphone[0].app_store_id',
    ]);
    assert.equal(f.sent.length, 0);
  });
  await withFixture({apps: []}, async f => {
    const r = await f.prepare(catalog({app_link_spec: app}));
    assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
});

test('sponsorship_info: exactly sponsor_name and an https sponsor_image_url; the review names the sponsor', async () => {
  const ok = {sponsor_name: 'Other Brand', sponsor_image_url: 'https://example.test/logo.png'};
  passes(catalog({sponsorship_info: ok}));
  const SI = TD + 'sponsorship_info';
  refused(
    catalog({sponsorship_info: {...ok, page_id: '1'}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === SI + '.page_id',
  );
  refused(
    catalog({sponsorship_info: {...ok, sponsor_image_url: 'http://example.test/logo.png'}}),
    'DESTINATION_REQUIRED',
    e => e.details.field === SI + '.sponsor_image_url',
  );
  refused(
    catalog({sponsorship_info: {sponsor_image_url: ok.sponsor_image_url}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === SI + '.sponsor_name',
  );
  refused(catalog({sponsorship_info: {sponsor_name: 'x'}}), 'DESTINATION_REQUIRED');
  refused(catalog({sponsorship_info: 'Other Brand'}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === SI);
  await withFixture({}, async f => {
    const r = await f.prepare(catalog({sponsorship_info: ok}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.equal(r.data.creative_impact.sponsor, 'Sponsor shown on the ad: Other Brand');
  });
});

test('promotion_metadata_spec: its 6 fields are checked, its id and product_media_metadata_spec stay refused by path (API limit)', () => {
  const at = 'creative_sourcing_spec.promotion_metadata_spec';
  const spec = list => catalog({}, {creative_sourcing_spec: {promotion_metadata_spec: list}});
  const ok = {
    start_date: 1796000000,
    end_date: 1797000000,
    promotion_source: 'ADVERTISER',
    promotion_type: 'PERCENT_OFF',
    promotion_value: 20.5,
    required_code: 'SAVE20',
  };
  passes(spec([ok, {promotion_type: 'free_shipping'}]));
  refused(
    spec([{...ok, id: '5555'}]),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === at + '[0].id',
  );
  for (const [key, value] of [
    ['start_date', '1796000000'],
    ['end_date', -1],
    ['promotion_source', 'a b'],
    ['promotion_type', '1234567890'],
    ['promotion_value', '20'],
    ['promotion_value', Infinity],
    ['required_code', ''],
  ])
    refused(spec([{...ok, [key]: value}]), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at + '[0].' + key);
  refused(
    spec([{...ok, page_id: '1'}]),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === at + '[0].page_id',
  );
  refused(spec({}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at);
  refused(spec([]), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at);
});

test('product_media_metadata_spec: image_template_id as a numeric string, only with a product set; the review names the catalog', async () => {
  const at = 'creative_sourcing_spec.product_media_metadata_spec';
  const spec = over => catalog({}, {creative_sourcing_spec: {product_media_metadata_spec: over}});
  passes(spec({image_template_id: '5500'}));
  refused(
    spec({image_template_id: 'abc'}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + '.image_template_id',
  );
  refused(
    spec({image_template_id: 5500}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + '.image_template_id',
  );
  refused(
    spec({image_template_id: '5500', page_id: '1'}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === at + '.page_id',
  );
  refused(spec({}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === at + '.image_template_id');
  // Without a product set there is no catalog to own the template.
  refused(
    {
      name: 'n',
      object_story_id: '500_600',
      creative_sourcing_spec: {product_media_metadata_spec: {image_template_id: '5500'}},
    },
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === at + '.image_template_id',
  );
  await withFixture({}, async f => {
    const r = await f.prepare(spec({image_template_id: '5500'}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.match(r.data.creative_impact.image_template, /template 5500 .*catalog 888.*Meta checks/);
  });
});

test('opaque keys that look like an ID or a hash are refused at their path', () => {
  const at = 'creative_sourcing_spec.pca_spec.';
  // The first key has no 6-digit run, so only the hex-run rule refuses it; the second only the digit-run rule.
  for (const key of ['abcdefabcdefabcdefabcd', 'x123456789012'])
    refused(
      catalog({}, {creative_sourcing_spec: {pca_spec: {[key]: true}}}),
      'CREATIVE_INPUT_REQUIRED',
      e => e.details.field === at + key,
    );
  passes(catalog({}, {creative_sourcing_spec: {pca_spec: {enroll_status: 'OPT_IN', score_v2: 3}}}));
});

// ---- the element read: execute re-read, a failed read, a shared-in set's catalog ----
const thumb = id => ({child_attachments: cards(2), collection_thumbnails: [{element_child_index: 0, element_id: id}]});
test('execute re-reads the element: a product removed after prepare is refused and nothing is sent', async () => {
  await withFixture({}, async f => {
    const p = await f.prepare(catalog(thumb('5001')));
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 500));
    f.state.products = [];
    const r = await f.execute(p);
    assert.ok(
      ['CAMPAIGN_PREREQUISITE_REQUIRED', 'STATE_CHANGED'].includes(r.error?.code),
      JSON.stringify(r).slice(0, 500),
    );
    assert.equal(f.sent.length, 0);
  });
});

test('a failed products read refuses at prepare and sends nothing', async () => {
  await withFixture({productsError: true}, async f => {
    const r = await f.prepare(catalog(thumb('5001')));
    assert.notEqual(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
});

test('a shared-in product set: the element is read on that set’s catalog, not on another', async () => {
  const body = id => catalog(thumb(id), {product_set_id: '778'});
  await withFixture({clientCatalogs: {data: [{id: '999'}]}}, async f => {
    const r = await f.prepare(body('5002'));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.ok(f.queries.some(q => q.path === '/v26.0/999/products'));
    assert.ok(!f.queries.some(q => q.path === '/v26.0/888/products'));
  });
  // 5001 is a product of catalog 888 only: refused when the set lives in 999.
  await withFixture({clientCatalogs: {data: [{id: '999'}]}}, async f => {
    const r = await f.prepare(body('5001'));
    assert.equal(r.error?.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
  // Without the sharing, the set itself is refused before any element read.
  await withFixture({}, async f => {
    const r = await f.prepare(body('5002'));
    assert.equal(r.error?.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 500));
    assert.equal(f.queries.length, 0);
  });
});

// ================= phase-2 review: a Page story's link_data, video_data, photo_data and text_data =================

const story = over => ({name: 'Page story', object_story_spec: {page_id: '500', ...over}});
const LD = 'object_story_spec.link_data';
const VD = 'object_story_spec.video_data';
const ld = over => story({link_data: {link: 'https://example.test/', message: 'Hi', ...over}});
const vd = over => story({video_data: {video_id: '7001', ...over}});
const missingAt = async (body, code, fields, over = {}) =>
  withFixture(over, async f => {
    const r = await f.prepare(body);
    assert.equal(r.error?.code, code, JSON.stringify(r).slice(0, 600));
    assert.deepEqual(r.error.details.missing_fields, fields);
    assert.equal(f.sent.length, 0);
  });

test('link_data.app_link_spec: the same shape and scheme rules, collected under its own path', () => {
  passes(ld({app_link_spec: app}));
  refused(
    ld({app_link_spec: {ios: [{app_store_id: '123456789', url: 'javascript:alert(1)'}]}}),
    'DESTINATION_REQUIRED',
    e => e.details.field === LD + '.app_link_spec.ios[0].url',
  );
  refused(
    ld({app_link_spec: {ios: [{url: 'myapp://x'}]}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === LD + '.app_link_spec.ios[0].app_store_id',
  );
  const ids = metaCreativeAssetIds(ld({app_link_spec: app}));
  assert.deepEqual(ids.apps, ['android:com.example.app', 'ios:123456789']);
  assert.deepEqual(ids.paths['app:android:com.example.app'], [LD + '.app_link_spec.android[0].package']);
});

test('end to end: link_data.app_link_spec reads the account’s applications; a foreign app is refused at its path', async () => {
  await withFixture({}, async f => {
    const r = await f.prepare(ld({app_link_spec: app}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.ok(f.queries.some(q => q.apps));
  });
  await missingAt(ld({app_link_spec: {ios: [{app_store_id: '987654321'}]}}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [
    LD + '.app_link_spec.ios[0].app_store_id',
  ]);
  // A failed read names the path too.
  await withFixture({appsFail: true}, async f => {
    const r = await f.prepare(ld({app_link_spec: {ios: [{app_store_id: '123456789'}]}}));
    assert.notEqual(r.success, true);
    assert.deepEqual(r.error.details.missing_fields, [LD + '.app_link_spec.ios[0].app_store_id']);
    assert.equal(f.sent.length, 0);
  });
});

test('link_data: the story keys, the link_data keys and the refused-by-path fields', () => {
  passes(
    ld({
      name: 'N',
      description: 'D',
      image_hash: OWN,
      call_to_action: {type: 'SHOP_NOW', value: {link: 'https://example.test/'}},
    }),
  );
  refused(
    ld({not_a_field: 1}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === LD + '.not_a_field',
  );
  for (const key of ['event_id', 'offer_id', 'branded_content_sponsor_page_id'])
    refused(
      ld({[key]: '5555'}),
      'WRITE_CONTRACT_UNAVAILABLE',
      e => e.details.unsupported_fields.join() === LD + '.' + key,
    );
  refused(
    story({link_data: {link: 'https://example.test/'}, product_data: []}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === 'object_story_spec.product_data',
  );
  refused(ld({link: 'http://example.test/'}), 'DESTINATION_REQUIRED');
  refused(ld({image_hash: '!'}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === LD + '.image_hash');
  // A phone number to dial is a valid CALL_NOW value, as before.
  passes(ld({call_to_action: {type: 'CALL_NOW', value: {link: 'tel:+16505550100'}}}));
  refused(ld({call_to_action: {type: 'SHOP_NOW', value: {link: 'tel:+16505550100'}}}), 'DESTINATION_REQUIRED');
});

test('link_data call to action: another Page, an unlisted lead form or application, and the API-limit keys are refused', async () => {
  const cta = value => ld({call_to_action: {type: 'SIGN_UP', value: {link: 'https://example.test/', ...value}}});
  const V = LD + '.call_to_action.value';
  refused(cta({page: '4343'}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === V + '.page');
  passes(cta({page: '500'}));
  for (const key of ['event_id', 'whatsapp_number', 'land_on_whatsapp_catalog', 'land_on_whatsapp_profile'])
    refused(
      cta({[key]: '1'}),
      'WRITE_CONTRACT_UNAVAILABLE',
      e => e.details.unsupported_fields.join() === V + '.' + key,
    );
  refused(cta({lead_gen_form_id: 4242}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === V + '.lead_gen_form_id');
  // the reads
  await withFixture({}, async f => {
    const r = await f.prepare(cta({page: '500', lead_gen_form_id: '4242'}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.ok(f.queries.some(q => q.path === '/v26.0/500/leadgen_forms'));
  });
  await missingAt(cta({lead_gen_form_id: '4343'}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [V + '.lead_gen_form_id']);
  await withFixture({}, async f => {
    const r = await f.prepare(cta({application: '3001'}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  });
  await missingAt(cta({application: '3999'}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [V + '.application']);
});

test('end to end: link_data hashes and card videos of another account are refused at their path; own objects are sent unchanged', async () => {
  await missingAt(ld({image_hash: FOREIGN_HASH}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [LD + '.image_hash']);
  await missingAt(
    ld({
      child_attachments: [
        {image_hash: OWN, link: 'https://example.test/c'},
        {video_id: FOREIGN_VIDEO, link: 'https://example.test/c'},
      ],
    }),
    'CAMPAIGN_PREREQUISITE_REQUIRED',
    [LD + '.child_attachments[1].video_id'],
  );
  await missingAt(ld({customization_rules_spec: [rule({video_id: FOREIGN_VIDEO})]}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [
    LD + '.customization_rules_spec[0].video_id',
  ]);
  const own = ld({
    image_hash: OWN,
    child_attachments: [
      {image_hash: OWN, link: 'https://example.test/c'},
      {video_id: '7001', link: 'https://example.test/c'},
    ],
    call_to_action: {type: 'SIGN_UP', value: {link: 'https://example.test/', page: '500', lead_gen_form_id: '4242'}},
  });
  await withFixture({}, async f => {
    const p = await f.prepare(own);
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 500));
    await f.execute(p);
    assert.deepEqual(f.sent[0].object_story_spec, own.object_story_spec);
  });
});

test('video_data: the SDK keys, an owned video and call to action; a foreign video or Page is refused at its path', async () => {
  passes(
    vd({
      image_hash: OWN,
      message: 'm',
      title: 't',
      call_to_action: {type: 'LEARN_MORE', value: {link: 'https://example.test/'}},
    }),
  );
  refused(story({video_data: {image_hash: OWN}}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === VD + '.video_id');
  refused(
    vd({targeting: {geo_locations: {countries: ['US']}}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === VD + '.targeting',
  );
  for (const key of ['offer_id', 'branded_content_sponsor_page_id'])
    refused(
      vd({[key]: '5'}),
      'WRITE_CONTRACT_UNAVAILABLE',
      e => e.details.unsupported_fields.join() === VD + '.' + key,
    );
  refused(
    vd({call_to_action: {type: 'SIGN_UP', value: {page: '4343'}}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === VD + '.call_to_action.value.page',
  );
  await missingAt(vd({video_id: FOREIGN_VIDEO}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [VD + '.video_id']);
  await missingAt(vd({image_hash: FOREIGN_HASH}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [VD + '.image_hash']);
  await missingAt(
    vd({call_to_action: {type: 'SIGN_UP', value: {lead_gen_form_id: '4343'}}}),
    'CAMPAIGN_PREREQUISITE_REQUIRED',
    [VD + '.call_to_action.value.lead_gen_form_id'],
  );
  const own = vd({image_hash: OWN, call_to_action: {type: 'SIGN_UP', value: {page: '500', lead_gen_form_id: '4242'}}});
  await withFixture({}, async f => {
    const p = await f.prepare(own);
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 500));
    await f.execute(p);
    assert.deepEqual(f.sent[0].object_story_spec, own.object_story_spec);
  });
});

test('photo_data and text_data: the SDK keys; a foreign hash is refused at its path', async () => {
  passes(story({photo_data: {image_hash: OWN, caption: 'c'}}));
  passes(story({photo_data: {url: 'https://example.test/p.png'}}));
  passes(story({text_data: {message: 'Hello'}}));
  refused(
    story({photo_data: {caption: 'c'}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === 'object_story_spec.photo_data.image_hash',
  );
  refused(story({photo_data: {url: 'http://example.test/p.png'}}), 'DESTINATION_REQUIRED');
  refused(
    story({photo_data: {image_hash: OWN, branded_content_sponsor_page_id: '5'}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === 'object_story_spec.photo_data.branded_content_sponsor_page_id',
  );
  refused(
    story({text_data: {message: 5}}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === 'object_story_spec.text_data.message',
  );
  refused(
    story({text_data: {message: 'x', page_id: '1'}}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === 'object_story_spec.text_data.page_id',
  );
  await missingAt(story({photo_data: {image_hash: FOREIGN_HASH}}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [
    'object_story_spec.photo_data.image_hash',
  ]);
  refused(
    {name: 'n', object_story_spec: {page_id: '500', link_data: {link: 'https://example.test/'}, surprise: {}}},
    'WRITE_CONTRACT_UNAVAILABLE',
    e => e.details.unsupported_fields.join() === 'object_story_spec.surprise',
  );
});

// ================= item 5: the Instagram identity is proved by the ad account's instagram_accounts list =================
// Live finding 2026-11-30: promote_pages returned no instagram_business_account (Meta returns it only to a login with
// instagram_basic), so every creative naming an Instagram account was refused.
const withIg = (ig = '888') => {
  const b = catalog();
  return {...b, object_story_spec: {...b.object_story_spec, instagram_user_id: ig}};
};
const IG_REFUSAL = 'META_CREATIVE_IDENTITY_REQUIRED';
test('an Instagram account listed for the ad account passes when the Page row carries no Instagram link; the review says which proof applied', async () => {
  await withFixture({}, async f => {
    const r = await f.prepare(withIg());
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.match(
      r.data.creative_impact.instagram_identity,
      /888 is listed for this ad account; Meta did not return the Page’s Instagram link/,
    );
  });
  // Meta returns the link and it matches: both proofs are named.
  await withFixture({pages: [{id: '500', instagram_business_account: {id: '888'}}]}, async f => {
    const r = await f.prepare(withIg());
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.match(r.data.creative_impact.instagram_identity, /returned it as the Page’s Instagram link/);
  });
});

test('an Instagram account the ad account does not list, or that the Page link contradicts, is still refused', async () => {
  await withFixture({igAccounts: ['111']}, async f => {
    const r = await f.prepare(withIg());
    assert.equal(r.error?.code, IG_REFUSAL, JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
  await withFixture({pages: [{id: '500', instagram_business_account: {id: '111'}}]}, async f => {
    const r = await f.prepare(withIg());
    assert.equal(r.error?.code, IG_REFUSAL, JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
});

test('execute re-checks the Instagram identity: an account removed from instagram_accounts after prepare is refused and nothing is sent', async () => {
  await withFixture({}, async f => {
    const p = await f.prepare(withIg());
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 500));
    f.state.igAccounts = [];
    const r = await f.execute(p);
    assert.notEqual(r.success, true, JSON.stringify(r).slice(0, 500));
    assert.equal(f.sent.length, 0);
  });
});

// ================= deferred references: skipped at plan time through a placeholder, checked at the step's prepare =================
test('a reference to an earlier step’s image hash takes a hash-shaped placeholder at plan time; a literal bad hash is still refused', async () => {
  const stand = ordinal =>
    metaPreflight.reference({
      path: '/payload/object_story_spec/link_data/image_hash',
      ordinal,
      ref: 'image#/image_hash',
    });
  assert.match(stand(1), /^[A-Za-z0-9]{8,64}$/);
  assert.notEqual(stand(1), stand(2));
  for (const path of [
    '/payload/object_story_spec/template_data/image_hash',
    '/payload/object_story_spec/template_data/child_attachments/0/image_hash',
  ])
    assert.match(metaPreflight.reference({path, ordinal: 3, ref: 'image#/image_hash'}), /^[A-Za-z0-9]{8,64}$/);
  // Every other reference keeps the generic number.
  assert.equal(metaPreflight.reference({path: '/payload/campaign_id', ordinal: 1, ref: 'c#/data/id'}), undefined);
  // The plan-time check passes with the placeholder (the way a ref'd hash is checked) ...
  passes(ld({image_hash: stand(1)}));
  // ... and a literal that is no hash is refused at its path, with or without a placeholder in the plan.
  refused(ld({image_hash: '1'}), 'CREATIVE_INPUT_REQUIRED', e => e.details.field === LD + '.image_hash');
  // After substitution the hash is read against the account at the step's prepare: owned passes, foreign is refused, nothing sent.
  await withFixture({}, async f => {
    assert.equal((await f.prepare(ld({image_hash: OWN}))).success, true);
  });
  await missingAt(ld({image_hash: FOREIGN_HASH}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [LD + '.image_hash']);
});

// ---- phase-2 S3 pins ----
test('phase-2 S3 pins: a position without its platform, promotion enums, attachment_style type, store hosts', () => {
  // S3-1: a customization_spec position needs its platform in publisher_platforms (the check in placementSpec).
  refused(
    catalog({
      customization_rules_spec: [
        rule({
          customization_spec: {
            publisher_platforms: ['facebook'],
            facebook_positions: ['feed'],
            instagram_positions: ['stream'],
          },
        }),
      ],
    }),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === CR + '[0].customization_spec.instagram_positions',
  );
  // S3-2: a promotion enum carries no ID-shaped digit run or hash.
  const promo = over => catalog({}, {creative_sourcing_spec: {promotion_metadata_spec: [over]}});
  for (const v of ['A1234567', 'a1b2c3d4e5f6a7b8c9'])
    refused(
      promo({promotion_type: v}),
      'CREATIVE_INPUT_REQUIRED',
      e => e.details.field === 'creative_sourcing_spec.promotion_metadata_spec[0].promotion_type',
    );
  // S3-3: attachment_style must be a string.
  refused(
    catalog({attachment_style: ['default']}),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field === TD + 'attachment_style',
  );
  // S3-4: only Apple and Play hosts, under the documented keys.
  assert.deepEqual(metaAppStoreKeys({object_store_urls: {itunes: 'https://evil.test/app/id123456789'}}), []);
  assert.deepEqual(metaAppStoreKeys({object_store_urls: {google_play: 'https://evil.test/d?id=com.a.b'}}), []);
  assert.deepEqual(
    metaAppStoreKeys({
      object_store_urls: {
        itunes: 'https://apps.apple.com/app/id123456789',
        google_play: 'https://play.google.com/store/apps/details?id=com.a.b',
      },
    }),
    ['ios:123456789', 'android:com.a.b'],
  );
});

// ---- phase 3: the story allow-list holds without link_data, video_data, photo_data or text_data; card call-to-action reads ----
test('a story with product_data, a WhatsApp number or an unknown member is refused at its path, with link_data absent too', async () => {
  for (const [member, value] of [
    ['product_data', [{product_id: '5001'}]],
    ['whats_app_business_phone_number', '+15550100'],
    ['surprise_member', {page_id: '4343'}],
  ])
    await withFixture({}, async f => {
      const r = await f.prepare({name: 'Story', object_story_spec: {page_id: '500', [member]: value}});
      assert.equal(r.error?.code, 'WRITE_CONTRACT_UNAVAILABLE', JSON.stringify(r).slice(0, 500));
      assert.deepEqual(r.error.details.unsupported_fields, ['object_story_spec.' + member]);
      assert.equal(f.sent.length, 0);
    });
});

test('a link_data card’s call to action: a foreign lead form or application is refused at its path, nothing sent', async () => {
  const card = value => ({link: 'https://example.test/c', call_to_action: {type: 'SIGN_UP', value}});
  const C = LD + '.child_attachments[1].call_to_action.value';
  const cards = value => ld({child_attachments: [card({link: 'https://example.test/c'}), card(value)]});
  await missingAt(cards({lead_gen_form_id: '4343'}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [C + '.lead_gen_form_id']);
  await missingAt(cards({application: '3999'}), 'CAMPAIGN_PREREQUISITE_REQUIRED', [C + '.application']);
  // Own form and application pass.
  await withFixture({}, async f => {
    const r = await f.prepare(cards({lead_gen_form_id: '4242', application: '3001'}));
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 500));
  });
});
