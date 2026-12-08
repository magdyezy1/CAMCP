// r25-m13-x-linkedin (L4-10, L4-25, L4-09 a): X line items and LinkedIn campaigns and creatives are covered by a paused parent as Snapchat, Meta,
// Reddit and TikTok children are (src/paused-parents.ts, the adapter hook `pausedParents`; owner 2026-09-29, 2026-11-19 for the spend flag,
// 2026-12-02 for ACTIVE under serving parents). End to end through prepare and execute, with a fixture whose parents can change between the two.
//   - a child created ACTIVE under a parent the review reads PAUSED (or DRAFT) serves nothing, so execute needs no spend_change_confirmed;
//   - under a parent the review reads ACTIVE it is still allowed, with spend_change_confirmed (the rule of the other platforms, owner 2026-12-02);
//   - a parent the review could not read refuses (PARENT_SERVING, parent_unread);
//   - a parent enabled between prepare and execute changes the state hash and stops the write (STATE_CHANGED).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Registry} from '../dist/src/catalog.js';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';

const registry = new Registry();
const policy = (store, owner, allow, extra = {}) =>
  saveSpendPolicy(store, owner, {
    scope: 'workspace',
    confirmed: true,
    policy: {ask_mode: 'spending', allow_activation: allow, ...extra},
  });
const short = r => String(JSON.stringify(r)).slice(0, 700);

// ---- X ---------------------------------------------------------------------------------------------------------------------------------------
const xGateway = 'x_ads_native_action',
  xActor = {tenantId: 'x-linkedin-paused-parents-x', userId: 'operator', role: 'operator'},
  xOwner = {...xActor, role: 'admin'},
  xAccount = 'acct1';
const asRow = p => ({
  ...p,
  ...(typeof p.placements === 'string' ? {placements: p.placements.split(',')} : {}),
  ...Object.fromEntries(
    ['daily_budget_amount_local_micro', 'total_budget_amount_local_micro', 'bid_amount_local_micro']
      .filter(k => p[k] !== undefined)
      .map(k => [k, Number(p[k])]),
  ),
  deleted: false,
});
/**
 * `campaigns`: the status each parent campaign reads (a string, or undefined for a record that holds no status). `hideDrafts`: a read of a campaign by ID
 * leaves a DRAFT one out (404) unless it sends with_draft=true, as X's list does by default; `rejectDraftParam`: a read by ID that sends with_draft is
 * refused with a 400 (X documents the parameter for the lists only, so the review must work whichever way the read by ID treats it).
 */
function xWorld({allow = true, campaigns = {c1: 'PAUSED'}, hideDrafts = false, rejectDraftParam = false} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 91).toString('base64'));
  store.putConnection(
    xOwner,
    {
      id: 'x',
      tenantId: xActor.tenantId,
      gateway: xGateway,
      accounts: [xAccount],
      writeAccounts: [xAccount],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic-token', consumerKey: 'k', consumerSecret: 's', tokenSecret: 't'},
  );
  policy(store, xOwner, allow);
  const funding = {
    fi1: {
      id: 'fi1',
      account_id: xAccount,
      entity_status: 'ACTIVE',
      able_to_fund: true,
      reasons_not_able_to_fund: [],
      currency: 'USD',
      type: 'CREDIT_CARD',
      deleted: false,
    },
  };
  const entities = {campaigns: {}, line_items: {}};
  const setCampaign = (id, status) => {
    entities.campaigns[id] = {
      id,
      name: 'Parent ' + id,
      funding_instrument_id: 'fi1',
      ...(status === undefined ? {} : {entity_status: status}),
      deleted: false,
    };
  };
  for (const [id, status] of Object.entries(campaigns)) setCampaign(id, status);
  let writes = 0,
    next = 1;
  const sent = [],
    gets = [];
  const transport = new NativeTransport(async (url, init) => {
    const u = new URL(String(url)),
      method = init?.method ?? 'GET',
      reply = (data, extra = {}) =>
        Response.json({data: structuredClone(data), request: {params: {account_id: xAccount}}, ...extra}),
      missing = () =>
        Response.json({errors: [{code: 'NOT_FOUND', message: 'Not found'}], request: {params: {}}}, {status: 404});
    if (method === 'GET') {
      gets.push({path: u.pathname, query: Object.fromEntries(u.searchParams)});
      if (u.pathname === '/12/accounts/' + xAccount)
        return reply({
          id: xAccount,
          name: 'Account',
          approval_status: 'ACCEPTED',
          timezone: 'America/New_York',
          deleted: false,
        });
      const suffix = u.pathname.replace('/12/accounts/' + xAccount, '');
      let m = /^\/funding_instruments\/(\w+)$/.exec(suffix);
      if (m) return funding[m[1]] ? reply(funding[m[1]]) : missing();
      m = /^\/(campaigns|line_items)\/(\w+)$/.exec(suffix);
      if (m) {
        const row = entities[m[1]][m[2]];
        if (rejectDraftParam && u.searchParams.has('with_draft'))
          return Response.json(
            {
              errors: [{code: 'INVALID_PARAMETER', message: 'with_draft is not a parameter of this request'}],
              request: {params: {}},
            },
            {status: 400},
          );
        const hidden = hideDrafts && row?.entity_status === 'DRAFT' && u.searchParams.get('with_draft') !== 'true';
        return row && !hidden ? reply(row) : missing();
      }
      return missing();
    }
    writes++;
    const route = /^\/12\/(?:batch\/)?accounts\/acct1\/(campaigns|line_items)$/.exec(u.pathname);
    assert.ok(method === 'POST' && route, 'Unexpected write ' + method + ' ' + u.pathname);
    const body = String(init.body),
      rows = [];
    if (u.pathname.includes('/batch/')) {
      sent.push(JSON.parse(body));
      for (const o of JSON.parse(body)) {
        const row = {id: 'n' + next++, ...asRow(o.params)};
        entities[route[1]][row.id] = row;
        rows.push(row);
      }
      return reply(rows, {request: JSON.parse(body).map(o => ({...o, params: {...o.params, account_id: xAccount}}))});
    }
    sent.push(Object.fromEntries(new URLSearchParams(body)));
    const row = {id: 'n' + next++, ...asRow(Object.fromEntries(new URLSearchParams(body)))};
    entities[route[1]][row.id] = row;
    return reply(row);
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const write = (action, input) => service.call('amcp_write', {action, gateway: xGateway, ...input}, xActor);
  return {
    inspect: (action, payload) => write('inspect', {arguments: {action, account_id: xAccount, payload}}),
    prepare: (action, payload) => write('prepare', {arguments: {action, account_id: xAccount, payload}}),
    execute: (p, flag) =>
      write('execute', {
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        ...(flag ? {spend_change_confirmed: true} : {}),
      }),
    writes: () => writes,
    sent: () => sent,
    gets: () => gets,
    setCampaign,
    setPolicy: (a, e) => policy(store, xOwner, a, e),
    close: () => store.close(),
  };
}
const batchAction = 'x_batch_accounts_account_id_line_items_post',
  singleAction = 'x_accounts_account_id_line_items_post';
const line = (campaign, extra = {}) => ({
  campaign_id: campaign,
  objective: 'ENGAGEMENTS',
  product_type: 'PROMOTED_TWEETS',
  placements: 'ALL_ON_TWITTER',
  bid_strategy: 'MAX',
  bid_amount_local_micro: 1500000,
  entity_status: 'ACTIVE',
  start_time: '2030-10-01T00:00:00Z',
  name: 'Search ' + campaign,
  ...extra,
});
const creates = (...params) => params.map(p => ({operation_type: 'Create', params: p}));
/** The two routes a line item is created by: [name, action, payload of its campaigns]. A single create names one campaign. */
const routes = [
  ['batch', batchAction, campaigns => creates(...campaigns.map(c => line(c)))],
  ['single route', singleAction, campaigns => line(campaigns[0])],
];

for (const [name, action, payload] of routes) {
  for (const status of ['PAUSED', 'DRAFT'])
    test(
      'x ' + name + ': an ACTIVE line item under a campaign read ' + status + ' needs no spend flag and is sent once',
      async () => {
        const f = xWorld({campaigns: {c1: status}});
        try {
          const prepared = await f.prepare(action, payload(['c1']));
          assert.equal(prepared.success, true, short(prepared));
          const done = await f.execute(prepared, false);
          assert.equal(done.success, true, short(done));
          assert.equal(f.writes(), 1);
        } finally {
          f.close();
        }
      },
    );
  test('x ' + name + ': under a campaign read ACTIVE it is still allowed, with spend_change_confirmed', async () => {
    const f = xWorld({campaigns: {c1: 'ACTIVE'}});
    try {
      const prepared = await f.prepare(action, payload(['c1']));
      assert.equal(prepared.success, true, short(prepared));
      const refused = await f.execute(prepared, false);
      assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', short(refused));
      assert.equal(f.writes(), 0);
      const sent = await f.execute(prepared, true);
      assert.equal(sent.success, true, short(sent));
      assert.equal(f.writes(), 1);
    } finally {
      f.close();
    }
  });
  for (const status of [undefined, 'ARCHIVED', 'COMPLETED'])
    test(
      'x ' +
        name +
        ': a campaign whose status the review read as ' +
        String(status) +
        ' refuses (parent_unread), nothing is sent',
      async () => {
        const f = xWorld({campaigns: {c1: status}});
        try {
          const refused = await f.prepare(action, payload(['c1']));
          assert.equal(refused.success, false, short(refused));
          assert.equal(refused.error?.code, 'PARENT_SERVING', short(refused));
          assert.equal(refused.error?.details?.parent_unread, true, short(refused));
          assert.deepEqual(refused.error?.details?.allowed, ['PAUSED']);
          assert.equal(f.writes(), 0);
        } finally {
          f.close();
        }
      },
    );
  test(
    'x ' + name + ': a campaign enabled between prepare and execute changes the state hash and stops the write',
    async () => {
      const f = xWorld({campaigns: {c1: 'PAUSED'}});
      try {
        const prepared = await f.prepare(action, payload(['c1']));
        assert.equal(prepared.success, true, short(prepared));
        f.setCampaign('c1', 'ACTIVE');
        const stopped = await f.execute(prepared, true);
        assert.equal(stopped.error?.code, 'STATE_CHANGED', short(stopped));
        assert.equal(f.writes(), 0);
      } finally {
        f.close();
      }
    },
  );
  test(
    'x ' + name + ': the owner’s allow_activation off still refuses an ACTIVE line item under a paused campaign',
    async () => {
      const f = xWorld({allow: false, campaigns: {c1: 'PAUSED'}});
      try {
        const prepared = await f.prepare(action, payload(['c1']));
        const refused = prepared.success ? await f.execute(prepared, true) : prepared;
        assert.equal(refused.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', short(refused));
        assert.equal(f.writes(), 0);
      } finally {
        f.close();
      }
    },
  );
}
test('x batch: line items under two paused campaigns need no flag; one under a serving campaign among them needs it', async () => {
  const f = xWorld({campaigns: {c1: 'PAUSED', c2: 'PAUSED', c3: 'ACTIVE'}});
  try {
    const paused = await f.prepare(batchAction, creates(line('c1'), line('c2')));
    assert.equal(paused.success, true, short(paused));
    const done = await f.execute(paused, false);
    assert.equal(done.success, true, short(done));
    assert.equal(f.writes(), 1);
    const mixed = await f.prepare(batchAction, creates(line('c1'), line('c3')));
    assert.equal(mixed.success, true, short(mixed));
    const refused = await f.execute(mixed, false);
    assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', short(refused));
    assert.equal(f.writes(), 1);
    const sent = await f.execute(mixed, true);
    assert.equal(sent.success, true, short(sent));
    assert.equal(f.writes(), 2);
  } finally {
    f.close();
  }
});
test('x batch: one campaign the review could not read refuses the whole batch, even beside a paused one', async () => {
  const f = xWorld({campaigns: {c1: 'PAUSED', c2: 'ARCHIVED'}});
  try {
    const refused = await f.prepare(batchAction, creates(line('c1'), line('c2')));
    assert.equal(refused.error?.code, 'PARENT_SERVING', short(refused));
    assert.equal(refused.error?.details?.parent_unread, true);
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});
// ---- X: a line item created PAUSED (r25-live63-fixes, item 1; gate 63's live check of 2026-12-08) ----------------------------------------------
// The owner's rule of 2026-11-19, a child created under a PAUSED parent asks no spend flag, has no condition on the child's own status: a PAUSED line item
// carries a bid or a budget and can start no spend under a campaign the review reads PAUSED or DRAFT. The single route reads its campaign for it (one read,
// as the batch's Create does); what the owner has not decided stays as it was and is pinned: a PAUSED line item under a campaign read ACTIVE, or one the
// review could not read, is judged by the generic rule (the bid asks the flag) and is never refused for its parent.
const pausedLine = c => line(c, {entity_status: 'PAUSED'});
const pausedRoutes = [
  ['batch', batchAction, campaigns => creates(...campaigns.map(pausedLine)), sent => sent[0][0].params],
  ['single route', singleAction, campaigns => pausedLine(campaigns[0]), sent => sent[0]],
];
for (const [name, action, payload, sentLine] of pausedRoutes) {
  for (const status of ['PAUSED', 'DRAFT'])
    test(
      'x ' +
        name +
        ': a PAUSED line item under a campaign read ' +
        status +
        ' needs no spend flag, is config_write and is sent once',
      async () => {
        const f = xWorld({campaigns: {c1: status}});
        try {
          const prepared = await f.prepare(action, payload(['c1']));
          assert.equal(prepared.success, true, short(prepared));
          assert.equal(
            prepared.data.execute_requirements.spend_change_confirmed,
            false,
            short(prepared.data.execute_requirements),
          );
          assert.equal(prepared.data.effect, 'config_write');
          assert.equal(campaignReads(f, 'c1').length, 1, 'one read of the campaign');
          const done = await f.execute(prepared, false);
          assert.equal(done.success, true, short(done));
          assert.equal(f.writes(), 1);
          assert.equal(sentLine(f.sent()).entity_status, 'PAUSED');
        } finally {
          f.close();
        }
      },
    );
  test(
    'x ' + name + ': a PAUSED line item under a campaign read PAUSED is allowed with allow_activation off',
    async () => {
      const f = xWorld({allow: false, campaigns: {c1: 'PAUSED'}});
      try {
        const prepared = await f.prepare(action, payload(['c1']));
        assert.equal(prepared.success, true, short(prepared));
        const done = await f.execute(prepared, false);
        assert.equal(done.success, true, short(done));
        assert.equal(f.writes(), 1);
      } finally {
        f.close();
      }
    },
  );
  test(
    'x ' +
      name +
      ': a PAUSED line item under a campaign read ACTIVE, or one the review could not read, keeps the generic answer and is never refused (pin)',
    async () => {
      for (const status of ['ACTIVE', undefined, 'ARCHIVED']) {
        const f = xWorld({campaigns: {c1: status}});
        try {
          const prepared = await f.prepare(action, payload(['c1']));
          assert.equal(prepared.success, true, String(status) + ' ' + short(prepared));
          assert.equal(prepared.data.execute_requirements.spend_change_confirmed, true, String(status));
          assert.equal(prepared.data.effect, 'spend_affecting', String(status));
          const refused = await f.execute(prepared, false);
          assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', short(refused));
          assert.equal(f.writes(), 0);
        } finally {
          f.close();
        }
      }
    },
  );
  test(
    'x ' + name + ': a campaign enabled between prepare and execute stops a PAUSED line item that was covered by it',
    async () => {
      const f = xWorld({campaigns: {c1: 'PAUSED'}});
      try {
        const prepared = await f.prepare(action, payload(['c1']));
        assert.equal(prepared.success, true, short(prepared));
        f.setCampaign('c1', 'ACTIVE');
        const stopped = await f.execute(prepared, true);
        assert.equal(stopped.error?.code, 'STATE_CHANGED', short(stopped));
        assert.equal(f.writes(), 0);
      } finally {
        f.close();
      }
    },
  );
}
test('x single route: a PAUSED line item whose campaign X cannot find is not refused at prepare, as before; the flag is asked', async () => {
  const f = xWorld({campaigns: {}});
  try {
    const prepared = await f.prepare(singleAction, pausedLine('nope'));
    assert.equal(prepared.success, true, short(prepared));
    assert.equal(prepared.data.execute_requirements.spend_change_confirmed, true);
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});
test('x batch: PAUSED line items under two paused campaigns need no flag; one under a serving campaign among them needs it (pin)', async () => {
  const f = xWorld({campaigns: {c1: 'PAUSED', c2: 'PAUSED', c3: 'ACTIVE'}});
  try {
    const covered = await f.prepare(batchAction, creates(pausedLine('c1'), pausedLine('c2')));
    assert.equal(covered.success, true, short(covered));
    assert.equal(covered.data.execute_requirements.spend_change_confirmed, false);
    const mixed = await f.prepare(batchAction, creates(pausedLine('c1'), pausedLine('c3')));
    assert.equal(mixed.success, true, short(mixed));
    assert.equal(mixed.data.execute_requirements.spend_change_confirmed, true);
    assert.equal(mixed.data.effect, 'spend_affecting');
  } finally {
    f.close();
  }
});
test('x: a line item created PAUSED reads no campaign, and an ACTIVE create’s review says whether it serves at once', async () => {
  const f = xWorld({campaigns: {}});
  try {
    const prepared = await f.prepare(batchAction, creates(line('nope', {entity_status: 'PAUSED'})));
    // The campaign is not there: a create PAUSED is still checked for its parent (STATE_NOT_FOUND), as before.
    assert.equal(prepared.error?.code, 'STATE_NOT_FOUND', short(prepared));
  } finally {
    f.close();
  }
  const paused = xWorld({campaigns: {c1: 'PAUSED'}});
  try {
    const review = await paused.prepare(batchAction, creates(line('c1')));
    assert.equal(review.success, true, short(review));
    assert.notEqual(review.data.creative_impact?.may_affect_serving, true, short(review.data.creative_impact));
    assert.equal(
      review.data.execute_requirements?.spend_change_confirmed ?? false,
      false,
      short(review.data.execute_requirements),
    );
  } finally {
    paused.close();
  }
  const serving = xWorld({campaigns: {c1: 'ACTIVE'}});
  try {
    const review = await serving.prepare(batchAction, creates(line('c1')));
    assert.equal(review.success, true, short(review));
    assert.equal(review.data.creative_impact?.may_affect_serving, true, short(review.data.creative_impact));
    assert.equal(
      review.data.execute_requirements?.spend_change_confirmed,
      true,
      short(review.data.execute_requirements),
    );
  } finally {
    serving.close();
  }
});

// ---- X: DRAFT campaigns (the lead's item 3) --------------------------------------------------------------------------------------------------
// X documents `with_draft` (default false) for the campaign list and says nothing of drafts on the read of one campaign by ID, which is what the review makes
// of a line item's parent. A campaign that read does not find is asked for once more with with_draft=true, so a DRAFT campaign (it serves nothing, and
// covers an ACTIVE line item) is found whichever way the read by ID treats drafts. The fixture returns a DRAFT campaign only when with_draft is sent.
const campaignReads = (f, id) => f.gets().filter(g => g.path === '/12/accounts/' + xAccount + '/campaigns/' + id);
for (const [name, action, payload] of routes)
  test(`x ${name}: a DRAFT campaign the read by ID leaves out is found with with_draft, and covers an ACTIVE line item`, async () => {
    const f = xWorld({campaigns: {c1: 'DRAFT'}, hideDrafts: true});
    try {
      const prepared = await f.prepare(action, payload(['c1']));
      assert.equal(prepared.success, true, short(prepared));
      assert.deepEqual(
        campaignReads(f, 'c1').map(g => g.query.with_draft),
        [undefined, 'true'],
        'read once as before, once more with with_draft',
      );
      assert.equal(prepared.data.execute_requirements.spend_change_confirmed, false, short(prepared));
      // The review's state is the same at execute (the same two reads), so the write is sent as reviewed, with no spend flag.
      const done = await f.execute(prepared, false);
      assert.equal(done.success, true, short(done));
      assert.equal(f.writes(), 1);
    } finally {
      f.close();
    }
  });
test('x batch: a campaign the first read finds is read once, with no with_draft, DRAFT or not', async () => {
  for (const status of ['DRAFT', 'PAUSED', 'ACTIVE']) {
    const f = xWorld({campaigns: {c1: status}, hideDrafts: false});
    try {
      const prepared = await f.prepare(batchAction, creates(line('c1')));
      assert.equal(prepared.success, true, status + ' ' + short(prepared));
      assert.deepEqual(
        campaignReads(f, 'c1').map(g => g.query.with_draft),
        [undefined],
        status,
      );
    } finally {
      f.close();
    }
  }
});
test('x batch: a campaign neither read finds is still STATE_NOT_FOUND, and nothing is sent', async () => {
  const f = xWorld({campaigns: {}, hideDrafts: true});
  try {
    const refused = await f.prepare(batchAction, creates(line('nope')));
    assert.equal(refused.error?.code, 'STATE_NOT_FOUND', short(refused));
    assert.deepEqual(
      campaignReads(f, 'nope').map(g => g.query.with_draft),
      [undefined, 'true'],
    );
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});
test('x batch: a with_draft that X refuses on the read by ID leaves the answer of the first read, not found', async () => {
  const f = xWorld({campaigns: {c1: 'DRAFT'}, hideDrafts: true, rejectDraftParam: true});
  try {
    const refused = await f.prepare(batchAction, creates(line('c1')));
    assert.equal(refused.error?.code, 'STATE_NOT_FOUND', short(refused));
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
  // A campaign that is not a DRAFT is never asked for twice, so the refusal of the parameter does not touch it.
  const plain = xWorld({campaigns: {c1: 'PAUSED'}, hideDrafts: true, rejectDraftParam: true});
  try {
    const prepared = await plain.prepare(batchAction, creates(line('c1')));
    assert.equal(prepared.success, true, short(prepared));
    assert.equal(plain.writes(), 0);
  } finally {
    plain.close();
  }
});
test('x batch: a DRAFT campaign enabled between prepare and execute changes the state and stops the write', async () => {
  const f = xWorld({campaigns: {c1: 'DRAFT'}, hideDrafts: true});
  try {
    const prepared = await f.prepare(batchAction, creates(line('c1')));
    assert.equal(prepared.success, true, short(prepared));
    f.setCampaign('c1', 'ACTIVE');
    const stopped = await f.execute(prepared, true);
    assert.equal(stopped.error?.code, 'STATE_CHANGED', short(stopped));
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});

// ---- X: the single route does not carry goal and primary_web_event_tag (L4-09 a) ------------------------------------------------------------
for (const field of ['goal', 'primary_web_event_tag'])
  test(
    'x single route: ' + field + ' is refused at inspect and prepare, naming the one-operation batch call',
    async () => {
      const f = xWorld({campaigns: {c1: 'PAUSED'}});
      try {
        const params = line('c1', {
          entity_status: 'PAUSED',
          [field]: field === 'goal' ? 'WEBSITE_CONVERSIONS' : 'tag1',
        });
        const inspected = await f.inspect(singleAction, params);
        assert.equal(inspected.data.error?.code, 'UNSUPPORTED_PARAMETER', short(inspected));
        const prepared = await f.prepare(singleAction, params);
        assert.equal(prepared.success, false, short(prepared));
        assert.equal(prepared.error?.code, 'UNSUPPORTED_PARAMETER', short(prepared));
        for (const details of [inspected.data.error.details, prepared.error.details]) {
          assert.equal(details.field, field);
          assert.match(details.next_action, /x_batch_accounts_account_id_line_items_post/);
          assert.match(details.next_action, /"operation_type":"Create"/);
          assert.deepEqual(details.suggested_request, {
            action: batchAction,
            account_id: xAccount,
            payload: [{operation_type: 'Create', params}],
          });
        }
        assert.equal(f.writes(), 0);
      } finally {
        f.close();
      }
    },
  );
test('x single route: a line item without goal and primary_web_event_tag is unaffected, and the batch route carries both', async () => {
  const f = xWorld({campaigns: {c1: 'PAUSED'}});
  try {
    const plain = await f.prepare(singleAction, line('c1', {entity_status: 'PAUSED'}));
    assert.equal(plain.success, true, short(plain));
    const batch = await f.prepare(
      batchAction,
      creates(line('c1', {entity_status: 'PAUSED', goal: 'WEBSITE_CONVERSIONS', primary_web_event_tag: 'tag1'})),
    );
    assert.equal(batch.success, true, short(batch));
  } finally {
    f.close();
  }
});
test('x single route: goal in a line item update names the batch Update, primary_web_event_tag the batch Create', async () => {
  const f = xWorld({campaigns: {c1: 'PAUSED'}});
  try {
    const goal = await f.inspect('x_accounts_account_id_line_items_line_item_id_put', {
      line_item_id: 'l1',
      goal: 'LINK_CLICKS',
    });
    assert.equal(goal.data.error?.code, 'UNSUPPORTED_PARAMETER', short(goal));
    assert.deepEqual(goal.data.error.details.suggested_request, {
      action: 'x_batch_accounts_account_id_line_items_post',
      account_id: xAccount,
      payload: [{operation_type: 'Update', params: {line_item_id: 'l1', goal: 'LINK_CLICKS'}}],
    });
    const tag = await f.inspect('x_accounts_account_id_line_items_line_item_id_put', {
      line_item_id: 'l1',
      primary_web_event_tag: 'tag1',
    });
    assert.equal(tag.data.error?.code, 'UNSUPPORTED_PARAMETER', short(tag));
    assert.equal(tag.data.error.details.suggested_request, undefined);
    assert.match(tag.data.error.details.next_action, /Create/);
  } finally {
    f.close();
  }
});

// ---- LinkedIn --------------------------------------------------------------------------------------------------------------------------------
const liGateway = 'linkedin_native_action',
  liActor = {tenantId: 'x-linkedin-paused-parents-li', userId: 'operator', role: 'operator'},
  liOwner = {...liActor, role: 'admin'},
  acct = 'urn:li:sponsoredAccount:507',
  groupUrn = n => 'urn:li:sponsoredCampaignGroup:' + n,
  campaignUrn = n => 'urn:li:sponsoredCampaign:' + n;
/**
 * `groups` and `campaigns`: id -> the status each reads. A status of undefined is a record with no status. `extra` is more of a row's fields
 * (what LinkedIn sets by itself, `servingStatuses`).
 */
function liWorld({allow = true, groups = {801: 'PAUSED'}, campaigns = {601: 'PAUSED'}} = {}) {
  const store = new Store(':memory:', Buffer.alloc(32, 92).toString('base64'));
  store.putConnection(
    liOwner,
    {
      id: 'li',
      tenantId: liActor.tenantId,
      gateway: liGateway,
      enabled: true,
      accounts: ['507'],
      writeAccounts: ['507'],
      scopes: ['rw_ads'],
      label: 'Synthetic LinkedIn',
    },
    {accessToken: 'synthetic'},
  );
  policy(store, liOwner, allow);
  const rows = {adCampaignGroups: new Map(), adCampaigns: new Map(), creatives: new Map()};
  const setGroup = (id, status, extra = {}) =>
    rows.adCampaignGroups.set(Number(id), {
      id: Number(id),
      account: acct,
      name: 'Group ' + id,
      ...(status === undefined ? {} : {status}),
      runSchedule: {start: 1234567890987},
      ...extra,
    });
  const setCampaign = (id, status, extra = {}, group = 801) =>
    rows.adCampaigns.set(Number(id), {
      id: Number(id),
      account: acct,
      campaignGroup: groupUrn(group),
      name: 'Campaign ' + id,
      ...(status === undefined ? {} : {status}),
      type: 'SPONSORED_UPDATES',
      ...extra,
    });
  for (const [id, status] of Object.entries(groups)) setGroup(id, status);
  for (const [id, status] of Object.entries(campaigns)) setCampaign(id, status);
  let writes = 0,
    next = 9000;
  const sent = [],
    reads = [];
  const missing = () => Response.json({status: 404, serviceErrorCode: 100, message: 'Not found'}, {status: 404});
  const transport = new NativeTransport(async (raw, init) => {
    const url = new URL(String(raw)),
      method = init?.method ?? 'GET';
    let m;
    if (method === 'GET') {
      reads.push(url.pathname);
      if (url.pathname === '/rest/adAccounts/507')
        return Response.json({
          id: 507,
          name: 'Account',
          status: 'ACTIVE',
          currency: 'USD',
          type: 'BUSINESS',
          test: false,
        });
      if ((m = /^\/rest\/adAccounts\/507\/(adCampaignGroups|adCampaigns)\/(\d+)$/.exec(url.pathname)))
        return rows[m[1]].has(+m[2]) ? Response.json(structuredClone(rows[m[1]].get(+m[2]))) : missing();
      if ((m = /^\/rest\/adAccounts\/507\/creatives\/(.+)$/.exec(url.pathname)))
        return rows.creatives.has(decodeURIComponent(m[1]))
          ? Response.json(structuredClone(rows.creatives.get(decodeURIComponent(m[1]))))
          : missing();
      return missing();
    }
    writes++;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    sent.push({method, path: url.pathname, body});
    if ((m = /^\/rest\/adAccounts\/507\/(adCampaignGroups|adCampaigns|creatives)$/.exec(url.pathname))) {
      const id = m[1] === 'creatives' ? 'urn:li:sponsoredCreative:' + next++ : String(next++);
      rows[m[1]].set(m[1] === 'creatives' ? id : Number(id), {id: m[1] === 'creatives' ? id : Number(id), ...body});
      return new Response(null, {status: 201, headers: {'x-restli-id': id}});
    }
    return new Response(null, {status: 204});
  });
  const service = new MirrorService(registry, store, transport, undefined, {
    allowWrites: true,
    maxBudgetChange: 0,
    requireBeforeState: true,
  });
  const write = (action, input) =>
    service.call('amcp_write', {action, gateway: liGateway, connection_id: 'li', ...input}, liActor);
  return {
    inspect: (action, payload) => write('inspect', {arguments: {action, account_id: '507', payload}}),
    prepare: (action, payload) => write('prepare', {arguments: {action, account_id: '507', payload}}),
    execute: (p, flag) =>
      write('execute', {
        review_id: p.data.review_id,
        idempotency_key: p.data.idempotency_key,
        confirmed: true,
        ...(flag ? {spend_change_confirmed: true} : {}),
      }),
    writes: () => writes,
    sent: () => sent,
    reads: () => reads,
    setGroup,
    setCampaign,
    setPolicy: (a, e) => policy(store, liOwner, a, e),
    close: () => store.close(),
  };
}
const campaignAction = 'linkedin_rest_ad_accounts_ad_account_id_ad_campaigns_post',
  creativeAction = 'linkedin_rest_ad_accounts_ad_account_id_creatives_post';
const campaignBody = (group, status = 'ACTIVE') => ({
  account: acct,
  campaignGroup: groupUrn(group),
  name: 'New campaign',
  status,
  type: 'SPONSORED_UPDATES',
  costType: 'CPC',
  unitCost: {amount: '2', currencyCode: 'USD'},
  dailyBudget: {amount: '50', currencyCode: 'USD'},
  locale: {country: 'US', language: 'en'},
  objectiveType: 'WEBSITE_VISIT',
  politicalIntent: 'NOT_POLITICAL',
  runSchedule: {start: 1893456000000},
});
const creativeBody = (campaign, status = 'ACTIVE') => ({
  campaign: campaignUrn(campaign),
  intendedStatus: status,
  name: 'New creative',
  content: {reference: 'urn:li:share:7000000000000000001'},
});
/** The two LinkedIn child creates: [name, action, payload from the parent's ID, the parent's read path]. */
const liLevels = [
  [
    'campaign under a campaign group',
    campaignAction,
    (p, status) => campaignBody(p, status),
    id => '/rest/adAccounts/507/adCampaignGroups/' + id,
    'group',
  ],
  [
    'creative under a campaign',
    creativeAction,
    (p, status) => creativeBody(p, status),
    id => '/rest/adAccounts/507/adCampaigns/' + id,
    'campaign',
  ],
];
// r25-live63-fixes (item 1): a campaign created PAUSED or DRAFT under a campaign group the review reads PAUSED or DRAFT can start no spend, so its budget and
// bid ask no flag (gate 63's live check of 2026-12-08; the owner's rule of 2026-11-19 has no condition on the child's own status). Under a group read ACTIVE,
// or one the review could not read, the generic rule decides as it did (pin: an open owner question) and nothing is refused for the parent.
for (const own of ['PAUSED', 'DRAFT'])
  for (const parent of ['PAUSED', 'DRAFT'])
    test(
      'linkedin campaign: created ' +
        own +
        ' under a campaign group read ' +
        parent +
        ' needs no spend flag and is sent once',
      async () => {
        const f = liWorld({groups: {801: parent}, campaigns: {}});
        try {
          const prepared = await f.prepare(campaignAction, campaignBody(801, own));
          assert.equal(prepared.success, true, short(prepared));
          assert.equal(prepared.data.execute_requirements.spend_change_confirmed, false);
          assert.equal(prepared.data.effect, 'config_write');
          const done = await f.execute(prepared, false);
          assert.equal(done.success, true, short(done));
          assert.equal(f.writes(), 1);
          assert.equal(f.sent()[0].body.status, own);
        } finally {
          f.close();
        }
      },
    );
test('linkedin campaign: created PAUSED under a campaign group read PAUSED is allowed with allow_activation off', async () => {
  const f = liWorld({allow: false, groups: {801: 'PAUSED'}, campaigns: {}});
  try {
    const prepared = await f.prepare(campaignAction, campaignBody(801, 'PAUSED'));
    assert.equal(prepared.success, true, short(prepared));
    const done = await f.execute(prepared, false);
    assert.equal(done.success, true, short(done));
    assert.equal(f.writes(), 1);
  } finally {
    f.close();
  }
});
test('linkedin campaign: created PAUSED under a group read ACTIVE, or one the review could not read, keeps the generic answer and is never refused (pin)', async () => {
  for (const status of ['ACTIVE', undefined, 'ARCHIVED', 'CANCELED']) {
    const f = liWorld({groups: {801: status}, campaigns: {}});
    try {
      const prepared = await f.prepare(campaignAction, campaignBody(801, 'PAUSED'));
      assert.equal(prepared.success, true, String(status) + ' ' + short(prepared));
      assert.equal(prepared.data.execute_requirements.spend_change_confirmed, true, String(status));
      assert.equal(prepared.data.effect, 'spend_affecting', String(status));
      const refused = await f.execute(prepared, false);
      assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', short(refused));
      assert.equal(f.writes(), 0);
    } finally {
      f.close();
    }
  }
});
test('linkedin campaign: a group enabled between prepare and execute stops a PAUSED campaign that was covered by it', async () => {
  const f = liWorld({groups: {801: 'PAUSED'}, campaigns: {}});
  try {
    const prepared = await f.prepare(campaignAction, campaignBody(801, 'PAUSED'));
    assert.equal(prepared.success, true, short(prepared));
    f.setGroup(801, 'ACTIVE');
    const stopped = await f.execute(prepared, true);
    assert.equal(stopped.error?.code, 'STATE_CHANGED', short(stopped));
    assert.equal(f.writes(), 0);
  } finally {
    f.close();
  }
});
const world = (kind, status) =>
  kind === 'group' ? liWorld({groups: {801: status}, campaigns: {}}) : liWorld({campaigns: {601: status}});
const parentId = kind => (kind === 'group' ? 801 : 601);
const flip = (f, kind, status, extra) =>
  kind === 'group' ? f.setGroup(801, status, extra) : f.setCampaign(601, status, extra);

for (const [name, action, body, readPath, kind] of liLevels) {
  for (const status of ['PAUSED', 'DRAFT'])
    test(
      'linkedin ' + name + ': created ACTIVE under a parent read ' + status + ' needs no spend flag and is sent once',
      async () => {
        const f = world(kind, status);
        try {
          const prepared = await f.prepare(action, body(parentId(kind)));
          assert.equal(prepared.success, true, short(prepared));
          assert.ok(
            f.reads().includes(readPath(parentId(kind))),
            'the review reads the parent: ' + f.reads().join(', '),
          );
          const done = await f.execute(prepared, false);
          assert.equal(done.success, true, short(done));
          assert.equal(f.writes(), 1);
          assert.equal(f.sent()[0].body[kind === 'group' ? 'status' : 'intendedStatus'], 'ACTIVE');
        } finally {
          f.close();
        }
      },
    );
  test('linkedin ' + name + ': under a parent read ACTIVE it is allowed with spend_change_confirmed', async () => {
    const f = world(kind, 'ACTIVE');
    try {
      const prepared = await f.prepare(action, body(parentId(kind)));
      assert.equal(prepared.success, true, short(prepared));
      assert.equal(prepared.data.creative_impact?.may_affect_serving, true, short(prepared.data.creative_impact));
      const refused = await f.execute(prepared, false);
      assert.equal(refused.error?.code, 'SPEND_CONFIRMATION_REQUIRED', short(refused));
      assert.equal(f.writes(), 0);
      const sent = await f.execute(prepared, true);
      assert.equal(sent.success, true, short(sent));
      assert.equal(f.writes(), 1);
    } finally {
      f.close();
    }
  });
  for (const status of [undefined, 'ARCHIVED', 'CANCELED'])
    test(
      'linkedin ' +
        name +
        ': a parent the review read as ' +
        String(status) +
        ' refuses (parent_unread), nothing is sent',
      async () => {
        const f = world(kind, status);
        try {
          const refused = await f.prepare(action, body(parentId(kind)));
          assert.equal(refused.success, false, short(refused));
          assert.equal(refused.error?.code, 'PARENT_SERVING', short(refused));
          assert.equal(refused.error?.details?.parent_unread, true, short(refused));
          assert.equal(f.writes(), 0);
        } finally {
          f.close();
        }
      },
    );
  test(
    'linkedin ' + name + ': a parent enabled between prepare and execute changes the state hash and stops the write',
    async () => {
      const f = world(kind, 'PAUSED');
      try {
        const prepared = await f.prepare(action, body(parentId(kind)));
        assert.equal(prepared.success, true, short(prepared));
        flip(f, kind, 'ACTIVE');
        const stopped = await f.execute(prepared, true);
        assert.equal(stopped.error?.code, 'STATE_CHANGED', short(stopped));
        assert.equal(f.writes(), 0);
      } finally {
        f.close();
      }
    },
  );
  test(
    'linkedin ' +
      name +
      ': the parent’s serving state and modification stamp changing by themselves between prepare and execute stop nothing',
    async () => {
      const f = world(kind, 'PAUSED');
      try {
        // The parent's status is what the rule reads; servingStatuses and changeAuditStamps are LinkedIn's own (src/linkedin-review-volatile.ts).
        flip(f, kind, 'PAUSED', {servingStatuses: ['RUNNABLE'], changeAuditStamps: {lastModified: {time: 1}}});
        const prepared = await f.prepare(action, body(parentId(kind)));
        assert.equal(prepared.success, true, short(prepared));
        flip(f, kind, 'PAUSED', {servingStatuses: ['STOPPED'], changeAuditStamps: {lastModified: {time: 2}}});
        const done = await f.execute(prepared, false);
        assert.equal(done.success, true, short(done));
        assert.equal(f.writes(), 1);
      } finally {
        f.close();
      }
    },
  );
  // r25-live63-fixes (item 1): a campaign created PAUSED or DRAFT carries a budget and a bid, so it reads its campaign group once (a group read PAUSED or DRAFT
  // covers it, below); a creative carries no spend, so one created PAUSED or DRAFT still reads no parent. Neither is refused for its parent, whatever it reads.
  for (const status of ['PAUSED', 'DRAFT'])
    test(
      'linkedin ' +
        name +
        ': created ' +
        status +
        (kind === 'group' ? ' it reads its parent once' : ' it reads no parent') +
        ', whatever the parent’s status',
      async () => {
        const f = world(kind, 'ACTIVE');
        try {
          const prepared = await f.prepare(action, body(parentId(kind), status));
          assert.equal(prepared.success, true, short(prepared));
          assert.equal(
            f.reads().filter(p => p === readPath(parentId(kind))).length,
            kind === 'group' ? 1 : 0,
            'parent reads: ' + f.reads().join(', '),
          );
        } finally {
          f.close();
        }
      },
    );
  test(
    'linkedin ' + name + ': the owner’s allow_activation off still refuses an ACTIVE create under a paused parent',
    async () => {
      const f =
        kind === 'group' ? liWorld({allow: false, groups: {801: 'PAUSED'}, campaigns: {}}) : liWorld({allow: false});
      try {
        const prepared = await f.prepare(action, body(parentId(kind)));
        const refused = prepared.success ? await f.execute(prepared, true) : prepared;
        assert.equal(refused.error?.code, 'POLICY_ACTIVATION_FORBIDDEN', short(refused));
        assert.equal(f.writes(), 0);
      } finally {
        f.close();
      }
    },
  );
}
