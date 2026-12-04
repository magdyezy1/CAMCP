// r25-bulk-edits through the real service on a synthetic Snapchat: ad squads of two campaigns, with no parent_id, are one group whose parts are patched
// under their own campaigns; the login's ownership gates the reads (ScopeGuard), and the shell of the build (the account's own campaign update) passes
// the review's access checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, SNAP, gateway, squadBody} from '../dist/tests/snapchat-plan-fixture.js';

const squad = (id, campaign, status) => ({
  ...squadBody(1),
  id,
  campaign_id: campaign,
  name: 'Squad ' + id,
  status,
  created_at: '2026-09-29T10:00:00.000Z',
  updated_at: '2026-09-29T10:00:00.000Z',
  delivery_status: ['INVALID_NOT_ACTIVE'],
  creation_state: 'PUBLISHED',
});

test('Snapchat ad squads under two campaigns: one group, one PATCH under each squad’s own campaign, found from the reads', async () => {
  const patches = [];
  const f = fixture({
    // The live shape: placement_v2 is returned only when the read asks for it.
    readSquad: (s, url) => {
      if (url.searchParams.get('return_placement_v2') !== 'true') return s;
      const {placement: _legacy, ...rest} = s;
      return {...rest, placement_v2: {config: 'AUTOMATIC'}};
    },
    routes: (method, path, _url, body) => {
      if (method === 'PATCH' && /^\/v1\/campaigns\/[^/]+\/adsquads\/[^/]+$/.test(path)) {
        patches.push({path, body: JSON.parse(body)});
        const id = path.split('/').at(-1);
        f.squads.set(id, {...f.squads.get(id), status: JSON.parse(body)[0].value});
        return Response.json({
          request_status: 'SUCCESS',
          adsquads: [{sub_request_status: 'SUCCESS', adsquad: f.squads.get(id)}],
        });
      }
      return undefined;
    },
  });
  try {
    for (const c of ['campA', 'campB'])
      f.campaigns.set(c, {id: c, name: c, ad_account_id: 'acct1', status: 'PAUSED', buy_model: 'AUCTION'});
    f.squads.set('s1', squad('s1', 'campA', 'PAUSED'));
    f.squads.set('s2', squad('s2', 'campB', 'PAUSED'));
    const login = {id: SNAP, tenantId: 'snap-plan', gateway};
    for (const id of ['campaigns/campA', 'campaigns/campB', 'adsquads/s1', 'adsquads/s2'])
      f.store.rememberResource(login, 'acct1', id);
    const r = await f.call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: SNAP,
      arguments: {
        action: 'bulk_set',
        account_id: 'acct1',
        payload: {level: 'adsquad', ids: ['s1', 's2'], field: 'name', value: 'Renamed'},
      },
    });
    assert.equal(r.success, true, JSON.stringify(r).slice(0, 1500));
    assert.equal(r.data.group, true);
    assert.deepEqual(
      r.data.parts.map(p => p.ids),
      [['s1'], ['s2']],
    );
    assert.equal(patches.length, 0, 'prepare sends nothing');
    const done = await f.call('amcp_write', {
      action: 'execute',
      review_id: r.data.review_id,
      idempotency_key: r.data.review_id,
      confirmed: true,
      spend_change_confirmed: true,
    });
    assert.equal(done.success, true, JSON.stringify(done).slice(0, 1500));
    assert.deepEqual(
      patches.map(p => p.path),
      ['/v1/campaigns/campA/adsquads/s1', '/v1/campaigns/campB/adsquads/s2'],
    );
    assert.deepEqual(patches[0].body, [{op: 'replace', path: '/name', value: 'Renamed'}]);
    const again = await f.call('amcp_write', {
      action: 'execute',
      review_id: r.data.review_id,
      idempotency_key: r.data.review_id,
      confirmed: true,
    });
    assert.equal(patches.length, 2, 'a repeat sends nothing');
    assert.equal(again.data?.replayed ?? again.replayed, true);
  } finally {
    f.close();
  }
});

test('an ad squad this login never observed refuses the whole call and is never read', async () => {
  const f = fixture();
  try {
    f.campaigns.set('campA', {
      id: 'campA',
      name: 'campA',
      ad_account_id: 'acct1',
      status: 'PAUSED',
      buy_model: 'AUCTION',
    });
    f.squads.set('s1', squad('s1', 'campA', 'PAUSED'));
    f.squads.set('s9', {...squad('s9', 'campA', 'PAUSED'), name: 'Another client squad'});
    const login = {id: SNAP, tenantId: 'snap-plan', gateway};
    for (const id of ['campaigns/campA', 'adsquads/s1']) f.store.rememberResource(login, 'acct1', id);
    const r = await f.call('amcp_write', {
      action: 'prepare',
      gateway,
      connection_id: SNAP,
      arguments: {
        action: 'bulk_set',
        account_id: 'acct1',
        payload: {level: 'adsquad', ids: ['s1', 's9'], field: 'name', value: 'Renamed'},
      },
    });
    assert.equal(r.success, false);
    assert.equal(r.error.code, 'BULK_EDIT_REFUSED');
    assert.match(JSON.stringify(r.error), /s9/);
    assert.doesNotMatch(JSON.stringify(r), /Another client squad/);
    assert.equal(
      f.requests.some(q => q.includes('/adsquads/s9')),
      false,
      'no request named the unobserved squad',
    );
  } finally {
    f.close();
  }
});
