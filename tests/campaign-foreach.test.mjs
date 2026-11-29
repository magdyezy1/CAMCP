import test from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {
  SNAP,
  fixture as snapchatPlan,
  campaignStep,
  createPlan,
  squadPlan,
} from '../dist/tests/snapchat-plan-fixture.js';

/** r25-m5-engine: `foreach` makes one literal step per entry at create; the stored plan never holds it. Synthetic Snapchat fixture. */
const entry = (n, extra = {}) => ({account_id: 'acct1', connection_id: SNAP, vars: {n: String(n)}, ...extra});
const template = (id = 'camp', extra = {}) => {
  const step = campaignStep(id, extra);
  step.arguments.payload.campaigns[0].name = 'AMCP foreach {{each.n}}';
  return step;
};
const steps = async (f, input) => {
  const made = await createPlan(f, input.steps, input.extra ?? {});
  return made;
};

test('20 entries make 20 literal steps camp-1..camp-20, each with its own account and filled variable', async () => {
  const f = snapchatPlan();
  try {
    const made = await steps(f, {steps: [{...template(), foreach: Array.from({length: 20}, (_, i) => entry(i + 1))}]});
    assert.equal(made.success, true, JSON.stringify(made).slice(0, 600));
    const stored = f.store.document('snap-plan', 'campaign_run', made.data.id);
    assert.deepEqual(
      stored.steps.map(s => s.id),
      Array.from({length: 20}, (_, i) => 'camp-' + (i + 1)),
    );
    assert.equal(stored.steps[6].arguments.payload.campaigns[0].name, 'AMCP foreach 7');
    assert.equal(stored.steps[6].account_id, 'acct1');
    assert.ok(
      stored.steps.every(s => s.foreach === undefined),
      'foreach is never stored',
    );
  } finally {
    f.close();
  }
});

test('depends_on maps entry to entry between foreach steps; a plain step stays as named', async () => {
  const f = snapchatPlan();
  try {
    const each = [entry(1), entry(2), entry(3)],
      made = await steps(f, {
        steps: [
          campaignStep('base'),
          {...template('a'), foreach: each, depends_on: ['base']},
          {...template('b'), foreach: each, depends_on: ['a']},
        ],
      });
    assert.equal(made.success, true, JSON.stringify(made).slice(0, 600));
    const stored = f.store.document('snap-plan', 'campaign_run', made.data.id);
    assert.deepEqual(
      stored.steps.map(s => [s.id, s.depends_on]),
      [
        ['base', []],
        ['a-1', ['base']],
        ['a-2', ['base']],
        ['a-3', ['base']],
        ['b-1', ['a-1']],
        ['b-2', ['a-2']],
        ['b-3', ['a-3']],
      ],
    );
  } finally {
    f.close();
  }
});

test('a $ref to a foreach step of the same length follows the entry', async () => {
  const f = snapchatPlan();
  try {
    const each = [entry(1), entry(2)],
      child = {
        ...template('b'),
        foreach: each,
        depends_on: ['a'],
        arguments: {
          action: 'snapchat_campaign_create',
          payload: {campaigns: [{name: {$ref: 'a#/data/campaigns/0/campaign/id'}}]},
        },
      },
      made = await steps(f, {steps: [{...template('a'), foreach: each}, child]});
    assert.equal(made.success, true, JSON.stringify(made).slice(0, 600));
    const stored = f.store.document('snap-plan', 'campaign_run', made.data.id);
    assert.equal(stored.steps[3].arguments.payload.campaigns[0].name.$ref, 'a-2#/data/campaigns/0/campaign/id');
  } finally {
    f.close();
  }
});

test('foreach lists of different lengths cannot depend on each other', async () => {
  const f = snapchatPlan();
  try {
    const made = await steps(f, {
      steps: [
        {...template('a'), foreach: [entry(1), entry(2)]},
        {...template('b'), foreach: [entry(1), entry(2), entry(3)], depends_on: ['a']},
      ],
    });
    assertRefused(made, 'INVALID_ARGUMENT');
    assert.match(made.error.message, /same number|different/i);
  } finally {
    f.close();
  }
});

test('an entry without account_id or connection_id is refused', async () => {
  const f = snapchatPlan();
  try {
    for (const bad of [{connection_id: SNAP}, {account_id: 'acct1'}]) {
      const made = await steps(f, {steps: [{...template(), foreach: [bad]}]});
      assertRefused(made, 'INVALID_ARGUMENT');
      assert.match(made.error.message, /account_id|connection_id/);
    }
  } finally {
    f.close();
  }
});

test('{{each.x}} is filled from vars and an unknown name is refused', async () => {
  const f = snapchatPlan();
  try {
    const step = template();
    step.arguments.payload.campaigns[0].name = 'AMCP {{each.missing}}';
    assertRefused(await steps(f, {steps: [{...step, foreach: [entry(1)]}]}), 'INVALID_ARGUMENT');
  } finally {
    f.close();
  }
});

test('a credential-looking name in vars is refused (noSecrets)', async () => {
  const f = snapchatPlan();
  try {
    const made = await steps(f, {
      steps: [{...template(), foreach: [entry(1, {vars: {n: '1', access_token: 'synthetic'}})]}],
    });
    assert.equal(made.success, false, JSON.stringify(made).slice(0, 400));
  } finally {
    f.close();
  }
});

test('more than 200 steps after expansion are refused, naming the count and the limit', async () => {
  const f = snapchatPlan();
  try {
    const made = await steps(f, {
      steps: [
        {...template('a'), foreach: Array.from({length: 150}, (_, i) => entry(i))},
        {...template('b'), foreach: Array.from({length: 51}, (_, i) => entry(i))},
      ],
    });
    assertRefused(made, 'INVALID_ARGUMENT');
    assert.equal(made.error.details.steps, 201);
    assert.equal(made.error.details.limit, 200);
    const empty = await steps(f, {steps: [{...template(), foreach: []}]});
    assertRefused(empty, 'INVALID_ARGUMENT');
  } finally {
    f.close();
  }
});

test('a plan without foreach keeps the plan_hash and the summary_hash it had at the base', async () => {
  const f = snapchatPlan();
  try {
    const made = await createPlan(f, squadPlan(3));
    assert.equal(made.data.plan_hash, '424a1780b81d50fc3485e30bac6a4f34b55187420757e0e82a3edcb14fa1e608');
    const shown = await f.call('amcp_campaign', {action: 'approval_summary', id: made.data.id});
    assert.equal(shown.data.approval.summary_hash, 'ffffdf54c56157c817bc4a51eea58cd69e135395c09b336b36f42ed7a779e703');
  } finally {
    f.close();
  }
});
