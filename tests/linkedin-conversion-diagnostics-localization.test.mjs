// always-run: the LinkedIn hint pin is counted from the src/ sources
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parsers} from 'prettier/plugins/babel';
import {inspectMeasurementFailures, sharedRecoveryHints} from './helpers/source-inspectors.mjs';
import {MirrorError, errorResult} from '../dist/src/errors.js';
import {accountWorkflowFixture} from './fixtures/account-workflows-ui.mjs';
import {assertWebsiteRemedy} from './fixtures/website-remedy.mjs';
const file = 'src/linkedin-conversion-evidence.ts',
  source = readFileSync(file, 'utf8');
test('LinkedIn conversion failure selector owns only exact source helpers and literal diagnostic positions', () => {
  const sample =
    "bad('Owned scope.','INSUFFICIENT_SCOPE');invalid('Owned evidence.');bad(native.message??'Unselected fallback.','NATIVE_CODE');invalid(native.error.message);new MirrorError('NATIVE_CODE','Unselected native reason.');const data={conversionMethod:'CONVERSIONS_API',ownershipType:'OWNED',message:'Unselected field.'};";
  for (const name of [file, file.replaceAll('/', '\\')])
    assert.deepEqual([...inspectMeasurementFailures(sample, name)], ['Owned scope.', 'Owned evidence.']);
  for (const name of [
    'src/linkedin-evidence.ts',
    'tests/linkedin-conversion-evidence.ts',
    'src/other-linkedin-conversion-evidence.ts',
  ])
    assert.equal(inspectMeasurementFailures(sample, name).size, 0);
  const hints = sharedRecoveryHints(),
    inventoryHint = errorResult(new MirrorError('PORTFOLIO_INVALID_RESPONSE', 'Fixture'), 'ref', 0).error.next_action;
  // The shared inventory of tests/shared-recovery-localization.test.mjs (SEC-08, CMP-03 and ARC-01 added one remedy
  // each, PRV-06 four, owner decision P5 one, and CMP-03's Microsoft location lookup two): errorRemedy's in
  // src/errors.ts and the providers' remedy tables it consults first (ARC-04 stage C). Package mcp-surface (V2-MCP-06) adds
  // two: the remedies of MEDIA_REVIEW_REQUIRED, with and without the call it names. Package r25-hotfix item 1 adds one, in
  // TikTok's own table: the remedy of a report whose page counts the check refused. Item 2 adds one, in src/errors.ts: the
  // remedy of a provider response that does not match the pinned contract of its route. Package r25-m0-errors (Round 2.5,
  // M0) adds six: the next steps of CAPABILITY_ACCOUNT_UNAVAILABLE's four causes that had none of their own (LEAD-01), of
  // the health refusal (LEAD-03) and of a write the provider throttled after it was sent (L3-02), as the shared inventory
  // counts them. Merge r25-m0-merge: the hotfix's pin (171 on its own base) and the errors package's (175) both started
  // from 169 and add different hints, so the merged count is measured, not either pin: 169 + 2 + 6 = 177.
  // Package r25-m0-live (Round 2.5) adds two: LinkedIn's
  // remedy for an empty analytics answer (item 3, src/linkedin-remedies.ts) and the remedy of an account ID the request names twice,
  // differently (item 4, src/errors.ts): 171. Its review fix S2-1 adds one more, in TikTok's own table (src/tiktok-remedies.ts): the
  // remedy of a report whose page counts the check refused, worded for people (the one r25-hotfix item 1 declares for MCP clients): 172.
  // Merge r25-m0-merge, live on the 177 above: the hotfix and live declare that same TikTok remedy and it is one hint (live's
  // wording wins, the lead's decision of 2026-11-15), so live adds LinkedIn's remedy and the account-conflict remedy on top of
  // the hotfix and errors; the merged count is measured by this test's own inspector, not either pin: 177 + 2 = 179.
  // Package r25-m1-diff (Round 2.5, M1: L5-04, T2) adds one in src/errors.ts: the remedy of the refusal of a review's state
  // check (STATE_CHANGED with the two hashes and the changed fields), whose next step is the same sentence, so it is one
  // hint: 180 in all, on its own base (the pin of tests/shared-recovery-localization.test.mjs moved with it). Lead review S2-2
  // adds one more: the remedy of the same check refused after a claim (a media resume), 181 in all.
  // Package r12-fix (item 3, V2-RPT-05) declares five remedies in the providers' own tables, none in src/errors.ts: Snapchat's four for
  // a stats answer whose timestamp AMCP refused (src/snapchat-remedies.ts) and X's one for an entity whose parent is in neither
  // list (src/x-remedies.ts): 179 + 5 = 184, as tests/shared-recovery-localization.test.mjs counts them.
  // Merge r25-m1-merge, merge 3: r12-fix (184 on its own base of 179) on the diff package's 181. They add different hints, so no
  // package's own pin is the merged count; the merged count is measured by this test's own inspector, not either pin:
  // 179 + 2 (diff) + 5 (r12-fix) = 186, and 185 without the inventory hint.
  // Package r25-m2-reconcile's rework (lead review S3-5) adds three in src/errors.ts, none in a provider's table: the remedies of
  // DUPLICATE_OF_UNCERTAIN_WRITE (one for a create AMCP can look up, one for a create it cannot) and of DUPLICATE_OF_COMPLETED_WRITE,
  // three different sentences: 186 + 3 = 189 in all, 188 without the inventory hint.
  // Package r25-m2-refusal (Round 2.5, M2: L1-08) declares one remedy in TikTok's own table (src/tiktok-remedies.ts), the one of a
  // parameter refusal TikTok declared in an HTTP 200 answer, which AMCP rejects: 186 + 1 = 187, and 186 without the inventory hint.
  // Merge r25-m2-merge, merge 2: refusal (187 on its own base of 186) on reconcile's 189. They add different hints (reconcile's three
  // are in src/errors.ts, refusal's one in TikTok's own table), so no package's own pin is the merged count; the merged count is
  // measured by this test's own inspector: 186 + 3 (reconcile) + 1 (refusal) = 190 in all, and 189 without the inventory hint.
  // Package r12-gpreview (item 3) adds one in src/errors.ts: the remedy of a write whose provider answer did not match what AMCP
  // reviewed (WRITE_PARTIAL_OR_FAILED with native_response_valid false), as tests/shared-recovery-localization.test.mjs counts it:
  // 187 in all, and 186 without the inventory hint, on its own base.
  // Merge r25-m2-merge, merge 3: gpreview (187 on its own base of 186) on the 190 above. Its one hint is in src/errors.ts and no other
  // package adds it, so the merged count is measured by this test's own inspector, not either pin: 186 + 3 (reconcile) + 1 (refusal)
  // + 1 (gpreview) = 191 in all, and 190 without the inventory hint.
  // Package r25-m3-pmax (Round 2.5, M3: L2-07) declares four remedies in Google's own table (src/google-remedies.ts) and none in
  // src/errors.ts, as tests/shared-recovery-localization.test.mjs counts them: 191 + 4 = 195 in all, and 194 without the inventory
  // hint, on its own base. A merge with another package that declares remedies measures the merged count; it does not add pins.
  // Package r25-m3-trees (Round 2.5, M3, item 9) declares six remedies in Google's own table (src/google-remedies.ts), as
  // tests/shared-recovery-localization.test.mjs counts them: 191 + 6 = 197 in all, and 196 without the inventory hint.
  // Round 2 (lead review of r25-m3-trees), S3-4: one more rule in Google's own table, as tests/shared-recovery-localization.test.mjs counts
  // it: 197 + 1 = 198 in all, and 197 without the inventory hint.
  // Merge r25-m3-merge, merge 3: r25-m3-trees (198 in all and 197 without the inventory hint on its own base of 191 and 190) on the 195
  // above. pmax and trees declare different remedies, so the merged count is measured by this test's own inspector, not either pin:
  // 191 + 4 (pmax) + 7 (trees) = 202 in all, and 201 without the inventory hint.
  // Package r25-field-tiktok (round 2, the lead's review S3-1) declares one remedy in TikTok's own table (src/tiktok-remedies.ts): the
  // one of a Smart+ ad create or edit that breaks several rules, as tests/shared-recovery-localization.test.mjs counts it: 191 + 1 = 192
  // in all, and 191 without the inventory hint.
  // Merge r25-m3-merge, merge 7: r25-field-tiktok (192 in all and 191 without the inventory hint on its own base of 191 and 190) on the
  // 202 above. tiktok declares one remedy in its own table and the Google ones are other codes, so the merged count is measured by this
  // test's own inspector, not either pin: 191 + 4 (pmax) + 7 (trees) + 1 (tiktok) = 203 in all, and 202 without the inventory hint.
  // Package r25-media-drive-large (item 2) adds three in src/errors.ts, the next steps of a public Drive download refused because the
  // file is not shared, because Google limits its downloads and because Google flagged it (as tests/shared-recovery-localization.test.mjs
  // counts them): 194 in all, and 193 without the inventory hint.
  // Merge r25-m3-merge, merge 8: r25-media-drive-large (194 in all and 193 without the inventory hint on its own base of 191 and 190) on
  // the 203 above. media's three remedies are in src/errors.ts and no other package adds one there, so the merged count is measured by
  // this test's own inspector, not either pin: 191 + 4 (pmax) + 7 (trees) + 1 (tiktok) + 3 (media) = 206 in all, and 205 without the
  // inventory hint.
  // Package r25-field2-google (G3) adds one in src/errors.ts (familyRemedy): the next step of a *_STATE_UNVERIFIED refusal whose
  // details.reason is goal_graph_rule, as tests/shared-recovery-localization.test.mjs counts it. Measured by this test's own inspector
  // on its own base (lead review S2-1, which found this pin left behind): 206 + 1 = 207 in all, and 206 without the inventory hint.
  // Package r25-m4-smartedits (item 3) declares one more remedy in TikTok's own table (src/tiktok-remedies.ts), the one of a Smart+ ad edit whose
  // ad_configuration_patch AMCP merged, as tests/shared-recovery-localization.test.mjs counts it: 206 + 1 = 207 in all, and 206 without the inventory hint.
  // Merge r25-m4a-merge, merge 4: r25-m4-smartedits (207 in all and 206 without the inventory hint on its own base of 206 and 205) on the 207 and 206 above. smartedits' remedy (TikTok's own table) and field2-google's (src/errors.ts) are two different hints, so the merged count is measured by this test's own inspector, not either pin: 206 + 1 (field2-google) + 1 (smartedits) = 208 in all, and 207 without the inventory hint.
  // Package r25-field2-access (B3) adds one in src/errors.ts (reviewRemedy): the next step of GTM_ACCOUNT_NOT_CONNECTED, as
  // tests/shared-recovery-localization.test.mjs counts it: 207 + 1 = 208 in all, and 207 without the inventory hint.
  // Merge r25-m4a-merge, merge 8: r25-field2-access (208 in all and 207 without the inventory hint on its own base of 207 and 206) on the 208 and 207 above. field2-access's remedy (src/errors.ts) and smartedits' (TikTok's own table) are two different hints, so, measured with this test's own inspector: 208 + 1 = 209 in all, and 208 without the inventory hint.
  // Package r25-field3-errors (AMCP-03) adds one in src/errors.ts (reviewRemedy): the next step of PROVIDER_VALIDATION_FAILED, as
  // tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector (the full selection of the package found
  // this pin left behind): 209 + 1 = 210 in all, and 209 without the inventory hint. Whoever merges it adds its hint.
  // Package r25-field3-approvals (M5-b) adds one in src/errors.ts (familyRemedy): the next step of PLAN_PREFLIGHT_BLOCKED, the refusal a blocked plan's
  // approve and approval_summary carry beside the blocked view, as tests/shared-recovery-localization.test.mjs counts it. The PLAN_CHANGED remedy it
  // reworded (it names approval_summary now) is renamed in place and does not move the count. Measured with this test's own inspector, on this
  // package's own base of 209 and 208: 209 + 1 = 210 in all, and 208 + 1 = 209 without the inventory hint.
  // Merge r25-field3-merge, merge 3: r25-field3-approvals (210 in all and 209 without the inventory hint on its own base of 209 and 208) on the 210 and 209 above (errors). errors' remedy (PROVIDER_VALIDATION_FAILED, reviewRemedy) and approvals' (PLAN_PREFLIGHT_BLOCKED, familyRemedy) are two different hints in src/errors.ts, so, measured with this test's own inspector, not summed: 210 + 1 = 211 in all, and 210 without the inventory hint.
  // Package r25-field3-livefix (item 7) adds one in src/errors.ts (reviewRemedy): the allowlist remedy of a refusal of the app_eligibility layer (TikTok's code 40118, and its
  // code 40002 with the message that the account has no access to a Search campaign type), as tests/shared-recovery-localization.test.mjs counts it: 209 + 1 = 210 in all, and 209
  // without the inventory hint. Its item 8 adds one more in src/errors.ts (reviewRemedy): the remedy of a Smart+ object that is deleted or sits under a deleted campaign or ad group
  // (STATE_TARGET_MISMATCH with details.blocked_by): 210 + 1 = 211 in all, and 210 without the inventory hint. None in a provider's table.
  // Merge r25-field3-merge, merge 5: r25-field3-livefix (211 in all and 210 without the inventory hint on its own base of 209 and 208: two remedies, both in src/errors.ts) on the 211 and 210 above (errors and approvals), two different hints from theirs. Measured with this test's own inspector, not summed: 211 + 2 = 213 in all, and 212 without the inventory hint.
  // Package r25-field3-errors, third follow-up (P2 and C1) adds one more in src/errors.ts (reviewRemedy): the next step of REVIEW_RETIRED, as
  // tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 210 + 1 = 211 in all, and 210 without the
  // inventory hint. Whoever merges it adds its hint.
  // Merge r25-field3-merge, merge 10: r25-field3-errors, the delta above 0a17c731 (211 in all and 210 without the inventory hint at a53d2baa on its own base of 210 and 209: one more remedy, REVIEW_RETIRED's in reviewRemedy) on the 213 and 212 above. The fourth follow-up adds no remedy. A different hint from every one above, so, measured with this test's own inspector, not summed: 213 + 1 = 214 in all, and 213 without the inventory hint.
  // r25-field3-merge, the review fixes commit (the part-1 review's S3-1) adds one more in src/errors.ts (reviewRemedy): the next step of an allowlist refusal that names the
  // feature it is about, as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 214 + 1 = 215 in all, and 213 + 1 = 214 without the
  // inventory hint.
  // r25-mf-groups (audit of 2026-11-25, finding 3): one more remedy in src/errors.ts (workflowRemedy), the next step of the STATE_BUSY of a write group that another call is
  // sending, as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 215 + 1 = 216 in all, and 214 + 1 = 215 without the inventory hint.
  // r25-mf-groups, the Opus review (S3-2): one more remedy in src/errors.ts, the next step of a DUPLICATE_OF_COMPLETED_WRITE whose twin was answered in part, as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 216 + 1 = 217 in all, and 215 + 1 = 216 without the inventory hint.
  // Package r25-fr-meta-reads (D6) adds one in src/errors.ts (workspaceRemedy): the next step of an unknown name that nothing in the catalog is close to
  // (details.nothing_similar), as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 217 + 1 = 218 in all, and 216 + 1 = 217
  // without the inventory hint.
  // Package r25-fr-gleft (L1) adds two remedies to Google's own table (src/google-remedies.ts), as tests/shared-recovery-localization.test.mjs counts them. Measured with this test's own inspector: 218 + 2 = 220 in all, and 217 + 2 = 219 without the inventory hint.
  // Package r25-ask-mode-hints adds one in src/errors.ts (reviewRemedy): the remedy of TikTok's code 40001 "advertiser does not grant you <route> permission", as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 220 + 1 = 221 in all, and 219 + 1 = 220 without the inventory hint.
  // Package r25-askmode-parity (a6176d16, merged before this gate) adds one in src/errors.ts (reviewRemedy): the remedy of REVIEW_CHANGED with details.reason approval_rules_changed ("What this review needs changed after it was prepared (details.flag)"). r25-gatefix moved the pin: 221 + 1 = 222 in all, 221 without the inventory hint.
  // Package r25-auto-meta-snap (2026-12-01) adds one remedy to Meta's own table (src/meta-remedies.ts): the one rule of the four META_*_CHOICE_REQUIRED refusals, as tests/shared-recovery-localization.test.mjs counts it. The package moved that pin and left this one; gate 17 (r25-frictions-batch-17) found it. Measured with this test's own inspector: 222 + 1 = 223 in all, 221 + 1 = 222 without the inventory hint.
  // Package r25-auto-tiktok (2026-12-02) adds one remedy to TikTok's own table (src/tiktok-remedies.ts): the one rule of the four TIKTOK_*_CHOICE_REQUIRED refusals, as
  // tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 223 + 1 = 224 in all, 222 + 1 = 223 without the inventory hint.
  // Package r25-auto-xrg (2026-12-02) adds one remedy to each of three provider tables (src/reddit-remedies.ts, src/x-remedies.ts, src/google-remedies.ts): the one rule of the
  // choice refusals of each (REDDIT_PROFILE_*, REDDIT_PIXEL_*; X_FUNDING_INSTRUMENT_*, X_PROMOTABLE_USER_*, X_WEBSITE_TAG_*; GOOGLE_MERCHANT_CENTER_*
  // _CHOICE_REQUIRED), as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 224 + 3 = 227 in all, 223 + 3 = 226 without the inventory hint.
  // Package r25-auto-finish (2026-12-02) adds one remedy to LinkedIn's own table (src/linkedin-remedies.ts): the one of LINKEDIN_LEAD_FORM_CHOICE_REQUIRED, as
  // tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 227 + 1 = 228 in all, 226 + 1 = 227 without the inventory hint.
  // Package r25-bind-panel (2026-12-02) adds two hints (TikTok's rule for a rejected catalog create with code 40002, and the next step of LinkedIn's two binding refusals in
  // src/errors.ts), as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 228 + 2 = 230 in all, 227 + 2 = 229 without the inventory hint.
  // Package r25-restate-first (2026-12-02) adds one remedy to TikTok's own table (src/tiktok-remedies.ts): the one rule of an edit that asks for something no argument can
  // change, as tests/shared-recovery-localization.test.mjs counts it. Measured with this test's own inspector: 230 + 1 = 231 in all, 229 + 1 = 230 without the inventory hint.
  // Package r25-name-uniqueness (2026-12-04) adds two hints to src/errors.ts (NAME_ALREADY_USED, and STATE_CHANGED with details.reason name_taken): 231 + 2 = 233 in all, 230 + 2 = 232 without the inventory hint.
  // Package r25-billing-remedy (2026-12-05) adds three hints to src/errors.ts (the billing refusal, in three sentences): 233 + 3 = 236 in all, 232 + 3 = 235 without the inventory hint.
  // Package r25-tiktok-error-truths (2026-12-06) adds one hint to src/errors.ts (the allowlist-only refusal of code 40002): 236 + 1 = 237 in all, 236 without the inventory hint.
  // Package r25-snap-profile (2026-12-07) adds one remedy to Snapchat's own table (SNAPCHAT_PROFILE_CHOICE_REQUIRED): 237 + 1 = 238 in all, 237 without the inventory hint.
  // Package r25-remedy-class (2026-12-07) adds eight hints (seven in src/errors.ts, one in LinkedIn's table): 238 + 8 = 246 in all, 237 + 8 = 245 without the inventory hint.
  // Package r25-provider-param-remedy (2026-12-07) adds two hints to src/errors.ts (the documented invalid-parameter refusal, in two sentences): 246 + 2 = 248 in all, 247 without the inventory hint.
  // Package r25-meta-build-frictions (2026-12-07) adds one remedy to Meta's own table (META_PROMOTED_OBJECT_INVALID): 248 + 1 = 249 in all, 247 + 1 = 248 without the inventory hint.
  // Package r25-media-staging-2 (2026-12-07) adds one hint to src/errors.ts (a temporary Drive or link download refusal, which never suggests sharing): 249 + 1 = 250 in all, 248 + 1 = 249 without the inventory hint.
  // Package r25-pixel-ownership (2026-12-08) adds two remedies, one to TikTok's own table (src/tiktok-remedies.ts: TIKTOK_PIXEL_NOT_OWNED) and one to Meta's (src/meta-remedies.ts:
  // META_PIXEL_NOT_OWNED), none to src/errors.ts, as tests/shared-recovery-localization.test.mjs counts them: 250 + 2 = 252 in all, 249 + 2 = 251 without the inventory hint.
  // Package r25-m15-merchant-reads (2026-12-08) adds three remedies to Google Merchant Center's own table (src/google-merchant-remedies.ts), merged after pixel ownership:
  // 252 + 3 = 255 in all, 251 + 3 = 254 without the inventory hint.
  assert.equal(hints.size, 255);
  assert.ok(hints.has(inventoryHint));
  assert.equal([...hints].filter(hint => hint !== inventoryHint).length, 254);
});
test('the source holds exactly 26 LinkedIn authored conversion failures', () => {
  const failures = inspectMeasurementFailures(source, file);
  assert.equal(failures.size, 26);
});
test('all authored conversion diagnostics display as written, without altering codes, details, references or retry authority', () => {
  const values = [],
    walk = node => {
      if (!node || typeof node !== 'object') return;
      if (
        node.type === 'CallExpression' &&
        ['bad', 'invalid'].includes(node.callee?.name) &&
        node.arguments[0]?.type === 'StringLiteral'
      )
        values.push({
          message: node.arguments[0].value,
          code: node.callee.name === 'invalid' ? 'MEASUREMENT_EVIDENCE_INVALID' : node.arguments[1].value,
        });
      for (const [key, value] of Object.entries(node))
        if (!['loc', 'extra', 'comments', 'tokens'].includes(key))
          for (const child of Array.isArray(value) ? value : [value]) walk(child);
    };
  walk(parsers['babel-ts'].parse(source));
  assert.equal(new Set(values.map(v => v.message)).size, 26);
  const f = accountWorkflowFixture();
  for (const {message, code} of values) {
    const response = errorResult(
        new MirrorError(code, message, {
          account_id: '100',
          conversion_id: '9007199254740993',
          native_ownership: 'FUTURE_<img>',
        }),
        'synthetic-conversion-diagnostic-reference',
        0,
      ),
      original = JSON.stringify(response);
    assert.equal(response.error.remedy.mutation_retry_safe, false);
    f.context.response = response;
    const error = f.run('requestError(response)');
    assert.equal(error.message, message);
    assert.equal(error.code, code);
    assert.equal(error.details, response.error.details);
    f.context.error = error;
    const display = f.run('errorMessage(error)');
    assert.ok(display.includes(message));
    assert.ok(display.includes('synthetic-conversion-diagnostic-reference'));
    // WEB-03: a hint written for an MCP client gives way to the website's own wording.
    assertWebsiteRemedy(f, display, response.error.next_action, response.error.next_action);
    assert.equal(JSON.stringify(response), original);
  }
});
