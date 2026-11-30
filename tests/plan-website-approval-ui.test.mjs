import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';

/** r25-m5-planapproval: the plan page names what a website approval of the plan also covers; a plan that needs none shows nothing new. */
function page(summary) {
  const nodes = new Map(),
    node = id => {
      if (!nodes.has(id)) nodes.set(id, {checked: false, innerHTML: '', attributes: {}});
      return nodes.get(id);
    };
  const context = createContext({
    document: {addEventListener() {}},
    $: node,
    Object,
    Date,
    JSON,
    encodeURIComponent,
    esc: value =>
      String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;'),
    badge: value => String(value),
    date: String,
    blank: String,
    recordDetails: () => '',
    workspaceBind() {},
    workspaceCall: async () => ({}),
  });
  const run = source => new Script(source).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  run(readFileSync('web/campaign-workflows.js', 'utf8'));
  context.summary = summary;
  return run('approvalView(summary)');
}
const base = {
  plan_hash: 'h',
  covers: 'Exact steps',
  spend_steps: ['squad_1', 'squad_2'],
  steps: [{id: 'squad_1', action: 'x', gateway: 'g', account_id: '1', spend_effect: true}],
};

test('the plan page says which steps one website approval also approves', () => {
  const html = page({
    ...base,
    website_approval: {
      required: true,
      mode: 'website_approval',
      covers: {spend_steps: 2, destructive_steps: 1},
      not_covered: ['cap_override'],
    },
  });
  assert.match(html, /data-website-approval/);
  assert.match(html, /This also approves, for the AMCP website, the 3 steps listed/);
  assert.match(html, /beyond an owner cap/i);
});

test('a plan that needs no website approval shows no such line', () => {
  assert.doesNotMatch(page(base), /data-website-approval/);
});
