import test from 'node:test';
import assert from 'node:assert/strict';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {backgroundRunTurn} from '../dist/src/campaign-background.js';
import {assertExecutionApproval} from '../dist/src/write-approval.js';
import {admin, alice, approve, bob, fixture, tenantId} from './helpers/campaign-run-fixture.mjs';
import {parseSeeds, prng} from './helpers/plan-lifecycle-model.mjs';

/**
 * r25-m5-engine: the seeded model of the plan lifecycle (tests/plan-lifecycle-model.test.mjs) for the kinds M5 adds: a plan made by foreach, a plan of 200
 * steps, and a write plan run by the background worker beside the foreground `run`, with crashes between the claim and the send and read-backs that lag
 * (a step that stops at verifying and resumes). The Google world of that model has no foreach; this one runs the plan engine over the stand-in of
 * tests/helpers/campaign-run-fixture.mjs, and judges what the stand-in provider received, never what the product says of itself:
 *   1  nothing is dispatched twice: a step's write is sent once;
 *   2  no step is sent without a current approval: the plan holds an approval of its current plan_hash, less than a day old, at the moment of the send;
 *   3  a step whose review asks for spend_change_confirmed is sent only under an approval that lists it in spend_steps;
 *   4  nothing is sent after an uncertain, failed or mismatched step (a run stops at the first).
 * A case is a seed; AMCP_MODEL_SEEDS runs others (a count, a range, a list), as for the model it follows.
 */
const seeds = parseSeeds(process.env.AMCP_MODEL_SEEDS, parseSeeds('24'));
const SIZES = [3, 12, 40, 200];

async function runCase(seed) {
  const rng = prng(seed * 7919 + 13),
    size = rng.pick(SIZES),
    mode = rng.pick(['never', 'spending']),
    ids = Array.from({length: size}, (_, i) => 'a-' + (i + 1)),
    spendIds = new Set(ids.filter(() => rng.chance(0.15))),
    needs = Object.fromEntries([...spendIds].map(id => [id, {spend_change_confirmed: true}])),
    hooks = {},
    f = fixture({needs, hooks, effects: new Map(ids.map(id => [id, spendIds.has(id)]))}),
    log = [];
  try {
    saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode: mode}});
    // The stand-in provider: every send is judged against the stored plan as it is at that moment.
    const sends = new Map(),
      crashOnce = new Set(ids.filter(() => rng.chance(0.03))),
      lag = new Map(ids.filter(() => rng.chance(0.1)).map(id => [id, 1 + rng.int(2)]));
    let planId;
    const violate = (n, message) => {
      throw new Error('invariant ' + n + ': ' + message + '\nactions: ' + log.join(' '));
    };
    f.state.readBack = (marker, nth) => (nth <= (lag.get(marker) ?? 0) ? 'verifying' : 'verified');
    const hooksExecute = async marker => {
      const plan = f.stored(planId),
        step = plan.steps.find(s => s.id === marker),
        a = plan.approval;
      if (sends.has(marker)) violate(1, marker + ' was sent twice');
      if (!a || a.plan_hash !== plan.plan_hash || Date.now() - a.at > 86400000)
        violate(2, marker + ' was sent without a current approval');
      if (spendIds.has(marker) && !(Array.isArray(a.spend_steps) && a.spend_steps.includes(marker)))
        violate(3, marker + ' is a spend step and the approval does not list it');
      const stopped = plan.steps.find(s => ['uncertain', 'failed', 'mismatch'].includes(s.status) && s.id !== step.id);
      if (stopped) violate(4, marker + ' was sent after ' + stopped.id + ' was ' + stopped.status);
      if (crashOnce.delete(marker)) {
        log.push('crash:' + marker);
        throw Object.assign(new Error('crash'), {code: 'WRITE_OUTCOME_UNCERTAIN'});
      }
      sends.set(marker, true);
    };
    hooks.execute = hooksExecute;
    // A plan of one foreach step: one literal step per entry (r25-m5-engine), each a write that marks itself.
    const made = await f.alice({
      action: 'create',
      name: 'Go live ' + seed,
      brief: 'Synthetic.',
      steps: [
        {
          id: 'a',
          kind: 'write',
          gateway: 'snapchat_native_action',
          connection_id: 'snap',
          account_id: '123',
          arguments: {action: 'snapchat_campaign_update', payload: {marker: '{{each.m}}'}},
          foreach: ids.map(id => ({account_id: '123', connection_id: 'snap', vars: {m: id}})),
        },
      ],
    });
    planId = made.id;
    assert.equal(f.stored(planId).steps.length, size);
    const jobs = new Map();
    const turn = async job => {
      if (!jobs.has(job)) {
        const leased = f.store.leaseJob(60000);
        jobs.set(job, {...leased.input, __job_id: job});
      }
      const call = async (_tool, input, actor) => {
        try {
          return {success: true, data: await f.runner.handle(input, actor)};
        } catch (e) {
          return {
            success: false,
            error: {code: e.code, message: e.message, details: e.details, retryable: e.retryable},
          };
        }
      };
      try {
        await backgroundRunTurn(f.store, call, tenantId, jobs.get(job), () => {});
      } catch (e) {
        if (e.code !== 'CAMPAIGN_RUN_CONTINUES' && !e.code) throw e;
      }
    };
    let job;
    for (let i = 0; i < 40; i++) {
      const action = rng.weighted([
        ['approve', 2],
        ['approve_flag', 3],
        ['run', 3],
        ['bg', 3],
        ['turn', 5],
      ]);
      log.push(action);
      try {
        if (action === 'approve') await approve(f, planId, {flag: false});
        else if (action === 'approve_flag') await approve(f, planId, {flag: true});
        else if (action === 'run') await f.alice({action: 'run', id: planId});
        else if (action === 'bg')
          job = (await f.alice({action: 'run_background', id: planId})).background?.job_id ?? job;
        else if (job) await turn(job);
      } catch (e) {
        // A refusal (an approval that is not there, a plan in its end state) is an answer, never a send: the invariants judge what was sent.
        if (!e.code) throw e;
      }
      if (f.state.sent.length !== new Set(f.state.sent.map(s => s.marker)).size) violate(1, 'a write was sent twice');
    }
    return {sent: f.state.sent.length, size};
  } finally {
    f.store.close();
  }
}

/**
 * r25-m5-planapproval: the same model for a plan whose accounts ask a member to approve spending on the website (`ask_mode: spending` with
 * `website_approval` or `distinct_approver`). The stand-in's execute runs the real execute-time approval check (`assertExecutionApproval`) over a stored
 * review of each step, so a step is sent only where the product let it through; the invariant is judged from the stored plan alone:
 *   5  a spend step is sent under a website_approval or distinct_approver plan only where the plan holds that person's current approval of its exact
 *      plan_hash and of the summary_hash the plan has now, within a day, listing the step, and, under distinct_approver, by another person than the
 *      one who prepared the review unless the owner.
 * The other invariants (1 to 4) hold in this model too.
 */
async function runWebsiteCase(seed) {
  const rng = prng(seed * 6007 + 31),
    size = rng.pick([3, 12, 40]),
    approvalMode = rng.pick(['website_approval', 'distinct_approver']),
    ids = Array.from({length: size}, (_, i) => 'w-' + (i + 1)),
    spendIds = new Set(ids.filter(() => rng.chance(0.4))),
    needs = Object.fromEntries([...spendIds].map(id => [id, {spend_change_confirmed: true}])),
    hooks = {},
    f = fixture({needs, hooks, effects: new Map(ids.map(id => [id, spendIds.has(id)]))}),
    log = [];
  try {
    saveSpendPolicy(f.store, admin, {
      scope: 'workspace',
      confirmed: true,
      policy: {ask_mode: 'spending', approval_mode: approvalMode},
    });
    const reviewPlan = {
      gateway: 'snapchat_native_action',
      accountId: '123',
      action: 'snapchat_adsquad_update',
      method: 'POST',
      path: '/v1/adsquads/x',
      query: {},
      headers: {},
      body: {},
      warnings: [],
    };
    // The real execute-time check, over a stored review of the step's marker, prepared by alice.
    f.state.gate = (marker, input, actor, reviewId) => {
      const review = {
        id: reviewId,
        plan: reviewPlan,
        state: [],
        required_acknowledgements: spendIds.has(marker) ? ['spend_change_confirmed'] : [],
        principal: 'alice',
        user_id: 'alice',
        fingerprint: 'f-' + reviewId,
        expires_at: Date.now() + 300000,
      };
      f.store.putDocument(tenantId, 'write_review', reviewId, review);
      try {
        assertExecutionApproval(f.store, actor, review, reviewId, input);
      } catch (e) {
        return {code: e.code, message: e.message, details: e.details};
      }
      return undefined;
    };
    let planId;
    const violate = (n, message) => {
      throw new Error('invariant ' + n + ': ' + message + '\nactions: ' + log.join(' '));
    };
    const sends = new Set();
    const hooksExecute = async marker => {
      const plan = f.stored(planId);
      if (sends.has(marker)) violate(1, marker + ' was sent twice');
      sends.add(marker);
      const a = plan.approval;
      if (!a || a.plan_hash !== plan.plan_hash || Date.now() - a.at > 86400000)
        violate(2, marker + ' was sent without a current approval');
      if (!spendIds.has(marker)) return;
      const w = plan.website_approval,
        summary = (await f.runner.handle({action: 'approval_summary', id: planId}, alice)).approval;
      if (!w || w.plan_hash !== plan.plan_hash || w.summary_hash !== summary.summary_hash)
        violate(5, marker + ' was sent with no approval of the exact plan and summary');
      if (Date.now() - w.approved_at > 86400000) violate(5, marker + ' was sent under a day-old website approval');
      if (!w.spend_steps.includes(marker)) violate(5, marker + ' is not listed in the website approval');
      if (approvalMode === 'distinct_approver' && w.approver_principal === 'alice' && w.approver_is_owner !== true)
        violate(5, marker + ' was sent under the preparer’s own approval');
    };
    hooks.execute = hooksExecute;
    planId = await f.plan(ids, alice, 'Go live ' + seed);
    await f.alice({action: 'assign', id: planId, user_id: 'bob', role: 'approver'});
    const web = {
      alice: {...alice, signedInAt: Date.now()},
      bob: {...bob, signedInAt: Date.now()},
      owner: {...admin, signedInAt: Date.now()},
    };
    for (let i = 0; i < 40; i++) {
      const action = rng.weighted([
        ['approve', 2],
        ['approve_flag', 3],
        ['web_alice', 2],
        ['web_bob', 2],
        ['web_owner', 2],
        ['web_noflag', 1],
        ['age', 1],
        ['run', 6],
      ]);
      log.push(action);
      try {
        if (action === 'approve') await approve(f, planId, {flag: false});
        else if (action === 'approve_flag') await approve(f, planId, {flag: true});
        else if (action === 'age') {
          const run = f.stored(planId);
          if (run.website_approval)
            f.store.putDocument(tenantId, 'campaign_run', planId, {
              ...run,
              website_approval: {...run.website_approval, approved_at: Date.now() - 86400000 - 5},
            });
        } else if (action.startsWith('web_')) {
          const who = web[action === 'web_noflag' ? 'owner' : action.slice(4)];
          await approve(f, planId, {flag: action !== 'web_noflag', who: input => f.runner.handle(input, who)});
        } else await f.alice({action: 'run', id: planId});
      } catch (e) {
        if (!e.code) throw e;
      }
      if (f.state.sent.length !== new Set(f.state.sent.map(s => s.marker)).size) violate(1, 'a write was sent twice');
    }
    return {sent: f.state.sent.length, size};
  } finally {
    f.store.close();
  }
}

test(
  'the plan lifecycle keeps the website-approval invariant (no spend step sent without that person’s current approval of the exact plan_hash and summary_hash) over ' +
    seeds.length +
    ' seeded cases',
  async t => {
    const failures = [];
    let sent = 0;
    for (const seed of seeds) {
      try {
        sent += (await runWebsiteCase(seed)).sent;
      } catch (e) {
        failures.push('seed ' + seed + ': ' + e.message.split('\n').join(' | ').slice(0, 400));
      }
    }
    t.diagnostic(seeds.length + ' seeds, ' + sent + ' writes sent');
    assert.equal(failures.length, 0, failures.join('\n'));
    assert.ok(sent > 0, 'the cases sent writes: the model did not stand still');
  },
);

test(
  'the plan lifecycle keeps its invariants for foreach, 200-step and background write plans over ' +
    seeds.length +
    ' seeded cases',
  async t => {
    const failures = [];
    let sent = 0;
    for (const seed of seeds) {
      try {
        sent += (await runCase(seed)).sent;
      } catch (e) {
        failures.push('seed ' + seed + ': ' + e.message.split('\n').join(' | ').slice(0, 400));
      }
    }
    t.diagnostic(seeds.length + ' seeds, ' + sent + ' writes sent');
    assert.equal(failures.length, 0, failures.join('\n'));
    assert.ok(sent > 0, 'the cases sent writes: the model did not stand still');
  },
);
