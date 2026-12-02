// r25-auto-xrg: what Google's own list settles in a write. The Merchant Center ID of a Merchant Center feed asset set, left out of the request. The
// one-candidate rule of r25-auto: the one accepted Merchant Center link the customer lists fills it (an invitation is never one), several are a choice of
// only those, none says what Google lacks, an ID the request gives is never touched; a stored attachment only chooses, and Google's own `product_link` list,
// read again just now through the review's reader, is the proof. Synthetic IDs only: another customer's are long.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {merchantLinkQuery} from '../dist/src/google-ads-attached.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {attachedGroup, attachedRow, storeAttachments} from './helpers/xrg-attachments.mjs';

const gateway = 'google_ads_native_action',
  tenant = 'xrg-google',
  mine = '123',
  other = '456',
  actor = {tenantId: tenant, userId: 'operator', role: 'operator'},
  admin = {...actor, role: 'admin'},
  registry = new Registry(),
  // The Merchant Center IDs of this customer, and of another customer of the same login, which must be in no answer or refusal of a request for the first.
  centerA = '5551234567',
  centerB = '5559876543',
  foreignCenter = '99900000000000777',
  leaks = /99900000000000777/,
  proof =
    "POST /v25/customers/{customer}/googleAds:search FROM product_link WHERE product_link.type = 'MERCHANT_CENTER'";
const linkRow = (center, parent) =>
  attachedRow('merchant_center_links', parent + '~' + center, parent, proof, {
    providerId: center,
    name: 'Merchant Center ' + center,
  });
const feed = (extra = {}) => ({create: {name: 'Merchant', type: 'MERCHANT_CENTER_FEED', ...extra}});

/**
 * A synthetic Google Ads API behind the real service: the customer's row, `state.links` (the Merchant Center IDs its accepted links name), and an empty
 * answer to every other search. `groups` is what the login's automatic run stored; `limited` makes the operator a member limited to `mine`.
 */
function fixture({groups = [], accounts = [mine], limited = false, links = [centerA]} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 83).toString('base64')),
    connection = {
      id: 'google',
      tenantId: tenant,
      gateway,
      accounts,
      writeAccounts: accounts,
      enabled: true,
      label: 'Synthetic',
      scopes: ['https://www.googleapis.com/auth/adwords'],
    };
  store.putConnection(admin, connection, {accessToken: 'synthetic', developerToken: 'synthetic'});
  if (groups.length) storeAttachments(store, tenant, 'google', groups);
  const set = limited
      ? saveAccessSet(store, admin, {name: 'Client', bindings: [{gateway, connection_id: 'google', account_id: mine}]})
      : undefined,
    who = {...actor, ...(set ? {accessSetId: set.id} : {})},
    state = {links, more: false},
    queries = [];
  let writes = 0;
  const service = new MirrorService(
    registry,
    store,
    new NativeTransport(
      async (url, init) => {
        const path = new URL(String(url)).pathname,
          body = JSON.parse(String(init?.body ?? '{}'));
        if (!path.endsWith('googleAds:search')) {
          writes++;
          throw Error('Unexpected Google write ' + path);
        }
        queries.push({path, query: body.query});
        const match = /^SELECT (.+) FROM ([a-z_]+)/.exec(body.query);
        assert.ok(match, 'The request must be an exact GAQL query.');
        const results =
          match[2] === 'customer'
            ? [{customer: {id: mine, currencyCode: 'USD', timeZone: 'UTC'}}]
            : match[2] === 'product_link'
              ? state.links.map(id => ({
                  productLink: {type: 'MERCHANT_CENTER', merchantCenter: {merchantCenterId: id}},
                }))
              : [];
        return Response.json({
          ...(results.length ? {results} : {}),
          fieldMask: match[1],
          queryResourceConsumption: String(100 + queries.length),
          ...(state.more ? {nextPageToken: 'more'} : {}),
        });
      },
      async () => {},
      30000,
      8 * 1024 * 1024,
      10000,
    ),
    undefined,
    {allowWrites: true, requireBeforeState: true, maxBudgetChange: 0},
  );
  const call = (tool, input) => service.call(tool, input, who),
    prepare = (operations, account = mine, action = 'prepare') =>
      call('amcp_write', {
        action,
        gateway,
        arguments: {action: 'google_ads_v23_asset_set_mutate_asset_sets', account_id: account, payload: {operations}},
      });
  return {
    store,
    state,
    queries,
    call,
    prepare,
    writes: () => writes,
    links: () => queries.filter(q => q.query.includes('FROM product_link')),
    close: () => store.close(),
  };
}
const ok = r => {
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 900));
  return r;
};

test('the attachment only comes from accepted links: the query that is read again names no invitation', () => {
  assert.match(merchantLinkQuery, /FROM product_link WHERE product_link\.type = 'MERCHANT_CENTER'$/);
  assert.doesNotMatch(merchantLinkQuery, /invitation/i);
});

test('a feed that leaves its Merchant Center out takes the one accepted link the customer lists, after Google’s list names it again', async () => {
  const f = fixture({
    accounts: [mine, other],
    groups: [attachedGroup('merchant_center_links', [linkRow(centerA, mine), linkRow(foreignCenter, other)])],
  });
  try {
    const p = ok(await f.prepare([feed({merchantCenterFeed: {feedLabel: 'SA'}})]));
    assert.match(
      p.data.found_automatically.message,
      /^Merchant Center link 5551234567, found automatically: the platform lists it for this account \(read POST \/v25\/customers\/\{customer\}\/googleAds:search FROM product_link/,
    );
    assert.deepEqual(p.data.found_automatically.merchant_center, {id: centerA});
    assert.deepEqual(
      p.data.execute_requirements.reasons.filter(r => r.effect === 'found_automatically'),
      [{effect: 'found_automatically', reason: p.data.found_automatically.message}],
    );
    // The label the request gave is kept, and the ID is Google's own, in the request as it will be sent.
    assert.deepEqual(p.data.request.body.operations[0].create.merchantCenterFeed, {
      feedLabel: 'SA',
      merchantId: centerA,
    });
    // Google's own list was read again before anything was checked.
    assert.equal(f.links().length, 1);
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

test('a feed with no feed object at all gets one, and the spelling the caller used is kept; other operations are left alone', async () => {
  const f = fixture({groups: [attachedGroup('merchant_center_links', [linkRow(centerA, mine)])]});
  try {
    const bare = ok(await f.prepare([feed()]));
    assert.deepEqual(bare.data.request.body.operations[0].create.merchantCenterFeed, {merchantId: centerA});
    const snake = ok(
      await f.prepare([
        {create: {name: 'Merchant', type: 'MERCHANT_CENTER_FEED', merchant_center_feed: {feed_label: 'SA'}}},
      ]),
    );
    // Whichever spelling the compiled request keeps for a snake_case call, the ID is added in that one, once, beside the label the call gave.
    const create = snake.data.request.body.operations[0].create,
      feedObject = create.merchant_center_feed ?? create.merchantCenterFeed;
    assert.deepEqual(
      [feedObject.feed_label ?? feedObject.feedLabel, feedObject.merchant_id ?? feedObject.merchantId],
      ['SA', centerA],
    );
    assert.equal(Object.keys(feedObject).filter(k => /^merchant_?id$/i.test(k)).length, 1);
    assert.equal(Object.keys(create).filter(k => /^merchant_?center_?feed$/i.test(k)).length, 1);
    // A page feed names no Merchant Center: nothing is filled and Google's links are not asked about.
    const before = f.links().length;
    const page = ok(await f.prepare([{create: {name: 'Landing pages', type: 'PAGE_FEED'}}]));
    assert.equal(page.data.found_automatically, undefined);
    assert.equal(f.links().length, before);
  } finally {
    f.close();
  }
});

test('an ID the request names is never changed, listed or not, and Google’s links are not asked about it', async () => {
  const f = fixture({groups: [attachedGroup('merchant_center_links', [linkRow(centerA, mine)])]});
  try {
    const p = ok(await f.prepare([feed({merchantCenterFeed: {merchantId: '99', feedLabel: 'SA'}})]));
    assert.deepEqual(p.data.request.body.operations[0].create.merchantCenterFeed, {merchantId: '99', feedLabel: 'SA'});
    assert.equal(p.data.found_automatically, undefined);
    assert.equal(f.links().length, 0);
  } finally {
    f.close();
  }
});

test('several accepted links are a choice of only the customer’s own, each with the call that sends it', async () => {
  const f = fixture({
    accounts: [mine, other],
    links: [centerA, centerB],
    groups: [
      attachedGroup('merchant_center_links', [
        linkRow(centerA, mine),
        linkRow(centerB, mine),
        linkRow(foreignCenter, other),
      ]),
    ],
  });
  try {
    const r = await f.prepare([
      feed({name: 'Merchant A', merchantCenterFeed: {feedLabel: 'SA'}}),
      feed({name: 'Merchant B'}),
    ]);
    assertRefused(r, 'GOOGLE_MERCHANT_CENTER_CHOICE_REQUIRED', {writes: f.writes});
    assert.deepEqual(
      r.error.details.candidates.map(c => c.id),
      [centerA, centerB],
    );
    assert.equal(r.error.details.field, 'merchantCenterFeed.merchantId');
    assert.match(r.error.message, /This account has 2 Merchant Center links, so AMCP cannot choose one/);
    assert.deepEqual(r.meta.untrusted_paths, ['error.details.candidates']);
    assert.doesNotMatch(JSON.stringify(r), leaks);
    assert.equal(f.queries.length, 0, 'nothing was read before the choice');
    for (const c of r.error.details.candidates) {
      // The choice goes into every create that left it out, as a whole `operations` list.
      assert.deepEqual(
        c.next_call.arguments.arguments.payload.operations.map(o => o.create.merchantCenterFeed.merchantId),
        [c.id, c.id],
      );
      const chosen = ok(await f.call(c.next_call.tool, c.next_call.arguments));
      assert.equal(chosen.data.found_automatically, undefined, 'a link the person chose is not "found"');
      assert.equal(chosen.data.request.body.operations[1].create.merchantCenterFeed.merchantId, c.id);
    }
  } finally {
    f.close();
  }
});

test('no accepted link, a list never read and a list that did not finish say what Google or AMCP lacks; nothing is read or sent', async () => {
  const cases = [
    [
      'none',
      [attachedGroup('merchant_center_links', [linkRow(foreignCenter, other)])],
      /Google lists no accepted Merchant Center link for this account \(its product links of type MERCHANT_CENTER; an invitation that has not been accepted is not one\)/,
    ],
    [
      'never read',
      [],
      /AMCP has not read this account’s Merchant Center link list yet\. Sync the login in Connections, then try again(?:\.|: [\w.]+\.)$/,
    ],
    [
      'unfinished',
      [
        attachedGroup('merchant_center_links', [linkRow(centerA, mine)], {
          complete: false,
          diagnostics: [{code: 'UPSTREAM_ERROR', account_id: mine}],
        }),
      ],
      /The last read of this account’s Merchant Center link list did not finish/,
    ],
  ];
  for (const [label, groups, message] of cases) {
    const f = fixture({groups, accounts: [mine, other]});
    try {
      const r = await f.prepare([feed()]);
      assertRefused(r, 'INVALID_CONFIGURATION_MUTATION', {writes: f.writes, message});
      assert.doesNotMatch(r.error.message, /must bind|administrator|provision/, label);
      assert.equal(f.queries.length, 0, label);
      assert.doesNotMatch(JSON.stringify(r), leaks, label);
    } finally {
      f.close();
    }
  }
});

test('a link that was attached and that Google no longer lists is refused, so is a list Google answers in pages; nothing is sent', async () => {
  const f = fixture({links: [centerB], groups: [attachedGroup('merchant_center_links', [linkRow(centerA, mine)])]});
  try {
    assertRefused(await f.prepare([feed()]), 'INVALID_CONFIGURATION_MUTATION', {
      writes: f.writes,
      message: /Google did not confirm Merchant Center link 5551234567 for this account just now/,
    });
    f.state.links = [centerA];
    f.state.more = true;
    assertRefused(await f.prepare([feed()]), 'INVALID_CONFIGURATION_MUTATION', {writes: f.writes});
    f.state.more = false;
    ok(await f.prepare([feed()]));
  } finally {
    f.close();
  }
});

test('a member limited to one customer fills from that customer’s own attachments, and learns nothing of the other’s in any answer', async () => {
  const f = fixture({
    accounts: [mine, other],
    limited: true,
    links: [centerA, centerB],
    groups: [attachedGroup('merchant_center_links', [linkRow(centerA, mine), linkRow(foreignCenter, other)])],
  });
  try {
    const p = ok(await f.prepare([feed()]));
    assert.doesNotMatch(JSON.stringify(p), leaks);
    assert.equal(p.data.request.body.operations[0].create.merchantCenterFeed.merchantId, centerA);
    // The other customer is outside the set: its feed with the ID left out is refused with no candidate, count or ID of it.
    const foreign = await f.prepare([feed()], other);
    assertRefused(foreign, 'INVALID_CONFIGURATION_MUTATION', {writes: f.writes});
    assert.doesNotMatch(JSON.stringify(foreign), leaks);
    assert.doesNotMatch(JSON.stringify(foreign), new RegExp(centerA));
  } finally {
    f.close();
  }
});

test('an inspect looks nothing up: a feed with no Merchant Center is the asset set check’s refusal still', async () => {
  const f = fixture({groups: [attachedGroup('merchant_center_links', [linkRow(centerA, mine)])]});
  try {
    const r = await f.prepare([feed()], mine, 'inspect');
    assert.equal(
      r.data?.error?.code ?? r.error?.code,
      'INVALID_CONFIGURATION_MUTATION',
      JSON.stringify(r).slice(0, 600),
    );
    assert.equal(r.data?.found_automatically, undefined);
    assert.equal(f.queries.length, 0);
  } finally {
    f.close();
  }
});
