// r25-m13-x-linkedin (L4-22): a LinkedIn campaign group, campaign or creative created or updated from a body copied out of a read carries fields LinkedIn sets
// itself (`servingStatuses`, `test`, `changeAuditStamps`, ...), and LinkedIn refuses the write after AMCP's review passed it. The review now leaves them out of the
// body at inspect and prepare, lists them as `stripped_fields` beside a warning, and sends the body it showed; a field the entity's page does not list is refused
// with the request that omits it (`suggested_request`). The lists are one per entity (src/linkedin-fields.ts), shared with the campaign clone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {WriteVerifier} from '../dist/src/write-verification.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {
  linkedinReadOnly,
  linkedinSetFields,
  linkedinSystemFields,
  linkedinUncertain,
} from '../dist/src/linkedin-fields.js';

const gateway = 'linkedin_native_action',
  actor = {tenantId: 'linkedin-create-readonly', userId: 'operator', role: 'operator'},
  owner = {...actor, role: 'admin'},
  acct = 'urn:li:sponsoredAccount:507',
  groupUrn = 'urn:li:sponsoredCampaignGroup:801',
  campaignUrn = 'urn:li:sponsoredCampaign:601',
  creativeUrn = 'urn:li:sponsoredCreative:701',
  registry = new Registry();
const short = r => String(JSON.stringify(r)).slice(0, 900);
const act = {
  group: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaign_groups_post',
  campaign: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_post',
  creative: 'linkedin_rest_ad_accounts_ad_account_id_creatives_post',
  groupUpdate: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaign_groups_campaign_group_id_post',
  campaignUpdate: 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_campaign_id_post',
  creativeUpdate: 'linkedin_rest_ad_accounts_ad_account_id_creatives_creative_id_post',
};
// Rows as a read returns them, with LinkedIn's own values in the fields it sets itself; each create below is such a row with its own name.
const audit = {created: {time: 1780000000000}, lastModified: {time: 1780000000000}};
const groupRead = {
  id: 801,
  account: acct,
  name: 'Spring launch',
  status: 'PAUSED',
  runSchedule: {start: 1893456000000},
  totalBudget: {amount: '1000', currencyCode: 'USD'},
  test: true,
  backfilled: true,
  servingStatuses: ['STOPPED'],
  allowedCampaignTypes: ['SPONSORED_UPDATES'],
  accountInfo: {name: 'Synthetic account'},
  changeAuditStamps: audit,
};
const campaignRead = {
  id: 601,
  account: acct,
  campaignGroup: groupUrn,
  name: 'Spring EN',
  status: 'PAUSED',
  type: 'SPONSORED_UPDATES',
  costType: 'CPC',
  unitCost: {amount: '2', currencyCode: 'USD'},
  dailyBudget: {amount: '50', currencyCode: 'USD'},
  locale: {country: 'US', language: 'en'},
  objectiveType: 'WEBSITE_VISIT',
  politicalIntent: 'NOT_POLITICAL',
  runSchedule: {start: 1893456000000},
  servingStatuses: ['STOPPED'],
  test: true,
  accountInfo: {name: 'Synthetic account'},
  campaignGroupInfo: {name: 'Spring launch'},
  associatedEntityInfo: {},
  changeAuditStamps: audit,
  version: {versionTag: '3'},
  versionTag: '3',
};
const creativeRead = {
  id: creativeUrn,
  account: acct,
  campaign: campaignUrn,
  name: 'Spring post',
  intendedStatus: 'PAUSED',
  content: {reference: 'urn:li:share:7000000000000000001'},
  isServing: true,
  review: {status: 'APPROVED'},
  metadata: {},
  servingHoldReasons: [],
  createdAt: 1780000000000,
  createdBy: 'urn:li:person:1',
  lastModifiedAt: 1780000000000,
  lastModifiedBy: 'urn:li:person:1',
};
const without = (row, names) => Object.fromEntries(Object.entries(row).filter(([k]) => !names.includes(k)));
/** [entity, create action, the read it copies, what LinkedIn sets itself in it (in the row's order), the list's own]. */
const entities = [
  [
    'adCampaignGroups',
    act.group,
    groupRead,
    ['id', 'test', 'backfilled', 'servingStatuses', 'allowedCampaignTypes', 'accountInfo', 'changeAuditStamps'],
  ],
  [
    'adCampaigns',
    act.campaign,
    campaignRead,
    [
      'id',
      'servingStatuses',
      'test',
      'accountInfo',
      'campaignGroupInfo',
      'associatedEntityInfo',
      'changeAuditStamps',
      'version',
      'versionTag',
    ],
  ],
  [
    'creatives',
    act.creative,
    creativeRead,
    [
      'id',
      'account',
      'isServing',
      'review',
      'metadata',
      'servingHoldReasons',
      'createdAt',
      'createdBy',
      'lastModifiedAt',
      'lastModifiedBy',
    ],
  ],
];

function world() {
  const store = new Store(':memory:', Buffer.alloc(32, 93).toString('base64'));
  store.putConnection(
    owner,
    {
      id: 'li',
      tenantId: actor.tenantId,
      gateway,
      enabled: true,
      accounts: ['507'],
      writeAccounts: ['507'],
      scopes: ['rw_ads'],
      label: 'Synthetic LinkedIn',
    },
    {accessToken: 'synthetic'},
  );
  saveSpendPolicy(store, owner, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_activation: true},
  });
  // What LinkedIn holds: the entities a read or an update names, and each create's row with LinkedIn's own values in the fields it sets itself.
  const rows = {adCampaignGroups: new Map(), adCampaigns: new Map(), creatives: new Map()};
  rows.adCampaignGroups.set('801', {...groupRead, servingStatuses: ['RUNNABLE'], test: false});
  rows.adCampaigns.set('601', {...campaignRead, servingStatuses: ['RUNNABLE'], test: false});
  rows.creatives.set(creativeUrn, {...creativeRead, isServing: false});
  let next = 9000;
  const sent = [],
    missing = () => Response.json({status: 404, serviceErrorCode: 100, message: 'Not found'}, {status: 404});
  const transport = new NativeTransport(async (raw, init) => {
    const url = new URL(String(raw)),
      method = init?.method ?? 'GET';
    let m;
    if (method === 'GET') {
      if (url.pathname === '/rest/adAccounts/507')
        return Response.json({
          id: 507,
          name: 'Account',
          status: 'ACTIVE',
          currency: 'USD',
          type: 'BUSINESS',
          test: false,
        });
      if ((m = /^\/rest\/adAccounts\/507\/(adCampaignGroups|adCampaigns|creatives)\/(.+)$/.exec(url.pathname))) {
        const key = decodeURIComponent(m[2]);
        return rows[m[1]].has(key) ? Response.json(structuredClone(rows[m[1]].get(key))) : missing();
      }
      return missing();
    }
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    sent.push({method, path: url.pathname, body, headers: init?.headers ?? {}});
    if ((m = /^\/rest\/adAccounts\/507\/(adCampaignGroups|adCampaigns|creatives)$/.exec(url.pathname))) {
      const id = m[1] === 'creatives' ? 'urn:li:sponsoredCreative:' + next++ : String(next++),
        key = id,
        // LinkedIn answers a create with the id in x-restli-id and sets its own fields on the entity.
        row = {
          id: m[1] === 'creatives' ? id : Number(id),
          ...body,
          ...(m[1] === 'creatives' ? {isServing: false} : {servingStatuses: ['RUNNABLE'], test: false}),
        };
      rows[m[1]].set(key, row);
      return new Response(null, {status: 201, headers: {'x-restli-id': id}});
    }
    if ((m = /^\/rest\/adAccounts\/507\/(adCampaignGroups|adCampaigns|creatives)\/(.+)$/.exec(url.pathname))) {
      const key = decodeURIComponent(m[2]);
      rows[m[1]].set(key, {...rows[m[1]].get(key), ...body.patch?.$set});
      return new Response(null, {status: 204});
    }
    return new Response(null, {status: 204});
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const write = (action, input) => service.call('amcp_write', {action, gateway, connection_id: 'li', ...input}, actor);
  const call = (kind, args) => write(kind, {arguments: {account_id: '507', ...args}});
  return {
    inspect: args => call('inspect', args),
    prepare: args => call('prepare', args),
    execute: p =>
      write('execute', {
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        ...(p.data.execute_requirements?.spend_change_confirmed ? {spend_change_confirmed: true} : {}),
      }),
    verify: p => new WriteVerifier(store, registry, transport, service.credentials).verify(actor, p.data.review_id),
    sent: () => sent,
    held: (entity, key) => rows[entity].get(key),
    close: () => store.close(),
  };
}
const update = (action, ids, payload, extra = {}) => ({
  action,
  path_params: {ad_account_id: '507', ...ids},
  payload,
  ...extra,
});

for (const [entity, action, read, readOnly] of entities) {
  const body = {...read, name: read.name + ' copy'},
    clean = without(body, readOnly);
  test(
    entity +
      ': a create copied from a read is shown, approved and sent without the fields LinkedIn sets itself, and the read-back verifies',
    async () => {
      const f = world();
      try {
        const inspected = await f.inspect({action, payload: body});
        assert.equal(inspected.data.review_contract_supported, true, short(inspected));
        assert.deepEqual(inspected.data.request.body, clean);
        assert.deepEqual(inspected.data.stripped_fields, readOnly);
        assert.match(
          inspected.data.request.warnings.join(' '),
          /Left out of the request, because LinkedIn sets them itself/,
        );
        for (const name of readOnly)
          assert.match(inspected.data.request.warnings.join(' '), new RegExp('\\b' + name + '\\b'));
        const prepared = await f.prepare({action, payload: body});
        assert.equal(prepared.success, true, short(prepared));
        assert.deepEqual(prepared.data.request.body, clean);
        assert.deepEqual(prepared.data.stripped_fields, readOnly);
        const done = await f.execute(prepared);
        assert.equal(done.success, true, short(done));
        // The approved body is the sent body: LinkedIn received what the review showed, and nothing it sets itself.
        assert.equal(f.sent().length, 1);
        assert.deepEqual(f.sent()[0].body, clean);
        assert.deepEqual(f.sent()[0].body, prepared.data.request.body);
        const verified = await f.verify(prepared);
        assert.equal(verified.status, 'verified', short(verified));
      } finally {
        f.close();
      }
    },
  );
  test(entity + ': a create that carries none of them has no stripped_fields and no warning about them', async () => {
    const f = world();
    try {
      const prepared = await f.prepare({action, payload: clean});
      assert.equal(prepared.success, true, short(prepared));
      assert.equal(Object.hasOwn(prepared.data, 'stripped_fields'), false);
      assert.doesNotMatch(prepared.data.request.warnings.join(' '), /Left out of the request/);
      assert.deepEqual(prepared.data.request.body, clean);
    } finally {
      f.close();
    }
  });
}

test('a campaign group and a campaign keep their account, and a creative’s account is the one field of its own that is left out', async () => {
  const f = world();
  try {
    for (const [entity, action, read] of entities) {
      const prepared = await f.prepare({action, payload: read});
      assert.equal(prepared.success, true, entity + ' ' + short(prepared));
      assert.equal(Object.hasOwn(prepared.data.request.body, 'account'), entity !== 'creatives', entity);
    }
  } finally {
    f.close();
  }
});

// ---- updates ----------------------------------------------------------------------------------------------------------------------------------
const updates = [
  ['adCampaignGroups', act.groupUpdate, {campaign_group_id: '801'}, '801', groupRead, 'Group renamed'],
  ['adCampaigns', act.campaignUpdate, {campaign_id: '601'}, '601', campaignRead, 'Campaign renamed'],
  ['creatives', act.creativeUpdate, {creative_id: creativeUrn}, creativeUrn, creativeRead, 'Creative renamed'],
];
for (const [entity, action, ids, key, read, name] of updates) {
  const readOnly = entities.find(e => e[0] === entity)[3],
    fields = {...read, name},
    set = without(fields, readOnly);
  test(
    entity +
      ': an update of plain fields copied from a read is a patch of the fields LinkedIn does not set itself, and the read-back verifies',
    async () => {
      const f = world();
      try {
        const args = update(action, ids, fields);
        const inspected = await f.inspect(args);
        assert.deepEqual(inspected.data.request.body, {patch: {$set: set}}, short(inspected));
        assert.deepEqual(
          inspected.data.stripped_fields,
          Object.keys(fields).filter(k => readOnly.includes(k)),
        );
        const prepared = await f.prepare(args);
        assert.equal(prepared.success, true, short(prepared));
        assert.deepEqual(prepared.data.stripped_fields, inspected.data.stripped_fields);
        const done = await f.execute(prepared);
        assert.equal(done.success, true, short(done));
        assert.deepEqual(f.sent()[0].body, {patch: {$set: set}});
        assert.equal(f.held(entity, key).name, name);
        const verified = await f.verify(prepared);
        assert.equal(verified.status, 'verified', short(verified));
      } finally {
        f.close();
      }
    },
  );
}
test('a native patch keeps its $delete and loses read-only fields from its $set; an update left with nothing to change is refused', async () => {
  const f = world();
  try {
    const native = update(
      act.campaignUpdate,
      {campaign_id: '601'},
      {patch: {$set: {name: 'Renamed', servingStatuses: ['STOPPED'], test: true}, $delete: ['offsitePreferences']}},
      {restli_method: 'PARTIAL_UPDATE'},
    );
    const prepared = await f.prepare(native);
    assert.equal(prepared.success, true, short(prepared));
    assert.deepEqual(prepared.data.request.body, {patch: {$set: {name: 'Renamed'}, $delete: ['offsitePreferences']}});
    assert.deepEqual(prepared.data.stripped_fields, ['servingStatuses', 'test']);
    const emptied = update(act.campaignUpdate, {campaign_id: '601'}, {servingStatuses: ['STOPPED'], test: true});
    // A refusal of the compile (as a plain field of null is) comes back as the call's own error, at inspect as at prepare.
    const inspected = await f.inspect(emptied);
    assert.equal(inspected.success, false, short(inspected));
    assert.equal(inspected.error?.code, 'INVALID_PARAMETER', short(inspected));
    assert.deepEqual(inspected.error.details.fields, ['servingStatuses', 'test']);
    const refused = await f.prepare(emptied);
    assert.equal(refused.success, false, short(refused));
    assert.equal(refused.error?.code, 'INVALID_PARAMETER', short(refused));
    assert.equal(f.sent().length, 0);
  } finally {
    f.close();
  }
});

// ---- a field the entity's page does not list is refused, with the request that omits it ------------------------------------------------------------
test('a field no page lists for the entity is refused at inspect and prepare with the create that omits it (suggested_request), which prepares as it is', async () => {
  const f = world();
  try {
    const body = {...campaignRead, isTest: false, createdAt: 1780000000000},
      kept = without(campaignRead, entities[1][3]);
    const inspected = await f.inspect({action: act.campaign, payload: body});
    assert.equal(inspected.success, false, short(inspected));
    assert.equal(inspected.error?.code, 'INVALID_PARAMETER', short(inspected));
    const prepared = await f.prepare({action: act.campaign, payload: body});
    assert.equal(prepared.success, false, short(prepared));
    assert.equal(prepared.error?.code, 'INVALID_PARAMETER', short(prepared));
    for (const details of [inspected.error.details, prepared.error.details]) {
      assert.deepEqual(details.fields, ['isTest', 'createdAt']);
      assert.deepEqual(details.suggested_request, {action: act.campaign, account_id: '507', payload: kept});
    }
    assert.equal(f.sent().length, 0);
    const again = await f.prepare(prepared.error.details.suggested_request);
    assert.equal(again.success, true, short(again));
    assert.equal(Object.hasOwn(again.data, 'stripped_fields'), false);
  } finally {
    f.close();
  }
});
test('the same refusal for an update names the call with its path parameters and the native patch, and that call prepares', async () => {
  const f = world();
  try {
    const args = update(
      act.creativeUpdate,
      {creative_id: creativeUrn},
      {name: 'Renamed', version: {versionTag: '4'}, id: creativeUrn},
    );
    const refused = await f.prepare(args);
    assert.equal(refused.success, false, short(refused));
    assert.equal(refused.error?.code, 'INVALID_PARAMETER', short(refused));
    assert.deepEqual(refused.error.details.fields, ['version']);
    assert.deepEqual(refused.error.details.suggested_request, {
      action: act.creativeUpdate,
      account_id: '507',
      path_params: {ad_account_id: '507', creative_id: creativeUrn},
      restli_method: 'PARTIAL_UPDATE',
      payload: {patch: {$set: {name: 'Renamed'}}},
    });
    const again = await f.prepare(refused.error.details.suggested_request);
    assert.equal(again.success, true, short(again));
    assert.deepEqual(again.data.request.body, {patch: {$set: {name: 'Renamed'}}});
  } finally {
    f.close();
  }
});

// ---- one list per entity, shared with the clone ----------------------------------------------------------------------------------------------------
test('the clone’s old system list is accounted for in every entity’s lists, and the clone keeps none of it of its own', () => {
  const old = [
    'id',
    'account',
    'accountInfo',
    'backfilled',
    'servingStatuses',
    'status',
    'test',
    'allowedCampaignTypes',
    'campaignGroup',
    'campaignGroupInfo',
    'associatedEntityInfo',
    'version',
    'versionTag',
    'isTest',
    'name',
    'campaign',
    'intendedStatus',
    'isServing',
    'review',
    'createdAt',
    'createdBy',
    'lastModifiedAt',
    'lastModifiedBy',
    'servingHoldReasons',
    'changeAuditStamps',
  ];
  for (const entity of ['adCampaignGroups', 'adCampaigns', 'creatives']) {
    const system = linkedinSystemFields(entity);
    for (const field of old) assert.ok(system.includes(field), entity + ' lost ' + field);
    // A field is read-only or uncertain for an entity, never both, and a field a write sets is never one of them.
    for (const field of linkedinReadOnly[entity])
      assert.ok(!linkedinUncertain[entity].includes(field), entity + ' ' + field);
    for (const field of linkedinSetFields.filter(f => !(entity === 'creatives' && f === 'account')))
      assert.ok(
        !linkedinReadOnly[entity].includes(field) && !linkedinUncertain[entity].includes(field),
        entity + ' ' + field,
      );
  }
  const clone = fs.readFileSync(new URL('../dist/src/linkedin-campaign-clone.js', import.meta.url), 'utf8');
  for (const field of ['servingHoldReasons', 'changeAuditStamps', 'versionTag', 'allowedCampaignTypes'])
    assert.doesNotMatch(clone, new RegExp('[\'"]' + field + '[\'"]'), 'the clone still lists ' + field);
});
