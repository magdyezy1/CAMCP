import {MirrorError} from './errors.js';
import type {TransportResult} from './transport.js';
import type {CompiledRequest, DeclaredOperation, JsonObject} from './types.js';
import {parseTempName} from './google-temp-names.js';
import {
  assertPmaxExistingAssets,
  pmaxAssetRequirements,
  pmaxCampaignFacts,
  pmaxCountProblems,
  pmaxExistingAssets,
  pmaxUncountedFieldTypes,
  refusePmaxCounts,
  type PmaxOp,
} from './google-pmax-build.js';
import {parentReading} from './google-paused-parents.js';
import {normalizeAccount} from './account-id.js';
import {googleAdsCustomers} from './google-version.js';
import type {CreatedLookup, CreatedLookupContext, StateReadBuilder} from './provider-adapter.js';

/**
 * The atomic edit of an EXISTING Performance Max asset group (R2.5 M5, owner friction F5, 2026-11-30): one `googleAds:mutate` that creates text assets
 * (temporary names), links new or existing assets to the group and removes links of it, all or nothing. Before it, swapping one headline took five
 * reviews ordered by hand to stay inside Google's per-field minimums and maximums, because a build refused removals and linked only to a group it created.
 *
 * The counts are judged on the END state (the links read at prepare, plus the adds, minus the removes), never per step, against the pinned requirements
 * (pmaxAssetRequirements, from https://support.google.com/google-ads/answer/13676244 as that module records). UNVERIFIED: that Google judges the
 * per-field counts once at the end of a mutate request rather than operation by operation; its Mutate reference says the operations of a request with
 * partial_failure false are applied "in one transaction if and only if they are all valid" (the build's own premise, google-atomic-builds.ts), which
 * says nothing of when the counts are checked. The end-state check is kept, and Google's validate-only check at prepare is what settles it.
 * A link's resource name is `customers/{id}/assetGroupAssets/{asset_group_id}~{asset_id}~{field_type}` (Google's AssetGroupAsset resource).
 */
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (message: string, field: string, extra: JsonObject = {}): never => {
  const at = /^mutate_operations\[(\d+)\]/.exec(field);
  throw new MirrorError('INVALID_GOOGLE_BUILD', message, {...(at ? {operation: Number(at[1])} : {}), field, ...extra});
};
const countedTypes = Object.keys(pmaxAssetRequirements.fields),
  allTypes = [...countedTypes, ...Object.keys(pmaxUncountedFieldTypes)];
const typeRule = (type: string) => pmaxAssetRequirements.fields[type] ?? pmaxUncountedFieldTypes[type];

export type GroupEditOp =
  | {index: number; kind: 'asset'; temp: string; text: string}
  | {index: number; kind: 'add'; asset: string; field_type: string}
  | {index: number; kind: 'remove'; name: string; field_type: string; asset: string};
export interface GroupEdit {
  /** `customers/{id}/assetGroups/{id}`: the one asset group the build edits. */
  group: string;
  ops: GroupEditOp[];
}
const linkName = (account: string) =>
  new RegExp('^customers/' + account + '/assetGroupAssets/([1-9][0-9]*)~([1-9][0-9]*)~([A-Z_]+)$');

/**
 * The asset group edit a build's operations are, or undefined when they are no such edit: it holds only text asset creates and asset group asset
 * operations, and at least one of those removes a link or links to an asset group that exists (anything else is a create build, as before).
 */
export function groupEditOps(account: string, list: unknown[]): GroupEdit | undefined {
  const keyOf = (raw: unknown) => (object(raw) && Object.keys(raw).length === 1 ? Object.keys(raw)[0]! : undefined);
  if (!list.length || !list.every(raw => ['asset_operation', 'asset_group_asset_operation'].includes(keyOf(raw) ?? '')))
    return undefined;
  const edits = list.some(raw => {
    const inner = (raw as JsonObject)[keyOf(raw)!];
    return (
      keyOf(raw) === 'asset_group_asset_operation' &&
      object(inner) &&
      (inner.remove !== undefined ||
        (object(inner.create) &&
          typeof inner.create.asset_group === 'string' &&
          !parseTempName(inner.create.asset_group)))
    );
  });
  if (!edits) return undefined;
  const ops: GroupEditOp[] = [],
    temps = new Set<string>(),
    seen = new Set<string>();
  let group: string | undefined;
  list.forEach((raw, index) => {
    const key = keyOf(raw)!,
      inner = (raw as JsonObject)[key],
      at = 'mutate_operations[' + index + '].' + key;
    if (key === 'asset_operation') {
      const create =
          object(inner) && Object.keys(inner).join() === 'create' && object(inner.create) ? inner.create : undefined,
        name = create?.resource_name,
        temp = parseTempName(name),
        text = object(create?.text_asset) ? create.text_asset.text : undefined;
      if (
        !create ||
        Object.keys(create).sort().join() !== 'resource_name,text_asset' ||
        Object.keys(create.text_asset as JsonObject).join() !== 'text' ||
        !temp ||
        temp.parent ||
        temp.customer !== account ||
        temp.collection !== 'assets' ||
        typeof text !== 'string'
      )
        refuse(
          at +
            ' creates a text asset as {create: {resource_name: "customers/' +
            account +
            '/assets/-N", text_asset: {text}}}; an asset group edit creates text assets only.',
          at + '.create',
        );
      if (!(text as string).trim() || /[\x00-\x1f\x7f]/.test(text as string))
        refuse(at + ': a text asset needs plain text.', at + '.create.text_asset.text');
      // The review S3-11: Google keeps one text asset for one text, so two creates of the same text would count twice toward a minimum it counts once.
      if (ops.some(o => o.kind === 'asset' && o.text === text))
        refuse(
          at + ': the same text is created twice in this build; create it once and link it once.',
          at + '.create.text_asset.text',
        );
      if (temps.has(name as string))
        refuse(
          'Each temporary name needs its own negative number; ' + name + ' is used twice.',
          at + '.create.resource_name',
        );
      temps.add(name as string);
      ops.push({index, kind: 'asset', temp: name as string, text: text as string});
      return;
    }
    // An asset group asset: a link to create or a link to remove.
    const mode = object(inner) && inner.remove !== undefined ? 'remove' : 'create';
    let field_type: unknown, asset: unknown, parent: unknown, name: unknown;
    if (mode === 'remove') {
      name = (inner as JsonObject).remove;
      const m =
        typeof name === 'string' && Object.keys(inner as JsonObject).join() === 'remove'
          ? linkName(account).exec(name)
          : null;
      if (!m)
        refuse(
          at +
            ' removes a link as {remove: "customers/' +
            account +
            '/assetGroupAssets/<asset group id>~<asset id>~<FIELD_TYPE>"} and nothing else.',
          at + '.remove',
        );
      parent = 'customers/' + account + '/assetGroups/' + m![1];
      asset = 'customers/' + account + '/assets/' + m![2];
      field_type = m![3];
    } else {
      const create =
        object(inner) && Object.keys(inner).join() === 'create' && object(inner.create) ? inner.create : undefined;
      if (!create || Object.keys(create).sort().join() !== 'asset,asset_group,field_type')
        refuse(at + ' links with {create: {asset_group, asset, field_type}} and nothing else.', at + '.create');
      ({asset_group: parent, asset, field_type} = create as JsonObject);
      if (typeof parent !== 'string' || !new RegExp('^customers/' + account + '/assetGroups/[1-9][0-9]*$').test(parent))
        refuse(
          at +
            '.create.asset_group must name an asset group of this customer that exists (customers/' +
            account +
            '/assetGroups/<id>): this build edits an existing asset group and creates none.',
          at + '.create.asset_group',
        );
    }
    if (group !== undefined && parent !== group)
      refuse(
        at +
          ' names the asset group ' +
          String(parent) +
          ', but this build edits ' +
          group +
          '; one asset group edit changes one asset group.',
        at + (mode === 'remove' ? '.remove' : '.create.asset_group'),
        {asset_group: parent, edits: group},
      );
    group = parent as string;
    if (typeof field_type !== 'string' || !allTypes.includes(field_type))
      refuse(
        at + ': an asset group edit links the Performance Max asset field types ' + allTypes.join(', ') + '.',
        at + '.create.field_type',
        {allowed: allTypes},
      );
    const rule = typeRule(field_type as string)!;
    if (mode === 'create') {
      const textTemp = typeof asset === 'string' && temps.has(asset);
      if (
        typeof asset !== 'string' ||
        (!textTemp && !new RegExp('^customers/' + account + '/assets/[1-9][0-9]*$').test(asset))
      )
        refuse(
          at +
            '.create.asset must be a text asset this build created earlier (a temporary name) or an asset of this customer that exists.',
          at + '.create.asset',
        );
      if (textTemp && rule.asset_type !== 'TEXT')
        refuse(
          at + ': ' + field_type + ' links an existing ' + rule.asset_type.toLowerCase() + ' asset, not text.',
          at + '.create.asset',
        );
      const text = ops.find(o => o.kind === 'asset' && o.temp === asset);
      if (text?.kind === 'asset' && rule.max_length !== undefined && [...text.text].length > rule.max_length)
        throw new MirrorError(
          'PMAX_ASSET_MINIMUMS',
          'A ' +
            field_type +
            ' has at most ' +
            rule.max_length +
            ' characters; Google would refuse the whole build. Shorten it.',
          {operation: index, field_type, max_length: rule.max_length, length: [...text.text].length},
        );
    }
    const id = mode + '|' + field_type + '|' + (mode === 'remove' ? name : asset);
    if (seen.has(id)) refuse(at + ' repeats an operation of this build.', at);
    seen.add(id);
    ops.push(
      mode === 'remove'
        ? {index, kind: 'remove', name: name as string, field_type: field_type as string, asset: asset as string}
        : {index, kind: 'add', asset: asset as string, field_type: field_type as string},
    );
  });
  if (!ops.some(o => o.kind !== 'asset')) return undefined;
  for (const o of ops)
    if (o.kind === 'asset' && !ops.some(l => l.kind === 'add' && l.asset === o.temp))
      refuse(
        'mutate_operations[' + o.index + ']: the text asset ' + o.temp + ' is linked by no operation of this build.',
        'mutate_operations[' + o.index + '].asset_operation.create',
      );
  return {group: group!, ops};
}

const names = (ops: GroupEditOp[]) => ops.filter((o): o is Extract<GroupEditOp, {kind: 'add'}> => o.kind === 'add');
const pmaxOpsOf = (edit: GroupEdit): PmaxOp[] =>
  names(edit.ops).map(o => ({
    index: o.index,
    kind: 'assetGroupAssets',
    create: {asset_group: edit.group, asset: o.asset, field_type: o.field_type},
  }));
/** The queries of the review: the group with its campaign, its live links, and the existing assets it links. */
export function groupEditQueries(edit: GroupEdit): {query: string; links?: true}[] {
  const group = "'" + edit.group + "'",
    assets = [...pmaxExistingAssets(pmaxOpsOf(edit)).keys()].sort();
  return [
    {
      query:
        'SELECT asset_group.resource_name, asset_group.status, asset_group.campaign, campaign.status, campaign.advertising_channel_type, campaign.brand_guidelines_enabled, campaign.shopping_setting.merchant_id FROM asset_group WHERE asset_group.resource_name IN (' +
        group +
        ')',
    },
    {query: linksQuery(edit.group), links: true},
    ...(assets.length
      ? [
          {
            query:
              'SELECT asset.resource_name, asset.type FROM asset WHERE asset.resource_name IN (' +
              assets.map(a => "'" + a + "'").join(', ') +
              ')',
          },
        ]
      : []),
  ];
}
/** The live links of the group, ENABLED or PAUSED (the same read the one-service link review makes). */
export const linksQuery = (group: string) =>
  "SELECT asset_group_asset.resource_name, asset_group_asset.asset, asset_group_asset.field_type, asset_group_asset.status, asset_group_asset.source FROM asset_group_asset WHERE asset_group_asset.asset_group IN ('" +
  group +
  "') AND asset_group_asset.status IN ('ENABLED', 'PAUSED')";
/** The marker of a read of the group's links, which this family validates, keeps and projects. */
export interface GroupLinksMarker {
  group: string;
}
export const groupLinksOf = (read: CompiledRequest): GroupLinksMarker | undefined =>
  (read as CompiledRequest & {googleGroupEditLinks?: GroupLinksMarker}).googleGroupEditLinks;
const camelRow = (row: unknown): JsonObject | undefined => {
  const link = object(row) ? (row.assetGroupAsset ?? row.asset_group_asset) : undefined;
  return object(link) ? link : undefined;
};
/** A read of the links must be whole and hold only links of the group, once each (the codes every gateway state read gives). */
export function validateGroupLinks(read: CompiledRequest, result: TransportResult): void {
  const marker = groupLinksOf(read)!,
    d = result.data,
    account = read.accountId!.replaceAll('-', '');
  const fail = (code: string, message: string): never => {
    throw new MirrorError(code, message, {}, 409);
  };
  if (result.status !== 200 || !object(d) || d.error || (d.results !== undefined && !Array.isArray(d.results)))
    fail('STATE_READ_FAILED', 'Google must return the live asset links of the asset group.');
  const data = d as JsonObject;
  if (data.nextPageToken)
    fail(
      'INCOMPLETE_STATE',
      'The live asset links of the asset group were read incompletely; no mutation was submitted.',
    );
  const seen = new Set<string>();
  for (const row of (data.results ?? []) as unknown[]) {
    const link = camelRow(row),
      name = link?.resourceName ?? link?.resource_name,
      m = typeof name === 'string' ? linkName(account).exec(name) : null;
    if (!link || !m || 'customers/' + account + '/assetGroups/' + m[1] !== marker.group || seen.has(name as string))
      fail('STATE_TARGET_MISMATCH', 'Asset link rows must belong to the asset group of this review, once each.');
    seen.add(name as string);
  }
}
interface Link {
  name: string;
  asset: string;
  field_type: string;
  status: string;
  source: string;
}
const linksOf = (data: JsonObject): Link[] =>
  ((data.results ?? []) as unknown[])
    .flatMap(row => {
      const l = camelRow(row);
      return l
        ? [
            {
              name: String(l.resourceName ?? l.resource_name),
              asset: String(l.asset),
              field_type: String(l.fieldType ?? l.field_type),
              status: String(l.status),
              source: String(l.source),
            },
          ]
        : [];
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
/** What a review keeps of the links: every one of them, sorted (the end-state counts need them all), under a marker the state check knows. */
export function groupLinksState(read: CompiledRequest, data: JsonObject): JsonObject {
  if (Array.isArray((data as JsonObject).amcp_group_links)) return data;
  return {amcp_group_links: linksOf(data), asset_group: groupLinksOf(read)!.group};
}
/** The links as a read-back sees them: the advertiser's, with a count for every field type and the sorted names. */
export function groupLinksObserved(data: JsonObject): JsonObject {
  const links = linksOf(data).filter(l => l.source === 'ADVERTISER');
  return {counts: countsOf(links.map(l => l.field_type)), links: links.map(l => l.name)};
}
const countsOf = (types: string[]): Record<string, number> =>
  Object.fromEntries(allTypes.map(t => [t, types.filter(x => x === t).length]));

const rowsOf = (state: unknown[]): JsonObject[] =>
  state.flatMap(s => (object(s) && Array.isArray(s.results) ? (s.results as unknown[]) : [])).filter(object);
const currentLinks = (state: unknown[]): Link[] | undefined => {
  const kept = state.find(s => object(s) && Array.isArray(s.amcp_group_links)) as JsonObject | undefined;
  return kept ? (kept.amcp_group_links as Link[]).filter(l => l.source === 'ADVERTISER') : undefined;
};
const groupRow = (state: unknown[], group: string) => {
  const row = rowsOf(state).find(r => {
    const g = r.assetGroup ?? r.asset_group;
    return object(g) && (g.resourceName ?? g.resource_name) === group;
  });
  const g = (row?.assetGroup ?? row?.asset_group) as JsonObject | undefined;
  return row && g ? {status: g.status as string | undefined, campaign: row.campaign} : undefined;
};
/**
 * The end state of the group by field type: the live links, minus the removes, plus the adds. The counts judged against the requirements (enabledOnly) are of
 * ENABLED links only (the review S3-10): whether Google counts a PAUSED link toward a minimum is UNVERIFIED, and counting it could pass a build Google refuses.
 * The read-back and the lookup count every link they read, as the read shows them.
 */
export function endCounts(edit: GroupEdit, links: Link[], enabledOnly = false) {
  const removed = new Set(edit.ops.flatMap(o => (o.kind === 'remove' ? [o.name] : []))),
    kept = links.filter(l => !removed.has(l.name)),
    counted = (list: Link[]) => (enabledOnly ? list.filter(l => l.status === 'ENABLED') : list),
    added = names(edit.ops);
  return {
    before: countsOf(counted(links).map(l => l.field_type)),
    after: countsOf([...counted(kept).map(l => l.field_type), ...added.map(a => a.field_type)]),
    kept,
  };
}
/** What the state says: the group exists and is not removed, each removal is a live link, each add is new, and the END counts meet the requirements. */
export function groupEditPrerequisites(edit: GroupEdit, state: unknown[]): void {
  const row = groupRow(state, edit.group);
  if (!row || !['ENABLED', 'PAUSED'].includes(row.status ?? ''))
    refuse(
      'The asset group ' +
        edit.group +
        (row
          ? ' is ' + (row.status ?? 'of no known status') + ', so it cannot be edited.'
          : ' was not found in this customer.'),
      'mutate_operations',
      {asset_group: edit.group, ...(row ? {status: row.status ?? null} : {})},
    );
  const facts = pmaxCampaignFacts(row!.campaign);
  if (!facts || facts.channel !== 'PERFORMANCE_MAX')
    refuse('The campaign of ' + edit.group + ' is not a PERFORMANCE_MAX campaign.', 'mutate_operations', {
      asset_group: edit.group,
    });
  const links = currentLinks(state);
  if (!links)
    refuse('The live links of ' + edit.group + ' were not read.', 'mutate_operations', {asset_group: edit.group});
  for (const o of edit.ops) {
    if (o.kind === 'remove' && !links!.some(l => l.name === o.name))
      refuse(
        'mutate_operations[' + o.index + ']: ' + o.name + ' is not a live link of ' + edit.group + '.',
        'mutate_operations[' + o.index + '].asset_group_asset_operation.remove',
      );
    if (o.kind === 'add' && links!.some(l => l.asset === o.asset && l.field_type === o.field_type))
      refuse(
        'mutate_operations[' +
          o.index +
          ']: ' +
          o.asset +
          ' is already linked to ' +
          edit.group +
          ' as ' +
          o.field_type +
          '.',
        'mutate_operations[' + o.index + '].asset_group_asset_operation.create.asset',
      );
  }
  assertPmaxExistingAssets(pmaxOpsOf(edit), rowsOf(state));
  const {after} = endCounts(edit, links!, true),
    live = links!.length > 0 || names(edit.ops).length > 0;
  refusePmaxCounts(
    {index: 0, kind: 'assetGroups', create: {name: edit.group}, temp: edit.group},
    after,
    pmaxCountProblems(after, facts!.mode, 'range', live),
    {campaign_end_state: true, brand_guidelines_enabled: facts!.mode.brandGuidelines, retail: facts!.mode.retail},
  );
}
/** Whether the edit changes what serves: the group is not read PAUSED (it or its campaign), or was not read. */
export function groupEditServes(edit: GroupEdit, state: readonly unknown[]): boolean {
  const row = groupRow([...state], edit.group),
    campaign = pmaxCampaignFacts(row?.campaign);
  return !row || parentReading([row.status, campaign?.status]) !== 'paused';
}
export function groupEditImpact(edit: GroupEdit, state: unknown[]): JsonObject {
  const links = currentLinks(state) ?? [],
    {before, after} = endCounts(edit, links, true);
  return {
    build: {
      operations: edit.ops.length,
      all_or_nothing: true,
      asset_group_edit: {
        asset_group: edit.group,
        counts_before: Object.fromEntries(Object.entries(before).filter(([, n]) => n > 0)),
        counts_after: Object.fromEntries(Object.entries(after).filter(([, n]) => n > 0)),
        creates_assets: edit.ops.filter(o => o.kind === 'asset').length,
        links: names(edit.ops).map(o => ({operation: o.index, field_type: o.field_type, asset: o.asset})),
        removes: edit.ops.flatMap(o =>
          o.kind === 'remove' ? [{operation: o.index, field_type: o.field_type, link: o.name}] : [],
        ),
      },
    },
    meaning:
      'One request: Google applies every asset creation, link and removal or none. The per-field counts are judged on the end state the links read now would have, never step by step.',
  };
}
/** Each operation's result names what it did: the asset it created, the link it created for the group and field type, the link it removed. */
export function groupEditOutcome(edit: GroupEdit, list: unknown[], account: string): boolean {
  const gid = /\/(\d+)$/.exec(edit.group)![1];
  return (
    list.length === edit.ops.length &&
    edit.ops.every((o, i) => {
      const r = object(list[i]) ? (list[i] as JsonObject) : {};
      if (o.kind === 'asset') {
        const n = object(r.assetResult) ? r.assetResult.resourceName : undefined;
        return typeof n === 'string' && new RegExp('^customers/' + account + '/assets/[1-9][0-9]*$').test(n);
      }
      const n = object(r.assetGroupAssetResult) ? r.assetGroupAssetResult.resourceName : undefined;
      if (o.kind === 'remove') return n === o.name;
      const m = typeof n === 'string' ? linkName(account).exec(n) : null;
      return !!m && m[1] === gid && m[3] === o.field_type;
    })
  );
}
/** The end state to read back: every field type's count and the sorted names of the links, the created ones named by Google's answer. */
export function groupEditExpected(edit: GroupEdit, state: unknown[], list: unknown[]): JsonObject {
  const links = currentLinks(state) ?? [],
    {kept} = endCounts(edit, links),
    created = edit.ops.flatMap((o, i) => {
      const r = object(list[i]) ? (list[i] as JsonObject) : {};
      return o.kind === 'add' && object(r.assetGroupAssetResult) ? [String(r.assetGroupAssetResult.resourceName)] : [];
    }),
    all = [...kept.map(l => l.name), ...created].sort(),
    types = all.map(n => /~([A-Z_]+)$/.exec(n)![1]!);
  return {counts: countsOf(types), links: all};
}
/**
 * The lookup of an uncertain asset group edit (R2.5 M5, the lead review S2-3), on the read-back's own read: the links of the group now. Every removal gone and
 * the per-field counts and the number of links the end state gives: applied. The links as the review read them: not applied. Anything else, and an edit that
 * changes no link, settles nothing.
 */
export function groupEditLookup(
  plan: CompiledRequest,
  read: StateReadBuilder,
  context?: CreatedLookupContext,
): CreatedLookup | undefined {
  let edit: GroupEdit | undefined;
  try {
    const body = (plan.body ?? {}) as JsonObject,
      list = body.mutate_operations ?? body.mutateOperations;
    if (!Array.isArray(list)) return undefined;
    edit = groupEditOps(
      plan.accountId!.replaceAll('-', ''),
      JSON.parse(JSON.stringify(list, (_k, v) => v)).map(snakeOperation),
    );
  } catch {
    return undefined;
  }
  const links = edit ? currentLinks(context?.state ?? []) : undefined;
  if (!edit || !links) return undefined;
  const id = normalizeAccount(plan.gateway, plan.accountId!),
    {after} = endCounts(edit, links),
    adds = names(edit.ops),
    removed = edit.ops.flatMap(o => (o.kind === 'remove' ? [o.name] : [])),
    before = links.map(l => l.name).sort();
  const search = (query: string) => read(googleAdsCustomers + id + '/googleAds:search', {}, {query}, 'POST'),
    created = edit.ops.flatMap(o => (o.kind === 'asset' ? [o] : [])),
    linksOfAnswer = (r?: TransportResult) =>
      linksOf(object(r?.data) ? (r!.data as JsonObject) : {}).filter(l => l.source === 'ADVERTISER'),
    freshOf = (r?: TransportResult) => linksOfAnswer(r).filter(l => !before.includes(l.name)),
    textsOf = (r?: TransportResult): Map<string, string> =>
      new Map(
        (((object(r?.data) ? r!.data.results : undefined) ?? []) as unknown[]).flatMap(row => {
          const a = object(row) ? row.asset : undefined,
            text = object(a) && object(a.textAsset ?? a.text_asset) ? (a.textAsset ?? a.text_asset).text : undefined;
          return object(a) && typeof text === 'string'
            ? [[String(a.resourceName ?? a.resource_name), text] as [string, string]]
            : [];
        }),
      );
  return {
    reads: [search(linksQuery(edit.group))],
    // The review S2-4b: the text of what is linked new is read too, once the links are known, and must be the text this build created.
    more(responses) {
      if (responses.length !== 1 || !created.length) return [];
      const assets = [...new Set(freshOf(responses[0]).map(l => l.asset))].sort();
      return assets.length
        ? [
            search(
              'SELECT asset.resource_name, asset.text_asset.text FROM asset WHERE asset.resource_name IN (' +
                assets.map(a => "'" + a + "'").join(', ') +
                ')',
            ),
          ]
        : [];
    },
    match(responses) {
      const first = responses[0],
        data = object(first?.data) ? (first!.data as JsonObject) : {},
        whole = first?.status === 200 && !data.nextPageToken && Array.isArray(data.results ?? []),
        now = linksOfAnswer(first),
        names = now.map(l => l.name).sort(),
        fresh = freshOf(first),
        // Each asset this build created, linked as the field it was linked as: a new link of that field whose asset reads with exactly that text.
        texts = textsOf(responses[1]),
        spent = new Set<string>(),
        made = adds.every(a => {
          if (!/\/-\d+$/.test(a.asset)) return fresh.some(l => l.asset === a.asset && l.field_type === a.field_type);
          const text = created.find(c => c.temp === a.asset)?.text,
            hit = fresh.find(
              l =>
                !spent.has(l.name) &&
                l.field_type === a.field_type &&
                text !== undefined &&
                texts.get(l.asset) === text,
            );
          if (hit) spent.add(hit.name);
          return !!hit;
        }),
        // The review S2-4: another change can leave the counts and the names the swap would, so the links new since the review must be exactly the adds
        // (as many as there are, each existing asset linked in its field, each created text read), besides the removals being gone.
        applied =
          removed.every(n => !names.includes(n)) &&
          JSON.stringify(countsOf(now.map(l => l.field_type))) === JSON.stringify(after) &&
          fresh.length === adds.length &&
          made &&
          JSON.stringify(fresh.map(l => l.field_type).sort()) === JSON.stringify(adds.map(a => a.field_type).sort()),
        unapplied = JSON.stringify(names) === JSON.stringify(before),
        // A created text that could not be read cannot be told from another: nothing is settled.
        unread = created.length > 0 && fresh.length > 0 && responses.length < 2;
      if (!whole || unread || applied === unapplied) return {found: [], expected: 1, complete: false};
      return {found: applied ? [{index: 0, id: edit!.group + ' links'}] : [], expected: 1, complete: true};
    },
    receipt: found => ({results: found.map(f => ({resourceName: f.id}))}),
  };
}
/** An operation of a request body (Google's camelCase or AMCP's snake_case) in snake_case, as the build parse reads it. */
const snakeOperation = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(snakeOperation)
    : object(v)
      ? Object.fromEntries(
          Object.entries(v).map(([k, x]) => [k.replace(/[A-Z]/g, c => '_' + c.toLowerCase()), snakeOperation(x)]),
        )
      : v;
/** What the request does, for the reason an approver reads: it changes the links of one asset group, and what it removes are links (the review S3-9), not the group. */
export function groupEditOperation(edit: GroupEdit, state: unknown[]): DeclaredOperation {
  const links = currentLinks(state) ?? [],
    removes = edit.ops.flatMap(o => (o.kind === 'remove' ? [o] : []));
  return {
    operation: 'change',
    entity: 'asset link',
    plural: 'asset links',
    count: edit.ops.filter(o => o.kind !== 'asset').length,
    ...(removes.length
      ? {
          keeps: 'The link is removed; the asset itself stays, so it can be linked again.',
          targets: removes.map(o => ({
            id: o.name,
            detail: o.field_type,
            ...(links.find(l => l.name === o.name)?.status ? {status: links.find(l => l.name === o.name)!.status} : {}),
          })),
        }
      : {}),
  };
}
