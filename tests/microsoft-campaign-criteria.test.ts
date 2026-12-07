// CMP-03 (owner decision P7) and r25-ms-criteria: Microsoft campaign and ad group criteria. Without location targets Microsoft can
// serve a campaign in any location it supports, so a campaign is activated only with a positive location criterion. These tests drive
// the reviewed lifecycle against a synthetic Microsoft provider (no network): every criterion type the Campaign Management API takes
// for a Search campaign (location, radius, location intent, age, gender, device, day and time) added, updated and deleted at the
// campaign and at the ad group, each shown before and after in the review, read back by ID with the values and the bid multiplier
// sent, never resent after an uncertain outcome; a bid or a limit that changes what is paid asks for spend_change_confirmed on a parent
// that can serve; and UpdateCampaigns Status Active reads the campaign's location criteria and is refused only when none is positive.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.js';
import {Registry} from '../src/catalog.js';
import {MirrorService} from '../src/service.js';
import {NativeTransport} from '../src/transport.js';
import {compileMicrosoft, assertMicrosoftWrite, microsoftScope} from '../src/microsoft-native.js';
import {
  locationCriteriaPayload,
  microsoftCriterionOutcome,
  microsoftCriterionSnapshots,
  positiveLocation,
} from '../src/microsoft-campaign-criteria.js';
import {wireContractCheck} from '../src/wire-contracts.js';
import {errorRemedy, MirrorError} from '../src/errors.js';
import type {JsonObject} from '../src/types.js';
import {assertRefused} from './helpers/assert-refused.js';

const gateway = 'microsoft_ads_native_action',
  actor = {tenantId: 't', userId: 'owner', role: 'admin' as const};
type Level = 'Campaign' | 'AdGroup';
/** One criterion row: biddable (with an optional multiplier) or negative, of the campaign 501 or the ad group 601. */
const row = (criterion: JsonObject, bid?: number, level: Level = 'Campaign', negative = false, parent?: string) => ({
  Type: (negative ? 'Negative' : 'Biddable') + level + 'Criterion',
  [level + 'Id']: parent ?? (level === 'Campaign' ? '501' : '601'),
  Criterion: criterion,
  ...(bid === undefined ? {} : {CriterionBid: {Type: 'BidMultiplier', Multiplier: bid}}),
});
const criteria = {
  location: (LocationId: string) => ({Type: 'LocationCriterion', LocationId}),
  radius: (extra: JsonObject = {}) => ({
    Type: 'RadiusCriterion',
    LatitudeDegrees: 51.5,
    LongitudeDegrees: -0.12,
    Radius: 10,
    RadiusUnit: 'Miles',
    ...extra,
  }),
  intent: (IntentOption = 'PeopleIn') => ({Type: 'LocationIntentCriterion', IntentOption}),
  age: (AgeRange = 'TwentyFiveToThirtyFour') => ({Type: 'AgeCriterion', AgeRange}),
  gender: (GenderType = 'Female') => ({Type: 'GenderCriterion', GenderType}),
  device: (DeviceName: string) => ({Type: 'DeviceCriterion', DeviceName}),
  daytime: (extra: JsonObject = {}) => ({
    Type: 'DayTimeCriterion',
    Day: 'Monday',
    FromHour: 9,
    FromMinute: 'Zero',
    ToHour: 17,
    ToMinute: 'Zero',
    ...extra,
  }),
};
const location = (LocationId: string, CampaignId = '501') =>
  row(criteria.location(LocationId), undefined, 'Campaign', false, CampaignId);
const call = (action: string, payload: JsonObject, level: Level = 'Campaign') => ({
  action,
  account_id: '123',
  payload,
  ...(level === 'AdGroup' ? {campaign_id: '501'} : {}),
});
const addRows = (rows: JsonObject[], level: Level = 'Campaign') =>
  call('Add' + level + 'Criterions', {CriterionType: 'Targets', [level + 'Criterions']: rows}, level);
const updateRows = (rows: JsonObject[], level: Level = 'Campaign') =>
  call('Update' + level + 'Criterions', {CriterionType: 'Targets', [level + 'Criterions']: rows}, level);
const removeIds = (ids: string[], level: Level = 'Campaign') =>
  call(
    'Delete' + level + 'Criterions',
    {[level + 'Id']: level === 'Campaign' ? '501' : '601', CriterionType: 'Targets', [level + 'CriterionIds']: ids},
    level,
  );
const add = (ids = ['190', '32'], CampaignId = '501') => addRows(ids.map(id => location(id, CampaignId)));
const activate = (Id = '501') => ({
  action: 'UpdateCampaigns',
  account_id: '123',
  payload: {Campaigns: [{Id, Status: 'Active'}]},
});

/** A synthetic Microsoft account: campaign 501 (paused) with ad group 601, their criteria, and the requests it received. */
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 77).toString('base64'));
  store.putConnection(
    actor,
    {
      id: 'ms',
      tenantId: 't',
      gateway,
      accounts: ['123'],
      writeAccounts: ['123'],
      accountCustomers: {'123': '456'},
      scopes: [microsoftScope],
      enabled: true,
      label: 'Synthetic',
    },
    {accessToken: 'synthetic', developerToken: 'synthetic'},
  );
  const state = {
    campaigns: new Map<string, JsonObject>([
      ['501', {Id: '501', Name: 'Synthetic', Status: 'Paused', CampaignType: 'Search', DailyBudget: 25}],
    ]),
    adGroups: new Map<string, JsonObject>([['601', {Id: '601', Name: 'Synthetic ad group', Status: 'Paused'}]]),
    criteria: new Map<string, JsonObject>(),
    // r25-gate50-findings: which campaign holds each ad group, the account's list reads, and an answer that fails them.
    parents: new Map<string, string>([['601', '501']]),
    listReads: [] as string[],
    listStatus: 200,
    next: 9000,
    writes: [] as {method: string; path: string; body: JsonObject}[],
    reads: [] as string[],
    lost: false,
    nested: false,
    mismatch: false,
    bidMismatch: false,
    nullWhenEmpty: false,
  };
  const readType = (r: JsonObject) => String(r.Criterion.Type).replace(/Criterion$/, '');
  const service = new MirrorService(
    new Registry(),
    store,
    new NativeTransport(async (url, init) => {
      const path = new URL(String(url)).pathname,
        method = String(init?.method ?? 'GET'),
        b = JSON.parse(String(init?.body ?? '{}'));
      assert.equal(new Headers(init?.headers).get('CustomerAccountId'), '123');
      if (path.endsWith('/Account/Query')) return Response.json({Account: {Id: '123'}});
      if (path.endsWith('/Campaigns/QueryByAccountId') || path.endsWith('/AdGroups/QueryByCampaignId')) {
        const byAccount = path.endsWith('/Campaigns/QueryByAccountId');
        state.listReads.push(byAccount ? 'campaigns' : 'ad groups of ' + b.CampaignId);
        if (state.listStatus !== 200) return Response.json({Message: 'Synthetic'}, {status: state.listStatus});
        return Response.json(
          byAccount
            ? {Campaigns: [...state.campaigns.values()].map(c => structuredClone(c))}
            : {
                AdGroups: [...state.adGroups.values()]
                  .filter(a => state.parents.get(String(a.Id)) === b.CampaignId)
                  .map(a => structuredClone(a)),
              },
        );
      }
      if (path.endsWith('/Campaigns/QueryByIds'))
        return Response.json({
          Campaigns: b.CampaignIds.map((id: string) => structuredClone(state.campaigns.get(id) ?? null)),
        });
      if (path.endsWith('/AdGroups/QueryByIds'))
        return Response.json({
          AdGroups: b.AdGroupIds.map((id: string) => structuredClone(state.adGroups.get(id) ?? null)),
        });
      const level: Level = path.includes('/AdGroupCriterions') ? 'AdGroup' : 'Campaign',
        parentKey = level + 'Id',
        rowsKey = level + 'Criterions',
        idsKey = level + 'CriterionIds';
      if (path.endsWith('/' + rowsKey + '/QueryByIds')) {
        assert.notEqual(
          b.CriterionType,
          'Targets',
          'Targets is not allowed on a read: each type is read by its own name',
        );
        state.reads.push(level + ':' + b.CriterionType);
        const own = [...state.criteria.values()].filter(
          r => r[parentKey] === b[parentKey] && readType(r) === b.CriterionType,
        );
        const rows = b[idsKey] === null ? own : b[idsKey].map((id: string) => own.find(r => r.Id === id) ?? null);
        return Response.json({
          [rowsKey]:
            state.nullWhenEmpty && !rows.length
              ? null
              : rows.map((r: JsonObject | null) => {
                  if (!r) return null;
                  if (state.mismatch) return {...r, Criterion: {...r.Criterion, LocationId: '999'}};
                  if (state.bidMismatch && r.CriterionBid)
                    return {...r, CriterionBid: {...r.CriterionBid, Multiplier: r.CriterionBid.Multiplier + 1}};
                  return structuredClone(r);
                }),
          PartialErrors: null,
        });
      }
      state.writes.push({method, path, body: b});
      if (path.endsWith('/Campaigns') && method === 'PUT') {
        for (const r of b.Campaigns) state.campaigns.set(r.Id, {...state.campaigns.get(r.Id), ...r});
        return Response.json({PartialErrors: null});
      }
      if (path.endsWith('/' + rowsKey) && method === 'POST') {
        assert.equal(b.CriterionType, 'Targets');
        if (state.nested)
          return Response.json({
            [idsKey]: b[rowsKey].map(() => null),
            NestedPartialErrors: [{Code: 1043, ErrorCode: 'Synthetic', Message: 'Synthetic refusal', Index: 0}],
          });
        const ids = b[rowsKey].map((r: JsonObject) => {
          const Id = String(state.next++),
            bids = !String(r.Type).startsWith('Negative') && r.Criterion.Type !== 'LocationIntentCriterion';
          state.criteria.set(Id, {
            ...r,
            Id,
            Status: 'Active',
            ...(bids ? {CriterionBid: r.CriterionBid ?? {Type: 'BidMultiplier', Multiplier: 0}} : {}),
            Criterion: {
              ...r.Criterion,
              ...(r.Criterion.Type === 'LocationCriterion'
                ? {DisplayName: 'Synthetic location ' + r.Criterion.LocationId, LocationType: 'Country'}
                : {}),
            },
          });
          return Id;
        });
        if (state.lost) throw Error('Synthetic lost response');
        // Null entries are read as no error, as for PartialErrors; an empty list (as documented) says nothing failed.
        return Response.json({
          [idsKey]: ids,
          NestedPartialErrors: state.nullWhenEmpty ? ids.map(() => null) : [],
        });
      }
      if (path.endsWith('/' + rowsKey) && method === 'PUT') {
        for (const r of b[rowsKey]) {
          const held = state.criteria.get(r.Id)!;
          state.criteria.set(r.Id, {
            ...held,
            ...(r.CriterionBid ? {CriterionBid: r.CriterionBid} : {}),
            Criterion: {...held.Criterion, ...r.Criterion},
          });
        }
        return Response.json({NestedPartialErrors: []});
      }
      if (path.endsWith('/' + rowsKey) && method === 'DELETE') {
        for (const id of b[idsKey]) state.criteria.delete(id);
        return Response.json({PartialErrors: null});
      }
      throw Error('Unexpected synthetic request ' + method + ' ' + path);
    }),
    undefined,
    {allowWrites: true, maxBudgetChange: 0, requireBeforeState: true},
  );
  const prepare = (args: JsonObject) =>
    service.call('amcp_write', {action: 'prepare', gateway, connection_id: 'ms', arguments: args}, actor);
  const execute = (review: JsonObject, extra: JsonObject = {}) =>
    service.call(
      'amcp_write',
      {
        action: 'execute',
        review_id: review.data.review_id,
        idempotency_key: review.data.idempotency_key,
        confirmed: true,
        ...extra,
      },
      actor,
    );
  const verify = (review: JsonObject) =>
    service.call('amcp_campaign', {action: 'verify', review_id: review.data.review_id}, actor);
  const seed = (Id: string, r: JsonObject) => state.criteria.set(Id, {Id, Status: 'Active', ...r});
  /** The campaign and ad group serve (Active), so a criterion change can spend. */
  const serving = () => {
    state.campaigns.set('501', {...state.campaigns.get('501'), Status: 'Active'});
    state.adGroups.set('601', {...state.adGroups.get('601'), Status: 'Active'});
  };
  // The account asks for spend_change_confirmed on spending changes (the default ask mode names a spend and asks for no flag).
  const ask = () =>
    service.call(
      'amcp_workspace',
      {action: 'save_spend_policy', gateway, account_id: '123', confirmed: true, policy: {ask_mode: 'spending'}},
      actor,
    );
  return {store, service, state, prepare, execute, verify, seed, serving, ask};
}
const bidded = (Multiplier: number) => ({Type: 'BidMultiplier', Multiplier});

test('CMP-03 the criterion contract: every Search criterion type at both levels, CriterionType Targets, each type’s own rules', () => {
  const ok = compileMicrosoft(add());
  assert.equal(ok.path, '/CampaignManagement/v13/CampaignCriterions');
  assert.equal(ok.method, 'POST');
  assert.equal(ok.readOnly, false);
  assertMicrosoftWrite(ok);
  // The request is held to the REST page pinned from Microsoft Learn (method, URL, top-level fields).
  assert.equal(
    ok.contractEvidence?.rest?.page,
    'https://learn.microsoft.com/en-us/advertising/campaign-management-service/addcampaigncriterions?view=bingads-13',
  );
  const judged = (input: JsonObject) => assertMicrosoftWrite(compileMicrosoft(input));
  const refused = (input: JsonObject) =>
    assert.throws(
      () => judged(input),
      (e: MirrorError) => e.code === 'INVALID_MICROSOFT_REQUEST',
      JSON.stringify(input),
    );
  // What each level takes: every type, the biddable rows with and without a multiplier, the negative location.
  for (const level of ['Campaign', 'AdGroup'] as Level[]) {
    judged(
      addRows(
        [
          row(criteria.location('190'), undefined, level),
          row(criteria.location('32'), undefined, level, true),
          row(criteria.radius(), 20, level),
          row(criteria.intent(), undefined, level),
          row(criteria.age(), -90, level),
          row(criteria.gender(), 900, level),
          row(criteria.daytime(), 0, level),
        ],
        level,
      ),
    );
    judged(
      addRows(
        ['Computers', 'Smartphones', 'Tablets'].map((n, i) => row(criteria.device(n), [-100, 0, 900][i], level)),
        level,
      ),
    );
    judged(updateRows([{...row(criteria.age(), 25, level), Id: '9001'}], level));
    judged(
      updateRows(
        [{...row(criteria.intent('PeopleInOrSearchingForOrViewingPages'), undefined, level), Id: '9002'}],
        level,
      ),
    );
    judged(removeIds(['9001', '9002'], level));
  }
  const rowOf = (criterion: JsonObject, bid?: number, level: Level = 'Campaign', negative = false) =>
    row(criterion, bid, level, negative);
  for (const bad of [
    // A negative criterion of a type Microsoft excludes nothing for on Search, and a negative one never takes a bid.
    rowOf(criteria.radius(), undefined, 'Campaign', true),
    rowOf(criteria.age(), undefined, 'Campaign', true),
    rowOf(criteria.device('Tablets'), undefined, 'AdGroup', true),
    {...rowOf(criteria.location('190'), undefined, 'Campaign', true), CriterionBid: bidded(5)},
    // Multipliers: -90 to 900, device -100 to 900, none on a location intent, exactly a BidMultiplier.
    rowOf(criteria.age(), -91),
    rowOf(criteria.age(), 901),
    rowOf(criteria.device('Tablets'), -101),
    rowOf(criteria.intent(), 10),
    {...rowOf(criteria.age(), 10), CriterionBid: {Type: 'BidMultiplier', Multiplier: '10'}},
    {...rowOf(criteria.age(), 10), CriterionBid: {Multiplier: 10}},
    {...rowOf(criteria.age(), 10), CriterionBid: {Type: 'BidMultiplier', Multiplier: 10, Extra: 1}},
    // Read-only and unknown values.
    {...rowOf(criteria.location('190')), Status: 'Paused'},
    {...rowOf(criteria.location('190')), Id: '9'},
    rowOf({...criteria.location('190'), DisplayName: 'Somewhere'}),
    rowOf({Type: 'LocationCriterion', LocationId: 190}),
    rowOf({Type: 'LocationCriterion', LocationId: '0'}),
    rowOf({Type: 'WebpageCriterion'}),
    {...rowOf(criteria.age()), Type: 'BiddableAdGroupCriterion'},
    // Each type’s own values.
    rowOf(criteria.radius({LatitudeDegrees: 86})),
    rowOf(criteria.radius({LongitudeDegrees: -181})),
    rowOf(criteria.radius({Radius: 501})),
    rowOf(criteria.radius({RadiusUnit: 'Kilometers', Radius: 801})),
    rowOf(criteria.radius({Radius: 0})),
    rowOf(criteria.radius({Radius: 1.5})),
    rowOf(criteria.radius({RadiusUnit: 'Feet'})),
    rowOf(criteria.radius({Name: 'x'.repeat(51)})),
    rowOf(criteria.intent('PeopleSearchingForOrViewingPages')),
    rowOf(criteria.age('Teenager')),
    rowOf(criteria.gender('Unknown')),
    rowOf(criteria.device('Watches')),
    rowOf(criteria.daytime({Day: 'Someday'})),
    rowOf(criteria.daytime({FromHour: 24})),
    rowOf(criteria.daytime({ToHour: 24, ToMinute: 'Thirty'})),
    rowOf(criteria.daytime({FromHour: 17, ToHour: 9})),
    rowOf(criteria.daytime({FromMinute: 'Ten'})),
  ])
    refused(addRows([bad]));
  // An update names the criterion, states the multiplier of a biddable type, and never touches a negative one.
  refused(updateRows([row(criteria.age(), 10)]));
  refused(updateRows([{...row(criteria.age()), Id: '9001'}]));
  refused(updateRows([{...row(criteria.location('190'), undefined, 'Campaign', true), Id: '9001'}]));
  refused(updateRows([{...row(criteria.age(), 10), Id: 'x'}]));
  // The request as a whole.
  const base = row(criteria.location('190'));
  refused({...addRows([base]), payload: {CriterionType: 'Location', CampaignCriterions: [base]}});
  refused(addRows([]));
  refused(addRows(Array.from({length: 101}, (_, i) => location(String(i + 1)))));
  // Microsoft's limit of one call: 100 at the campaign, 1000 at the ad group (and 1000 AdGroupCriterionIds to delete).
  const manyLocations = (n: number) =>
    Array.from({length: n}, (_, i) => row(criteria.location(String(i + 1)), undefined, 'AdGroup'));
  judged(addRows(manyLocations(1000), 'AdGroup'));
  refused(addRows(manyLocations(1001), 'AdGroup'));
  judged(
    removeIds(
      Array.from({length: 1000}, (_, i) => String(i + 1)),
      'AdGroup',
    ),
  );
  refused(removeIds(Array.from({length: 101}, (_, i) => String(i + 1))));
  refused(addRows([base, location('32', '502')]));
  refused(addRows([base, base]));
  refused(addRows([base, row(criteria.location('190'), undefined, 'Campaign', true)]));
  refused(addRows([row(criteria.device('Computers'), 0), row(criteria.device('Tablets'), 0)]));
  // An ad group write names its campaign (campaign_id): the review reads the exact parent campaign and ad group.
  const unscoped: JsonObject = addRows([row(criteria.age(), 0, 'AdGroup')], 'AdGroup');
  delete unscoped.campaign_id;
  refused(unscoped);
  const remove = compileMicrosoft(removeIds(['9001']));
  assert.equal(remove.destructive, true);
  assertMicrosoftWrite(remove);
  // The review reads the account, the exact parent campaign and the criteria of the types the rows name (and the types that union with them).
  assert.deepEqual(
    microsoftCriterionSnapshots(ok).map(r => [r.action, r.body]),
    [
      ['GetAccount', {AccountId: '123'}],
      ['GetCampaignsByIds', {AccountId: '123', CampaignIds: ['501'], CampaignType: 'Search'}],
      ['GetCampaignCriterionsByIds', {CampaignId: '501', CriterionType: 'Location', CampaignCriterionIds: null}],
      ['GetCampaignCriterionsByIds', {CampaignId: '501', CriterionType: 'Radius', CampaignCriterionIds: null}],
    ],
  );
  const ageAtGroup = compileMicrosoft(addRows([row(criteria.age(), 10, 'AdGroup')], 'AdGroup'));
  assert.deepEqual(
    microsoftCriterionSnapshots(ageAtGroup).map(r => [r.action, r.body]),
    [
      ['GetAccount', {AccountId: '123'}],
      ['GetCampaignsByIds', {AccountId: '123', CampaignIds: ['501'], CampaignType: 'Search'}],
      ['GetAdGroupsByIds', {CampaignId: '501', AdGroupIds: ['601']}],
      ['GetAdGroupCriterionsByIds', {AdGroupId: '601', CriterionType: 'Age', AdGroupCriterionIds: null}],
    ],
  );
  // A deletion reads the criteria of every type: it names IDs only, and the review must know what they are.
  assert.equal(microsoftCriterionSnapshots(remove).filter(r => r.action === 'GetCampaignCriterionsByIds').length, 7);
  // A positive location is a biddable location criterion of that campaign; an exclusion or another campaign's is not.
  assert.equal(positiveLocation({...location('190'), Id: '1', Status: 'Active'}, '501'), true);
  assert.equal(positiveLocation({...location('190'), Criterion: {Type: 'Location', LocationId: '190'}}, '501'), true);
  assert.equal(positiveLocation({...location('190'), Type: 'NegativeCampaignCriterion'}, '501'), false);
  assert.equal(positiveLocation(location('190', '777'), '501'), false);
  // The add is confirmed only by an ID for every row and no nested error.
  const outcome = (data: JsonObject) => microsoftCriterionOutcome(ok, {status: 200, data});
  assert.equal(outcome({CampaignCriterionIds: ['1', '2'], NestedPartialErrors: []}), true);
  assert.equal(outcome({CampaignCriterionIds: ['1', '2'], NestedPartialErrors: null}), true);
  assert.equal(outcome({CampaignCriterionIds: ['1', null], NestedPartialErrors: [{Code: 1}]}), false);
  assert.equal(outcome({CampaignCriterionIds: ['1'], NestedPartialErrors: []}), false);
  assert.equal(outcome({CampaignCriterionIds: ['1', '1'], NestedPartialErrors: []}), false);
  assert.equal(outcome({CampaignCriterionIds: ['1', '2'], NestedPartialErrors: [null], PartialErrors: [{}]}), false);
  // An update is confirmed by an empty error list; an ad group add by its own IDs.
  const update = compileMicrosoft(updateRows([{...row(criteria.age(), 25), Id: '9001'}]));
  assert.equal(microsoftCriterionOutcome(update, {status: 200, data: {NestedPartialErrors: []}}), true);
  assert.equal(microsoftCriterionOutcome(update, {status: 200, data: {NestedPartialErrors: [{Code: 1}]}}), false);
  assert.equal(microsoftCriterionOutcome(ageAtGroup, {status: 200, data: {AdGroupCriterionIds: ['7']}}), true);
  assert.equal(microsoftCriterionOutcome(ageAtGroup, {status: 200, data: {CampaignCriterionIds: ['7']}}), false);
});

test('CMP-03 the criterion requests conform to the pinned Campaign Management WSDL, and a field it lacks does not', () => {
  // The WSDL in .mirror/VENDOR (generated/microsoft-contracts.json) is the structural backstop of the family's exact
  // shape: every add, update, read and delete AMCP builds names only fields and types the WSDL defines.
  const check = (input: JsonObject) => wireContractCheck(compileMicrosoft(input), 'shadow');
  for (const input of [
    add(),
    addRows([row(criteria.radius(), 10), row(criteria.intent()), row(criteria.daytime(), 5)]),
    addRows(
      [
        row(criteria.age(), 10, 'AdGroup'),
        row(criteria.gender(), 0, 'AdGroup'),
        row(criteria.location('1'), undefined, 'AdGroup', true),
      ],
      'AdGroup',
    ),
    updateRows([{...row(criteria.age(), 25), Id: '9001'}]),
    updateRows([{...row(criteria.device('Tablets'), 25, 'AdGroup'), Id: '9001'}], 'AdGroup'),
    {action: 'GetCampaignCriterionsByIds', account_id: '123', payload: locationCriteriaPayload('501')},
    {action: 'GetCampaignCriterionsByIds', account_id: '123', payload: locationCriteriaPayload('501', ['9001'])},
    call(
      'GetAdGroupCriterionsByIds',
      {AdGroupId: '601', CriterionType: 'Device', AdGroupCriterionIds: null},
      'AdGroup',
    ),
    removeIds(['9001']),
    removeIds(['9001'], 'AdGroup'),
  ]) {
    const c = check(input);
    assert.equal(c?.status, 'conforms', JSON.stringify(c));
    assert.equal(c?.contract, 'microsoft-campaign-management-v13');
    assert.equal(c?.vendor_method, input.action);
  }
  const unknown = check({
    ...add(),
    payload: {
      CriterionType: 'Targets',
      CampaignCriterions: [{...location('190'), Criterion: {Type: 'LocationCriterion', LocationId: '190', Radius: 5}}],
    },
  });
  assert.equal(unknown?.status, 'violations');
  assert.deepEqual(
    unknown?.issues.map(i => i.field),
    ['/CampaignCriterions/0/Criterion/Radius'],
  );
});

test('CMP-03 a positive location is added to the paused campaign once and read back by ID with Microsoft’s name', async () => {
  const f = fixture();
  try {
    const p = await f.prepare(add());
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal(p.data.creative_impact.may_activate, false, JSON.stringify(p.data.creative_impact));
    assert.match(p.data.creative_impact.effect, /campaign criteria of a Microsoft Search campaign/);
    // Each criterion is shown before (nothing) and after (its type, values and multiplier).
    assert.deepEqual(
      p.data.creative_impact.changes.map((c: JsonObject) => [c.operation, c.before, c.after]),
      [
        ['add', null, {criterion: 'Location', LocationId: '190', bid_multiplier: 0}],
        ['add', null, {criterion: 'Location', LocationId: '32', bid_multiplier: 0}],
      ],
    );
    // The body is held to the pinned Campaign Management WSDL type model (recorded in shadow mode, the default).
    assert.equal(p.data.contract_evidence.wire_contract?.status, 'conforms', JSON.stringify(p.data.contract_evidence));
    assert.equal(p.data.contract_evidence.wire_contract.contract, 'microsoft-campaign-management-v13');
    assert.equal(f.state.writes.length, 0, 'prepare sends nothing');
    const [a, b] = await Promise.all([f.execute(p), f.execute(p)]);
    assert.ok(
      [a, b].some(x => x.success && x.data?.result?.success !== false),
      JSON.stringify([a, b]),
    );
    assert.equal(f.state.writes.length, 1, 'one add, however often execute is called');
    const v = await f.verify(p);
    assert.equal(v.data.status, 'verified', JSON.stringify(v));
    assert.equal(v.data.checks.length, 2);
    assert.deepEqual(
      [...f.state.criteria.values()].map(r => [r.CampaignId, r.Criterion.LocationId, r.Criterion.DisplayName]),
      [
        ['501', '190', 'Synthetic location 190'],
        ['501', '32', 'Synthetic location 32'],
      ],
    );
    // Adding a location the campaign already targets is refused before anything is sent.
    const again = await f.prepare(add(['32']));
    assert.equal(again.error.code, 'CONFIGURATION_EXISTS', JSON.stringify(again));
    assert.deepEqual(again.error.details.location_ids, ['32']);
    assert.equal(f.state.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('CMP-03 null answers are empty: a null whole set still takes the first location, null error slots are success', async () => {
  const f = fixture();
  try {
    f.state.nullWhenEmpty = true;
    const p = await f.prepare(add(['190']));
    assert.equal(p.success, true, JSON.stringify(p));
    const done = await f.execute(p);
    assert.equal(done.success, true, JSON.stringify(done));
    assert.equal(done.data.outcome, 'succeeded', JSON.stringify(done.data));
    assert.equal((await f.verify(p)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('CMP-03 a foreign or missing parent is refused before anything is sent, a paused parent spends nothing', async () => {
  const f = fixture();
  try {
    // Campaign 777 is not returned under this account's header: another account's campaign is never targeted.
    const foreign = await f.prepare(add(['190'], '777'));
    assert.equal(foreign.success, false);
    assert.equal(foreign.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(foreign.error));
    // An ad group of another campaign (or none) is not found under the campaign named.
    const stray = await f.prepare(addRows([row(criteria.age(), 10, 'AdGroup', false, '777')], 'AdGroup'));
    assert.equal(stray.error.code, 'STATE_TARGET_MISMATCH', JSON.stringify(stray));
    assert.equal(f.state.writes.length, 0);
    // A bid multiplier on a paused campaign can spend nothing: it executes without spend_change_confirmed.
    const p = await f.prepare(addRows([row(criteria.age(), 300)]));
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal((await f.execute(p)).success, true);
    assert.equal(f.state.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('CMP-03 (QA-02 exit) the last positive location of an active campaign cannot be removed; it reviews and runs once the campaign is paused', async () => {
  const f = fixture();
  try {
    f.seed('9001', location('190'));
    f.state.campaigns.set('501', {...f.state.campaigns.get('501'), Status: 'Active'});
    // A campaign that serves keeps a positive location (owner decision P7): its last one is a change to make while paused.
    assertRefused(await f.prepare(removeIds(['9001'])), 'LOCATION_PARENT_NOT_PAUSED', {
      writes: () => f.state.writes.length,
    });
    assert.match(errorRemedy(new MirrorError('LOCATION_PARENT_NOT_PAUSED', 'x')).action, /UpdateCampaigns/);
    // The way out: pause the campaign with its own reviewed change (a pause reads no location criteria)...
    const pause = await f.prepare({...activate(), payload: {Campaigns: [{Id: '501', Status: 'Paused'}]}});
    assert.equal(pause.success, true, JSON.stringify(pause));
    const paused = await f.execute(pause);
    assert.equal(paused.success, true, JSON.stringify(paused));
    assert.equal(f.state.campaigns.get('501')!.Status, 'Paused');
    // ...then the same removal reviews and runs once, and reads back verified.
    const p = await f.prepare(removeIds(['9001']));
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal((await f.execute(p)).success, true);
    assert.deepEqual(
      f.state.writes.map(w => w.method + ' ' + w.path),
      ['PUT /CampaignManagement/v13/Campaigns', 'DELETE /CampaignManagement/v13/CampaignCriterions'],
    );
    assert.equal((await f.verify(p)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('CMP-03 an uncertain add is never sent again, and a nested partial error is not reported as success', async () => {
  // A lost answer is uncertain (the provider may hold the criteria); a NestedPartialErrors entry is a partial failure.
  for (const [field, code] of [
    ['lost', 'WRITE_OUTCOME_UNCERTAIN'],
    ['nested', 'WRITE_PARTIAL_OR_FAILED'],
  ] as const) {
    const f = fixture();
    try {
      const p = await f.prepare(add());
      assert.equal(p.success, true, JSON.stringify(p));
      f.state[field] = true;
      assertRefused(await f.execute(p), code);
      // Executing the same review again returns the retained outcome: nothing is sent again.
      const second = await f.execute(p);
      assertRefused(second, code);
      if (field === 'nested') assert.equal(second.data.replayed, true, JSON.stringify(second.data));
      assert.equal(f.state.writes.length, 1, field + ': never sent again');
      // Verification cannot turn either outcome into a verified one.
      assertRefused(await f.verify(p), code);
    } finally {
      f.store.close();
    }
  }
});

test('CMP-03 a read-back that shows another location or another multiplier is a mismatch, never verified', async () => {
  const f = fixture();
  try {
    const p = await f.prepare(add(['190']));
    assert.equal((await f.execute(p)).success, true);
    f.state.mismatch = true;
    let v = await f.verify(p);
    for (let i = 0; i < 3 && v.data?.status !== 'mismatch' && v.data?.status !== 'unverified'; i++)
      v = await f.verify(p);
    assert.notEqual(v.data?.status, 'verified', JSON.stringify(v));
    const check = v.data.checks[0];
    assert.ok(['mismatch', 'inconclusive'].includes(check.status), JSON.stringify(check));
    assert.ok(check.changed_fields.includes('/location_id'), JSON.stringify(check));
  } finally {
    f.store.close();
  }
  const g = fixture();
  try {
    const p = await g.prepare(addRows([row(criteria.age(), 40)]));
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal((await g.execute(p)).success, true);
    g.state.bidMismatch = true;
    let v = await g.verify(p);
    for (let i = 0; i < 3 && v.data?.status !== 'mismatch' && v.data?.status !== 'unverified'; i++)
      v = await g.verify(p);
    assert.notEqual(v.data?.status, 'verified', JSON.stringify(v));
    assert.ok(v.data.checks[0].changed_fields.includes('/bid_multiplier'), JSON.stringify(v.data.checks[0]));
  } finally {
    g.store.close();
  }
});

test('CMP-03 only an existing criterion of the campaign is deleted, read first, verified gone, under the deletion policy', async () => {
  const f = fixture();
  try {
    f.seed('9001', location('190'));
    f.seed('9002', {...location('32'), Type: 'NegativeCampaignCriterion'});
    f.seed('9003', {...row(criteria.age(), -30), CampaignId: '501'});
    const refused = await f.prepare(removeIds(['9999']));
    assert.equal(refused.error.code, 'STATE_NOT_FOUND', JSON.stringify(refused));
    // A criterion of another campaign is not this campaign's to delete.
    f.seed('9004', {...location('7'), CampaignId: '502'});
    assert.equal((await f.prepare(removeIds(['9004']))).error.code, 'STATE_NOT_FOUND');
    await f.service.call(
      'amcp_workspace',
      {action: 'save_spend_policy', gateway, account_id: '123', confirmed: true, policy: {allow_deletion: false}},
      actor,
    );
    const forbidden = await f.prepare(removeIds(['9001']));
    assert.equal(forbidden.error.code, 'POLICY_DELETION_FORBIDDEN', JSON.stringify(forbidden));
    await f.service.call(
      'amcp_workspace',
      {action: 'save_spend_policy', gateway, account_id: '123', confirmed: true, policy: {allow_deletion: true}},
      actor,
    );
    const p = await f.prepare(removeIds(['9001', '9002', '9003']));
    assert.equal(p.success, true, JSON.stringify(p));
    // The review read each criterion first and shows it, with its type, values and multiplier, as it was.
    assert.deepEqual(
      p.data.creative_impact.changes.map((c: JsonObject) => [c.operation, c.criterion_id, c.before, c.after]),
      [
        ['delete', '9001', {criterion: 'Location', LocationId: '190', bid_multiplier: 0}, null],
        ['delete', '9002', {criterion: 'Location', negative: true, LocationId: '32'}, null],
        ['delete', '9003', {criterion: 'Age', AgeRange: 'TwentyFiveToThirtyFour', bid_multiplier: -30}, null],
      ],
    );
    assert.equal((await f.execute(p)).success, true);
    assert.equal(f.state.writes.length, 1);
    const v = await f.verify(p);
    assert.equal(v.data.status, 'verified', JSON.stringify(v));
    assert.equal(f.state.criteria.has('9001'), false);
  } finally {
    f.store.close();
  }
});

test('CMP-03 every criterion type is added at the ad group, shown after, read back with its values and multiplier', async () => {
  const f = fixture();
  try {
    const rows = [
      row(criteria.location('190'), undefined, 'AdGroup'),
      row(criteria.location('32'), undefined, 'AdGroup', true),
      row(criteria.radius({Name: 'Office'}), 25, 'AdGroup'),
      row(criteria.age(), -20, 'AdGroup'),
      row(criteria.gender(), 10, 'AdGroup'),
      row(criteria.daytime(), 15, 'AdGroup'),
      ...['Computers', 'Smartphones', 'Tablets'].map((n, i) => row(criteria.device(n), [0, 20, -100][i], 'AdGroup')),
    ];
    const p = await f.prepare(addRows(rows, 'AdGroup'));
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal(p.data.creative_impact.changes.length, rows.length);
    // A paused parent: nothing here asks for spend_change_confirmed.
    const done = await f.execute(p);
    assert.equal(done.success, true, JSON.stringify(done));
    assert.deepEqual(
      f.state.writes.map(w => w.method + ' ' + w.path),
      ['POST /CampaignManagement/v13/AdGroupCriterions'],
    );
    const v = await f.verify(p);
    assert.equal(v.data.status, 'verified', JSON.stringify(v));
    assert.equal(v.data.checks.length, rows.length);
    assert.deepEqual(
      [...f.state.criteria.values()]
        .filter(r => r.Criterion.Type === 'RadiusCriterion')
        .map(r => r.CriterionBid.Multiplier),
      [25],
    );
    // Adding a type the ad group already holds is refused, naming the criterion, before anything is sent.
    const again = await f.prepare(addRows([row(criteria.age(), 5, 'AdGroup')], 'AdGroup'));
    assert.equal(again.error.code, 'CONFIGURATION_EXISTS', JSON.stringify(again));
    assert.equal(f.state.writes.length, 1);
  } finally {
    f.store.close();
  }
});

test('CMP-03 (spend) on a campaign that serves, a bid or a limit that changes what is paid needs spend_change_confirmed; the rest does not', async () => {
  const f = fixture();
  try {
    await f.ask();
    f.serving();
    f.seed('9001', location('190'));
    f.seed('9002', {...location('32'), Type: 'NegativeCampaignCriterion'});
    f.seed('9003', {...row(criteria.age(), 10), CampaignId: '501'});
    f.seed('9004', {...row(criteria.gender(), -40), CampaignId: '501'});
    f.seed('9005', {...row(criteria.radius(), 0), CampaignId: '501'});
    const writes = () => f.state.writes.length;
    const asks = async (input: JsonObject) => {
      const p = await f.prepare(input);
      assert.equal(p.success, true, JSON.stringify(p));
      const before = writes();
      assertRefused(await f.execute(p), 'SPEND_CONFIRMATION_REQUIRED', {writes: () => writes() - before});
      const confirmed = await f.execute(p, {spend_change_confirmed: true});
      assert.equal(confirmed.success, true, JSON.stringify(confirmed));
      assert.equal(writes(), before + 1);
    };
    const quiet = async (input: JsonObject) => {
      const p = await f.prepare(input);
      assert.equal(p.success, true, JSON.stringify(p));
      const done = await f.execute(p);
      assert.equal(done.success, true, JSON.stringify(done));
    };
    // Asks: a multiplier above 0 added, a multiplier raised, a negative criterion removed, a negative multiplier removed (the bid rises),
    // and a positive location added to a campaign that already targets one (the targeting widens).
    await asks(addRows([row(criteria.daytime(), 25)]));
    await asks(updateRows([{...row(criteria.age(), 50), Id: '9003'}]));
    await asks(removeIds(['9002']));
    await asks(removeIds(['9004']));
    await asks(addRows([row(criteria.location('2'))]));
    // Quiet: a negative criterion added, a multiplier lowered, a multiplier of 0 or below added, one of several locations removed.
    await quiet(addRows([row(criteria.location('3'), undefined, 'Campaign', true)]));
    await quiet(updateRows([{...row(criteria.age(), 5), Id: '9003'}]));
    await quiet(addRows([row(criteria.intent('PeopleIn'))]));
    await quiet(removeIds(['9005']));
    // The review of the raised multiplier showed the criterion as it was and as it will be.
    f.seed('9006', {...row(criteria.age('FiftyToSixtyFour'), 10), CampaignId: '501'});
    const raise = await f.prepare(updateRows([{...row(criteria.age('FiftyToSixtyFour'), 80), Id: '9006'}]));
    assert.deepEqual(
      raise.data.creative_impact.changes.map((c: JsonObject) => [c.operation, c.before, c.after, c.spend_effect]),
      [
        [
          'update',
          {criterion: 'Age', AgeRange: 'FiftyToSixtyFour', bid_multiplier: 10},
          {criterion: 'Age', AgeRange: 'FiftyToSixtyFour', bid_multiplier: 80},
          'raises_bid',
        ],
      ],
    );
    // Values other than the multiplier do not change: Microsoft’s criterion is immutable, so the update that restates another one is refused.
    const changed = await f.prepare(updateRows([{...row(criteria.age('SixtyFiveAndAbove'), 80), Id: '9006'}]));
    assert.equal(changed.success, false, JSON.stringify(changed));
    assert.equal(changed.error.code, 'INVALID_MICROSOFT_REQUEST', JSON.stringify(changed.error));
    // An update of an unknown or negative criterion is not found.
    assert.equal(
      (await f.prepare(updateRows([{...row(criteria.age(), 1), Id: '9999'}]))).error.code,
      'STATE_NOT_FOUND',
    );
    assert.equal(
      (await f.prepare(updateRows([{...row(criteria.location('32'), 1), Id: '9002'}]))).error.code,
      'STATE_NOT_FOUND',
    );
  } finally {
    f.store.close();
  }
});

test('CMP-03 (spend) at the ad group: its first geographical criterion counts as widening, and a paused ad group of a live campaign spends nothing', async () => {
  const f = fixture();
  try {
    await f.ask();
    f.serving();
    // The ad group's own locations replace the campaign's, which the review does not read: asks.
    const p = await f.prepare(addRows([row(criteria.location('190'), undefined, 'AdGroup')], 'AdGroup'));
    assert.equal(p.success, true, JSON.stringify(p));
    assertRefused(await f.execute(p), 'SPEND_CONFIRMATION_REQUIRED', {writes: () => f.state.writes.length});
    // The same ad group paused: nothing can spend, so nothing asks.
    f.state.adGroups.set('601', {...f.state.adGroups.get('601'), Status: 'Paused'});
    const quiet = await f.prepare(addRows([row(criteria.age(), 200, 'AdGroup')], 'AdGroup'));
    assert.equal(quiet.success, true, JSON.stringify(quiet));
    assert.equal((await f.execute(quiet)).success, true);
    // A raised multiplier at the ad group, once it serves again, asks; the read-back shows the new one.
    f.state.adGroups.set('601', {...f.state.adGroups.get('601'), Status: 'Active'});
    const id = [...f.state.criteria.keys()][0]!;
    const raise = await f.prepare(updateRows([{...row(criteria.age(), 250, 'AdGroup'), Id: id}], 'AdGroup'));
    assert.equal(raise.success, true, JSON.stringify(raise));
    assertRefused(await f.execute(raise), 'SPEND_CONFIRMATION_REQUIRED', {writes: () => f.state.writes.length - 1});
    assert.equal((await f.execute(raise, {spend_change_confirmed: true})).success, true);
    assert.equal(f.state.criteria.get(id)!.CriterionBid.Multiplier, 250);
    assert.equal((await f.verify(raise)).data.status, 'verified');
  } finally {
    f.store.close();
  }
});

test('CMP-03 a location intent is updated, never deleted, and a device is not added twice', async () => {
  const f = fixture();
  try {
    f.seed('9001', {...row(criteria.intent('PeopleInOrSearchingForOrViewingPages')), CampaignId: '501'});
    const gone = await f.prepare(removeIds(['9001']));
    assert.equal(gone.error.code, 'INVALID_MICROSOFT_REQUEST', JSON.stringify(gone));
    const p = await f.prepare(updateRows([{...row(criteria.intent('PeopleIn')), Id: '9001'}]));
    assert.equal(p.success, true, JSON.stringify(p));
    assert.equal((await f.execute(p)).success, true);
    assert.equal(f.state.criteria.get('9001')!.Criterion.IntentOption, 'PeopleIn');
    assert.equal((await f.verify(p)).data.status, 'verified');
    const devices = addRows(['Computers', 'Smartphones', 'Tablets'].map(n => row(criteria.device(n), 10)));
    assert.equal((await f.execute(await f.prepare(devices))).success, true);
    assert.equal((await f.prepare(devices)).error.code, 'CONFIGURATION_EXISTS');
  } finally {
    f.store.close();
  }
});

test('CMP-03 (P7) campaign activation reads its location criteria: refused without a positive one, allowed with one', async () => {
  const f = fixture();
  try {
    // No criteria, then only an exclusion: Microsoft could serve anywhere it supports, so activation is refused.
    for (const seed of [undefined, {...location('32'), Type: 'NegativeCampaignCriterion'}]) {
      if (seed) f.seed('9002', seed);
      const refused = await f.prepare(activate());
      assert.equal(refused.error.code, 'LOCATION_CRITERIA_REQUIRED', JSON.stringify(refused));
      assert.deepEqual(refused.error.details.campaign_ids, ['501']);
      assert.match(
        refused.error.remedy?.action ?? errorRemedy(new MirrorError('LOCATION_CRITERIA_REQUIRED', 'x')).action,
        /AddCampaignCriterions/,
      );
    }
    assert.equal(f.state.writes.length, 0);
    // Regression (the interim guard refused every activation): with a positive location the activation reviews.
    f.seed('9001', location('190'));
    const p = await f.prepare(activate());
    assert.equal(p.success, true, JSON.stringify(p));
    // The location is removed after review: execute reads again and refuses before sending anything.
    f.state.criteria.delete('9001');
    const stale = await f.execute(p, {spend_change_confirmed: true});
    assert.equal(stale.success, false, JSON.stringify(stale));
    assert.ok(['LOCATION_CRITERIA_REQUIRED', 'STATE_CHANGED'].includes(stale.error.code), JSON.stringify(stale.error));
    assert.equal(f.state.writes.length, 0);
    f.seed('9001', location('190'));
    const fresh = await f.prepare(activate());
    assert.equal(fresh.success, true, JSON.stringify(fresh));
    const done = await f.execute(fresh, {spend_change_confirmed: true});
    assert.equal(done.success, true, JSON.stringify(done));
    assert.equal(f.state.campaigns.get('501')!.Status, 'Active');
    // Pausing never needs a location criterion.
    const pause = await f.prepare({...activate(), payload: {Campaigns: [{Id: '501', Status: 'Paused'}]}});
    assert.equal(pause.success, true, JSON.stringify(pause));
  } finally {
    f.store.close();
  }
});

// r25-gate50-findings (finding 2): an ad group write that names no campaign_id gets its campaign from the account's own lists.
const withoutCampaign = (args: JsonObject): JsonObject => {
  const {campaign_id: _typed, ...rest} = args;
  return rest;
};
const ageAtGroup = (parent = '601') => addRows([row(criteria.age(), 10, 'AdGroup', false, parent)], 'AdGroup');

test('r25-gate50 an ad group criterion without campaign_id finds the campaign, shows it, and verifies', async () => {
  const f = fixture();
  try {
    f.state.campaigns.set('502', {Id: '502', Name: 'Other', Status: 'Paused', CampaignType: 'Search'});
    f.state.adGroups.set('602', {Id: '602', Name: 'Other group', Status: 'Paused'});
    f.state.parents.set('602', '502');
    const p = await f.prepare(withoutCampaign(ageAtGroup('602')));
    assert.equal(p.success, true, JSON.stringify(p.error ?? p.data).slice(0, 600));
    assert.equal(p.data.found_automatically.campaign.id, '502');
    assert.match(p.data.found_automatically.message, /found automatically/);
    assert.ok(p.data.execute_requirements.reasons.some((r: JsonObject) => r.effect === 'found_automatically'));
    assert.equal((await f.execute(p)).success, true);
    assert.equal((await f.verify(p)).data.status, 'verified');
    // A typed campaign_id is not looked up, and is still checked as before.
    f.state.listReads.length = 0;
    const typed = await f.prepare(ageAtGroup('601'));
    assert.equal(typed.success, true, JSON.stringify(typed.error ?? typed.data).slice(0, 300));
    assert.equal(typed.data.found_automatically, undefined);
    assert.deepEqual(f.state.listReads, []);
    // A delete names its ad group in the body.
    f.seed('9100', {...row(criteria.age(), 10, 'AdGroup', false, '602'), Id: '9100'});
    const del = await f.prepare(
      withoutCampaign(
        call('DeleteAdGroupCriterions', {AdGroupId: '602', CriterionType: 'Targets', AdGroupCriterionIds: ['9100']}),
      ),
    );
    assert.equal(del.data.found_automatically.campaign.id, '502', JSON.stringify(del.error ?? del.data).slice(0, 300));
  } finally {
    f.store.close();
  }
});

test('r25-gate50 the campaign is refused, with the reason, only when it cannot be known', async () => {
  const f = fixture();
  try {
    // Not in any campaign of the account.
    const none = await f.prepare(withoutCampaign(ageAtGroup('999')));
    assert.equal(none.error.code, 'STATE_NOT_FOUND', JSON.stringify(none.error));
    assert.match(none.error.message, /999.*not in any Search campaign/);
    // The list read fails.
    f.state.listStatus = 500;
    const failed = await f.prepare(withoutCampaign(ageAtGroup('601')));
    // The review's own reader refuses the failed list with the platform's error; nothing is written.
    assert.equal(failed.error.code, 'UPSTREAM_ERROR', JSON.stringify(failed.error));
    assert.equal(f.state.writes.length, 0);
    f.state.listStatus = 200;
    // More campaigns than the bound of 40 reads can hold: the ad group sits in the last one.
    for (let i = 1; i <= 45; i++)
      f.state.campaigns.set('7' + i, {Id: '7' + i, Name: 'C' + i, Status: 'Paused', CampaignType: 'Search'});
    f.state.campaigns.delete('501');
    f.state.campaigns.set('501', {Id: '501', Name: 'Synthetic', Status: 'Paused', CampaignType: 'Search'});
    f.state.listReads.length = 0;
    const deep = await f.prepare(withoutCampaign(ageAtGroup('601')));
    assert.equal(deep.error.code, 'INVALID_MICROSOFT_REQUEST', JSON.stringify(deep.error));
    assert.match(deep.error.message, /within its bound: it read 39 of this account’s 46 Search campaigns/);
    assert.equal(f.state.listReads.length, 40);
    assert.equal(f.state.writes.length, 0);
  } finally {
    f.store.close();
  }
});

test('r25-gate50 ad group criteria of different campaigns in one write are refused naming both', async () => {
  const f = fixture();
  try {
    f.state.campaigns.set('502', {Id: '502', Name: 'Other', Status: 'Paused', CampaignType: 'Search'});
    f.state.adGroups.set('602', {Id: '602', Name: 'Other group', Status: 'Paused'});
    f.state.parents.set('602', '502');
    const mixed = withoutCampaign(
      addRows(
        [row(criteria.age(), 10, 'AdGroup', false, '601'), row(criteria.gender(), 10, 'AdGroup', false, '602')],
        'AdGroup',
      ),
    );
    const r = await f.prepare(mixed);
    assert.equal(r.error.code, 'INVALID_MICROSOFT_REQUEST', JSON.stringify(r.error));
    assert.match(r.error.message, /different campaigns \(501, 502\)/);
  } finally {
    f.store.close();
  }
});

// r25-gate50-findings (finding 3): Status is read-only for these criteria; the refusal says so and cites the page.
test('r25-gate50 a criterion carrying Status is refused with Microsoft’s reason at both levels', () => {
  for (const [level, page] of [
    ['Campaign', /BiddableCampaignCriterion page says Status is read-only on add and on update/],
    ['AdGroup', /BiddableAdGroupCriterion page says Status is read-only on add and on update/],
  ] as const)
    for (const status of ['Active', 'Paused'])
      assert.throws(
        () =>
          assertMicrosoftWrite(compileMicrosoft(addRows([{...row(criteria.age(), 10, level), Status: status}], level))),
        (e: unknown) =>
          e instanceof MirrorError &&
          e.code === 'INVALID_MICROSOFT_REQUEST' &&
          page.test(e.message) &&
          !/not part of this reviewed contract/.test(e.message),
        level + ' ' + status,
      );
});
