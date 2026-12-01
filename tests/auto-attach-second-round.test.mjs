// r25-auto-attach, second review round (the Opus review of df37bdd0): S6 residual. Synthetic IDs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {MirrorService} from '../dist/src/service.js';
import {Registry} from '../dist/src/catalog.js';
import {saveAccessSet} from '../dist/src/access-sets.js';

const master = Buffer.alloc(32, 74).toString('base64'),
  owner = {tenantId: 'attach-round-2', userId: 'owner', role: 'admin'};

test('S6 residual: for a member limited to 111, a proof-less asset of 222 answers exactly like an asset that does not exist', async () => {
  const store = new Store(':memory:', master);
  try {
    store.ensureTenant(owner.tenantId);
    const login = {
      id: 'aaaaaaaa-2222-4222-8222-222222222222',
      tenantId: owner.tenantId,
      gateway: 'meta_native_action',
      accounts: ['111', '222'],
      writeAccounts: [],
      enabled: true,
      label: 'Synthetic Meta',
      scopes: ['ads_read'],
    };
    store.putConnection(owner, login, {accessToken: 'synthetic'});
    const at = Date.now(),
      // A manual "Sync this tab" row: it has a parent and no proof.
      tab = (id, parentId) => ({id, kind: 'pixels', name: id, parentId, source: 'vendor'}),
      attached = (id, parentId) => ({...tab(id, parentId), proof: 'GET /act/edge', providerId: id});
    store.putDocument(owner.tenantId, 'website_assets', login.id, {
      groups: [
        {
          kind: 'pixels',
          complete: true,
          checkedAt: at,
          assets: [tab('px-tab-111', '111'), tab('px-tab-222', '222'), attached('px-att-222', '222')],
        },
      ],
      selected: [],
      lastSync: at,
    });
    const set = saveAccessSet(store, owner, {
        name: 'Client 111',
        bindings: [{gateway: login.gateway, connection_id: login.id, account_id: '111'}],
      }),
      member = {tenantId: owner.tenantId, userId: 'member', role: 'operator', accessSetId: set.id},
      service = new MirrorService(new Registry(), store, undefined, undefined, {
        allowWrites: false,
        maxBudgetChange: 0,
        requireBeforeState: true,
      }),
      check = async (actor, id) =>
        (
          await service.call(
            'amcp_workspace',
            {
              action: 'check',
              connection_id: login.id,
              account_id: '111',
              requirements: {assets: [{kind: 'pixels', id}]},
            },
            actor,
          )
        ).data.checks.find(c => c.key === 'asset:pixels:' + id).status;
    assert.equal(await check(member, 'px-tab-111'), 'passed');
    const missing = await check(member, 'px-nonexistent');
    assert.notEqual(missing, 'passed');
    for (const id of ['px-tab-222', 'px-att-222']) assert.equal(await check(member, id), missing, id);
    // The administrator sees the same for 111 (the asset is 222's), and the answer for 222's own account is unchanged.
    assert.equal(await check(owner, 'px-tab-222'), missing);
  } finally {
    store.close();
  }
});
