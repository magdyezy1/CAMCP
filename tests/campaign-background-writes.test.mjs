import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {saveSpendPolicy} from '../dist/src/spend-policy.js';
import {backgroundRunTurn, backgroundRunProgress, enqueueBackgroundRun} from '../dist/src/campaign-background.js';
import {admin, alice, approve, fixture, tenantId, writes} from './helpers/campaign-run-fixture.mjs';

/**
 * r25-m5-engine (SPLIT row 4): run_background queues an approved plan of write steps, and the worker runs it as `run` does. Every test
 * names its ask_mode (never relies on the default). The stand-in of tests/helpers/campaign-run-fixture.mjs sends no request: its
 * `sent` list is what the provider would have received.
 */
const mode = (f, ask_mode) =>
  saveSpendPolicy(f.store, admin, {scope: 'workspace', confirmed: true, policy: {ask_mode}});
const ids = ['s1', 's2', 's3'];
const asEnvelope = f => async (_tool, input, actor) => {
  try {
    return {success: true, data: await f.runner.handle(input, actor)};
  } catch (e) {
    return {success: false, error: {code: e.code, message: e.message, details: e.details, retryable: e.retryable}};
  }
};
/** One worker turn of the queued job, as src/reporting-overview.ts calls it. */
const inputs = new Map();
const turn = (f, jobId, leaseCheck = () => {}) => {
  // The worker leases the job and passes its stored input, which holds the authority of the person who queued it (the public job view hides it).
  if (!inputs.has(jobId)) {
    const job = f.store.leaseJob(60000);
    assert.equal(job?.id, jobId);
    inputs.set(jobId, {...job.input, __job_id: jobId});
  }
  return backgroundRunTurn(f.store, asEnvelope(f), tenantId, inputs.get(jobId), leaseCheck);
};
const queue = (f, id) => enqueueBackgroundRun(f.store, alice, id);
const jobs = f => f.store.db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='campaign_run'").get().n;

test('never: a plan of write steps is queued with no approve, and the worker completes it under an implicit approval', async () => {
  const f = fixture();
  try {
    mode(f, 'never');
    const id = await f.plan(ids);
    const queued = await f.alice({action: 'run_background', id});
    assert.equal(queued.background.state, 'queued', JSON.stringify(queued).slice(0, 400));
    assert.equal(f.stored(id).approval.implicit, 'ask_mode_never');
    assert.deepEqual(writes(f), [], 'queueing sends nothing');
    const out = await turn(f, queued.background.job_id);
    assert.equal(out.stopped, 'complete', JSON.stringify(out));
    assert.deepEqual(writes(f), ids);
    assert.equal(out.settled, 3);
    const again = await f.alice({action: 'run_background', id});
    assert.equal(again.state, 'complete');
    assert.equal(jobs(f), 1);
  } finally {
    f.store.close();
  }
});

test('spending: a plan that spends needs its approve before anything is queued (negative: the gate stands)', async () => {
  const f = fixture();
  try {
    mode(f, 'spending');
    const id = await f.plan(ids, alice, 'Go live', {money: true});
    await assert.rejects(f.alice({action: 'run_background', id}), e => assertRefused(e, 'APPROVAL_REQUIRED'));
    assert.equal(jobs(f), 0);
    assert.deepEqual(writes(f), []);
    await approve(f, id);
    const queued = await f.alice({action: 'run_background', id});
    assert.equal(queued.background.state, 'queued');
    assert.equal((await turn(f, queued.background.job_id)).stopped, 'complete');
    assert.deepEqual(writes(f), ids);
  } finally {
    f.store.close();
  }
});

test('every_change: refused at queue time naming the setting and the per-step confirmation; no job row', async () => {
  const f = fixture();
  try {
    mode(f, 'every_change');
    const id = await f.plan(ids);
    await approve(f, id);
    await assert.rejects(
      f.alice({action: 'run_background', id}),
      e =>
        assertRefused(e, 'BACKGROUND_RUN_UNSUPPORTED') &&
        e.details.reason === 'ask_mode_every_change' &&
        e.details.next_call.arguments.action === 'run' &&
        /every_change/.test(e.message) &&
        /confirmation/.test(e.message),
    );
    assert.equal(jobs(f), 0);
  } finally {
    f.store.close();
  }
});

test('an uncertain step ends the job with attention 1 and no later write is sent; a second turn sends nothing', async () => {
  const f = fixture();
  try {
    mode(f, 'never');
    const id = await f.plan(ids);
    f.state.refuse.s2 = {code: 'WRITE_OUTCOME_UNCERTAIN', details: {submission: 'submitted'}};
    const job = (await f.alice({action: 'run_background', id})).background.job_id;
    const out = await turn(f, job);
    assert.equal(out.attention, 1, JSON.stringify(out));
    assert.equal(out.stopped, 'needs_attention');
    assert.deepEqual(writes(f), ['s1']);
    const sentBefore = f.state.attempts.length;
    const again = await turn(f, job);
    assert.equal(again.attention, 1);
    assert.equal(f.state.attempts.length, sentBefore, 'the uncertain step is not sent again and s3 is not reached');
    assert.equal(f.stored(id).steps.find(s => s.id === 's3').status, 'pending');
  } finally {
    f.store.close();
  }
});

test('a step left verifying does not end the job: it yields, and a later turn completes the plan', async () => {
  const f = fixture();
  try {
    mode(f, 'never');
    f.state.readBack = (marker, nth) => (marker === 's3' && nth <= 2 ? 'verifying' : 'verified');
    const id = await f.plan(ids);
    const job = (await f.alice({action: 'run_background', id})).background.job_id;
    await assert.rejects(
      turn(f, job),
      e => e.code === 'CAMPAIGN_RUN_CONTINUES' && e.details.retry_after_ms >= 1000 && e.retryable === true,
    );
    const done = await turn(f, job);
    assert.equal(done.stopped, 'complete', JSON.stringify(done));
    assert.deepEqual(writes(f), ids, 'no step was sent twice');
  } finally {
    f.store.close();
  }
});

test('the owner’s write pause ends a turn before the next write: the job waits and sends nothing while it lasts', async () => {
  const f = fixture();
  try {
    mode(f, 'never');
    f.state.refuse.s2 = {code: 'WRITES_PAUSED', details: {submission: 'not_sent'}};
    const id = await f.plan(ids);
    const job = (await f.alice({action: 'run_background', id})).background.job_id;
    await assert.rejects(turn(f, job), e => e.code === 'CAMPAIGN_RUN_CONTINUES');
    assert.deepEqual(writes(f), ['s1']);
    delete f.state.refuse.s2;
    assert.equal((await turn(f, job)).stopped, 'complete');
    assert.deepEqual(writes(f), ids);
  } finally {
    f.store.close();
  }
});

test('the person’s access ended (the worker’s check of the person fails): the job ends before it prepares anything', async () => {
  const f = fixture();
  try {
    mode(f, 'never');
    const id = await f.plan(ids);
    const job = (await f.alice({action: 'run_background', id})).background.job_id;
    const ended = () => {
      throw Object.assign(new Error('Workspace access changed.'), {code: 'MEMBERSHIP_REVOKED'});
    };
    await assert.rejects(turn(f, job, ended), e => e.code === 'MEMBERSHIP_REVOKED');
    assert.deepEqual(writes(f), []);
    assert.equal(f.state.prepares.length, 0);
  } finally {
    f.store.close();
  }
});
test('a step the run skipped as unchanged counts as settled in the job’s progress and its summary', async () => {
  const f = fixture();
  try {
    mode(f, 'never');
    const id = await f.plan(ids);
    const job = queue(f, id);
    const plan = f.stored(id);
    plan.steps[0].status = 'skipped_unchanged';
    plan.steps[1].status = 'verified_with_acceptance';
    f.store.putDocument(tenantId, 'campaign_run', id, plan);
    assert.deepEqual(backgroundRunProgress(f.store, tenantId, f.store.job(tenantId, job)), {
      state: 'queued',
      done: 2,
      total: 3,
    });
  } finally {
    f.store.close();
  }
});
