import type {JsonObject} from './types.js';
import {MirrorError} from './errors.js';
import {obj, text, rowsAt, field} from './bulk-edit-kit.js';
import type {BulkTable} from './bulk-edits.js';

// ---- Criteo: the auction line item update is a complete PUT. A part names only the changed attribute: the review restates the rest from the live
// read (r25-restate-verbatim, src/criteo-auction-line-items.ts validateCriteoLineItemPrerequisites), so no read of the full record is needed here; the
// list read below only tells which line items already hold the value.
const criteoState = (status: unknown) =>
  ['active', 'scheduled', 'budgetHit', 'noFunds', 'ended'].includes(String(status)) ? 'active' : status;
export const criteoBulk: BulkTable = Object.freeze({
  line_item: {
    label: 'line item',
    per: 1,
    readSize: 40,
    fields: {
      status: {
        // Criteo derives every other status itself: only active and paused are set.
        check: value => {
          const v = typeof value === 'string' ? value.toLowerCase() : '';
          if (v === 'enable' || v === 'enabled') return 'active';
          if (!['active', 'paused'].includes(v))
            throw new MirrorError(
              'INVALID_ARGUMENT',
              'The status is active or paused; Criteo sets every other status itself.',
              {
                field: 'payload.value',
                allowed: ['active', 'paused'],
              },
            );
          return v;
        },
        // A running line item (scheduled, budget hit, ended) reads as active: it is not restated as paused-to-active by a no-op.
        current: row => criteoState(row.status),
      },
      name: field('name', text('The name', 255)),
    },
    // AMCP's own rule, not Criteo's documentation (r25-name-uniqueness found none): the line item family refuses a name a sibling holds
    // (CONFIGURATION_EXISTS, src/criteo-auction-line-items.ts), and part 2 would meet part 1's rename at execute (review S2-2).
    uniqueName: {
      rule: 'AMCP refuses a line item name another line item of the campaign already holds',
      documented: false,
      // Line items of one campaign compete for a name; the list read names each one's campaign.
      within: (row: JsonObject) => 'campaign ' + String(row.campaignId ?? 'unknown'),
    },
    read: (account, ids) => ({
      operation: 'criteo_line_item_ops',
      arguments: {
        action: 'GET_LINE_ITEMS_BY_ACCOUNT_ID',
        account_id: account,
        params: {limitToId: ids, limitToType: 'Auction', pageIndex: 0, pageSize: 40},
      },
    }),
    // A row of the list is {id, attributes}; the attributes are flattened beside the id.
    rows: data => rowsAt(data, 'data').map(r => ({...(obj(r.attributes) ? r.attributes : {}), id: r.id})),
    idOf: row => String(row.id),
    part: (account, ids, f, value) => ({
      operation: 'criteo_line_item_ops',
      arguments: {
        action: 'UPDATE_AUCTION_LINE_ITEM',
        account_id: account,
        params: {lineItemId: ids[0]},
        payload: {data: {type: 'SponsoredProductsLineItem', attributes: {[f]: value}}},
      },
    }),
  },
});
