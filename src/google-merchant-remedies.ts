import type {ProviderRemedy} from './provider-remedies.js';

/**
 * The remedies Google Merchant Center declares for its own refusals (R2.5 M15; ARC-04 stage C). errorRemedy (src/errors.ts)
 * consults every provider's table (src/provider-remedies.ts) before its shared rules. A leaf: nothing is imported at load.
 */
export const googleMerchantRemedies: readonly ProviderRemedy[] = [
  // Owner question 7: AMCP's Merchant Center gateway is read only until the owner approves writes separately.
  {
    codes: ['MERCHANT_WRITES_NOT_ENABLED'],
    remedy: {
      category: 'contract',
      owner: 'amcp',
      action:
        'Nothing was sent or saved. AMCP reads Merchant Center only: this action is listed so its request can be read, but writes wait for the AMCP owner’s separate approval, and no argument works around that. Read the same data with an action whose runs is true in LIST_ACTIONS, or make the change in Merchant Center itself.',
      mutation_retry_safe: false,
    },
  },
  // The accounts a login can reach are listed by the website's discovery, which binds the ones a person selects.
  {
    codes: ['MERCHANT_DISCOVERY_ONLY'],
    remedy: {
      category: 'request',
      owner: 'operator',
      action:
        'Nothing was sent. This action lists accounts across the whole login, which one bound account cannot reach. The AMCP website (Connections) runs it when the login is synced and binds the accounts a person selects; list_accounts shows the bound ones. To read one account, call its own actions with that account_id.',
      mutation_retry_safe: false,
    },
  },
  // Google limits its v1alpha Merchant API methods to the Cloud projects it allows: the answer is Google's, not the request's.
  {
    codes: ['MERCHANT_ALPHA_NOT_ALLOWLISTED'],
    remedy: {
      category: 'deployment',
      owner: 'deployment_operator',
      action:
        'Google refused this v1alpha Merchant API method for AMCP’s Google Cloud project. Alpha methods can be limited to projects Google has allow-listed, so if v1 reads of the same account work, the AMCP owner asks Google (Merchant API support) to allow-list the project for this alpha API. Reconnecting or retrying does not help. Nothing was changed.',
      mutation_retry_safe: false,
    },
  },
];
