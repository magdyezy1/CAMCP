// r25-auto-meta-snap: the shared resolver of the one-candidate rule (src/attached-candidates.ts). Synthetic IDs only.
// It reads the stored inventory the automatic run writes: an asset is a candidate for an account only when its parent is that account AND it
// carries a proof; who sees what is the rule of visibleConnection (a member limited to a client access set resolves only their accounts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {saveAccessSet} from '../dist/src/access-sets.js';
import {
  attachedCandidates,
  attachedFrom,
  attachedMissing,
  choiceRefusal,
  foundAutomatically,
} from '../dist/src/attached-candidates.js';
import {assertRefused} from './helpers/assert-refused.mjs';

const gateway = 'meta_native_action',
  tenant = 'attached-candidates',
  owner = {tenantId: tenant, userId: 'owner', role: 'admin'},
  operator = {tenantId: tenant, userId: 'operator', role: 'operator'};
const row = (kind, id, parentId, extra = {}) => ({
  id,
  kind,
  name: 'Name of ' + id,
  parentId,
  proof: '/v26.0/act_' + parentId + '/edge',
  proofReadAt: 1,
  providerId: id,
  source: 'vendor',
  ...extra,
});
function world(groups) {
  const store = new Store(':memory:', Buffer.alloc(32, 41).toString('base64'));
  store.ensureTenant(tenant);
  store.putConnection(
    owner,
    {
      id: 'login',
      tenantId: tenant,
      gateway,
      accounts: ['111', '222'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_read'],
    },
    {accessToken: 'synthetic'},
  );
  store.putDocument(tenant, 'website_assets', 'login', {groups, selected: [], lastSync: Date.now()});
  return store;
}
const query = (account, kind = 'pixels', extra = {}) => ({connection_id: 'login', account_id: account, kind, ...extra});
const ids = lookup => lookup.candidates.map(c => c.id);

test('a candidate is an asset whose parent is the account and that carries a proof: nothing else is', () => {
  const store = world([
    {
      kind: 'pixels',
      complete: true,
      assets: [
        row('pixels', 'px-proven', '111'),
        // A manual tab sync's row: a parent, no proof.
        row('pixels', 'px-unproven', '111', {proof: undefined}),
        // A login-level row: a proof but no parent.
        row('pixels', 'px-loginlevel', undefined),
        // Another account's.
        row('pixels', 'px-other', '222'),
      ],
    },
  ]);
  try {
    assert.deepEqual(ids(attachedCandidates(store, owner, query('111'))), ['px-proven']);
    assert.deepEqual(ids(attachedCandidates(store, owner, query('222'))), ['px-other']);
    // The account in its other spelling is the same account (Meta's act_ prefix).
    assert.deepEqual(ids(attachedCandidates(store, owner, query('act_111'))), ['px-proven']);
    const [found] = attachedCandidates(store, owner, query('111')).candidates;
    assert.deepEqual(
      [found.name, found.proof],
      ['Name of px-proven', '/v26.0/act_111/edge'],
      'the name and the read that proved it',
    );
  } finally {
    store.close();
  }
});

test('one candidate per provider ID, whatever the stored ID is; an attached Page is named by its Page ID', () => {
  const store = world([
    {
      kind: 'pages',
      complete: true,
      assets: [
        row('pages', '111~500', '111', {providerId: '500'}),
        row('pages', '500', '111'),
        row('pages', '501', '111', {name: '501'}),
      ],
    },
  ]);
  try {
    const found = attachedCandidates(store, owner, query('111', 'pages'));
    assert.deepEqual(ids(found), ['500', '501']);
    // A name that is only the ID is no name.
    assert.equal(found.candidates[1].name, undefined);
  } finally {
    store.close();
  }
});

test('state: read, incomplete (this account or the whole kind failed) and unread; a failure of another account leaves this one read', () => {
  const group = (complete, diagnostics) => ({
    kind: 'pixels',
    complete,
    assets: [row('pixels', 'px-111', '111'), row('pixels', 'px-222', '222')],
    ...(diagnostics ? {diagnostics} : {}),
  });
  for (const [label, groups, a111, a222] of [
    ['complete', [group(true)], 'read', 'read'],
    ['one account failed', [group(false, [{account_id: '222', code: 'X'}])], 'read', 'incomplete'],
    ['the whole kind failed', [group(false, [{code: 'X'}])], 'incomplete', 'incomplete'],
    ['incomplete with no diagnostic', [group(false)], 'incomplete', 'incomplete'],
    ['no group of the kind', [{kind: 'pages', complete: true, assets: []}], 'unread', 'unread'],
  ]) {
    const store = world(groups);
    try {
      assert.equal(attachedCandidates(store, owner, query('111')).state, a111, label + ' for 111');
      assert.equal(attachedCandidates(store, owner, query('222')).state, a222, label + ' for 222');
    } finally {
      store.close();
    }
  }
  // A world with no inventory document at all is unread, with nothing.
  const store = world([]);
  try {
    store.putDocument(tenant, 'website_assets', 'login', {groups: [], selected: []});
    assert.deepEqual(attachedCandidates(store, owner, query('111')), {candidates: [], state: 'unread'});
    assert.deepEqual(attachedFrom(undefined, gateway, query('111')), {candidates: [], state: 'unread'});
  } finally {
    store.close();
  }
});

test('a lead form is read through its Page, and an archived one is no candidate', () => {
  const store = world([
    {
      kind: 'lead_forms',
      complete: true,
      assets: [
        row('lead_forms', 'form-a', '111', {containerId: 'page-1', status: 'ACTIVE'}),
        row('lead_forms', 'form-b', '111', {containerId: 'page-1', status: 'archived'}),
        row('lead_forms', 'form-c', '111', {containerId: 'page-2', status: 'ACTIVE'}),
      ],
    },
  ]);
  try {
    const all = attachedCandidates(store, owner, query('111', 'lead_forms', {exclude_status: ['ARCHIVED', 'DELETED']}));
    assert.deepEqual(ids(all), ['form-a', 'form-c']);
    assert.deepEqual(
      all.candidates.map(c => c.container),
      ['page-1', 'page-2'],
    );
    const onePage = attachedCandidates(
      store,
      owner,
      query('111', 'lead_forms', {container: 'page-2', exclude_status: ['ARCHIVED']}),
    );
    assert.deepEqual(ids(onePage), ['form-c']);
    // With no status filter the archived form is a candidate: the caller decides what is usable.
    assert.deepEqual(ids(attachedCandidates(store, owner, query('111', 'lead_forms'))), ['form-a', 'form-b', 'form-c']);
  } finally {
    store.close();
  }
});

test('a member limited to a client access set resolves only their own accounts, and another account answers as one with nothing', () => {
  const store = world([
    {
      kind: 'pixels',
      complete: true,
      assets: [row('pixels', 'px-111', '111'), row('pixels', 'px-222', '222')],
    },
  ]);
  try {
    const set = saveAccessSet(store, owner, {name: 'Client A', bindings: [{gateway, connection_id: 'login', account_id: '111'}]}),
      limited = {...operator, accessSetId: String(set.id)};
    assert.deepEqual(ids(attachedCandidates(store, limited, query('111'))), ['px-111']);
    const other = attachedCandidates(store, limited, query('222')),
      nonexistent = attachedCandidates(store, limited, query('999'));
    assert.deepEqual(other, {candidates: [], state: 'unread'});
    assert.deepEqual(other, nonexistent, 'no oracle: an account outside the set is an account that does not exist');
    // A login the actor does not reach is the same.
    assert.deepEqual(attachedCandidates(store, limited, {...query('111'), connection_id: 'nobody'}), nonexistent);
    // The administrator still sees both.
    assert.deepEqual(ids(attachedCandidates(store, owner, query('222'))), ['px-222']);
  } finally {
    store.close();
  }
});

test('the statement, the plain "nothing" and the choice name what they found and send nothing', () => {
  const candidate = {id: '500', name: 'Acme Shop', proof: '/v26.0/act_111/promote_pages'};
  assert.equal(
    foundAutomatically('Facebook Page', candidate),
    'Facebook Page Acme Shop (500), found automatically: the platform lists it for this account (read /v26.0/act_111/promote_pages).',
  );
  assert.match(foundAutomatically('Facebook Page', {id: '501', proof: '/p'}), /^Facebook Page \(501\), found automatically/);
  assert.equal(attachedMissing('read', 'Facebook Page', 'Meta lists none.'), 'Meta lists none.');
  assert.match(attachedMissing('incomplete', 'Facebook Page', 'x'), /did not finish.*Sync the login/);
  assert.match(attachedMissing('unread', 'Facebook Page', 'x'), /not read this account’s Facebook Page list yet.*Sync/);
  const next = id => ({tool: 'amcp_campaign', arguments: {business: {page_id: id}}});
  const refusal = choiceRefusal(
    {code: 'META_PAGE_CHOICE_REQUIRED', label: 'Facebook Page', field: 'page_id'},
    [{id: '500', name: 'Acme Shop'}, {id: '501'}],
    next,
  );
  assertRefused(refusal, 'META_PAGE_CHOICE_REQUIRED', {status: 400});
  assert.deepEqual(refusal.details, {
    field: 'page_id',
    candidates: [
      {id: '500', name: 'Acme Shop', next_call: next('500')},
      {id: '501', next_call: next('501')},
    ],
  });
  // A long list is cut and counted.
  const many = choiceRefusal(
    {code: 'META_PAGE_CHOICE_REQUIRED', label: 'Facebook Page', field: 'page_id', limit: 2},
    ['1', '2', '3', '4', '5'].map(id => ({id})),
  );
  assert.equal(many.details.candidates.length, 2);
  assert.equal(many.details.more, 3);
  assert.ok(!('next_call' in many.details.candidates[0]), 'no call is made up where the caller names none');
});
