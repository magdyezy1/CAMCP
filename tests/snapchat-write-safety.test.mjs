import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {assertRefused} from './helpers/assert-refused.mjs';
import {
  SNAP,
  actor,
  admin,
  campaignStep,
  createPlan,
  fixture,
  gateway,
  squadBody,
  squadStep,
} from '../dist/tests/snapchat-plan-fixture.js';

/*
 * R2.5 M13, the Snapchat rows of the workflow audit (L4-32 to L4-36): a Snapchat write that is wrong is refused or warned about at prepare, with
 * the way out, and a clone never picks a pixel or a placement for the caller without saying so. Every test here is a prepare (or a clone), so
 * every one asserts that no provider write was sent. The synthetic account is the plan fixture's (tests/snapchat-plan-fixture.ts): its reads
 * leave out placement_v2, as Snapchat's do, and its ad squad create echoes what it was sent unless a test says it does not.
 */
const login = {
  id: SNAP,
  tenantId: actor.tenantId,
  gateway,
  accounts: ['acct1'],
  writeAccounts: ['acct1'],
  enabled: true,
  label: 'Snapchat login',
  scopes: ['snapchat-marketing-api'],
};
const without = (row, ...keys) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
const pixelReads = f => f.requests.filter(r => r === 'GET /v1/adaccounts/acct1/pixels').length;
const wrapped = (kind, rows, extra = {}) =>
  Response.json({
    request_status: 'SUCCESS',
    paging: {},
    ...extra,
    [kind]: rows.map(r => ({sub_request_status: 'SUCCESS', [kind.slice(0, -1)]: r})),
  });
const outage = () => Response.json({request_status: 'ERROR', debug_message: 'Synthetic outage'}, {status: 500});
/** A pixel list that says more pages follow: it cannot prove a pixel is absent. */
const halfRead = () =>
  wrapped('pixels', [{id: 'pixel-own', name: 'Pixel'}], {
    paging: {next_link: 'https://adsapi.snapchat.com/v1/adaccounts/acct1/pixels?cursor=2'},
  });

/** Raw ad squad creates against the plan fixture's account, under a paused campaign this login owns. */
function raw(options = {}) {
  const f = fixture(options);
  f.campaigns.set('camp1', {
    id: 'camp1',
    ad_account_id: 'acct1',
    name: 'Parent',
    status: 'PAUSED',
    start_time: '2026-10-01T00:00:00.000Z',
    buy_model: 'AUCTION',
    objective_v2_properties: {objective_v2_type: 'LEADS'},
  });
  f.store.rememberResource(login, 'acct1', 'campaigns/camp1');
  const row = (extra = {}, ...drop) => without({...squadBody(1), campaign_id: 'camp1', ...extra}, ...drop),
    prepare = (...rows) =>
      f.call('amcp_write', {
        action: 'prepare',
        gateway,
        connection_id: SNAP,
        arguments: {
          action: 'snapchat_adsquad_create',
          account_id: 'acct1',
          path_params: {campaign_id: 'camp1'},
          payload: {adsquads: rows},
        },
      }),
    execute = p =>
      f.call('amcp_write', {
        action: 'execute',
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
      }),
    verify = p => f.call('amcp_campaign', {action: 'verify', review_id: p.data.review_id}),
    reasons = (p, effect) => p.data.execute_requirements.reasons.filter(r => r.effect === effect);
  return {f, row, prepare, execute, verify, reasons};
}

// L4-36: a pixel the ad account does not own is refused at prepare, with the owned list (it failed at execute with Snapchat's E2405).
const owned = ['pixel-own', {id: 'pixel-two', name: 'Second pixel'}];
const pixelCases = [
  {
    name: 'a pixel the account does not own is refused with the owned list',
    rows: [{pixel_id: 'pixel-foreign'}],
    refuses: {pixel_ids: ['pixel-foreign'], owned_pixel_ids: ['pixel-own', 'pixel-two']},
    reads: 1,
  },
  {
    name: 'every foreign pixel of a create of three squads is named once, after one read of the list',
    rows: [
      {name: 'Squad A', pixel_id: 'pixel-own'},
      {name: 'Squad B', pixel_id: 'pixel-x'},
      {name: 'Squad C', pixel_id: 'pixel-y'},
    ],
    refuses: {pixel_ids: ['pixel-x', 'pixel-y'], owned_pixel_ids: ['pixel-own', 'pixel-two']},
    reads: 1,
  },
  {name: 'an owned pixel passes, with no notice', rows: [{pixel_id: 'pixel-two'}], reads: 1},
  {name: 'a squad that names no pixel reads no pixel list', rows: [{}], drop: ['pixel_id'], reads: 0},
  {
    name: 'a pixel list that cannot be read leaves the check undecided: prepared, and the review says so',
    pixelList: outage,
    rows: [{pixel_id: 'pixel-foreign'}],
    undecided: true,
    reads: 1,
  },
  {
    name: 'a pixel list with more pages cannot prove a pixel absent: undecided, not refused',
    pixelList: halfRead,
    rows: [{pixel_id: 'pixel-late'}],
    undecided: true,
    reads: 1,
  },
  {
    name: 'a pixel the first page does hold passes although more pages follow',
    pixelList: halfRead,
    rows: [{}],
    reads: 1,
  },
];
for (const c of pixelCases)
  test('L4-36 raw ad squad create: ' + c.name, async () => {
    const {f, row, prepare, reasons} = raw({pixels: owned, ...(c.pixelList ? {pixelList: c.pixelList} : {})});
    try {
      const p = await prepare(...c.rows.map(r => row(r, ...(c.drop ?? []))));
      if (c.refuses) {
        assertRefused(p, 'SNAPCHAT_PIXEL_NOT_OWNED', {writes: () => f.writes.length});
        assert.deepEqual(p.error.details.pixel_ids, c.refuses.pixel_ids);
        assert.deepEqual(p.error.details.owned_pixel_ids, c.refuses.owned_pixel_ids);
        assert.match(p.error.message, /owned by this ad account/);
      } else {
        assert.equal(p.success, true, JSON.stringify(p).slice(0, 800));
        assert.equal(
          reasons(p, 'prerequisite_not_checked').length,
          c.undecided ? 1 : 0,
          JSON.stringify(p.data.execute_requirements),
        );
      }
      assert.equal(pixelReads(f), c.reads, 'reads of the account pixel list');
      assert.equal(f.writes.length, 0, 'no provider write at prepare');
    } finally {
      f.close();
    }
  });

test('L4-36 an undecided pixel check names what was not checked, and Snapchat then decides at execute without a second read of the list', async () => {
  const {f, row, prepare, execute, reasons} = raw({
    pixels: owned,
    pixelList: outage,
    // What Snapchat answers for a pixel the account does not own (E2405, the live finding).
    reject: body =>
      body.pixel_id === 'pixel-foreign'
        ? {request_status: 'ERROR', debug_message: 'E2405: pixel not owned'}
        : undefined,
  });
  try {
    const p = await prepare(row({pixel_id: 'pixel-foreign'}));
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 800));
    const [notice] = reasons(p, 'prerequisite_not_checked');
    assert.match(notice.reason, /pixel/i);
    assert.match(notice.reason, /could not be checked/);
    assert.match(notice.reason, /Nothing was refused/);
    assert.equal(f.writes.length, 0, 'nothing is sent at prepare');
    const executed = await execute(p);
    assert.equal(executed.success, false, JSON.stringify(executed).slice(0, 800));
    // Snapchat's own answer (HTTP 400, E2405) reaches the caller as an upstream error that carries its message.
    assert.equal(executed.error?.code, 'UPSTREAM_ERROR', JSON.stringify(executed).slice(0, 800));
    assert.match(String(executed.error?.details?.provider_message), /E2405/);
    assert.match(JSON.stringify(executed), /E2405/);
    assert.equal(f.writes.length, 1, 'the one write was sent, and Snapchat refused it');
    assert.equal(pixelReads(f), 1, 'prepare read the list once; execute does not read it again');
  } finally {
    f.close();
  }
});

test('L4-36 the refusal at prepare is the plan preflight’s own error: same code, message and pixel lists', async () => {
  const {f, row, prepare} = raw({pixels: owned});
  try {
    const plan = await createPlan(f, [campaignStep(), squadStep(1, {}, {pixel_id: 'pixel-foreign'})]);
    const blocked = await f.call('amcp_campaign', {action: 'preflight', id: plan.data.id}),
      preflight = blocked.data.missing_requirements.find(r => r.step === 'squad_1').error;
    assert.equal(preflight.code, 'SNAPCHAT_PIXEL_NOT_OWNED');
    const review = await prepare(row({pixel_id: 'pixel-foreign'}));
    assertRefused(review, 'SNAPCHAT_PIXEL_NOT_OWNED', {writes: () => f.writes.length});
    assert.equal(review.error.message, preflight.message);
    assert.deepEqual(review.error.details.pixel_ids, preflight.details.pixel_ids);
    assert.deepEqual(review.error.details.owned_pixel_ids, preflight.details.owned_pixel_ids);
  } finally {
    f.close();
  }
});

// L4-33: a squad create that names no placement passes, with a warning and the step that remedies it.
test('L4-33 a raw ad squad create without placement_v2 is prepared with a warning and a next_action; one that names it carries none', async () => {
  const {f, row, prepare, reasons} = raw({pixels: owned});
  try {
    const bare = await prepare(row({}, 'placement_v2'));
    assert.equal(bare.success, true, JSON.stringify(bare).slice(0, 800));
    const notice = bare.data.creative_impact.notices.find(n => n.effect === 'placement_default');
    assert.match(notice.reason, /default placement/);
    assert.match(notice.reason, /cannot be changed with a PATCH afterwards/);
    assert.match(notice.next_action, /placement_v2/);
    assert.match(notice.next_action, /AUTOMATIC/);
    // The person who approves on the website reads the same sentence beside the other reasons; it asks for no flag.
    assert.deepEqual(
      reasons(bare, 'placement_default').map(r => [r.reason, r.next_action]),
      [[notice.reason, notice.next_action]],
    );
    const named = await prepare(row());
    assert.equal(named.success, true, JSON.stringify(named).slice(0, 800));
    assert.equal(named.data.creative_impact?.notices, undefined);
    assert.deepEqual(reasons(named, 'placement_default'), []);
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});
// The shared paused-parent cover (writes.pausedChildCreation, r25-m13-x-linkedin) settles the spend flag from the parent the review reads; the notices above ask for
// no flag and stay listed whichever way it falls.
for (const c of [
  {parent: 'PAUSED', asks: false, effect: 'config_write'},
  {parent: 'ACTIVE', asks: true, effect: 'spend_affecting'},
])
  test(`L4-33 a squad created ACTIVE without placement_v2 under a ${c.parent} campaign: the placement notice and the spend flag compose`, async () => {
    const {f, row, prepare, reasons} = raw({pixels: owned});
    try {
      saveSpendPolicy(f.store, admin, {
        scope: 'workspace',
        confirmed: true,
        policy: {ask_mode: 'spending', allow_activation: true},
      });
      f.campaigns.get('camp1').status = c.parent;
      const p = await prepare(row({status: 'ACTIVE'}, 'placement_v2')),
        asked = p.data?.execute_requirements;
      assert.equal(p.success, true, JSON.stringify(p).slice(0, 800));
      assert.equal(asked.spend_change_confirmed, c.asks);
      assert.deepEqual(
        asked.reasons.filter(r => r.flag).map(r => r.flag),
        c.asks ? ['spend_change_confirmed'] : [],
      );
      assert.equal(p.data.effect, c.effect);
      assert.equal(reasons(p, 'placement_default').length, 1, JSON.stringify(asked));
      assert.equal(f.writes.length, 0, 'nothing is sent at prepare');
      const run = flag =>
        f.call('amcp_write', {
          action: 'execute',
          review_id: p.data.review_id,
          idempotency_key: p.data.idempotency_key,
          confirmed: true,
          ...(flag ? {spend_change_confirmed: true} : {}),
        });
      if (c.asks) assertRefused(await run(false), 'SPEND_CONFIRMATION_REQUIRED', {writes: () => f.writes.length});
      const done = await run(c.asks);
      assert.equal(done.success, true, JSON.stringify(done).slice(0, 800));
      assert.equal(f.writes.length, 1, 'the one create is sent, ACTIVE as reviewed');
      assert.equal(f.squads.get('squad1')?.status, 'ACTIVE');
    } finally {
      f.close();
    }
  });

// L4-34: skadnetwork_properties at create. Its keys and values are the ones Snapchat's Ad Squads reference documents (src/snapchat-squad-create.ts, read 2026-12-08).
const skad = {enroll_action: 'OPT_IN'};
const documented = ['enroll_action', 'enable_skoverlay', 'ecid_enroll_action', 'status', 'ecid_enrollment_status'];
const iosAppInstall = {
  optimization_goal: 'APP_INSTALLS',
  targeting: {
    ...squadBody(1).targeting,
    devices: [{device_type: 'MOBILE', os_type: 'iOS'}],
  },
};
test('L4-34 skadnetwork_properties must be an object: anything else is refused at prepare with nothing sent', async () => {
  const {f, row, prepare} = raw({pixels: owned});
  try {
    for (const bad of ['ENABLED', ['ENABLED'], 7, true, null]) {
      const p = await prepare(row({skadnetwork_properties: bad}));
      assertRefused(p, 'INVALID_SNAPCHAT_AD_SQUAD', {writes: () => f.writes.length});
      assert.equal(p.error.details.field, 'adsquads[0].skadnetwork_properties', JSON.stringify(bad));
    }
  } finally {
    f.close();
  }
});
const skadnetworkRefusals = [
  {
    name: 'a key Snapchat does not document',
    props: {enabled: true},
    field: 'adsquads[0].skadnetwork_properties',
    undocumented: ['enabled'],
    message: /holds enabled, which Snapchat does not document/,
  },
  {
    name: 'undocumented keys beside a documented one',
    props: {enroll_action: 'OPT_IN', bogus: 1, other: 2},
    field: 'adsquads[0].skadnetwork_properties',
    undocumented: ['bogus', 'other'],
    message: /holds bogus, other, which Snapchat does not document/,
  },
  {
    name: 'an enroll_action that is neither OPT_IN nor OPT_OUT',
    props: {enroll_action: 'ENROLL'},
    field: 'adsquads[0].skadnetwork_properties.enroll_action',
    message: /enroll_action is OPT_IN or OPT_OUT/,
  },
  {
    name: 'an enable_skoverlay that is not a boolean',
    props: {enable_skoverlay: 'yes'},
    field: 'adsquads[0].skadnetwork_properties.enable_skoverlay',
    message: /enable_skoverlay is true or false/,
  },
];
for (const c of skadnetworkRefusals)
  test('L4-34 skadnetwork_properties with ' + c.name + ' is refused at prepare, with nothing sent', async () => {
    const {f, row, prepare} = raw({pixels: owned});
    try {
      const p = await prepare(row({skadnetwork_properties: c.props}));
      assertRefused(p, 'INVALID_SNAPCHAT_AD_SQUAD', {writes: () => f.writes.length, message: c.message});
      assert.equal(p.error.details.field, c.field);
      if (c.undocumented) {
        // The refusal names what Snapchat documents, as a list and in the sentence.
        assert.deepEqual(p.error.details.unknown_keys, c.undocumented);
        assert.deepEqual(p.error.details.allowed_keys, documented);
        assert.ok(p.error.message.includes(documented.join(', ')), p.error.message);
      }
    } finally {
      f.close();
    }
  });
test('L4-34 every key Snapchat documents for skadnetwork_properties passes prepare; the ones a create does not send are left to Snapchat', async () => {
  const {f, row, prepare} = raw({pixels: owned});
  try {
    for (const props of [
      {},
      {enroll_action: 'OPT_IN'},
      {enroll_action: 'OPT_OUT'},
      {enroll_action: 'OPT_IN', enable_skoverlay: true},
      {enable_skoverlay: false},
      // Returned or update-only keys: a record copied from a read still holds them, and the page does not say a create refuses them.
      {status: 'NEVER_ENROLLED'},
      {ecid_enroll_action: 'DETACH'},
      {ecid_enrollment_status: 'ATTACHED'},
    ]) {
      const p = await prepare(row({skadnetwork_properties: props}));
      assert.equal(p.success, true, JSON.stringify(props) + ' ' + JSON.stringify(p).slice(0, 500));
    }
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});
test('L4-34 skadnetwork_properties is warned about outside an iOS app-install ad squad, with "may", and not inside one', async () => {
  const {f, row, prepare, reasons} = raw({pixels: owned});
  try {
    const web = await prepare(row({skadnetwork_properties: skad}));
    assert.equal(web.success, true, JSON.stringify(web).slice(0, 800));
    const [notice] = reasons(web, 'skadnetwork_may_be_ignored');
    assert.match(notice.reason, /may ignore skadnetwork_properties/);
    assert.match(notice.reason, /iOS app-install/);
    assert.equal(web.data.creative_impact.notices.filter(n => n.effect === 'skadnetwork_may_be_ignored').length, 1);
    const app = await prepare(row({...iosAppInstall, skadnetwork_properties: skad}, 'pixel_id'));
    assert.equal(app.success, true, JSON.stringify(app).slice(0, 800));
    assert.deepEqual(reasons(app, 'skadnetwork_may_be_ignored'), []);
    const none = await prepare(row());
    assert.deepEqual(reasons(none, 'skadnetwork_may_be_ignored'), []);
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});
// What Snapchat's answer to a create shows of skadnetwork_properties is in its own shape: OPT_IN comes back as status ENROLLED, enable_skoverlay as sent.
const skadnetworkEchoes = [
  {
    name: 'an OPT_IN shown as status ENROLLED, with enable_skoverlay as sent, is compared',
    sent: {enroll_action: 'OPT_IN', enable_skoverlay: true},
    echo: {status: 'ENROLLED', enable_skoverlay: true},
    compared: true,
  },
  {
    name: 'an answer that leaves the settings out lists them as unobservable',
    sent: {enroll_action: 'OPT_IN'},
    echo: undefined,
    compared: false,
    unobservable: ['skadnetwork_properties'],
  },
  {
    name: 'an OPT_OUT has no documented echo: it is listed, and enable_skoverlay beside it is compared',
    sent: {enroll_action: 'OPT_OUT', enable_skoverlay: true},
    echo: {status: 'NEVER_ENROLLED', enable_skoverlay: true},
    compared: true,
    unobservable: ['skadnetwork_properties.enroll_action'],
  },
  {
    name: 'settings that none of the answer shows are listed whole, and an answer that has them changes nothing',
    sent: {enroll_action: 'OPT_OUT'},
    echo: {status: 'NEVER_ENROLLED'},
    compared: false,
    unobservable: ['skadnetwork_properties'],
  },
];
for (const c of skadnetworkEchoes)
  test('L4-34 at create skadnetwork_properties is write-only: ' + c.name, async () => {
    const {f, row, prepare, execute, verify} = raw({
      pixels: owned,
      echoSquad: s => (c.echo ? {...s, skadnetwork_properties: c.echo} : without(s, 'skadnetwork_properties')),
    });
    try {
      const p = await prepare(row({skadnetwork_properties: c.sent}));
      assert.equal(p.success, true, JSON.stringify(p).slice(0, 800));
      assert.equal((await execute(p)).success, true);
      const [check] = (await verify(p)).data.checks;
      assert.ok(!check.checked_fields.includes('skadnetwork_properties'));
      assert.equal(check.status, 'verified', JSON.stringify(check));
      assert.equal((check.acknowledged_fields ?? []).includes('skadnetwork_properties'), c.compared);
      assert.deepEqual(check.unobservable_fields, c.unobservable);
      assert.equal(check.unacknowledged_fields, undefined);
    } finally {
      f.close();
    }
  });
test('L4-34 an echo that differs from what was sent is not verified', async () => {
  for (const [sent, echo] of [
    [{enroll_action: 'OPT_IN'}, {status: 'NEVER_ENROLLED'}],
    [
      {enroll_action: 'OPT_IN', enable_skoverlay: true},
      {status: 'ENROLLED', enable_skoverlay: false},
    ],
  ]) {
    const {f, row, prepare, execute, verify} = raw({
      pixels: owned,
      echoSquad: s => ({...s, skadnetwork_properties: echo}),
    });
    try {
      const p = await prepare(row({skadnetwork_properties: sent}));
      assert.equal((await execute(p)).success, true);
      const [check] = (await verify(p)).data.checks;
      assert.notEqual(check.status, 'verified', JSON.stringify(check));
      assert.deepEqual(check.unacknowledged_fields, ['/skadnetwork_properties'], JSON.stringify(echo));
    } finally {
      f.close();
    }
  }
});

// The clone: a pixel and a placement the copy would otherwise take without a word.
const sourceCampaign = {
  id: 'src-camp',
  name: 'Spring launch',
  ad_account_id: 'acct1',
  status: 'ACTIVE',
  start_time: '2026-10-01T00:00:00.000Z',
  buy_model: 'AUCTION',
  objective_v2_properties: {objective_v2_type: 'LEADS'},
  created_at: '2026-09-01T00:00:00.000Z',
  updated_at: '2026-09-02T00:00:00.000Z',
  delivery_status: ['VALID'],
};
/** A squad as Snapchat's list returns it: no placement_v2, the legacy placement UNSUPPORTED. */
const sourceSquad = (i, pixel, extra = {}) => ({
  ...without(squadBody(i), 'campaign_id', 'placement_v2'),
  id: 'src-sq-' + i,
  campaign_id: 'src-camp',
  status: 'ACTIVE',
  created_at: '2026-09-01T00:00:00.000Z',
  delivery_status: ['VALID'],
  placement: 'UNSUPPORTED',
  ...(pixel === undefined ? {} : {pixel_id: pixel}),
  ...extra,
});
function source({squads = [sourceSquad(1, 'pixel-own')], pixels = ['pixel-own'], org, ...options} = {}) {
  const f = fixture({
    pixels,
    ...options,
    routes: (method, path) => {
      if (method !== 'GET') return undefined;
      if (path === '/v1/adaccounts/acct1/campaigns') return wrapped('campaigns', [sourceCampaign]);
      if (path === '/v1/adaccounts/acct1/adsquads') return wrapped('adsquads', squads);
      if (path === '/v1/adaccounts/acct1/ads') return wrapped('ads', []);
      // The organization's pixel list (the account read names the organization): where the name of a pixel the account does not own is found.
      if (path === '/v1/organizations/org1/pixels') return org ? wrapped('pixels', org) : outage();
      return undefined;
    },
  });
  const clone = (extra = {}) =>
      f.call('amcp_campaign', {
        action: 'clone',
        gateway,
        connection_id: SNAP,
        account_id: 'acct1',
        source: {campaign_id: 'src-camp'},
        name: 'Spring launch copy',
        ...extra,
      }),
    step = async (r, id) =>
      (await f.call('amcp_campaign', {action: 'get', id: r.data.id, detail: 'full'})).data.steps.find(s => s.id === id)
        .arguments.payload.adsquads[0];
  return {f, clone, step};
}

const webPixel = {id: 'pixel-new', name: 'Web pixel'};
const clonePixelCases = [
  {
    name: 'an owned pixel is copied as it is and nothing is said of it',
    pixels: [{id: 'pixel-own', name: 'Web pixel'}],
    pixel: 'pixel-own',
    copies: 'pixel-own',
  },
  {
    name: 'a pixel the account does not own is replaced by the one owned pixel of the same name, and the copy says so',
    pixels: [webPixel, {id: 'pixel-other', name: 'Other pixel'}],
    pixel: 'pixel-gone',
    org: [{id: 'pixel-gone', name: 'Web pixel'}],
    copies: 'pixel-new',
    says: /pixel-gone.*pixel-new|pixel-new.*pixel-gone/,
  },
  {
    name: 'no owned pixel of that name is a refusal that names the owned pixels',
    pixels: [{id: 'pixel-other', name: 'Other pixel'}],
    pixel: 'pixel-gone',
    org: [{id: 'pixel-gone', name: 'Web pixel'}],
    refuses: {pixel_ids: ['pixel-gone'], owned_pixel_ids: ['pixel-other']},
  },
  {
    name: 'several owned pixels of that name are a refusal: the clone never chooses between them',
    pixels: [webPixel, {id: 'pixel-twin', name: 'Web pixel'}],
    pixel: 'pixel-gone',
    org: [{id: 'pixel-gone', name: 'Web pixel'}],
    refuses: {pixel_ids: ['pixel-gone'], owned_pixel_ids: ['pixel-new', 'pixel-twin']},
  },
  {
    name: 'a pixel whose name cannot be read is a refusal, not a guess',
    pixels: [webPixel],
    pixel: 'pixel-gone',
    org: undefined,
    refuses: {pixel_ids: ['pixel-gone'], owned_pixel_ids: ['pixel-new']},
  },
  {
    name: 'a squad whose pixel the caller sets through changes is left to that choice',
    pixels: [webPixel],
    pixel: 'pixel-gone',
    changes: {set: [{step_id: 'squad_1', path: '/payload/adsquads/0/pixel_id', value: 'pixel-new'}]},
    copies: 'pixel-new',
  },
  {
    name: 'a squad the caller drops is not judged',
    pixels: [webPixel],
    squads: [sourceSquad(1, 'pixel-gone'), sourceSquad(2, 'pixel-new')],
    pixel: 'pixel-gone',
    changes: {drop: ['squad_1']},
    copies: undefined,
  },
  {
    name: 'a pixel list that cannot be read changes nothing: the squad create checks the pixel when it is prepared',
    pixels: [webPixel],
    pixelList: outage,
    pixel: 'pixel-gone',
    copies: 'pixel-gone',
  },
];
for (const c of clonePixelCases)
  test('L4-36 clone: ' + c.name, async () => {
    const {f, clone, step} = source({
      pixels: c.pixels,
      org: c.org,
      squads: c.squads ?? [sourceSquad(1, c.pixel)],
      ...(c.pixelList ? {pixelList: c.pixelList} : {}),
    });
    try {
      const r = await clone(c.changes ? {changes: c.changes} : {});
      if (c.refuses) {
        assertRefused(r, 'SNAPCHAT_PIXEL_NOT_OWNED', {writes: () => f.writes.length});
        assert.deepEqual(r.error.details.pixel_ids, c.refuses.pixel_ids);
        assert.deepEqual(r.error.details.owned_pixel_ids, c.refuses.owned_pixel_ids);
        assert.match(r.error.details.next_action, /changes/);
        return;
      }
      assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
      if (c.copies !== undefined) assert.equal((await step(r, 'squad_1')).pixel_id, c.copies);
      const pixelNotes = (r.data.clone.notes ?? []).filter(n => /pixel/i.test(n));
      if (c.says) {
        assert.equal(pixelNotes.length, 1, JSON.stringify(r.data.clone));
        assert.match(pixelNotes[0], c.says);
      } else assert.deepEqual(pixelNotes, []);
      assert.equal(f.writes.length, 0);
    } finally {
      f.close();
    }
  });

test('L4-33 clone: a squad whose read has no placement is copied with placement_v2 AUTOMATIC set explicitly, and the copy says so', async () => {
  const {f, clone, step} = source({squads: [sourceSquad(1, 'pixel-own'), sourceSquad(2, 'pixel-own')]});
  try {
    const r = await clone();
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
    for (const id of ['squad_1', 'squad_2'])
      assert.deepEqual((await step(r, id)).placement_v2, {config: 'AUTOMATIC'}, id);
    const notes = (r.data.clone.notes ?? []).filter(n => /placement_v2/.test(n));
    assert.equal(notes.length, 1, JSON.stringify(r.data.clone.notes));
    assert.match(notes[0], /AUTOMATIC/);
    assert.match(notes[0], /squad_1/);
    assert.match(notes[0], /squad_2/);
    assert.match(notes[0], /changes/);
    // The source's own placement is still listed as not copied: the clone cannot read it.
    assert.match(JSON.stringify(r.data.clone.not_copied), /placement_v2 \(never readable\)/);
    assert.equal(f.writes.length, 0);
  } finally {
    f.close();
  }
});
test('L4-33 clone: a placement the source read does return is copied as it is, and the copy sets nothing of its own', async () => {
  const custom = {config: 'CUSTOM', snapchat_positions: ['FEED']};
  const {f, clone, step} = source({squads: [sourceSquad(1, 'pixel-own', {placement_v2: custom})]});
  try {
    const r = await clone();
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
    assert.deepEqual((await step(r, 'squad_1')).placement_v2, custom);
    assert.deepEqual(
      (r.data.clone.notes ?? []).filter(n => /placement_v2/.test(n)),
      [],
    );
  } finally {
    f.close();
  }
});
test('L4-33 clone: a placement the caller sets through changes is the caller’s alone: the clone sets none of its own and says nothing of AUTOMATIC', async () => {
  const {f, clone, step} = source({squads: [sourceSquad(1, 'pixel-own'), sourceSquad(2, 'pixel-own')]});
  try {
    const set = {step_id: 'squad_1', path: '/payload/adsquads/0/placement_v2', value: {config: 'CUSTOM'}};
    const r = await clone({changes: {set: [set]}});
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 1200));
    assert.deepEqual((await step(r, 'squad_1')).placement_v2, {config: 'CUSTOM'});
    // The key was not there when the set came, so the set added it: the clone had set nothing of its own for this step.
    assert.deepEqual(r.data.clone.set, [{step_id: 'squad_1', path: set.path, added: true}]);
    assert.deepEqual((await step(r, 'squad_2')).placement_v2, {config: 'AUTOMATIC'});
    const [auto] = (r.data.clone.notes ?? []).filter(n => /AUTOMATIC/.test(n));
    assert.match(auto, /^squad_2 is created/);
    assert.doesNotMatch(auto, /squad_1/);
  } finally {
    f.close();
  }
});

// Updates of an existing campaign, ad squad and ad: a synthetic account that serves them as Snapchat does (a squad read leaves out placement_v2
// unless it asks for it with return_placement_v2=true).
const key = Buffer.alloc(32, 52).toString('base64');
function updates() {
  const store = new Store(':memory:', key);
  store.putConnection(admin, login, {accessToken: 'synthetic'});
  const rows = {
    'adaccounts/acct1': {id: 'acct1', name: 'Synthetic Company', currency: 'USD', timezone: 'Asia/Riyadh'},
    'campaigns/campaign1': {
      id: 'campaign1',
      ad_account_id: 'acct1',
      name: 'Campaign',
      status: 'PAUSED',
      buy_model: 'AUCTION',
      pacing_level: 'AD_SQUAD',
      start_time: '2026-12-20T00:00:00.000Z',
      end_time: '2027-12-20T00:00:00.000Z',
      daily_budget_micro: 900000000,
      objective_v2_properties: {objective_v2_type: 'LEADS'},
    },
    'adsquads/squad1': {
      id: 'squad1',
      campaign_id: 'campaign1',
      name: 'Squad',
      status: 'PAUSED',
      type: 'SNAP_ADS',
      billing_event: 'IMPRESSION',
      optimization_goal: 'IMPRESSIONS',
      bid_strategy: 'LOWEST_COST_WITH_MAX_BID',
      bid_micro: 1000000,
      daily_budget_micro: 100000000,
      lifetime_budget_micro: 900000000,
      start_time: '2026-12-20T00:00:00.000Z',
      end_time: '2027-12-20T00:00:00.000Z',
      targeting: {geos: [{country_code: 'sa'}]},
      placement_v2: {config: 'AUTOMATIC'},
      pacing_type: 'STANDARD',
    },
    'ads/ad1': {
      id: 'ad1',
      ad_squad_id: 'squad1',
      creative_id: 'creative1',
      name: 'Ad',
      status: 'PAUSED',
      type: 'REMOTE_WEBPAGE',
      start_time: '2026-12-20T00:00:00.000Z',
      end_time: '2027-12-20T00:00:00.000Z',
    },
  };
  for (const name of ['campaigns/campaign1', 'adsquads/squad1', 'ads/ad1'])
    store.rememberResource(login, 'acct1', name);
  const sent = [];
  const transport = new NativeTransport(
    async (raw, init = {}) => {
      const u = new URL(String(raw)),
        method = init.method ?? 'GET';
      if (method === 'GET') {
        const [, , collection, id] = u.pathname.split('/'),
          current = structuredClone(rows[collection + '/' + id]);
        if (!current) return Response.json({request_status: 'ERROR', debug_message: 'Not found'}, {status: 404});
        if (collection === 'adsquads' && u.searchParams.get('return_placement_v2') !== 'true') {
          delete current.placement_v2;
          current.placement = 'UNSUPPORTED';
        }
        const singular =
          collection === 'adsquads' ? 'adsquad' : collection === 'adaccounts' ? 'adaccount' : collection.slice(0, -1);
        return Response.json({
          request_status: 'SUCCESS',
          [collection]: [{sub_request_status: 'SUCCESS', [singular]: current}],
        });
      }
      const body = JSON.parse(String(init.body));
      sent.push({method, path: u.pathname, body});
      if (method === 'PUT' && u.pathname === '/v1/adaccounts/acct1/campaigns')
        return Response.json({
          request_status: 'SUCCESS',
          campaigns: body.campaigns.map(c => {
            rows['campaigns/' + c.id] = {...rows['campaigns/' + c.id], ...c};
            return {sub_request_status: 'SUCCESS', campaign: rows['campaigns/' + c.id]};
          }),
        });
      throw new Error('Unexpected Snapchat write ' + method + ' ' + u.pathname);
    },
    undefined,
    undefined,
    undefined,
    10000,
  );
  const service = new MirrorService(new Registry(), store, transport, undefined, {
    allowWrites: true,
    requireBeforeState: true,
    maxBudgetChange: 0,
  });
  const prepare = (action, payload, path_params) =>
      service.call(
        'amcp_write',
        {
          action: 'prepare',
          gateway,
          connection_id: SNAP,
          arguments: {action, account_id: 'acct1', payload, ...(path_params ? {path_params} : {})},
        },
        actor,
      ),
    execute = p =>
      service.call(
        'amcp_write',
        {
          action: 'execute',
          review_id: p.data.review_id,
          idempotency_key: p.data.idempotency_key,
          confirmed: true,
        },
        actor,
      );
  return {store, rows, sent, prepare, execute};
}

// L4-35: an ad keeps its creative; both refusals say how to get another one.
test('L4-35 creative_id of an existing ad: the PATCH refusal and the PUT comparison both name the new ad to create and the old one to pause', async () => {
  const u = updates();
  try {
    const patch = await u.prepare('snapchat_ad_patch', [{op: 'replace', path: '/creative_id', value: 'creative2'}], {
      ad_squad_id: 'squad1',
      ad_id: 'ad1',
    });
    assertRefused(patch, 'INVALID_SNAPCHAT_UPDATE', {writes: () => u.sent.length});
    const put = await u.prepare(
      'snapchat_ad_replace',
      {ads: [{...u.rows['ads/ad1'], creative_id: 'creative2'}]},
      {
        ad_squad_id: 'squad1',
      },
    );
    assertRefused(put, 'INVALID_SNAPCHAT_UPDATE', {writes: () => u.sent.length});
    for (const refused of [patch, put]) {
      const {next_action: action} = refused.error.details;
      assert.match(action, /new ad/);
      assert.match(action, /snapchat_ad_create/);
      assert.match(action, /ad_squad_id/);
      assert.match(action, /squad1/);
      assert.match(action, /creative_id/);
      assert.match(action, /pause/i);
      assert.match(action, /snapchat_ad_patch/);
      assert.doesNotMatch(refused.error.message, /send it in the PUT/);
    }
  } finally {
    u.store.close();
  }
});
test('L4-35 the other fields an ad or ad squad edit keeps carry no creative next_action, and a PATCH that leaves creative_id alone is prepared', async () => {
  const u = updates();
  try {
    const placement = await u.prepare(
      'snapchat_adsquad_patch',
      [{op: 'replace', path: '/placement_v2', value: {config: 'AUTOMATIC'}}],
      {
        campaign_id: 'campaign1',
        ad_squad_id: 'squad1',
      },
    );
    assertRefused(placement, 'INVALID_SNAPCHAT_UPDATE', {writes: () => u.sent.length});
    assert.equal(placement.error.details.next_action, undefined);
    const rename = await u.prepare('snapchat_ad_patch', [{op: 'replace', path: '/name', value: 'Renamed ad'}], {
      ad_squad_id: 'squad1',
      ad_id: 'ad1',
    });
    assert.equal(rename.success, true, JSON.stringify(rename).slice(0, 800));
  } finally {
    u.store.close();
  }
});

// L4-32: the campaign collection PUT. The finding asks for a missing_fields refusal; since r25-restate-verbatim (owner, 2026-12-02: "do not fix just the
// issue") a campaign PUT is completed from the live read instead, so nothing it omits is reset. These tests pin that: they pass on 6c827be1.
test('L4-32 a campaign PUT that leaves fields out is prepared and sent complete, with every field of the read the caller left out put back', async () => {
  const u = updates();
  try {
    const p = await u.prepare('snapchat_campaign_replace', {campaigns: [{id: 'campaign1', name: 'Renamed'}]});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 800));
    assert.equal(u.sent.length, 0, 'prepare sends nothing');
    assert.ok(p.data.creative_impact.fields.campaign1.unchanged.includes('buy_model'));
    assert.equal((await u.execute(p)).success, true);
    assert.deepEqual(
      u.sent.map(s => s.method + ' ' + s.path),
      ['PUT /v1/adaccounts/acct1/campaigns'],
    );
    assert.deepEqual(u.sent[0].body, {
      campaigns: [{...without(u.rows['campaigns/campaign1'], 'name'), name: 'Renamed'}],
    });
  } finally {
    u.store.close();
  }
});
test('L4-32 a complete campaign PUT is sent unchanged', async () => {
  const u = updates();
  try {
    const complete = {...u.rows['campaigns/campaign1'], name: 'Renamed'},
      p = await u.prepare('snapchat_campaign_replace', {campaigns: [structuredClone(complete)]});
    assert.equal(p.success, true, JSON.stringify(p).slice(0, 800));
    assert.equal((await u.execute(p)).success, true);
    assert.deepEqual(u.sent[0].body, {campaigns: [complete]});
  } finally {
    u.store.close();
  }
});
