---
status: record
tier: engineering
---

# X and LinkedIn: promotion bound, paused parents and read-only fields, pinned for package r25-m13-x-linkedin (2026-12-08)

Read on 2026-12-08 from public documentation (no API call, no sign-in, no live check). The X page is `[x-campaign]` =
`https://docs.x.com/x-ads-api/campaign-management/reference.md` (Ads API version 12). The LinkedIn pages are Microsoft Learn pages in
version `li-lms-2026-11`, under
`https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/`: `[li-groups]` = `create-and-manage-campaign-groups`
(`ms.date` 2026-09-03, updated 2026-09-16), `[li-campaigns]` = `create-and-manage-campaigns` (updated 2026-11-16) and `[li-creatives]` =
`create-and-manage-creatives` (`ms.date` 2026-10-09, updated 2026-10-14). Facts are paraphrased. The fixtures of the tests follow these pages where they
state a shape, with synthetic IDs.

## X (documented)

| #   | Fact                                                                                                                                                                                                                       | Page         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| X1  | `POST /12/accounts/:account_id/promoted_tweets` takes `tweet_ids`, a comma-separated list of "up to 50" IDs. The page states no rate limit and no other batch limit. A promoted Tweet cannot be updated (there is no PUT). | [x-campaign] |
| X2  | A campaign's `entity_status` is `ACTIVE`, `DRAFT` or `PAUSED` on create and `ACTIVE` or `PAUSED` on update. A read lists draft campaigns only with `with_draft` (default false).                                           | [x-campaign] |
| X3  | The page does not say whether a `PAUSED` or `DRAFT` campaign stops the line items under it, or whether a `DRAFT` campaign can serve.                                                                                       | [x-campaign] |

## LinkedIn (documented)

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                            | Page           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| L1  | Campaign group: `id`, `backfilled`, `servingStatuses`, `allowedCampaignTypes`, `test` and `accountInfo` are read-only (`test` also immutable); `changeAuditStamps` appears in responses. `account`, `objectiveType`, `buyingType`, `beneficiaryReference`, `billingReference` and `billingParentReference` cannot change once set.                                                              | [li-groups]    |
| L2  | Campaign group status: `ACTIVE`, `ARCHIVED`, `CANCELLED` (not settable), `DRAFT` (temporarily not served), `PAUSED` (temporarily held), `PENDING_DELETION`, `REMOVED`. The page says a group "can be created in ACTIVE or DRAFT state"; a `PAUSED` create is not mentioned.                                                                                                                     | [li-groups]    |
| L3  | Campaign: `servingStatuses`, `test`, `accountInfo`, `campaignGroupInfo` and `associatedEntityInfo` are read-only; `versionTag` is managed by the system; `account` cannot change once set. `id`, `changeAuditStamps` and `version` appear in the sample responses only.                                                                                                                         | [li-campaigns] |
| L4  | Campaign status: a `DRAFT` campaign is not eligible for serving; a `PAUSED` one meets every requirement to serve but is held for the time.                                                                                                                                                                                                                                                      | [li-campaigns] |
| L5  | Creative: `account`, `id`, `isServing`, `review` and `metadata` (marked for version 202610 and later) are read-only. The fields an update may name are `intendedStatus`, `leadgenCallToAction`, `name` and the content, event ad and `hidePreviewVideo` fields; no read-only field is among them. `servingHoldReasons` (`CAMPAIGN_STOPPED`, `CAMPAIGN_GROUP_STATUS_HOLD`) is in responses only. | [li-creatives] |
| L6  | Creative `intendedStatus`: `ACTIVE`, `PAUSED`, `DRAFT`, `ARCHIVED`, `CANCELED`, `PENDING_DELETION`, `REMOVED`. The status of the parent overrides the intended status in effect: a creative intended `ACTIVE` under a `PAUSED` parent is `PAUSED` in effect and is not served.                                                                                                                  | [li-creatives] |

## What AMCP does with them

- X1: a promotion names 1 to 20 distinct Tweet IDs (`promotionTweets` in `src/x-creative-writes.ts`; it was 4). The review lists every Tweet, the
  outcome check requires one answer row for each ID and nothing more, the read-back checks each association against the line item's promoted Tweets
  (a row X does not show is `pending`, one that differs is a `mismatch`), and the recovery plan of a creative edit chunks by the same 20. 20 is an
  AMCP bound, not X's.
- X2, X3: a line item may be created `ACTIVE` under a campaign the review reads `PAUSED` or `DRAFT` and needs no spend flag there (the shared rule of
  `src/paused-parents.ts`; `DRAFT` reads as paused because the package brief says so, and X3 is silent on it). Under an `ACTIVE` campaign the flag
  stays, and a campaign the review cannot read refuses the create.
- X2: the review reads a line item's campaign by ID (`GET /12/accounts/:account_id/campaigns/:campaign_id`), for which the page lists `with_deleted` and
  no `with_draft`; the list takes `with_draft`. A campaign that read does not find is asked for once more with `with_draft=true` (`readXEntityBatches` in
  `src/x-entity-batches.ts`), so a `DRAFT` campaign is found if the read by ID leaves drafts out. If X returns a `DRAFT` campaign by ID anyway, the
  second read is never made; if it fails, the first answer (not found) stands. The tests have a fixture that returns a `DRAFT` campaign only when
  `with_draft` is sent, and one that refuses the parameter.
- L2, L4, L6: a LinkedIn campaign created `ACTIVE` under a group the review reads `PAUSED` or `DRAFT`, and a creative created `ACTIVE` under a campaign
  it reads so, need no spend flag (L6 and L4: nothing is served while the parent is held). A `PAUSED` group create is accepted as before, though L2 does
  not mention it.
- L1, L3, L5: `src/linkedin-fields.ts` holds one list of read-only fields for each entity. A create or an update carrying one is sent without it, the
  review names it as `stripped_fields`, and the body shown is the body sent. A field that looks like LinkedIn's own but that the entity's page does not
  list (a campaign's `isTest`, a creative's `version`) is refused with the request that omits it; the campaign clone takes its fields from the same lists.

## Still unpinned

- X3: whether a `DRAFT` or `PAUSED` campaign stops its line items, and whether a `DRAFT` campaign can serve. AMCP follows the package brief; remove
  `idle` from the X level in `src/provider-adapters.ts` to treat `DRAFT` as serving. Whether the read of a campaign by ID hides a `DRAFT` campaign
  unless `with_draft` is sent, and whether X accepts `with_draft` on it, is not checked live: the review asks once more with it for a campaign it did
  not find, and works whichever way X answers. One read-only GET of a `DRAFT` campaign by ID on an owner test account would settle it.
- L2: whether LinkedIn accepts a campaign group created `PAUSED`.
- L1, L3: the fields that cannot change once set are not removed from an update; LinkedIn refuses one that names them.
- X1: nothing above 20 Tweets in one call has been tried against X.
