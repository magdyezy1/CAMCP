// r25-m5-planapproval: the execute-time approval check of the real review (`assertExecutionApproval`) for the stand-in of campaign-run-fixture.mjs. The
// stand-in stores a review of each step's marker, prepared by alice, that needs `spend_change_confirmed` where the marker is in `spendIds`.
import {assertExecutionApproval} from '../../dist/src/write-approval.js';
import {tenantId} from './campaign-run-fixture.mjs';

export function installGate(f, spendIds) {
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
}
