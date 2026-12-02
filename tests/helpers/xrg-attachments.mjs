// r25-auto-xrg: what the login's automatic run stores, built by hand for the tests of the one-candidate rule (Reddit, X and Google Ads). Synthetic IDs only.

/**
 * One attached asset as the automatic run stores it: its parent account, the read that proved it and the provider's own ID (src/attached-assets.ts).
 * `extra.facts` are the short codes of the row; `extra.name` is its label.
 */
export const attachedRow = (kind, id, parent, proof, extra = {}) => ({
  id,
  kind,
  name: 'Name of ' + id,
  parentId: parent,
  proof,
  proofReadAt: 1,
  providerId: id,
  source: 'vendor',
  ...extra,
});

/** A group of one kind that the run read to its end; `complete: false` with `diagnostics` is one that did not finish. */
export const attachedGroup = (kind, assets, extra = {}) => ({kind, complete: true, assets, ...extra});

/** Stores the groups of a login the way its automatic run does, where the resolver reads them. */
export const storeAttachments = (store, tenant, connectionId, groups) =>
  store.putDocument(tenant, 'website_assets', connectionId, {groups, selected: [], lastSync: Date.now()});
