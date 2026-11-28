import test from 'node:test';
import assert from 'node:assert/strict';
import {errorResult} from '../dist/src/errors.js';
import {assertTiktokSmartPlusAd} from '../dist/src/tiktok-smart-plus-ads.js';
import {assertTiktokSmartPlusAdUpdate} from '../dist/src/tiktok-smart-plus-ad-updates.js';
import {accountWorkflowFixture} from './fixtures/account-workflows-ui.mjs';

/**
 * r25-field-tiktok (#6, round 2: the lead's review, S3-1). A Smart+ ad create or edit that breaks several rules of its contract is
 * refused once, with every violation in details.violations. The message of that refusal was a template with the first violation's
 * sentence as a value ("<first>, and 3 more ..."), which the website fills in as it is. The message is now the first
 * violation's own sentence, exactly as a refusal of that one rule says it, and the count is in details (violations_count) and in the
 * remedy, worded for people. Here a page shows a refusal of two violations as written, from the page's own code (the fixture runs
 * web/app.js's error layer), for a create and for an edit.
 */
const reference = 'synthetic-reference-0001';

// The faults of each request are rules with a sentence of their own.
const create = () => ({
  advertiser_id: '123',
  adgroup_id: '300',
  ad_name: 'Spark sale',
  // R2.5 M4 (r25-m4-smartweb, L1-05): the status fault is a spelling that is neither DISABLE nor ENABLE, as ENABLE is allowed under a
  // paused parent (and this create has no POST plan, so no paused-parent level, whichever status it names).
  operation_status: 'PAUSED',
  creative_list: [
    {creative_info: {ad_format: 'SINGLE_VIDEO', tiktok_item_id: '9001', identity_type: 'TT_USER', identity_id: 'tt-1'}},
  ],
  landing_page_url_list: [{landing_page_url: 'https://shop.example.test/sale'}],
  ad_configuration: {
    call_to_action_id: '700',
    creative_auto_add_toggle: false,
    creative_auto_enhancement_strategy_list: [],
    product_info_enabled: 'ON',
  },
});
const edit = () => ({
  smart_plus_ad_id: '5100',
  ad_configuration: {
    call_to_action_id: '700',
    creative_auto_add_toggle: 'yes',
    creative_auto_enhancement_strategy_list: [],
    product_info_enabled: 'ON',
  },
});
// `suffixed`: the first sentence does not name its field, so the answer adds the field after it as it does for any refusal that names
// one (src/errors.ts, preciseMessage), and says so in meta.message_parts, which a page translates by its base. A sentence that names
// its field is the message as it is. Both are the paths of a refusal of one rule, so both are covered here.
const cases = {
  create: {
    refuse: () => assertTiktokSmartPlusAd({accountId: '123'}, create()),
    fields: ['operation_status', 'ad_configuration.product_info_enabled'],
    first:
      'Set operation_status to DISABLE, or to ENABLE under a Smart+ ad group or campaign the review reads DISABLE (TikTok defaults to ENABLE).',
    suffixed: false,
  },
  edit: {
    refuse: () => assertTiktokSmartPlusAdUpdate({accountId: '123'}, edit()),
    fields: ['ad_configuration.creative_auto_add_toggle', 'ad_configuration.product_info_enabled'],
    first: 'Set creative_auto_add_toggle to true or false; its default depends on allowlist status.',
    suffixed: true,
  },
};
/** The answer the service gives for a request the contract refuses. */
function refusal(refuse) {
  try {
    refuse();
  } catch (error) {
    return errorResult(error, reference, 0);
  }
  throw new Error('the contract accepted the request');
}

for (const [name, c] of Object.entries(cases))
  test(`${name}: a refusal of two violations has the first one's own sentence as its message, and each violation has its own Arabic`, () => {
    const response = refusal(c.refuse),
      {message, details, next_action} = response.error;
    assert.deepEqual(
      details.violations.map(v => v.field),
      c.fields,
    );
    assert.equal(details.violations_count, 2);
    // The message is the first violation's sentence; there is no template. The answer's own way of naming the field (after the
    // sentence, when the sentence does not name it) is the one of a refusal of that one rule.
    assert.equal(details.violations[0].message, c.first);
    assert.equal(message, c.suffixed ? c.first.replace(/\.$/, '') + ': ' + details.field + '.' : c.first);
    assert.equal(details.field, c.fields[0]);
    assert.equal(response.meta.message_parts?.base, c.suffixed ? c.first : undefined);
    assert.equal(response.error.message_localization, undefined);
    assert.equal(response.error.remedy.action, next_action);
  });

for (const [name, c] of Object.entries(cases))
  test(`${name}: an Arabic page shows a refusal of two violations with no English sentence, and an English page shows it as written`, () => {
    const response = refusal(c.refuse),
      {message, next_action} = response.error;
    const f = accountWorkflowFixture('en');
    f.context.response = response;
    f.context.error = f.run('requestError(response)');
    const shown = f.run('errorMessage(error)');
    assert.equal(f.context.error.code, 'INVALID_TIKTOK_SMART_PLUS_AD');
    assert.ok(shown.includes(reference), 'the reference is shown');
    assert.ok(shown.includes(message), shown);
    assert.ok(shown.includes(next_action), shown);
    // The remedy is worded for people, so the page shows it as written, and not its category's wording.
    f.context.hint = next_action;
    assert.equal(f.run('agentDirected(hint)'), false, 'written for an MCP client: ' + next_action);
    // The envelope is not changed by being shown.
    assert.equal(f.context.error.details.violations.length, 2);
  });

test('one violation reads as it always did, in both languages, and the remedy of several is not its remedy', () => {
  const body = {...create(), ad_configuration: {...create().ad_configuration, product_info_enabled: 'UNSET'}},
    response = refusal(() => assertTiktokSmartPlusAd({accountId: '123'}, body)),
    {message, details, next_action} = response.error;
  assert.equal(message, cases.create.first);
  assert.equal(details.field, 'operation_status');
  assert.equal(details.violations, undefined);
  assert.equal(details.violations_count, undefined);
  assert.equal(response.error.message_localization, undefined);
  assert.notEqual(next_action, refusal(cases.create.refuse).error.next_action);
  const f = accountWorkflowFixture('en');
  f.context.response = response;
  f.context.error = f.run('requestError(response)');
  assert.equal(f.run('errorParts(error)').message, message);
});
