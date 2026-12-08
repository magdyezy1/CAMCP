// always-run: the shared recovery hint counts come from the src/ sources
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  inspectSharedRecoveryHints,
  inspectGoogleCaptureRemedies,
  inspectProviderCaptureRemedies,
  inspectMeasurementRemedies,
  providerRemedyModules,
  sharedRecoveryHints,
} from './helpers/source-inspectors.mjs';
import {MirrorError, errorResult} from '../dist/src/errors.js';
import {accountWorkflowFixture} from './fixtures/account-workflows-ui.mjs';
import {assertWebsiteRemedy} from './fixtures/website-remedy.mjs';
const source = readFileSync('src/errors.ts', 'utf8'),
  // ARC-04 stage C: errorRemedy's hints and those of the providers' remedy tables it consults first.
  hints = sharedRecoveryHints();
test('shared recovery ownership includes only literal hints in the exact authored functions, the providers’ remedy tables and lookup positions', () => {
  // errorRemedy's shared rules sit in three functions it consults in order (ARC-04 stage C); workflowRemedy stands for
  // them here.
  const sample =
    "function familyRemedy(code){r('state','Owned family.');native.r('state','Native method.');r('state',native.message??'Native fallback.');} export function errorRemedy(e){const stateRead={STATE_TOO_LARGE:'Owned state.',NATIVE_CODE:native.message};const other={STATE_TOO_LARGE:'Other state.'};return {action:e.code==='CODE'?'Owned branch.':ready?'Owned nested branch.':native.message};} function workflowRemedy(e){if(e.code==='X')return {action:'Owned shared rule.'};} export function errorResult(e){const remediation={OWNER_REQUIRED:'Owned legacy hint.',NATIVE_CODE:native.message};return {message:'Unselected message.',details:{native:'Unselected detail.'}};} function other(){return {action:'Unrelated function.'};}";
  const expected = [
    'Owned family.',
    'Owned state.',
    'Owned branch.',
    'Owned nested branch.',
    'Owned shared rule.',
    'Owned legacy hint.',
  ];
  assert.deepEqual([...inspectSharedRecoveryHints(sample, 'src/errors.ts')], expected);
  assert.deepEqual([...inspectSharedRecoveryHints(sample, 'src\\errors.ts')], expected);
  for (const file of ['tests/errors.ts', 'src/native-errors.ts', 'src/errors-other.ts', 'src/meta-remedies-other.ts'])
    assert.equal(inspectSharedRecoveryHints(sample, file).size, 0);
  // A provider's remedy table: the action of every remedy it declares, whatever function it sits in.
  const table =
    "export const metaRemedies=[{codes:['META_X'],remedy:{category:'state',owner:'operator',action:'Owned provider remedy.',mutation_retry_safe:false}},{codes:['META_Y'],remedy:{category:'state',action:ready?'Owned branch two.':'Owned branch three.'}}]; const note={message:'Unselected message.'};";
  assert.deepEqual(
    [...inspectSharedRecoveryHints(table, 'src/meta-remedies.ts')],
    ['Owned provider remedy.', 'Owned branch two.', 'Owned branch three.'],
  );
  assert.ok(providerRemedyModules.includes('src/meta-remedies.ts'));
  // The inventory is the union of errorRemedy's and the tables', each hint once.
  const parts = ['src/errors.ts', ...providerRemedyModules].map(
    file => inspectSharedRecoveryHints(readFileSync(file, 'utf8'), file).size,
  );
  assert.equal(
    parts.reduce((a, b) => a + b, 0),
    hints.size,
  );
  assert.equal(inspectGoogleCaptureRemedies(source, 'src/errors.ts').size, 5);
  assert.equal(inspectProviderCaptureRemedies(source, 'src/errors.ts').size, 8);
  assert.equal(inspectMeasurementRemedies(source, 'src/errors.ts').size, 12);
});
test('all 255 shared recovery hints keep exact native tool fields and quantities', () => {
  // 163 since SEC-08 added ACCOUNT_SCOPE_RESTRICTED's remedy, CMP-03 added LOCATION_PARENT_NOT_PAUSED's remedy
  // (Microsoft location criteria of a campaign not paused), and PRV-06 added the REDDIT_PIXEL_NOT_IN_ACCOUNT,
  // SNAPCHAT_SEGMENT_UNAVAILABLE, META_ADVANTAGE_CREATIVE_CHOICE_REQUIRED and
  // META_ADVANTAGE_CREATIVE_FEATURE_UNAVAILABLE remedies; 164 since owner decision P5 added POLICY_CURRENCY_UNSET's;
  // 166 since CMP-03's Microsoft location lookup added two (MICROSOFT_LOCATIONS_UNPINNED, and one for an unreadable or
  // unavailable locations file); 167 since ARC-01 added the remedy of a provider parked by the owner
  // (GATEWAY_NOT_OFFERED with reason owner_parked: Criteo, WooCommerce). ARC-04 stage C moved 27 of them, the
  // providers' own, into their remedy tables (src/*-remedies.ts): 140 in src/errors.ts, the same 167 in all. Package mcp-surface
  // (V2-MCP-06) adds the two remedies of MEDIA_REVIEW_REQUIRED, with and without the call it names, to src/errors.ts: 142, 169 in all.
  // Package r25-hotfix item 1 adds the remedy of a TikTok report whose page counts the check refused, to TikTok's own table
  // (src/tiktok-remedies.ts): 142 in src/errors.ts, 170 in all. Item 2 adds the remedy of a provider response that does
  // not match the pinned contract of its route, to src/errors.ts: 143, 171 in all.
  // Package r25-m0-errors (Round 2.5, M0: LEAD-01) adds the next steps of CAPABILITY_ACCOUNT_UNAVAILABLE's five causes: the
  // one for an account no connection covers is CONNECTION_REQUIRED's sentence (one string), so four are new: 146, 173 in all
  // (on the integration's 142 and 169, before the hotfix).
  // Its LEAD-03 adds the next step of the refusal of workspace health (OWNER_REQUIRED with required_role "owner or
  // administrator"): 147, 174 in all.
  // Its L3-02 adds the next step of a write the provider throttled after it was sent (PLATFORM_RATE_LIMIT with the status
  // call of an uncertain write): 148, 175 in all.
  // Merge r25-m0-merge, with r25-hotfix (143 in src/errors.ts, 171 in all on its own base) and r25-m0-errors (148, 175): both
  // started from 142 and 169 and add different hints, so no package's own pin is the merged count. Measured on the merged tree
  // (the inspectors this test uses: sharedRecoveryHints and inspectSharedRecoveryHints over src/errors.ts): 142 + 1 (hotfix item
  // 2) + 6 (errors) = 149 in src/errors.ts, and 169 + 2 (hotfix) + 6 (errors) = 177 in all.
  // Package r25-m0-live (Round 2.5) adds LinkedIn's remedy for an empty analytics answer to its table (item 3, src/linkedin-remedies.ts)
  // and, to src/errors.ts, the remedy of an account ID the request names twice, differently (item 4): 143, 171 in all. Its review fix
  // S2-1 declares, in TikTok's own table (src/tiktok-remedies.ts), the remedy of a report whose page counts the check refused, worded
  // for people as r25-hotfix item 1 declared it for MCP clients: 143 in src/errors.ts, 172 in all (the LinkedIn remedy is reworded, not added).
  // Merge r25-m0-merge, live (143 in src/errors.ts and 172 in all on its own base of 142 and 169) on the 177 above: the hotfix and
  // live declare the same TikTok page-count remedy in TikTok's own table, live's wording wins (the lead's decision of 2026-11-15),
  // and it is one hint, not two. What live adds on top of the hotfix and errors is LinkedIn's remedy (+1, its own table) and the
  // account-conflict remedy (+1, src/errors.ts): 169 + 1 (hotfix, upstream response) + 1 (the TikTok remedy, once) + 6 (errors)
  // + 2 (live) = 179 in all, and 142 + 1 + 6 + 1 = 150 in src/errors.ts, as this test's own inspectors measure them on the
  // merged tree. (Live's note for the hotfix alone, 173 and 144, is this plus the errors package's six.)
  // Package r25-m1-diff (Round 2.5, M1: L5-04, T2) adds the remedy of the refusal of a review's state check (STATE_CHANGED with
  // the two hashes and the changed fields: nothing was sent, what to check, and that no flag skips the check) to src/errors.ts;
  // its next step is the same sentence, so it is one hint: 151 in src/errors.ts, 180 in all, on its own base.
  // Lead review S2-2 (r25-m1-diff) adds the remedy of the same check refused after a claim (a media resume: part of the upload
  // may have been sent, so check its status or receipt and never send it again blindly), again one hint: 152 in src/errors.ts,
  // 181 in all.
  // Package r12-fix (item 3, V2-RPT-05) declares five remedies in the providers' own tables, none in src/errors.ts: Snapchat's four
  // for a stats answer whose timestamp AMCP refused (one for each of the four timestamps it names, src/snapchat-remedies.ts) and
  // X's one for an entity whose parent is in neither list (src/x-remedies.ts): 179 + 5 = 184 in all, 150 in src/errors.ts.
  // Merge r25-m1-merge, merge 3: r12-fix (184 in all and 150 in src/errors.ts on its own base of 179 and 150) on the diff
  // package's 181 and 152. They add different hints (diff's two are in src/errors.ts, r12-fix's five in the providers' own
  // tables), so no package's own pin is the merged count. Measured on the merged tree (the inspectors this test uses:
  // sharedRecoveryHints and inspectSharedRecoveryHints over src/errors.ts): 179 + 2 (diff) + 5 (r12-fix) = 186 in all, and
  // 150 + 2 = 152 in src/errors.ts; 185 without the inventory hint.
  // Package r25-m2-reconcile's rework (lead review S3-5) adds three in src/errors.ts, none in a provider's table: the remedies of
  // DUPLICATE_OF_UNCERTAIN_WRITE (one for a create AMCP can look up, one for a create it cannot) and of DUPLICATE_OF_COMPLETED_WRITE,
  // three different sentences: 186 + 3 = 189 in all, 152 + 3 = 155 in src/errors.ts, and 188 without the inventory hint.
  // Package r25-m2-refusal (Round 2.5, M2: L1-08) declares one remedy in TikTok's own table (src/tiktok-remedies.ts), the one of a
  // parameter refusal TikTok declared in an HTTP 200 answer, which AMCP rejects, and none in src/errors.ts: 186 + 1 = 187 in all,
  // 152 in src/errors.ts, 186 without the inventory hint.
  // Merge r25-m2-merge, merge 2: refusal (187 in all and 152 in src/errors.ts on its own base of 186 and 152) on reconcile's 189 and 155.
  // They add different hints (reconcile's three in src/errors.ts, refusal's one in TikTok's own table), so no package's own pin is the
  // merged count. Measured on the merged tree (the inspectors this test uses: sharedRecoveryHints and inspectSharedRecoveryHints over
  // src/errors.ts): 186 + 3 (reconcile) + 1 (refusal) = 190 in all, 152 + 3 = 155 in src/errors.ts, and 189 without the inventory
  // hint.
  // Package r12-gpreview (item 3) adds the remedy of a write whose provider answer did not match what AMCP reviewed (WRITE_PARTIAL_OR_FAILED
  // with native_response_valid false: the provider's response did not match AMCP's contract for the route, a new request will not
  // help, report it) to src/errors.ts, next to the remedy of r25-hotfix item 2 that it follows: 153 in src/errors.ts, 187 in all, and
  // 186 without the inventory hint, on its own base.
  // Merge r25-m2-merge, merge 3: gpreview (187 in all and 153 in src/errors.ts on its own base of 186 and 152) on the 190 and 155 above.
  // Its one hint is in src/errors.ts and no other package adds it, so no package's own pin is the merged count. Measured on the merged
  // tree (the inspectors this test uses: sharedRecoveryHints and inspectSharedRecoveryHints over src/errors.ts): 186 + 3 (reconcile)
  // + 1 (refusal) + 1 (gpreview) = 191 in all, 152 + 3 + 1 = 156 in src/errors.ts, and 190 without the inventory hint.
  // Package r25-m3-pmax (Round 2.5, M3: L2-07) declares four remedies in Google's own table (src/google-remedies.ts) and none in
  // src/errors.ts: those of INVALID_ASSET_LINK, ASSET_TYPE_MISMATCH, PMAX_ASSET_MINIMUMS and PMAX_ASSET_TYPE_MISMATCH, four different
  // sentences: 191 + 4 = 195 in all, 156 in src/errors.ts, and 194 without the inventory hint, the number in the title above. A merge
  // with another package that declares remedies adds the packages' hints together: measure the merged count, do not add pins.
  // Package r25-m3-trees (Round 2.5, M3, item 9: L2-07) declares six remedies in Google's own table (src/google-remedies.ts), none in
  // src/errors.ts: the product tree refusals INVALID_LISTING_GROUP and INVALID_SHOPPING_LISTING_GROUP (one for a one-service review, one for a
  // build each) and TEMP_ID_CHAIN_TOO_LONG (one for a build's own limit, one for the other routes): 191 + 6 = 197 in all, 156 in
  // src/errors.ts, and 196 without the inventory hint, the number in the title above.
  // Round 2 (lead review of r25-m3-trees), S3-4: one more rule in Google's own table, for a tree review over 500 operations (a smaller
  // edit, neither a build nor a plan; src/google-remedies.ts): 197 + 1 = 198 in all, 156 in src/errors.ts, and 197 without the inventory
  // hint, the number in the title above.
  // Merge r25-m3-merge, merge 3: r25-m3-trees (198 in all and 156 in src/errors.ts on its own base of 191 and 156) on the 195 above.
  // pmax declares its four remedies and trees its seven in Google's own table (src/google-remedies.ts), none in src/errors.ts, and no
  // code is declared twice (the file merged with no marker), so, measured on the merged tree with this test's own inspectors: 191 + 4
  // (pmax) + 7 (trees) = 202 in all, 156 in src/errors.ts, and 201 without the inventory hint, the number in the title above.
  // Package r25-field-tiktok (round 2, the lead's review S3-1) adds the remedy of a Smart+ ad create or edit that breaks several rules
  // to TikTok's own table (src/tiktok-remedies.ts; the message of such a refusal is the first rule's sentence, and this remedy, the
  // next action, says there are more): 191 + 1 = 192 in all, 156 in src/errors.ts (unchanged), and 191 without the inventory hint,
  // the number in the title above.
  // Merge r25-m3-merge, merge 7: r25-field-tiktok (192 in all and 156 in src/errors.ts on its own base of 191 and 156) on the 202 above.
  // tiktok's one remedy is in TikTok's own table (src/tiktok-remedies.ts) and none of the Google remedies above is a TikTok code, so,
  // measured on the merged tree with this test's own inspectors: 191 + 4 (pmax) + 7 (trees) + 1 (tiktok) = 203 in all, 156 in
  // src/errors.ts, and 202 without the inventory hint, the number in the title above.
  // Package r25-media-drive-large (item 2) adds three remedies in src/errors.ts (workflowRemedy), the next steps of a public Drive
  // download refused because the file is not shared, because Google limits its downloads, and because Google flagged it: three different
  // sentences, none in a provider's table: 194 in all, 159 in src/errors.ts, and 193 without the inventory hint.
  // Merge r25-m3-merge, merge 8: r25-media-drive-large (194 in all and 159 in src/errors.ts on its own base of 191 and 156) on the 203
  // above. media's three remedies are in src/errors.ts (workflowRemedy) and no other package adds one there, so, measured on the merged
  // tree with this test's own inspectors: 191 + 4 (pmax) + 7 (trees) + 1 (tiktok) + 3 (media) = 206 in all, 156 + 3 = 159 in
  // src/errors.ts, and 205 without the inventory hint, the number in the title above.
  // Package r25-field2-google (G3) adds one remedy to src/errors.ts (familyRemedy), the next step of a *_STATE_UNVERIFIED refusal whose
  // details.reason is goal_graph_rule (AMCP read the account and its goal configuration does not fit the contract: a retry cannot change
  // it, unlike the failed read the rule below it describes). None in a provider's table. Measured on its own base with this test's own
  // inspectors: 206 + 1 = 207 in all, 159 + 1 = 160 in src/errors.ts, and 206 without the inventory hint, the number in the title above.
  // Package r25-m4-smartedits (item 3) adds the remedy of a Smart+ ad edit whose ad_configuration_patch AMCP merged (src/tiktok-remedies.ts; nothing was sent, and
  // the answer carries the merged configuration and the call that prepares it): one more in TikTok's own table, so 206 + 1 = 207 in all, 159 in src/errors.ts
  // (unchanged), and 206 without the inventory hint, the number in the title above. Whoever merges it adds the remedies of every package it is merged with.
  // Merge r25-m4a-merge, merge 4: r25-m4-smartedits (207 in all, 159 in src/errors.ts on its own base of 206 and 159) on the 207 and 160 above. smartedits' remedy is in TikTok's own table (src/tiktok-remedies.ts) and field2-google's is in src/errors.ts, so they are two different hints, measured on the merged tree with this test's own inspectors: 206 + 1 (field2-google) + 1 (smartedits) = 208 in all, 160 in src/errors.ts, and 207 without the inventory hint, the number in the title above.
  // Package r25-field2-access (B3) adds one remedy to src/errors.ts (reviewRemedy), the next step of GTM_ACCOUNT_NOT_CONNECTED (a container
  // looked up by its tag ID whose Tag Manager account the login does not bind: withheld whole, an administrator connects the account). None
  // in a provider's table. The other remedy it touched, RESOURCE_SCOPE_REQUIRED's (B6), replaced a hint of the `remediation` table with
  // another, so it does not move the inventory. Measured with this test's own inspectors: 207 + 1 = 208 in all, 160 + 1 = 161 in
  // src/errors.ts, and 207 without the inventory hint, the number in the title above.
  // Merge r25-m4a-merge, merge 8: r25-field2-access (208 in all, 161 in src/errors.ts on its own base of 207 and 160) on the 208 and 160 above. field2-access's remedy is in src/errors.ts (reviewRemedy) and smartedits' is in TikTok's own table (src/tiktok-remedies.ts), so they are two different hints, measured on the merged tree with this test's own inspectors: 208 + 1 = 209 in all, 160 + 1 = 161 in src/errors.ts, and 208 without the inventory hint, the number in the title above.
  // Package r25-field3-errors (AMCP-03) adds one remedy to src/errors.ts (reviewRemedy), the next step of PROVIDER_VALIDATION_FAILED (the provider
  // rejected the request in validation: details.provider_errors and details.field_paths name what to correct, and a plan step is amended with
  // recover_step), which used to take the default remedy. None in a provider's table. Measured with this test's own inspectors: 209 + 1 = 210 in
  // all, 161 + 1 = 162 in src/errors.ts, and 209 without the inventory hint, the number in the title above. Whoever merges it adds its hint.
  // Package r25-field3-approvals (M5-b) adds one remedy to src/errors.ts (familyRemedy), the next step of PLAN_PREFLIGHT_BLOCKED, the refusal a blocked
  // plan's approve and approval_summary carry beside the blocked view. None in a provider's table. The PLAN_CHANGED remedy it reworded (it names
  // approval_summary now) is renamed in place, so it does not move the inventory. Measured with this test's own inspectors: 209 + 1 = 210 in all,
  // 161 + 1 = 162 in src/errors.ts, and 208 + 1 = 209 without the inventory hint, the number in the title above.
  // Merge r25-field3-merge, merge 3: r25-field3-approvals (210 in all, 162 in src/errors.ts on its own base of 209 and 161) on the 210 and 162 above (errors). errors' remedy is PROVIDER_VALIDATION_FAILED's (reviewRemedy) and approvals' is PLAN_PREFLIGHT_BLOCKED's (familyRemedy), two different hints, both in src/errors.ts. Measured on the merged tree with this test's own inspectors, not summed: 210 + 1 = 211 in all, 162 + 1 = 163 in src/errors.ts, and 210 without the inventory hint, the number in the title above.
  // Package r25-field3-livefix (item 7) adds one remedy to src/errors.ts (reviewRemedy): the allowlist remedy of a refusal of the app_eligibility layer (TikTok's code 40118, and
  // its code 40002 with the message that the account has no access to a Search campaign type, found live on 2026-11-21), which names the Search type. None in a provider's
  // table: the test that keeps a provider table from answering a code the shared chain names forbids it for PROVIDER_ACCESS_DENIED. Measured with this test's own inspectors:
  // 209 + 1 = 210 in all, 161 + 1 = 162 in src/errors.ts, and 209 without the inventory hint.
  // Package r25-field3-livefix (item 8) adds one more remedy to src/errors.ts (reviewRemedy): the refusal of a Smart+ object that is deleted or sits under a deleted campaign
  // or ad group (STATE_TARGET_MISMATCH with details.blocked_by), whose shared advice said that the provider returned a different object. None in a provider's table.
  // Measured with this test's own inspectors: 210 + 1 = 211 in all, 162 + 1 = 163 in src/errors.ts, and 210 without the inventory hint, the number in the title above.
  // Merge r25-field3-merge, merge 5: r25-field3-livefix (211 in all, 163 in src/errors.ts on its own base of 209 and 161: two remedies, both in src/errors.ts) on the 211 and 163 above (errors and approvals), two different hints from theirs. Measured on the merged tree with this test's own inspectors, not summed: 211 + 2 = 213 in all, 163 + 2 = 165 in src/errors.ts, and 212 without the inventory hint, the number in the title above.
  // Package r25-field3-errors, third follow-up (the third re-review, P2 and C1) adds one remedy to src/errors.ts (reviewRemedy), the next step of
  // REVIEW_RETIRED (a campaign plan went on from the review: read the step in its plan, which executes its own review; nothing is prepared outside the
  // plan). None in a provider's table. Measured with this test's own inspectors: 210 + 1 = 211 in all, 162 + 1 = 163 in src/errors.ts, and 210 without
  // the inventory hint, the number in the title above. Whoever merges it adds its hint.
  // Merge r25-field3-merge, merge 10: r25-field3-errors, the delta above 0a17c731 (211 in all, 163 in src/errors.ts on its own base of 210 and 162 at 0a17c731: one remedy, REVIEW_RETIRED's in reviewRemedy; the fourth follow-up adds none) on the 213 and 165 above. A different hint from every one above, both in src/errors.ts. Measured on the merged tree with this test's own inspectors, not summed: 213 + 1 = 214 in all, 165 + 1 = 166 in src/errors.ts, and 213 without the inventory hint, the number in the title above.
  // r25-field3-merge, the review fixes commit (the part-1 review's S3-1): one more remedy in src/errors.ts (reviewRemedy), the next step of an allowlist refusal that names the
  // feature it is about (details.allowlist: TikTok's end cards, a creative kept by its ad_material_id); the Search sentence of the remedy it sat beside is kept for the refusals
  // that name none. None in a provider's table. Measured with this test's own inspectors: 214 + 1 = 215 in all, 166 + 1 = 167 in src/errors.ts, and 213 + 1 = 214 without the
  // inventory hint, the number in the title above.
  // r25-mf-groups (audit of 2026-11-25, finding 3): one more remedy in src/errors.ts (workflowRemedy), the next step of the STATE_BUSY of a write group that another call is
  // sending (details.group). None in a provider's table. Measured with this test's own inspectors: 215 + 1 = 216 in all, 167 + 1 = 168 in src/errors.ts, and 214 + 1 = 215
  // without the inventory hint, the number in the title above.
  // r25-mf-groups, the Opus review (S3-2): one more remedy in src/errors.ts, the next step of a DUPLICATE_OF_COMPLETED_WRITE whose twin was answered in part (the words say may). None in a provider's table.
  // Measured with this test's own inspectors: 216 + 1 = 217 in all, 168 + 1 = 169 in src/errors.ts, and 215 + 1 = 216 without the inventory hint, the number in the title above.
  // Package r25-fr-meta-reads (D6) adds one remedy to src/errors.ts (workspaceRemedy): the one of an unknown name that nothing in the catalog is close to
  // (details.nothing_similar), which says so and points at details.list_call instead of an empty did_you_mean. None in a provider's table. Measured with this test's own
  // inspectors: 217 + 1 = 218 in all, 169 + 1 = 170 in src/errors.ts, and 216 + 1 = 217 without the inventory hint, the number in the title above.
  // Package r25-fr-gleft (L1) adds two remedies to Google's own table (src/google-remedies.ts), none to src/errors.ts: the missing-bid refusal of a tree AMCP built (details.field payload.cpc_bid_micros) and the one of a copy whose source units have no bid (payload.source), each naming the caller's action. Measured with this test's own inspectors: 218 + 2 = 220 in all, 170 in src/errors.ts (unchanged), and 217 + 2 = 219 without the inventory hint, the number in the title above.
  // Package r25-ask-mode-hints adds one remedy to src/errors.ts (reviewRemedy): the one of TikTok's code 40001 with the sentence that the advertiser does not grant the login a route's permission (reconnect the TikTok login and approve every permission). None in a provider's table. Measured with this test's own inspectors: 220 + 1 = 221 in all, 170 + 1 = 171 in src/errors.ts, and 219 + 1 = 220 without the inventory hint, the number in the title above.
  // Its A6 sentence beside it (the next_action of an ACCOUNT_REQUIRED refusal that carries details.next_call, in errorResult) is not a hint of this inventory: it
  // is counted in tests/backend-contract-localization.test.mjs.
  // Package r25-askmode-parity (a6176d16, merged before this gate) adds one in src/errors.ts (reviewRemedy): the remedy of REVIEW_CHANGED with details.reason approval_rules_changed ("What this review needs changed after it was prepared (details.flag)"). r25-gatefix moved the pin: 221 + 1 = 222 in all, 221 without the inventory hint. 171 + 1 = 172 in src/errors.ts.
  // Package r25-auto-meta-snap (2026-12-01) adds one remedy to Meta's own table (src/meta-remedies.ts), none to src/errors.ts: the one rule of the four choice refusals
  // (META_PAGE_CHOICE_REQUIRED, META_PIXEL_CHOICE_REQUIRED, META_INSTAGRAM_CHOICE_REQUIRED, META_LEAD_FORM_CHOICE_REQUIRED: several candidates attached, choose one and send
  // the call that names it). Measured with this test's own inspectors: 222 + 1 = 223 in all, 172 in src/errors.ts (unchanged), and 221 + 1 = 222 without the inventory hint,
  // the number in the title above.
  // Package r25-auto-tiktok (2026-12-02) adds one remedy to TikTok's own table (src/tiktok-remedies.ts), none to src/errors.ts: the one rule of the four
  // TikTok choice refusals (TIKTOK_IDENTITY_CHOICE_REQUIRED, TIKTOK_PIXEL_CHOICE_REQUIRED, TIKTOK_STORE_CHOICE_REQUIRED, TIKTOK_INSTANT_FORM_CHOICE_REQUIRED).
  // Measured with this test's own inspectors: 223 + 1 = 224 in all, 172 in src/errors.ts (unchanged), and 222 + 1 = 223 without the inventory hint, the number
  // in the title above.
  // Package r25-auto-xrg (2026-12-02) adds one remedy to each of three provider tables (src/reddit-remedies.ts, src/x-remedies.ts, src/google-remedies.ts), none to src/errors.ts: the
  // one rule of the choice refusals of each (REDDIT_PROFILE_CHOICE_REQUIRED, REDDIT_PIXEL_CHOICE_REQUIRED; X_FUNDING_INSTRUMENT_CHOICE_REQUIRED,
  // X_PROMOTABLE_USER_CHOICE_REQUIRED, X_WEBSITE_TAG_CHOICE_REQUIRED; GOOGLE_MERCHANT_CENTER_CHOICE_REQUIRED; Reddit's funding instrument is never a choice, since Reddit does not require it).
  // The three sentences differ, since each file counts its own hints once.
  // Measured with this test's own inspectors: 224 + 3 = 227 in all, 172 in src/errors.ts (unchanged), and 223 + 3 = 226 without the inventory hint.
  // Package r25-auto-finish (2026-12-02) adds one remedy to LinkedIn's own table (src/linkedin-remedies.ts), none to src/errors.ts: the one of LINKEDIN_LEAD_FORM_CHOICE_REQUIRED (a lead
  // form decides what the ad is, so a lead generation brief without one is refused with the account's forms, even when there is one). Its rewording of three hints (the two
  // RESOURCE_SCOPE_REQUIRED ones in src/errors.ts and X's choice remedy in src/x-remedies.ts) replaces sentences and adds none: each stays one distinct hint.
  // Measured with this test's own inspectors: 227 + 1 = 228 in all, 172 in src/errors.ts (unchanged), and 226 + 1 = 227 without the inventory hint, the number in the title above.
  // Package r25-bind-panel (2026-12-02) adds two hints: one to TikTok's own table (src/tiktok-remedies.ts: a rejected catalog create with code 40002 says TikTok also gives
  // it when the login has no catalog access in the Business Center the request named) and one to src/errors.ts (the next step of LinkedIn's two binding refusals, which now names
  // the website instead of the operator's command; the generic RESOURCE_SCOPE_REQUIRED sentence stays for the other providers). Measured with this test's own inspectors:
  // 228 + 2 = 230 in all, 172 + 1 = 173 in src/errors.ts, and 227 + 2 = 229 without the inventory hint.
  // Package r25-restate-first (2026-12-02) adds one remedy to TikTok's own table (src/tiktok-remedies.ts), none to src/errors.ts: the one rule of a Smart+ ad, ad group or
  // campaign edit that asks for something no argument can change (details.kind impossible). On top of bind-panel: 230 + 1 = 231 in all, 173 in src/errors.ts (unchanged),
  // and 229 + 1 = 230 without the inventory hint, the number in the title above.
  // Package r25-name-uniqueness (2026-12-04) adds two hints to src/errors.ts, none to a provider's table: the remedy of NAME_ALREADY_USED (a name the provider keeps unique is held: choose another, suggested_name) and
  // the one of a STATE_CHANGED with details.reason name_taken (another object took the name after the review was prepared). Measured with this test's own inspectors: 231 + 2 = 233 in all,
  // 173 + 2 = 175 in src/errors.ts, and 230 + 2 = 232 without the inventory hint, the number in the title above.
  // Package r25-billing-remedy (2026-12-05) adds three hints to src/errors.ts (errorRemedy: the billing refusal of layer billing, in three sentences: a rejected review, one that is not proven rejected, and X's credit limit). Measured with this test's own inspectors: 233 + 3 = 236 in all,
  // 175 + 3 = 178 in src/errors.ts, and 232 + 3 = 235 without the inventory hint, the number in the title above.
  // Package r25-tiktok-error-truths (2026-12-06) adds one hint to src/errors.ts (errorRemedy: the allowlist-only refusal of code 40002): 236 + 1 = 237 in all, 178 + 1 = 179 in src/errors.ts, and 236 without the inventory hint.
  // Package r25-snap-profile (2026-12-07) adds one remedy to Snapchat's own table (src/snapchat-remedies.ts), none to src/errors.ts: the one rule of SNAPCHAT_PROFILE_CHOICE_REQUIRED.
  // 237 + 1 = 238 in all, 179 in src/errors.ts (unchanged), and 236 + 1 = 237 without the inventory hint, the number in the title above.
  // Package r25-remedy-class (2026-12-07) adds seven hints to src/errors.ts (errorRemedy: AMCP's own job or upload handling, AMCP's own plan or job record, the account's own state,
  // a provider read that did not confirm, a rejected login in two sentences, and the step-up check) and one to LinkedIn's table (INVALID_UPLOAD_URL). Measured with this test's own inspectors:
  // 238 + 8 = 246 in all, 179 + 7 = 186 in src/errors.ts, and 237 + 8 = 245 without the inventory hint.
  // Package r25-provider-param-remedy (2026-12-07) adds two hints to src/errors.ts (errorRemedy: the provider's documented invalid-parameter refusal, in two sentences: a
  // rejected review, and one not proven rejected): 246 + 2 = 248 in all, 186 + 2 = 188 in src/errors.ts, and 245 + 2 = 247 without the inventory hint.
  // Package r25-meta-build-frictions (2026-12-07) adds one remedy to Meta's own table (src/meta-remedies.ts), none to src/errors.ts: the one of META_PROMOTED_OBJECT_INVALID (a pixel_id alone in a
  // LANDING_PAGE_VIEWS ad set's promoted_object). Its two sentences for Meta's subcodes 1885014 and 3858846 are in explainedRefusal (src/errors.ts), which this test's inspector does not count.
  // 248 + 1 = 249 in all, 188 in src/errors.ts (unchanged), and 247 + 1 = 248 without the inventory hint.
  // Package r25-media-staging-2 (2026-12-07) adds one hint to src/errors.ts (a temporary Drive or link download refusal, which never suggests sharing):
  // 249 + 1 = 250 in all, 188 + 1 = 189 in src/errors.ts, and 248 + 1 = 249 without the inventory hint.
  // Package r25-pixel-ownership (2026-12-08) adds two remedies, one to TikTok's own table (src/tiktok-remedies.ts: TIKTOK_PIXEL_NOT_OWNED) and one to Meta's
  // (src/meta-remedies.ts: META_PIXEL_NOT_OWNED), none to src/errors.ts: two different sentences, since the TikTok one sends the pixel's owner to TikTok and the Meta one to
  // Business Manager. Measured with this test's own inspectors: 250 + 2 = 252 in all, 189 in src/errors.ts (unchanged), and 249 + 2 = 251 without the inventory hint.
  // Package r25-m15-merchant-reads (2026-12-08) adds three remedies to Google Merchant Center's own table (src/google-merchant-remedies.ts), none to src/errors.ts: the ones of
  // MERCHANT_WRITES_NOT_ENABLED, MERCHANT_DISCOVERY_ONLY and MERCHANT_ALPHA_NOT_ALLOWLISTED, three different sentences. Merged after pixel ownership and measured on the
  // merged tree: 252 + 3 = 255 in all, 189 in src/errors.ts (unchanged), and 251 + 3 = 254 without the inventory hint.
  assert.equal(hints.size, 255);
  assert.equal(inspectSharedRecoveryHints(source, 'src/errors.ts').size, 189);
  const inventoryHint = errorResult(new MirrorError('PORTFOLIO_INVALID_RESPONSE', 'Fixture'), 'ref', 0).error
    .next_action;
  assert.ok(hints.has(inventoryHint));
  assert.equal([...hints].filter(hint => hint !== inventoryHint).length, 254);
});
test('the actual formatter displays every shared hint without changing its original envelope', () => {
  const f = accountWorkflowFixture();
  for (const hint of hints) {
    const response = errorResult(
      new MirrorError('NATIVE_CODE', 'Original <img> diagnostic 00123', {
        native_id: '9007199254740993',
        amount: '0012.34',
        currency: 'SAR',
        state: 'UNKNOWN',
      }),
      'shared-recovery-reference',
      0,
    );
    // Evaluate display ownership independently of which code branch selects this authored hint.
    response.error.next_action = hint;
    response.error.remedy.action = hint;
    const before = JSON.stringify(response);
    f.context.response = response;
    f.context.error = f.run('requestError(response)');
    const display = f.run('errorMessage(error)');
    assert.ok(display.includes('Original <img> diagnostic 00123'));
    // WEB-03: a hint written for an MCP client gives way to the website's own wording.
    assertWebsiteRemedy(f, display, hint, hint);
    assert.ok(display.includes('shared-recovery-reference'));
    assert.equal(f.context.error.code, 'NATIVE_CODE');
    assert.equal(f.context.error.details, response.error.details);
    assert.equal(f.context.error.details.native_id, '9007199254740993');
    assert.equal(JSON.stringify(response), before);
    assert.equal(response.error.remedy.mutation_retry_safe, false);
  }
});
test('actual safety-critical remedy branches remain distinct and never change submitted-write retry authority', () => {
  const codes = {
    WRITE_OUTCOME_UNCERTAIN: 'state',
    WRITE_PARTIAL_OR_FAILED: 'provider',
    STATE_CHANGED: 'state',
    REVIEW_EXPIRED: 'state',
    WRITES_PAUSED: 'policy',
    LIVE_WRITES_DISABLED: 'deployment',
    WRITE_CONTRACT_UNAVAILABLE: 'contract',
    WRITE_ACCOUNT_FORBIDDEN: 'grant',
    RESOURCE_SCOPE_REQUIRED: 'grant',
    PROVIDER_ACCESS_DENIED: 'provider',
    INSUFFICIENT_SCOPE: 'grant',
    ENCRYPTION_REQUIRED: 'deployment',
    TOKEN_REFRESH_FAILED: 'provider',
    CONNECTION_REQUIRED: 'grant',
    AMBIGUOUS_CONNECTION: 'request',
    POLICY_BUDGET_LIMIT: 'policy',
    PAUSED_CREATION_REQUIRED: 'request',
    STATE_READ_FAILED: 'state',
    STATE_NOT_FOUND: 'state',
    STATE_TOO_LARGE: 'state',
    STATE_TARGET_MISMATCH: 'state',
    INCOMPLETE_STATE: 'state',
    MEDIA_UPLOAD_INCOMPLETE: 'request',
    MEDIA_PARTS_BUSY: 'state',
    MEDIA_CHANGED: 'state',
    INVALID_ARGUMENT: 'request',
  };
  const f = accountWorkflowFixture(),
    replaced = new Map();
  for (const [code, category] of Object.entries(codes)) {
    const response = errorResult(new MirrorError(code, 'Original refusal 00123'), 'critical-recovery-reference', 0),
      before = JSON.stringify(response);
    assert.equal(response.error.category, category, code);
    assert.equal(response.error.remedy.mutation_retry_safe, false, code);
    assert.ok(hints.has(response.error.next_action), code + ' next action');
    assert.ok(hints.has(response.error.remedy.action), code + ' remedy');
    f.context.response = response;
    f.context.error = f.run('requestError(response)');
    const display = f.run('errorMessage(error)');
    // WEB-03: a hint written for an MCP client gives way to the website's own wording.
    assertWebsiteRemedy(f, display, response.error.next_action, response.error.next_action);
    f.context.websiteRemedyHint = response.error.next_action;
    if (f.run('agentDirected(websiteRemedyHint)')) {
      replaced.set(code, f.run('websiteRemedy(error)'));
      // The website wording keeps the safety facts the server remedy states (regression: the category fallback
      // dropped "Never resubmit an uncertain mutation").
      if (/never resubmit|is never resubmitted/i.test(response.error.next_action))
        assert.ok(display.includes('A change whose outcome is not confirmed is never sent again.'), code);
      if (/never authorizes a write/i.test(response.error.next_action))
        assert.ok(display.includes('A failed or incomplete read never authorizes a change.'), code);
    }
    // A refusal the page words itself (an uncertain write, design review 2026-10) keeps the server remedy's safety
    // facts in its words: AMCP sends nothing again, and the person does not repeat the change unless a read-back or
    // the account shows it was not applied (the server says "Do not create another resource or use a new idempotency
    // key"). A remedy without the second fact would let a person recreate a resource the provider may already have
    // applied; worded as "before you repeat the change yourself" it read as an invitation to repeat (review fix).
    if (f.run("websiteOwnMessage(error) !== ''")) {
      assert.equal(code, 'WRITE_OUTCOME_UNCERTAIN');
      assert.match(response.error.next_action, /Do not create another resource/);
      const own =
        'AMCP never sends it again. Do not repeat the change unless a read-back or the account itself shows it was not applied; a read-back changes nothing.';
      assert.ok(own && display.includes(own), code);
      assert.doesNotMatch(display, /repeat the change yourself/, code);
      assert.ok(display.includes('critical-recovery-reference'), code);
    }
    assert.equal(JSON.stringify(response), before);
  }
  // Each replaced remedy is the page's own wording for that refusal, never one shared text for several of them.
  assert.ok(replaced.has('INVALID_ARGUMENT') && replaced.has('STATE_TARGET_MISMATCH'), [...replaced.keys()].join());
  assert.equal(new Set(replaced.values()).size, replaced.size, JSON.stringify([...replaced]));
});
test('native and changed recovery text remains literal and superseded requests remain silent', () => {
  const f = accountWorkflowFixture();
  for (const hint of ['Native hint <img> 00123', 'Use the request ID to inspect the audit trail. Native says X']) {
    const response = {
        success: false,
        error: {
          code: 'NATIVE_CODE',
          message: 'Native failure',
          next_action: hint,
          remedy: {mutation_retry_safe: false},
          details: {id: '9007199254740993'},
        },
        meta: {requestId: 'native-reference'},
      },
      before = JSON.stringify(response);
    f.context.response = response;
    f.context.error = f.run('requestError(response)');
    assert.ok(f.run('errorMessage(error)').includes(hint));
    assert.equal(JSON.stringify(response), before);
  }
  f.context.error = f.run('supersededRequest()');
  f.context.error.message = 'Obsolete native diagnostic';
  assert.equal(f.run('errorMessage(error)'), '');
});
