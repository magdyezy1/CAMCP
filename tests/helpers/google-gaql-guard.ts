import {after} from 'node:test';
import assert from 'node:assert/strict';
import {checkGaql} from '../../src/google-gaql.js';

/**
 * The query check every fake of Google Ads search shares (package r25-google-rmf-fixes, 2026-12-10, field report RMF M.96, M.97).
 * A fake that answers every search whatever its query says never notices a field Google Ads does not have: the portfolio state
 * read named `campaign.start_date` (v25 has `start_date_time`) and its tests stayed green while Google answered HTTP 400 to
 * every portfolio update. The check of src/google-gaql.ts reads only a caller's own `search`; the state reads of a reviewed
 * family never pass it, so a fake is the one place such a read is checked before a live account is.
 * A fake passes each search body to gaqlRefusal. A query in which the pinned v25 field table lacks a field is answered as Google
 * answers it (HTTP 400, a queryError carrying the findings) and is also remembered, so the test file fails at its end even
 * when its own assertions expected a refusal and would have passed on this one.
 */
export const refused: string[] = [];
after(() =>
  assert.deepEqual(refused, [], 'a fake Google refused a query the pinned v25 field table finds fields missing in'),
);

/** Google's own answer to a query with a field Google Ads does not have, or undefined when the local pass finds none. */
export function gaqlRefusal(query: unknown): Response | undefined {
  if (typeof query !== 'string') return undefined;
  const {issues} = checkGaql(query);
  if (!issues.length) return undefined;
  refused.push(issues.map(issue => issue.field).join(', ') + ' in ' + query.slice(0, 160));
  return Response.json(
    {
      error: {
        code: 400,
        message: 'Request contains an invalid argument.',
        status: 'INVALID_ARGUMENT',
        details: [
          {
            '@type': 'type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure',
            errors: issues.map(issue => ({errorCode: {queryError: issue.rule}, message: issue.message})),
            requestId: 'synthetic-request',
          },
        ],
      },
    },
    {status: 400},
  );
}

/** The same answer as a transport result, for a fake that stands in for NativeTransport.request and not for fetch. */
export async function gaqlRefusalResult(query: unknown) {
  const response = gaqlRefusal(query);
  return response && {status: response.status, headers: {}, data: (await response.json()) as unknown};
}
