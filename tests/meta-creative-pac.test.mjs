// always-run: the reviewed Meta creative takes asset_feed_spec (placement asset customization) and product_set_id
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {validateMetaCreative} from '../dist/src/meta-creative-features.js';
import {MirrorError} from '../dist/src/errors.js';
import {assertRefused} from './helpers/assert-refused.mjs';

/**
 * r25-fr-meta-creatives (the owner's friction report A1, 2026-11-26; audit L3 M9 and L3-06). Meta's Ad Creative reference
 * (https://developers.facebook.com/docs/marketing-api/reference/ad-creative/) lists asset_feed_spec (with
 * asset_customization_rules, the placement asset customization of Meta's "Placement Asset Customization" guide) and
 * product_set_id with object_story_spec.template_data (catalog creatives). Every ID below is synthetic.
 */
const actor = {tenantId: 'meta-pac', userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  gateway = 'meta_native_action';
const HASH_SQUARE = 'a1b2c3d4e5f6a7b8',
  HASH_TALL = 'f6e5d4c3b2a1f6e5';
const feed = (over = {}) => ({
  images: [
    {hash: HASH_SQUARE, adlabels: [{name: 'sq'}]},
    {hash: HASH_TALL, adlabels: [{name: 'tall'}]},
  ],
  bodies: [{text: 'Sale now'}],
  titles: [{text: 'Big sale'}],
  link_urls: [{website_url: 'https://example.test/sale'}],
  call_to_action_types: ['SHOP_NOW'],
  ad_formats: ['SINGLE_IMAGE'],
  optimization_type: 'PLACEMENT',
  asset_customization_rules: [
    {
      customization_spec: {publisher_platforms: ['instagram'], instagram_positions: ['story', 'reels']},
      image_label: {name: 'tall'},
      priority: 1,
    },
    {
      customization_spec: {
        publisher_platforms: ['facebook', 'instagram'],
        facebook_positions: ['feed'],
        instagram_positions: ['stream'],
      },
      image_label: {name: 'sq'},
    },
  ],
  ...over,
});
// A rule as Meta documents it (r25-fr-meta-fix): a customization_spec with its platform and that platform's positions.
const sqRule = {
  customization_spec: {publisher_platforms: ['facebook'], facebook_positions: ['feed']},
  image_label: {name: 'sq'},
};
const pacBody = (over = {}, feedOver = {}) => ({
  name: 'PAC creative',
  object_story_spec: {page_id: '500'},
  asset_feed_spec: feed(feedOver),
  ...over,
});
const templateData = (over = {}) => ({
  message: 'Hello',
  link: 'https://example.test/',
  name: '{{product.name}}',
  description: '{{product.price}}',
  call_to_action: {type: 'SHOP_NOW', value: {link: 'https://example.test/'}},
  multi_share_end_card: false,
  multi_share_optimized: true,
  ...over,
});
const catalogBody = (over = {}, templateOver = {}) => ({
  name: 'Catalog creative',
  product_set_id: '777',
  object_story_spec: {page_id: '500', template_data: templateData(templateOver)},
  ...over,
});
const plan = (body, version = 'v26.0') => ({
  gateway,
  accountId: '123',
  action: 'meta_ad_account_id_adcreatives_create',
  method: 'POST',
  path: '/' + version + '/act_123/adcreatives',
  query: {},
  headers: {},
  body,
  readOnly: false,
  destructive: false,
  requiresConfirmation: true,
  evidence: 'synthetic',
  warnings: [],
});
const refused = (body, code, check = () => true) =>
  assert.throws(
    () => assertWriteShape(plan(body)),
    e => e instanceof MirrorError && e.code === code && check(e),
    JSON.stringify(body).slice(0, 300),
  );

test('a creative with asset_feed_spec and placement rules is accepted (regression: it was refused as an unsupported field)', () => {
  assertWriteShape(plan(pacBody()));
  // Videos in the library and the shop opt-out are independent fields of the same creative.
  assertWriteShape(
    plan(
      pacBody(
        {destination_spec: {destination_type: 'WEBSITE_AND_SHOP_OPT_OUT'}},
        {
          images: undefined,
          videos: [{video_id: '7001', thumbnail_url: 'https://example.test/t.jpg', adlabels: [{name: 'vid'}]}],
          ad_formats: ['SINGLE_VIDEO'],
          asset_customization_rules: [
            {
              customization_spec: {publisher_platforms: ['facebook'], facebook_positions: ['feed']},
              video_label: {name: 'vid'},
            },
            {
              customization_spec: {publisher_platforms: ['instagram'], instagram_positions: ['story']},
              video_label: {name: 'vid'},
            },
          ],
        },
      ),
    ),
  );
});

test('asset_feed_spec: a key, an item field or a value outside the pinned list is refused naming it', () => {
  refused(pacBody({}, {bogus: 1}), 'WRITE_CONTRACT_UNAVAILABLE', e =>
    e.details.unsupported_fields.includes('asset_feed_spec.bogus'),
  );
  refused(
    pacBody({}, {images: [{hash: HASH_SQUARE, url: 'https://example.test/i.jpg', adlabels: [{name: 'sq'}]}]}),
    'WRITE_CONTRACT_UNAVAILABLE',
  );
  refused(pacBody({}, {optimization_type: 'NOT_A_TYPE'}), 'CREATIVE_INPUT_REQUIRED');
  refused(pacBody({}, {ad_formats: ['NOT_A_FORMAT']}), 'CREATIVE_INPUT_REQUIRED');
  refused(pacBody({}, {images: [{hash: 'x'}]}), 'CREATIVE_INPUT_REQUIRED');
  // A non-https destination keeps the destination refusal.
  refused(pacBody({}, {link_urls: [{website_url: 'http://example.test/sale'}]}), 'DESTINATION_REQUIRED');
  refused(pacBody({}, {link_urls: [{website_url: 'https://user:pass@example.test/sale'}]}), 'DESTINATION_REQUIRED');
  // A string is not the native object.
  refused(pacBody({asset_feed_spec: JSON.stringify(feed())}), 'CREATIVE_INPUT_REQUIRED');
});

test('placement rules: a label with no asset, a missing default, an unknown placement and a position without its platform are refused', () => {
  const rules = list => ({asset_customization_rules: list});
  const tall = {
    customization_spec: {publisher_platforms: ['instagram'], instagram_positions: ['story']},
    image_label: {name: 'tall'},
  };
  // A label no asset carries.
  refused(pacBody({}, rules([{...tall, image_label: {name: 'nope'}}, sqRule])), 'CREATIVE_INPUT_REQUIRED', e =>
    /image_label/.test(String(e.details.field)),
  );
  // A rule that names no asset at all.
  refused(pacBody({}, rules([{customization_spec: tall.customization_spec}, sqRule])), 'CREATIVE_INPUT_REQUIRED');
  // Meta needs at least two rules, each with a customization_spec (r25-fr-meta-fix): a single rule, a rule without one,
  // an empty one, and a platform without its positions are refused with the rule named and nothing sent.
  refused(pacBody({}, rules([tall])), 'CREATIVE_INPUT_REQUIRED', e =>
    /asset_customization_rules$/.test(e.details.field),
  );
  refused(pacBody({}, rules([tall, {image_label: {name: 'sq'}}])), 'CREATIVE_INPUT_REQUIRED', e =>
    e.details.field.endsWith('asset_customization_rules[1].customization_spec'),
  );
  refused(
    pacBody({}, rules([tall, {customization_spec: {}, image_label: {name: 'sq'}}])),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field.endsWith('asset_customization_rules[1].customization_spec'),
  );
  refused(
    pacBody({}, rules([tall, {customization_spec: {publisher_platforms: ['facebook']}, image_label: {name: 'sq'}}])),
    'CREATIVE_INPUT_REQUIRED',
    e => e.details.field.endsWith('[1].customization_spec.facebook_positions'),
  );
  refused(
    pacBody({}, rules([tall, {customization_spec: {facebook_positions: ['feed']}, image_label: {name: 'sq'}}])),
    'CREATIVE_INPUT_REQUIRED',
  );
  // An empty rule list.
  refused(pacBody({}, rules([])), 'CREATIVE_INPUT_REQUIRED');
  // An unknown placement, an unknown platform, a position of a platform the rule does not name.
  for (const spec of [
    {publisher_platforms: ['instagram'], instagram_positions: ['nowhere']},
    {publisher_platforms: ['nowhere'], instagram_positions: ['story']},
    {publisher_platforms: ['facebook'], instagram_positions: ['story']},
    {publisher_platforms: ['instagram'], facebook_positions: ['feed']},
  ])
    refused(pacBody({}, rules([{...tall, customization_spec: spec}, sqRule])), 'CREATIVE_INPUT_REQUIRED');
  // A customization key outside the pinned list (language and audience rules are not qualified here) is refused by name.
  refused(
    pacBody(
      {},
      rules([
        {
          ...tall,
          customization_spec: {publisher_platforms: ['instagram'], instagram_positions: ['story'], locales: [6]},
        },
        sqRule,
      ]),
    ),
    'WRITE_CONTRACT_UNAVAILABLE',
    e =>
      e.details.unsupported_fields.includes('asset_feed_spec.asset_customization_rules[0].customization_spec.locales'),
  );
});

test('the Page identity stays required with asset_feed_spec, and its content cannot also sit in the story or a post', () => {
  // r25-auto-meta-snap (owner, 2026-12-01: nobody types an ID the platform proves from the login): the reviewed write takes the one Page the
  // ad account lists for a story that leaves it out, or refuses at prepare when it lists none or several (tests/auto-attach-meta-snap.test.mjs),
  // so the offline shape accepts that story. The contract a plan step passes reads nothing of the account and still requires the Page.
  const noPage = pacBody({object_story_spec: {instagram_user_id: '888'}});
  assertWriteShape(plan(noPage));
  assert.throws(
    () => validateMetaCreative(noPage, plan(noPage).path),
    e => e.code === 'CREATIVE_INPUT_REQUIRED' && e.details.missing_fields.includes('object_story_spec.page_id'),
  );
  refused(pacBody({object_story_spec: undefined}), 'CREATIVE_INPUT_REQUIRED');
  refused(
    pacBody({object_story_spec: {page_id: '500', link_data: {link: 'https://example.test/', message: 'x'}}}),
    'CREATIVE_INPUT_REQUIRED',
  );
  refused(pacBody({object_story_spec: undefined, object_story_id: '500_600'}), 'CREATIVE_INPUT_REQUIRED');
});

test('a top-level field that is still not allowlisted is refused and the list names the two new fields', () => {
  refused(
    pacBody({bogus_field: 1}),
    'WRITE_CONTRACT_UNAVAILABLE',
    e =>
      e.details.unsupported_fields.join() === 'bogus_field' &&
      e.details.supported_fields.includes('asset_feed_spec') &&
      e.details.supported_fields.includes('product_set_id'),
  );
  for (const field of ['adlabels', 'platform_customizations', 'interactive_components_spec', 'branded_content'])
    refused(pacBody({[field]: {}}), 'WRITE_CONTRACT_UNAVAILABLE', e => e.details.unsupported_fields.includes(field));
});

test('a catalog creative takes product_set_id with a bounded template_data (v26 destination_spec rule unchanged)', () => {
  assertWriteShape(plan(catalogBody()));
  assertWriteShape(plan(catalogBody({destination_spec: {destination_type: 'WEBSITE_AND_SHOP_OPT_OUT'}})));
  refused(catalogBody({destination_spec: {destination_type: 'WEBSITE_AND_SHOP'}}), 'WRITE_CONTRACT_UNAVAILABLE');
  assert.throws(
    () =>
      assertWriteShape(plan(catalogBody({destination_spec: {destination_type: 'WEBSITE_AND_SHOP_OPT_OUT'}}), 'v25.0')),
    e => e.code === 'WRITE_CONTRACT_UNAVAILABLE',
  );
});

test('a catalog creative: set without template, template without set, a bad set ID, an http link, an unknown key or a mixed story are refused', () => {
  refused(catalogBody({object_story_spec: {page_id: '500'}}), 'CREATIVE_INPUT_REQUIRED', e =>
    /template_data/.test(String(e.details.field ?? e.message)),
  );
  refused(catalogBody({product_set_id: undefined}), 'CREATIVE_INPUT_REQUIRED', e => /product_set_id/.test(e.message));
  for (const id of ['abc', '0', '-5', 777, '777 ', '7_7', ''])
    refused(catalogBody({product_set_id: id}), 'CREATIVE_INPUT_REQUIRED');
  refused(catalogBody({}, {link: 'http://example.test/'}), 'DESTINATION_REQUIRED');
  refused(catalogBody({}, {link: undefined}), 'CREATIVE_INPUT_REQUIRED');
  refused(
    catalogBody({}, {call_to_action: {type: 'SHOP_NOW', value: {link: 'http://example.test/'}}}),
    'DESTINATION_REQUIRED',
  );
  // r25-meta-creative-contract: retailer_item_ids is a documented AdCreativeLinkData field now, so this pin uses a name Meta does not list.
  refused(catalogBody({}, {not_a_link_data_field: ['1']}), 'WRITE_CONTRACT_UNAVAILABLE', e =>
    e.details.unsupported_fields.includes('object_story_spec.template_data.not_a_link_data_field'),
  );
  refused(
    catalogBody({
      object_story_spec: {page_id: '500', template_data: templateData(), link_data: {link: 'https://example.test/'}},
    }),
    'CREATIVE_INPUT_REQUIRED',
  );
  // The Page stays required: the review supplies it (r25-auto-meta-snap, as in the test above), and a plan step's contract still refuses it.
  const noPage = catalogBody({object_story_spec: {template_data: templateData()}});
  assertWriteShape(plan(noPage));
  assert.throws(
    () => validateMetaCreative(noPage, plan(noPage).path),
    e => e.code === 'CREATIVE_INPUT_REQUIRED' && e.details.missing_fields.includes('object_story_spec.page_id'),
  );
  // template_data and asset_feed_spec are two different creatives.
  refused(catalogBody({asset_feed_spec: feed()}), 'CREATIVE_INPUT_REQUIRED');
});

// --- end to end: ownership, the review table, the write and the read-back -------------------------------------------

function fixture(over = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 79).toString('base64')),
    connection = {
      id: 'pac-login',
      tenantId: actor.tenantId,
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      enabled: true,
      label: 'Synthetic',
      scopes: ['ads_management', 'pages_show_list', 'pages_read_engagement'],
    };
  store.putConnection(admin, connection, {accessToken: 'synthetic-user-token'});
  const state = {
    hashes: [HASH_SQUARE, HASH_TALL],
    videos: ['7001'],
    setCatalog: '888',
    catalogBusiness: 'b1',
    accountBusiness: 'b1',
    ...over,
  };
  const sent = [],
    reads = [];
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
        if (state.refuse) return Response.json(state.refuse.body, {status: state.refuse.status});
        return Response.json({id: '900'});
      }
      reads.push(path + '?' + u.searchParams.get('fields'));
      if (path === '/v26.0/act_123')
        return Response.json({
          id: 'act_123',
          currency: 'USD',
          account_status: 1,
          business: {id: state.accountBusiness},
        });
      if (path.endsWith('/promote_pages')) return Response.json({data: [{id: '500'}]});
      if (path === '/v26.0/act_123/adimages') {
        const asked = JSON.parse(u.searchParams.get('hashes') ?? '[]');
        return Response.json({
          data: asked
            .filter(h => state.hashes.includes(h))
            .map(hash => ({hash, account_id: '123', width: 1080, height: 1080})),
        });
      }
      if (path === '/v26.0/act_123/advideos') return Response.json({data: state.videos.map(id => ({id}))});
      // r25-meta-catalog-writes: the account business's shared-in catalogs (a list the fixture does not serve when unset).
      if (path === '/v26.0/' + state.accountBusiness + '/client_product_catalogs') {
        (state.clientReads ??= []).push(u.search);
        // Unset: Meta refuses the read (Graph 100/33), as for any route the fixture does not serve.
        const given = state.clientCatalogs ?? {
          status: 400,
          body: {error: {message: 'Unsupported get request.', code: 100, error_subcode: 33}},
        };
        const answer = typeof given === 'function' ? given(u.searchParams.get('after')) : given;
        const {status = 200, body = answer} = answer;
        return Response.json(body, {status});
      }
      if (path === '/v26.0/777' && state.setRead)
        return Response.json(state.setRead.body, {status: state.setRead.status});
      if (path === '/v26.0/777') return Response.json({id: '777', product_catalog: {id: state.setCatalog}});
      if (path === '/v26.0/' + state.setCatalog)
        return Response.json({id: state.setCatalog, business: {id: state.catalogBusiness}});
      if (path === '/v26.0/900') {
        const last = sent.at(-1);
        return Response.json({
          id: '900',
          name: state.readName ? state.readName(last.name) : last.name,
          object_story_spec: last.object_story_spec,
          ...(last.asset_feed_spec ? {asset_feed_spec: last.asset_feed_spec} : {}),
          ...(last.product_set_id ? {product_set_id: last.product_set_id} : {}),
        });
      }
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
    prepare: payload =>
      call('prepare', {
        gateway,
        connection_id: connection.id,
        arguments: {action: 'meta_creative_create', account_id: '123', payload},
      }),
    execute: r =>
      call('execute', {review_id: r.data.review_id, idempotency_key: r.data.idempotency_key, confirmed: true}),
    verify: r => service.call('amcp_campaign', {action: 'verify', review_id: r.data.review_id}, actor),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};

test('end to end: the review shows a placement-to-asset table, execute sends asset_feed_spec as reviewed, and read-back verifies it', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare(pacBody()));
    const rows = p.data.creative_impact.placement_assets;
    const story = rows.find(r => r.placements?.includes('instagram:story'));
    assert.ok(story, JSON.stringify(rows));
    assert.deepEqual(
      [story.placements, story.assets.image_hash, story.ratio_hint],
      [['instagram:story', 'instagram:reels'], HASH_TALL, '9:16'],
    );
    // Every rule lists its own placements; there is no default rule and no 'all other placements' row.
    assert.equal(rows.length, 2);
    assert.ok(
      rows.every(r => r.default === undefined && r.placements.length),
      JSON.stringify(rows),
    );
    assert.ok(!JSON.stringify(rows).includes('all other placements'));
    assert.deepEqual(rows[1].placements, ['facebook:feed', 'instagram:stream']);
    assert.equal(rows[1].assets.image_hash, HASH_SQUARE);
    // Uncovered documented placements of the listed platforms are advice, never a refusal.
    const impact = p.data.creative_impact;
    assert.ok(impact.uncovered_placements.includes('facebook:marketplace'), JSON.stringify(impact));
    assert.ok(!impact.uncovered_placements.includes('facebook:feed'));
    assert.equal(f.sent.length, 0);
    ok(await f.execute(p));
    assert.deepEqual(f.sent[0].asset_feed_spec, feed());
    const v = ok(await f.verify(p));
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 900));
    assert.ok(f.reads.at(-1).split('?')[1].split(',').includes('asset_feed_spec'), f.reads.at(-1));
  } finally {
    f.store.close();
  }
});

test('end to end: a hash the account does not own, or a video outside its library, is refused before anything is written', async () => {
  const unowned = fixture({hashes: [HASH_SQUARE]});
  try {
    const r = await unowned.prepare(pacBody());
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    assert.equal(unowned.sent.length, 0);
    assert.equal(unowned.store.documents(actor.tenantId, 'write_review').length, 0);
  } finally {
    unowned.store.close();
  }
  const video = fixture({videos: ['7002']});
  try {
    const body = pacBody(
      {},
      {
        images: undefined,
        videos: [{video_id: '7001', adlabels: [{name: 'vid'}]}],
        ad_formats: ['SINGLE_VIDEO'],
        asset_customization_rules: [
          {
            customization_spec: {publisher_platforms: ['facebook'], facebook_positions: ['feed']},
            video_label: {name: 'vid'},
          },
          {
            customization_spec: {publisher_platforms: ['instagram'], instagram_positions: ['story']},
            video_label: {name: 'vid'},
          },
        ],
      },
    );
    const r = await video.prepare(body);
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
    assert.equal(video.sent.length, 0);
    video.state.videos = ['7001'];
    ok(await video.prepare(body));
  } finally {
    video.store.close();
  }
});

test('end to end: ownership is read again at execute, so an image removed after the review stops the write', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare(pacBody()));
    f.state.hashes = [HASH_SQUARE];
    const r = await f.execute(p);
    assertRefused(r, ['STATE_CHANGED', 'CAMPAIGN_PREREQUISITE_REQUIRED'], {writes: () => f.sent.length});
  } finally {
    f.store.close();
  }
});

test('end to end: a product set of another business, or of no catalog, is refused; an owned set creates the catalog creative', async () => {
  const foreign = fixture({catalogBusiness: 'other-business'});
  try {
    const r = await foreign.prepare(catalogBody());
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 500));
    assert.equal(foreign.sent.length, 0);
  } finally {
    foreign.store.close();
  }
  const f = fixture();
  try {
    const p = ok(await f.prepare(catalogBody()));
    ok(await f.execute(p));
    assert.equal(String(f.sent[0].product_set_id), '777'); // urlencoded form fields are parsed as JSON by this fixture
    assert.equal(f.sent[0].object_story_spec.template_data.link, 'https://example.test/');
    const v = ok(await f.verify(p));
    assert.equal(v.data.status, 'verified', JSON.stringify(v).slice(0, 900));
  } finally {
    f.store.close();
  }
});

// r25-meta-creative-contract (lead review 2026-11-30): every ID inside creative_sourcing_spec and an intro card is read
// against the account, like the top-level product_set_id and the feed's assets.
test('end to end: a foreign associated_product_set_id, a boosted set and an intro-card image or video the account lacks are refused', async () => {
  const story = {page_id: '500', link_data: {link: 'https://example.test/', message: 'x'}};
  const own = fixture(),
    foreign = fixture({catalogBusiness: 'other-business'});
  try {
    const p = ok(
      await own.prepare({
        name: 'Sourced',
        object_story_spec: story,
        creative_sourcing_spec: {associated_product_set_id: '777'},
      }),
    );
    assert.ok(p.data.review_id);
    const r = await foreign.prepare({
      name: 'Sourced',
      object_story_spec: story,
      creative_sourcing_spec: {associated_product_set_id: '777'},
    });
    assert.equal(r.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 500));
    assert.equal(r.error.details.field.includes('associated_product_set_id'), true);
    assert.equal(foreign.sent.length, 0);
    const boosted = await fixture({catalogBusiness: 'other-business'}).prepare(
      catalogBody({product_set_id: '777'}, {boosted_product_set_id: '777'}),
    );
    assert.equal(boosted.error.code, 'STATE_TARGET_MISMATCH');
  } finally {
    own.store.close();
    foreign.store.close();
  }
  const card = {image_hash: 'ffffffffffffffff', link: 'https://example.test/c'};
  for (const [extra, field] of [
    [{child_attachments: [card, {...card, image_hash: HASH_SQUARE}]}, 'template_data'],
    [{image_hash: 'ffffffffffffffff'}, 'template_data'],
  ]) {
    const f = fixture();
    try {
      const r = await f.prepare(catalogBody({}, extra));
      assert.equal(r.error.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(r).slice(0, 500));
      assert.deepEqual(r.error.details.asset_ids, ['ffffffffffffffff']);
      assert.ok(r.error.details.missing_fields[0].includes(field));
      assert.equal(f.sent.length, 0);
    } finally {
      f.store.close();
    }
  }
  // An intro card's video outside the account's library is refused too; the library's own video passes.
  const v = fixture();
  try {
    const bad = await v.prepare(
      catalogBody({}, {child_attachments: [{video_id: '9999', link: 'https://example.test/c'}]}),
    );
    assert.equal(bad.error.code, 'CAMPAIGN_PREREQUISITE_REQUIRED', JSON.stringify(bad).slice(0, 500));
    ok(await v.prepare(catalogBody({}, {child_attachments: [{video_id: '7001', link: 'https://example.test/c'}]})));
  } finally {
    v.store.close();
  }
});

// r25-meta-catalog-writes (owner 2026-11-29: every shared-in catalog): a set of a catalog listed in the account business's
// client_product_catalogs is in scope, with the owning business named in the review; every other case is refused as before.
test('end to end: a set of a shared-in catalog creates the catalog creative, and the review names the owning business', async () => {
  const f = fixture({catalogBusiness: 'owner-business', clientCatalogs: {data: [{id: '888'}]}});
  try {
    const p = ok(await f.prepare(catalogBody()));
    const note = p.data.creative_impact.catalog_creative;
    assert.equal(note.shared_in.owner_business, 'owner-business', JSON.stringify(note));
    assert.match(note.note, /shared in.*owner-business/);
    assert.equal(f.sent.length, 0);
    // The shared-in list read was sent, with exactly the fields and page size the families use (no `after` on a first page).
    assert.deepEqual(
      f.state.clientReads.map(s => [...new URLSearchParams(s)].sort().join(';')),
      ['fields,id;limit,100'],
    );
    ok(await f.execute(p));
    assert.equal(String(f.sent[0].product_set_id), '777');
  } finally {
    f.store.close();
  }
});

test('end to end: a shared-in list that never ends, or a Graph 5xx on it, is not read as a clean refusal', async () => {
  // Page cap: 25 pages without the catalog is truncated, and the refusal says the list was not read to the end.
  const long = fixture({
    catalogBusiness: 'owner-business',
    clientCatalogs: after => {
      const n = Number(after ?? 0);
      return {
        data: [{id: String(100 + n)}],
        paging: {next: 'https://graph.example.test/n', cursors: {after: String(n + 1)}},
      };
    },
  });
  try {
    const r = await long.prepare(catalogBody());
    assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: () => long.sent.length});
    assert.match(r.error.message, /to the end/);
    assert.equal(r.error.details.shared_in, 'truncated');
    assert.equal(r.error.details.field, 'product_set_id');
    assert.equal(long.state.clientReads.length, 25);
  } finally {
    long.store.close();
  }
  // Only Meta's own refusal is `unreadable`; a server error stays its own error, not STATE_TARGET_MISMATCH.
  const down = fixture({
    catalogBusiness: 'owner-business',
    clientCatalogs: {status: 500, body: {error: {message: 'Down', code: 2}}},
  });
  try {
    const r = await down.prepare(catalogBody());
    assert.equal(r.success, false);
    assert.notEqual(r.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 400));
    assert.equal(down.sent.length, 0);
  } finally {
    down.store.close();
  }
});

test('end to end: a set of a catalog in neither list, an unreadable or truncated shared-in list, or no readable business is refused, nothing sent', async () => {
  const gone = {status: 400, body: {error: {message: 'Permission', type: 'OAuthException', code: 10}}};
  const cases = [
    ['not listed', {clientCatalogs: {data: [{id: '999'}]}}],
    ['unreadable', {clientCatalogs: gone}],
    ['no list served', {}],
    ['truncated', {clientCatalogs: {data: [{id: '999'}], paging: {next: 'https://graph.example.test/next'}}}],
    ['no readable business', {accountBusiness: undefined, clientCatalogs: {data: [{id: '888'}]}}],
  ];
  for (const [label, over] of cases) {
    const f = fixture({catalogBusiness: 'owner-business', ...over});
    try {
      const r = await f.prepare(catalogBody());
      assertRefused(r, 'STATE_TARGET_MISMATCH', {writes: () => f.sent.length});
      assert.equal(r.error.details.field, 'product_set_id', label);
    } finally {
      f.store.close();
    }
  }
});

test('end to end: a catalog shared in at prepare but gone from the list at execute stops the write', async () => {
  const f = fixture({catalogBusiness: 'owner-business', clientCatalogs: {data: [{id: '888'}]}});
  try {
    const p = ok(await f.prepare(catalogBody()));
    f.state.clientCatalogs = {data: []};
    assertRefused(await f.execute(p), ['STATE_CHANGED', 'STATE_TARGET_MISMATCH'], {writes: () => f.sent.length});
  } finally {
    f.store.close();
  }
});

// r25-fr-meta-fix B: Meta's clear refusal is "not applied", not "uncertain".
const graphRefusal = (over = {}) => ({
  status: 400,
  body: {
    error: {
      message: 'Invalid parameter',
      type: 'OAuthException',
      code: 100,
      error_subcode: 1487390,
      is_transient: false,
      fbtrace_id: 'synthetic',
      ...over,
    },
  },
});

test('end to end: a clear Graph refusal is rejected, not uncertain, and its key is never sent again', async () => {
  const f = fixture();
  try {
    f.state.refuse = graphRefusal();
    const p = ok(await f.prepare(pacBody()));
    const r = await f.execute(p);
    assertRefused(r, 'UPSTREAM_ERROR', {writes: () => f.sent.length - 1});
    assert.equal(r.error.details.submission, 'rejected', JSON.stringify(r).slice(0, 700));
    assert.equal(r.error.details.key_retired, true);
    assert.equal(f.sent.length, 1);
    // The retired key is not sent again, even if Meta would now accept the call.
    f.state.refuse = undefined;
    assertRefused(await f.execute(p), 'WRITE_REJECTED');
    assert.equal(f.sent.length, 1);
  } finally {
    f.store.close();
  }
});

test('end to end: a Graph answer that may have applied the write stays uncertain', async () => {
  for (const refuse of [
    {status: 500, body: {error: {code: 1, message: 'Unknown', is_transient: false}}},
    graphRefusal({is_transient: true}),
    graphRefusal({code: 1}),
    graphRefusal({code: 2}),
    {status: 400, body: 'not json'},
    {status: 400, body: {}},
  ]) {
    const f = fixture();
    try {
      f.state.refuse = refuse;
      const p = ok(await f.prepare(pacBody()));
      const r = await f.execute(p);
      assert.notEqual(r.error?.details?.submission, 'rejected', JSON.stringify(refuse));
      assert.equal(f.sent.length >= 1, true);
    } finally {
      f.store.close();
    }
  }
});

// r25-fr-meta-fix C: a product set Meta cannot find (Graph 100/33 on the state read) is AMCP's own refusal.
test('end to end: a nonexistent product set is STATE_TARGET_MISMATCH on product_set_id; any other read error stays as it was', async () => {
  const gone = fixture();
  try {
    gone.state.setRead = {
      status: 400,
      body: {error: {message: 'Unsupported get request', type: 'GraphMethodException', code: 100, error_subcode: 33}},
    };
    const r = await gone.prepare(catalogBody());
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(r).slice(0, 600));
    assert.equal(r.error.details.field, 'product_set_id');
    assert.match(r.error.message, /not found for this ad account’s business/);
    assert.equal(gone.sent.length, 0);
  } finally {
    gone.store.close();
  }
  for (const setRead of [
    {status: 400, body: {error: {message: 'Invalid parameter', type: 'OAuthException', code: 100}}},
    {status: 400, body: {error: {message: 'Unknown', type: 'OAuthException', code: 1}}},
    {status: 500, body: {error: {message: 'Down', type: 'OAuthException', code: 100, error_subcode: 33}}},
  ]) {
    const f = fixture();
    try {
      f.state.setRead = setRead;
      const r = await f.prepare(catalogBody());
      assert.equal(r.success, false);
      assert.notEqual(r.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(setRead));
      assert.equal(f.sent.length, 0);
    } finally {
      f.store.close();
    }
  }
});

// r25-fr-meta-fix F: Meta stores a creative name with one ` YYYY-MM-DD-<32 hex>` suffix; only that is a match.
const HEX = '1ec6ed8c192bc5feee3b7f3f4fdacc15',
  suffix = ' 2026-11-28-' + HEX;
test('verification: the name Meta stores with one date-hex suffix is the name that was sent; any other difference is a mismatch', async () => {
  const cases = [
    ['plain', 'Plain creative', n => n + suffix, 'verified'],
    ['catalog', 'Catalog creative', n => n + suffix, 'verified'],
    ['other prefix', 'Plain creative', n => 'Other ' + n + suffix, 'differs'],
    ['uppercase hex', 'Plain creative', n => n + ' 2026-11-28-' + HEX.toUpperCase(), 'differs'],
    ['short hex', 'Plain creative', n => n + ' 2026-11-28-' + HEX.slice(1), 'differs'],
    ['no date', 'Plain creative', n => n + ' ' + HEX, 'differs'],
    ['two suffixes', 'Plain creative', n => n + suffix + ' 2026-11-29-' + HEX, 'differs'],
    ['sent name already suffixed, a second added', 'Named' + suffix, n => n + ' 2026-11-29-' + HEX, 'differs'],
    ['unchanged', 'Plain creative', n => n, 'verified'],
  ];
  for (const [label, name, readName, status] of cases) {
    const f = fixture();
    try {
      f.state.readName = readName;
      const body = label === 'catalog' ? catalogBody({name}) : pacBody({name});
      const p = ok(await f.prepare(body));
      ok(await f.execute(p));
      const v = ok(await f.verify(p));
      if (status === 'verified')
        assert.equal(v.data.status, 'verified', label + ': ' + JSON.stringify(v).slice(0, 600));
      else {
        // A different name is never verified; the check names /name (it settles to a mismatch on a repeated read).
        assert.notEqual(v.data.status, 'verified', label);
        assert.deepEqual(v.data.checks[0].changed_fields, ['/name'], label);
      }
    } finally {
      f.store.close();
    }
  }
});
