import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {account, catalogFixture, ok} from './helpers/tiktok-catalog-fixture.mjs';

/**
 * Pixel events (r25-m4b-catalogs, stage F), from TikTok's pages read 2026-11-30: create-pixel-events, supported-pixel-events,
 * update-a-pixel-event, delete-a-pixel-event and get-pixels (v1.3). Every ID is synthetic. Visitor event uploads stay blocked.
 */
const owned = {ownership_status: true, asset_relation_status: 'OWNER'};
const create = {
  advertiser_id: account,
  pixel_id: '7001',
  pixel_events: [
    {
      event_type: 'SHOPPING',
      event_name: 'DNU purchase',
      currency: 'USD',
      currency_value: '5.5',
      statistic_type: 'EVERY_TIME',
      rules: [
        {trigger: 'TRIGGERTYPE_PAGEVIEW', operator: 'OPERATORTYPE_CONTAINS', variable: 'PAGE_PATH', value: '/thanks'},
      ],
    },
  ],
};
function fixture(extra = {}) {
  return catalogFixture({
    bindBc: false,
    bindCatalog: false,
    state: {
      events: [
        {
          event_id: 'e1',
          name: 'Existing',
          event_type: 'ON_WEB_CART',
          optimization_event: 'ON_WEB_CART',
          currency: 'USD',
          currency_value: ' ',
        },
        {event_id: 'e2', name: 'Custom thing', custom_event_type: 'SHOPPING_X', currency: 'USD', currency_value: ' '},
      ],
      adgroups: [],
      next: 10,
    },
    ...extra,
    provider({method, path, body, state}) {
      if (method === 'GET' && path === '/v1.3/pixel/list/')
        return {
          pixels: [
            {pixel_id: '7001', pixel_code: 'CP1', asset_ownership: owned, events: state.events.map(e => ({...e}))},
          ],
          page_info: {page: 1, page_size: 20, total_number: 1, total_page: 1},
        };
      if (method === 'GET' && path === '/v1.3/smart_plus/adgroup/get/')
        return {list: [], page_info: {page: 1, page_size: 100, total_number: 0, total_page: 1}};
      if (method === 'GET' && path === '/v1.3/adgroup/get/')
        return {
          list: state.adgroups.map(g => ({...g})),
          page_info: {page: 1, page_size: 1000, total_number: state.adgroups.length, total_page: 1},
        };
      if (method === 'POST' && path === '/v1.3/pixel/event/create/') {
        const e = body.pixel_events[0];
        state.events.push({
          event_id: 'e' + state.next++,
          name: e.event_name,
          event_type: e.event_type,
          optimization_event: e.event_type,
          currency: e.currency,
          currency_value: e.currency_value,
        });
        return {};
      }
      if (method === 'POST' && path === '/v1.3/pixel/event/update/') {
        const e = state.events.find(x => x.event_id === body.event_id);
        e.name = body.event_name;
        return {};
      }
      if (method === 'POST' && path === '/v1.3/pixel/event/delete/') {
        state.events = state.events.filter(x => x.event_id !== body.event_id);
        return {};
      }
    },
  });
}

test('a pixel event is created, renamed and deleted; the review names the data terms and each is read back from the pixel list', async () => {
  const f = fixture();
  try {
    const p = ok(await f.prepare('tiktok_pixel_event_create', create));
    assert.match(p.data.creative_impact.terms, /Business Products \(Data\) Terms/);
    assert.match(p.data.creative_impact.effect, /Custom Pixel Event cannot be created/);
    ok(await f.execute(p));
    assert.deepEqual(f.sent, [{path: '/v1.3/pixel/event/create/', body: create}]);
    assert.equal(ok(await f.verify(p)).data.status, 'verified');
    const up = ok(
      await f.prepare('tiktok_pixel_event_update', {
        advertiser_id: account,
        event_id: 'e10',
        event_name: 'DNU renamed',
      }),
    );
    ok(await f.execute(up));
    assert.equal(ok(await f.verify(up)).data.status, 'verified');
    const del = ok(await f.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e10'}));
    ok(await f.execute(del));
    assert.equal(ok(await f.verify(del)).data.status, 'verified');
  } finally {
    f.close();
  }
});

test('the event type, the rule matrix and the fields are exactly the pages’: anything else is refused before any request', async () => {
  const f = fixture();
  try {
    const one = patch => ({...create, pixel_events: [{...create.pixel_events[0], ...patch}]});
    const refuse = async (payload, field) => {
      const r = await f.prepare('tiktok_pixel_event_create', payload);
      assertRefused(r, 'INVALID_TIKTOK_PIXEL_EVENT', {writes: f.writes});
      assert.match(r.error.details.field, field);
    };
    await refuse(one({event_type: 'ViewContent'}), /event_type/);
    await refuse(one({event_type: 'SHOPPING_X'}), /event_type/);
    await refuse(one({event_name: 'x'.repeat(41)}), /event_name/);
    await refuse(one({event_name: 'party 🎉'}), /event_name/);
    await refuse(one({currency: 'EUR'}), /currency/);
    await refuse(one({currency_value: 'five'}), /currency_value/);
    await refuse(one({statistic_type: 'SOMETIMES'}), /statistic_type/);
    await refuse(one({event_code: 'abc'}), /event_code/);
    await refuse(one({event_id: 'abc'}), /event_id/);
    await refuse(
      one({
        rules: [{trigger: 'TRIGGERTYPE_CLICK', operator: 'OPERATORTYPE_CONTAINS', variable: 'ELEMENT', value: '#a'}],
      }),
      /operator/,
    );
    await refuse(
      one({
        rules: [{trigger: 'TRIGGERTYPE_CLICK', operator: 'OPERATORTYPE_EQUALS', variable: 'PAGE_URL', value: '#a'}],
      }),
      /variable/,
    );
    await refuse(
      one({
        rules: [{trigger: 'TRIGGERTYPE_PAGEVIEW', operator: 'OPERATORTYPE_EQUALS', variable: 'PAGE_PATH', value: ''}],
      }),
      /value/,
    );
    await refuse({...create, pixel_events: [create.pixel_events[0], create.pixel_events[0]]}, /pixel_events/);
    await refuse({...create, pixel_id: 'abc'}, /pixel_id/);
    await refuse({...create, extra: 1}, /extra/);
    assert.equal(f.requests.length, 0);
    assertRefused(await f.prepare('tiktok_pixel_event_create', one({event_name: 'existing'})), 'CONFIGURATION_EXISTS', {
      writes: f.writes,
    });
    assertRefused(
      await f.prepare('tiktok_pixel_event_update', {advertiser_id: account, event_id: 'nope', event_name: 'x'}),
      'STATE_NOT_FOUND',
      {
        writes: f.writes,
      },
    );
  } finally {
    f.close();
  }
});

test('a delete is refused while an enabled ad group optimizes for the event, and for a custom event; allow_deletion:false refuses it too', async () => {
  const f = fixture();
  try {
    f.state.adgroups.push({
      adgroup_id: '301',
      adgroup_name: 'Carts',
      operation_status: 'ENABLE',
      pixel_id: '7001',
      optimization_event: 'ON_WEB_CART',
    });
    const used = await f.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e1'});
    assertRefused(used, 'STATE_TARGET_MISMATCH', {writes: f.writes});
    assert.deepEqual(used.error.details.adgroup_ids, ['301']);
    f.state.adgroups[0].operation_status = 'DISABLE';
    const del = ok(await f.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e1'}));
    f.setPolicy({allow_deletion: false});
    assertRefused(await f.execute(del), 'POLICY_DELETION_FORBIDDEN', {writes: f.writes});
    assertRefused(
      await f.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e2'}),
      'STATE_TARGET_MISMATCH',
      {writes: f.writes},
    );
  } finally {
    f.close();
  }
});

test('visitor event uploads stay blocked: the pixel, app and Events API sends are refused with no request (owner, 2026-09-30)', async () => {
  const f = fixture();
  try {
    for (const [action, payload] of [
      ['tiktok_pixel_track', {pixel_code: 'CP1', event: 'Purchase', context: {}}],
      ['tiktok_pixel_batch', {pixel_code: 'CP1', batch: []}],
      ['tiktok_event_track', {event_source: 'WEB', event_source_id: 'CP1', data: []}],
      ['tiktok_app_track', {tiktok_app_id: '1', context: {}}],
      ['tiktok_app_batch', {tiktok_app_id: '1', batch: []}],
    ]) {
      const r = await f.inspect(action, payload);
      assert.equal(r.data?.review_contract_supported ?? false, false, action);
      const p = await f.prepare(action, payload);
      assertRefused(p, 'WRITE_CONTRACT_UNAVAILABLE', {writes: f.writes});
    }
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});

test('the review says "pixel event" and names the event, not the route (owner, 2026-11-30)', async () => {
  const f = fixture();
  try {
    const u = ok(
      await f.prepare('tiktok_pixel_event_update', {
        advertiser_id: account,
        event_id: 'e1',
        event_name: 'Cart renamed',
      }),
    );
    assert.equal(u.data.summary.entity, 'pixel event');
    assert.match(u.data.summary.text, /^Update 1 pixel event in account /);
    const d = ok(await f.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e1'}));
    assert.match(d.data.summary.text, /^Delete 1 pixel event in account /);
    const reason = d.data.execute_requirements.reasons.find(r => r.effect === 'destructive').reason;
    assert.match(reason, /^This deletes or removes pixel event "Existing" \(e1\)/);
    assert.doesNotMatch(reason, /POST|\/v1\.3\//);
  } finally {
    f.close();
  }
});

test('a delivering Upgraded Smart+ ad group that optimizes for the event refuses the delete, as a classic one does (review S2-1)', async () => {
  const g = catalogFixture({
    bindBc: false,
    bindCatalog: false,
    state: {
      events: [
        {
          event_id: 'e1',
          name: 'Existing',
          event_type: 'ON_WEB_CART',
          optimization_event: 'ON_WEB_CART',
          currency: 'USD',
          currency_value: ' ',
        },
      ],
      smart: [
        {
          adgroup_id: '401',
          adgroup_name: 'Smart carts',
          operation_status: 'ENABLE',
          pixel_id: '7001',
          optimization_event: 'ON_WEB_CART',
        },
      ],
    },
    provider({method, path, body, state}) {
      if (method === 'GET' && path === '/v1.3/pixel/list/')
        return {
          pixels: [
            {pixel_id: '7001', pixel_code: 'CP1', asset_ownership: owned, events: state.events.map(e => ({...e}))},
          ],
          page_info: {page: 1, total_page: 1},
        };
      if (method === 'GET' && path === '/v1.3/adgroup/get/') return {list: [], page_info: {page: 1, total_page: 1}};
      if (method === 'GET' && path === '/v1.3/smart_plus/adgroup/get/')
        return {list: state.smart.map(x => ({...x})), page_info: {page: 1, total_page: 1}};
      if (method === 'POST' && path === '/v1.3/pixel/event/delete/') return {};
    },
  });
  try {
    const refused = await g.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e1'});
    assertRefused(refused, 'STATE_TARGET_MISMATCH', {writes: g.writes});
    assert.deepEqual(refused.error.details.adgroup_ids, ['401']);
    g.state.smart[0].operation_status = 'DISABLE';
    ok(await g.prepare('tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e1'}));
  } finally {
    g.close();
  }
});

test('a pixel shared with the advertiser, not owned by it, is refused for create, update and delete before any write (review S2-2)', async () => {
  const shared = {ownership_status: false, asset_relation_status: 'SHARED'};
  const f = catalogFixture({
    bindBc: false,
    bindCatalog: false,
    state: {
      events: [
        {
          event_id: 'e1',
          name: 'Existing',
          event_type: 'ON_WEB_CART',
          optimization_event: 'ON_WEB_CART',
          currency: 'USD',
          currency_value: ' ',
        },
      ],
    },
    provider({method, path, state}) {
      if (method === 'GET' && path === '/v1.3/pixel/list/')
        return {
          pixels: [
            {pixel_id: '7001', pixel_code: 'CP1', asset_ownership: shared, events: state.events.map(e => ({...e}))},
          ],
          page_info: {page: 1, total_page: 1},
        };
      if (method === 'GET') return {list: [], page_info: {page: 1, total_page: 1}};
    },
  });
  try {
    for (const [action, payload] of [
      ['tiktok_pixel_event_create', create],
      ['tiktok_pixel_event_update', {advertiser_id: account, event_id: 'e1', event_name: 'New name'}],
      ['tiktok_pixel_event_delete', {advertiser_id: account, event_id: 'e1'}],
    ])
      assertRefused(await f.prepare(action, payload), 'STATE_TARGET_MISMATCH', {writes: f.writes});
  } finally {
    f.close();
  }
});

test('a create without an event name is refused: the name is what the read-back finds the event by (review S3-8)', async () => {
  const f = fixture();
  try {
    const {event_name: _name, ...nameless} = create.pixel_events[0];
    const r = await f.prepare('tiktok_pixel_event_create', {...create, pixel_events: [nameless]});
    assertRefused(r, 'INVALID_TIKTOK_PIXEL_EVENT', {writes: f.writes});
    assert.match(r.error.details.field, /event_name/);
  } finally {
    f.close();
  }
});
