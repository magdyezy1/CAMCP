export type JsonObject = Record<string, any>;
export interface Action {
  name: string;
  canonical_name: string;
  aliases: string[];
  method: string | null;
  path: string | null;
  read_only: boolean | null;
  destructive: boolean | null;
  required: string[];
  path_parameters: string[];
  evidence: string;
  raw: JsonObject;
  gateway?: string;
}
export interface Catalog {
  gateway: string;
  mode: 'direct' | 'delegated';
  api_version: string | null;
  reported_total: number | null;
  captured: number;
  complete: boolean;
  denominator_kind: string;
  actions: Action[];
  gaps: string[];
}
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonObject;
  schema_evidence: string;
  mode: string;
  operations?: JsonObject[];
  help: JsonObject;
}
export interface RegistryData {
  surface: string;
  discovery: JsonObject;
  tools: ToolDefinition[];
  catalogs: Catalog[];
  descriptions: Record<string, JsonObject>;
  supplemental: Action[];
  provenance: JsonObject;
}
export interface Actor {
  tenantId: string;
  userId: string;
  role: 'reader' | 'operator' | 'admin';
  ownerUserId?: string;
  accountVersion?: number;
  membershipRole?: 'owner' | 'admin' | 'operator' | 'viewer';
  testAccount?: boolean;
  signedInAt?: number;
  /** Website sessions only, set per request: the person proved who they are in the last 15 minutes (SEC-06), as the approval of a plan on the website needs. */
  recentSignIn?: boolean;
  /** Website sessions only (SEC-06): opened with two-step verification. */
  mfaVerified?: boolean;
  /** Website sessions only (SEC-06): the workspace's own two-step policy covers this member. */
  mfaPolicy?: boolean;
  /** Website sessions only (SEC-06): a two-step requirement's grace period ended before this member enrolled. */
  mfaEnrollmentRequired?: boolean;
  /**
   * A client access set (SEC-08): this credential or member reaches only the accounts the set binds. Absent means the
   * whole workspace, as before. Never on an administrator or owner role.
   */
  accessSetId?: string;
}
export interface Connection {
  id: string;
  tenantId: string;
  gateway: string;
  accounts: string[];
  label: string;
  enabled: boolean;
  baseUrl?: string;
  apiVersion?: string;
  scopes: string[];
  userAgent?: string;
  resourceBindings?: {accountId: string; pathPrefix: string; query?: JsonObject}[];
  isDefault?: boolean;
  /** Explicit per-account mutation grants; absent means read-only. */
  writeAccounts?: string[];
  /** New OAuth logins opt into reviewed writes when resources are selected. */
  defaultWriteAccess?: boolean;
  /** Verified Microsoft advertiser-account -> parent customer mapping from discovery. */
  accountCustomers?: Record<string, string>;
  /** Google account -> accessible login customer verified by account discovery. */
  accountLoginCustomers?: Record<string, string>;
  /**
   * Store-assigned login revision (CON-01): bumped when a new authorization, reauthorization or re-provisioning
   * replaces the credentials, never by token refresh. Absent on older rows, which read as 0; callers never set it.
   */
  loginRevision?: number;
  /** Store-assigned random id of the row's first login, so a removed and re-created connection id is a new login. */
  loginId?: string;
}
export interface Credentials {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  clientId?: string;
  clientSecret?: string;
  developerToken?: string;
  loginCustomerId?: string;
  consumerKey?: string;
  consumerSecret?: string;
  tokenSecret?: string;
  apiKey?: string;
  username?: string;
  password?: string;
  headers?: Record<string, string>;
  redirectUri?: string;
  /** Apple Ads API signing credentials; encrypted with the connection, never public metadata. */
  appleTeamId?: string;
  appleKeyId?: string;
  applePrivateKey?: string;
}
/**
 * What a reviewed write does, as the family or provider that reviews it declares it (R2.5 S2, src/review-summary.ts): the
 * operation, and, where one request writes several entities, how many, and what one of them is called when its path does
 * not say. The summary's vocabulary is closed, so a declaration names one of its words (`change` is a request whose
 * operations differ); a route that publishes keeps its path's reading, and a deletion stays whatever the method or the
 * destructive flag says.
 */
export interface DeclaredOperation {
  operation: 'create' | 'update' | 'delete' | 'change';
  /** How many entities the request writes (a positive integer); one when omitted. */
  count?: number;
  /** What one of them is called, in the singular ('campaign'), when the request's path does not name it. */
  entity?: string;
  /** What several are called, where the entity's plural is not the entity and an s ('targeting criteria'). */
  plural?: string;
  /**
   * What the request acts on, one entry for each entity, in the order the request lists them, as the review's reads name them: given only to
   * the declaration of a write that lists the IDs it acts on (a status change or a deletion of several), and only when the review's state is
   * given too (R2.5 field3, package r25-field3-livefix, item 3). The destructive reason and the effects name and count these, instead of the
   * first record the review read, which is no more one of the targets than the account's own row is. `detail` is what tells entities of one
   * name apart (a negative keyword's match type); `status` is the entity's current status, when the review read it.
   */
  targets?: {id: string; name?: string; detail?: string; status?: string}[];
  /**
   * What stays when the removal leaves the thing it removes from (a link removed, its asset kept), said in place of "It cannot be undone.": such a removal is
   * destructive for the owner's switches but is no irreversible effect, since the link can be made again.
   */
  keeps?: string;
  /** A provider fact the approver must know, said after the destructive reason's own sentence (a catalog shared with other advertisers). */
  caution?: string;
}
export interface CompiledRequest {
  gateway: string;
  action: string;
  method: string;
  path: string;
  /**
   * The route's own path template (`/api/v3/profiles/{profile_id}/creative_assets`), set by the compilers from the catalogue and
   * never from arguments: the write-word check reads the template's words, not a caller's ID values (src/execution-risk.ts).
   */
  pathTemplate?: string;
  query: JsonObject;
  body?: unknown;
  origin?: string;
  headers: Record<string, string>;
  readOnly: boolean;
  /** A read made once, never retried: the read of a claimed name, whose failure leaves the check unknown and the provider decides (r25-name-uniqueness, review S4-4). */
  singleAttempt?: boolean;
  /** A read that is asked again on purpose inside one prepare (an authority or currency re-check): always sent, never kept (src/prepare-read-memo.ts, r25-prepare-memo). */
  fresh?: true;
  destructive: boolean;
  requiresConfirmation: boolean;
  accountId?: string;
  evidence: string;
  warnings: string[];
  /** The warnings this call's own request checks added (an unlisted name the provider judges): a live read answers with these only, never the fixed route notes in `warnings`. */
  checkWarnings?: string[];
  specialTransport?: string;
  queryArrayEncoding?: 'json' | 'repeat';
  responseControls?: import('./projection.js').ResponseControls;
  metaReportRead?: JsonObject;
  /** What a review keeps of a personal-data write: counts, digest and confirmations, never the people. */
  personalData?: JsonObject;
  /**
   * The SHA-256 digests of the secret-like body fields a reviewed write held (src/secret-fields.ts), by field: the body of the plan has
   * none of those fields, and execute takes their values again.
   */
  heldSecrets?: Record<string, string>;
  /**
   * The comment list read a TikTok comment status update is reviewed against (PRV-06 B, src/tiktok-ad-comments.ts):
   * the caller's comment_scope, validated by that family and never sent with the update.
   */
  tiktokCommentScope?: JsonObject;
  /**
   * Set by the catalog scope check (src/tiktok-catalog-scope.ts), never by a caller: this request was authorized only by a
   * `provider_assignment` binding, so every read of its review re-reads TikTok's assignment first (r25-auto-attach).
   */
  tiktokCatalogAssignment?: {bc_id: string; catalog_id: string};
  /**
   * Set by the catalog scope check, never by a caller: this catalog create (and the state read of its review) is admitted
   * without an administrator's Business Center binding because TikTok lists the advertiser in that Business Center; every
   * read of the review re-reads that list first (item 9, r25-auto-attach).
   */
  tiktokBcMembership?: {
    bc_id: string;
    /** Set by the review's reader on the list read it sends after the re-read held. */ review?: true;
  };
  /** The assignment re-read itself (the one request the scope check admits for a provider_assignment binding). */
  tiktokAssignmentRead?: true;
  /**
   * The server-side re-reads of a catalog create's Business Center membership (item 9), set only by `verifyBcMembership` after
   * the earlier read held: the login's Business Center list (`list`), then that Business Center's advertisers (`advertisers`).
   * The automatic Business Center of a request that names none (r25-tiktok-bc-auto) reads the same two, and a Business Center's
   * catalogs (`catalogs`), set only by `resolveTiktokBusinessCenter`.
   */
  tiktokBcMembershipRead?: 'list' | 'advertisers' | 'catalogs';
  /**
   * Set by the automatic Business Center search (`resolveTiktokBusinessCenter`, r25-tiktok-bc-auto), never by a caller: this native read
   * of a Business Center's whole catalog list found that Business Center, whose advertiser list was read to its end just now and holds
   * only advertisers this actor sees on the login, so no catalog of it can be another client's. The scope check admits the read on it,
   * for the one Business Center it names.
   */
  tiktokBcOwn?: {bc_id: string};
  /**
   * Set by the Business Center search (`resolveTiktokBusinessCenter`, r25-tiktok-catalog-regions), never by a caller: this native read of the
   * regions a Business Center's catalogs can be delivered to found that Business Center, or proved the one the caller named, from the login's
   * own reads just now: it is the login's and it lists this advertiser. The list holds region codes and no client's data, so the scope check
   * admits the read on it, for the one Business Center it names.
   */
  tiktokBcRegions?: {bc_id: string};
  /**
   * Set by the automatic fills of src/tiktok-attached.ts, never by a caller: the login's attachments hold this advertiser's identity or
   * Shop store that this native read names, and TikTok's own list, read again just now, still names it (r25-auto-tiktok). The scope check
   * of the two qualified reads admits the read on it, for the one identity or store it names, in place of an administrator's binding.
   */
  tiktokAttachedProof?:
    | {kind: 'identity'; identity_type: string; identity_id: string}
    | {kind: 'store'; store_id: string; store_authorized_bc_id: string};
  /** Server-derived original TikTok task binding and process-local deadline. */
  tiktokReportRead?: JsonObject;
  tiktokReportDeadline?: number;
  /** Server-derived original X report bindings and bounded retrieval deadline. */
  xReportRead?: JsonObject[];
  xReportDeadline?: number;
  xAudienceDeadline?: number;
  xTargetingDeadline?: number;
  snapUpdateDeadline?: number;
  linkedinTemplateDeadline?: number;
  /** Server-derived Criteo report binding. External inputs cannot set this. */
  criteoReportRead?: JsonObject;
  criteoReportReviewId?: string;
  /** Process-local monotonic deadline for a server-derived report retrieval. */
  criteoReportDeadline?: number;
  criteoCampaignDeadline?: number;
  /**
   * Set by the service, never by a caller (the compiler refuses an unrecognised parameter): a first-party workflow, as
   * amcp_ad_previews, sent this read for the person, which is not the person's own request. A provider's read authorizer
   * may admit a read on that path only (Meta's ad identity probe, F-L3-03).
   */
  nested?: true;
  /**
   * The role of a state read in a review (R2.5 M1, plan idea 1): `account` for the read of the account a write creates
   * something in, `parent` for the read of the parent a child is created under. Set where the read is built (src/write-snapshots.ts,
   * the provider's own reads), never by a caller; a read of the objects a write changes has none. The role decides how much of
   * the row the review keeps, and the account is the only container kept to its identity (who it is, its status, its currency
   * and time zone, `review.identity`): a balance, a signed link or a counter of an account is nothing a write depends on. A
   * `parent` is read as a target is, whole but for the fields its provider's table says change by themselves
   * (`review.volatile`), because its budget, bid, flight, schedule, targeting and status are what the child is created under
   * (lead review S2-1). The role is metadata for the review's ordering of what changed (R2.5 M1, `material`) and for the
   * rotation harness; it narrows nothing for a parent. A `reference` is an object a write only names (a funding instrument a
   * Reddit campaign is paid from): its provider keeps its existence and the fields the write uses of it (`review.identity`),
   * not its meters and computed state (lead review S3-4). The role of a read is `readRole`'s (src/review-state-core.ts), asked
   * by the state stage and by `material` alike; nothing else reads this property.
   */
  stateRole?: 'account' | 'parent' | 'reference';
  scopeContext?: {
    metaReportReviewId?: string;
    campaignId?: string;
    linkedinPostReviewId?: string;
    microsoftExtensionTypes?: string[];
    microsoftAssociationPairs?: {entityId: string; extensionId: string}[];
    /** The campaign criterion a Microsoft location-criterion verification read looks for (CMP-03). */
    microsoftCriterionId?: string;
    appleSharedAccountIds?: string[];
    appleSharedResultAccounts?: string[];
    appleSharedOrgId?: string;
    appleCurrency?: string;
    gtmPriorAuthHash?: string;
    redditProfileId?: string;
    redditProfileUserId?: string;
    redditPostReviewId?: string;
    criteoVerifiedLineId?: string;
    criteoVerifiedCampaignId?: string;
    criteoLineItemCampaignId?: string;
    criteoLineItemId?: string;
    criteoOverrideCampaignId?: string;
    criteoOverrideLineItemId?: string;
    criteoPreferredLineItemId?: string;
    criteoCatalogId?: string;
  };
  reportDownload?: {offset: number; limit: number};
  /** A Google legacy list alias applied this default GAQL LIMIT because the caller gave none. */
  legacyDefaultLimit?: number;
  contractEvidence?: JsonObject;
  /** Internal, derived exact-target GAQL read. Never accepted from client input. */
  googleState?: {
    resource: string;
    names: string[];
    allowMissing: boolean;
    removedAsAbsent?: boolean;
    exactFields?: string[];
  };
  /** Complete bounded Google feed membership/content read; never caller supplied. */
  googleAssetSetState?: {names: string[]};
  /** Server-derived bound for Google measurement discovery; never caller-supplied. */
  measurementSyncDeadline?: number;
  /** Exact internal Adjust read marker/deadline; unavailable to external inputs. */
  adjustReportRead?: boolean;
  adjustReportDeadline?: number;
  /** Complete saved planning hierarchy, derived from exact native resource bindings. */
  googleKeywordPlanState?: {names: string[]};
  /** Bounded current account/profile discovery for Reddit metadata writes. */
  redditProfilesState?: boolean;
  /** Exact selected-account targeting discovery; external callers cannot supply this context. */
  criteoTargetState?: {lineId: string; kind: string; audienceIds: string[]};
  /** Complete selected-account Meta labels and exact target membership; internal only. */
  metaLabelState?: {
    kind: 'create' | 'rename' | 'delete' | 'attach';
    labelId?: string;
    targetId?: string;
    verification?: boolean;
  };
  /** Server-derived GA4 Admin configuration read (a property's complete list of one kind, or its retention settings; `target` names the row a read-back looks for); never caller supplied. */
  ga4AdminState?: {resource: string; target?: string};
  /** Server-derived DV360 membership/absence read, never caller supplied. */
  dv360ListState?: {kind: string; collection: boolean};
  /** Server-derived DV360 targeting read (line item or advertiser, complete assigned targeting or assigned list); never caller supplied. */
  dv360TargetingState?: {
    kind: 'line_item' | 'advertiser' | 'targeting' | 'reference' | 'audience';
    lineItemIds?: string[];
    adGroupIds?: string[];
    types?: string[];
    reference?: string;
  };
  /** Server-derived Performance Max listing group read (asset group with campaign, or its complete tree); never caller supplied. */
  googleListingGroupState?: {kind: 'group' | 'tree'; group: string};
  /** Server-derived Standard Shopping listing group read (ad group with campaign, or its complete tree); never caller supplied. */
  googleShoppingTreeState?: {kind: 'ad_group' | 'tree'; ad_group: string};
  /**
   * The mark of a product tree request the server built from a source (src/google-listing-group-build.ts, r25-fr-listings): which action
   * built it, how many operations it holds and the SHA-256 of those operations, so that the mark cannot stand for any other body. Only a
   * request with a valid mark may pass the 500 operations of a hand-sent tree review (src/google-tree.ts `treeLimit`); the plan is frozen
   * with it, so execute checks it again. Set by the service, never by a caller (the compiler refuses an unrecognised parameter).
   */
  treeBuild?: {by: string; operations: number; operations_sha256: string};
  /** Server-derived TikTok negative keyword read (campaigns, ad groups or one complete keyword list); never caller supplied. */
  tiktokNegativeKeywordState?: {
    kind: 'adgroups' | 'campaigns' | 'campaign_adgroups' | 'keywords';
    ids: string[];
    objectType?: string;
  };
  /** Server-derived TikTok account brand safety read (Pangle block list or Brand Safety Hub); never caller supplied. */
  tiktokBrandSafetyState?: 'pangle' | 'hub';
  /** Server-derived Meta value rule set list read of the selected account; never caller supplied. */
  metaValueRuleState?: true;
  /** Server-derived Meta account controls or publisher block list read of the selected account; never caller supplied. */
  metaBrandSafetyState?: 'controls' | 'blocklist';
  /** Server-derived Criteo auction line item read of the selected account; never caller supplied. */
  criteoLineItemState?: {
    campaignId?: string;
    lineItemId?: string;
    siblings: boolean;
    products?: boolean;
    keywords?: boolean;
    multipliers?: boolean;
  };
  /** Server-derived Criteo preferred line item read of the selected account; never caller supplied. */
  criteoPreferredState?: {campaignId?: string; lineItemId?: string; creativeId?: string};
  /**
   * Set by the review, never by a caller, once it has filled the request from its live read (r25-restate-verbatim): the stored body then holds values
   * that are the provider's own, which are not typed again at execute, while every value that differs from the read is judged where the read is.
   */
  readRestated?: boolean;
  /**
   * Set by the review's fill with `readRestated`, never by a caller: the allowlist-only features the caller itself named, before the fill added the
   * read's own values, so that a refusal for the allowlist names only what the caller sent (r25-creative-leftovers).
   */
  callerFeatures?: string[];
  /**
   * Set by the TikTok Smart+ ad edit's fill, never by a caller (r25-tiktok-offline-edit, lead decision 2026-12-07): the offline event set IDs the ad's own read holds.
   * Only the sets an edit adds are checked against the advertiser's list; the ones the ad holds are TikTok's own state.
   */
  heldOfflineSets?: string[];
  /**
   * Set by a provider's `plainUpdate` (r25-update-shapes), never by a caller: the caller sent a plain object of fields and the compile turned it into the
   * native update form. A form that needs the live read to be exact (Snapchat's `add` for a field the record does not hold, `replace` for one it does)
   * is settled from the review's read, at prepare and again at execute.
   */
  plainFields?: true;
  /** Set by the review when it has settled a plain update's add and replace operations from its read, never by a caller; a later settle may not change them. */
  plainSettled?: true;
  /**
   * Set by a provider's `withoutReadOnly` compile hook (r25-m13-x-linkedin, L4-22), never by a caller: the fields of the caller's create or update that the provider
   * sets itself and the compile left out of the body. The review lists them (`stripped_fields`) beside a warning, so that the body approved is the body sent.
   */
  strippedFields?: string[];
  /** Server-derived Criteo catalog request read of the selected account; never caller supplied. */
  criteoCatalogState?: {catalogId?: string; optional?: boolean};
  /** Server-derived DV360 Demand Gen ad group read of the selected advertiser; never caller supplied. */
  dv360AdGroupState?: {adGroupId?: string; lineItemId?: string; optional?: boolean};
  /** Server-derived DV360 ad asset read of one YouTube video of the selected advertiser; never caller supplied. */
  dv360AdAssetState?: {youtubeVideoId: string};
  /** Server-derived DV360 Demand Gen ad read of the selected advertiser; never caller supplied. */
  dv360AdState?: {adGroupAdId?: string; adGroupId?: string; videoAssetIds: string[]; optional?: boolean};
  /** Server-derived GTM workflow read. Never accepted from external arguments. */
  gtmState?: {kind: 'resource' | 'collection' | 'status' | 'latest'; key?: string};
  /** Internal complete GTM workspace read; targets only qualify absence checks. */
  gtmWorkspaceState?: {latest: boolean; targets?: {kind: string; id: string}[]};
}
export interface EnhancementFlags {
  catalogEnvelope?: boolean;
  catalogPagination?: boolean;
  catalogFields?: boolean;
  dryRunSchemaDefault?: boolean;
  uniformIdempotency?: boolean;
  scopeMetadata?: boolean;
  confirmationMetadata?: boolean;
  nativeRequests?: boolean;
  largeIdGuard?: boolean;
  catalogPreflight?: boolean;
  /** Lists each action once in tool schemas: legacy aliases stay accepted but are left out of the advertised enum. */
  compactSchemas?: boolean;
  /** On unless false: tools/list carries routing summaries of at most 2,000 characters; amcp_tool_help has the rest. */
  compactDescriptions?: boolean;
  /** Rollback only: amcp_workspace capabilities returns the whole graph unless view:"summary" is asked for. */
  capabilitiesGraphDefault?: boolean;
  /**
   * Per-action argument checks of the AMCP tools (MCP-07, src/first-party-contracts.ts): "report" (the default) adds a
   * meta warning for an argument the action does not read; "enforce" refuses it with INVALID_ARGUMENT naming it.
   */
  actionArguments?: 'report' | 'enforce';
}
export interface CallOptions {
  mode: 'strict' | 'enhanced';
  flags: EnhancementFlags;
}
