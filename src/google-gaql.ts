import {MirrorError} from './errors.js';
import {nameCandidates} from './name-candidates.js';
import {pinnedJson} from './pinned-json.js';
import type {CompiledRequest, JsonObject} from './types.js';

/**
 * A local check of a Google Ads query before it is sent (R2.5 M12, G9-GAQL; the approved plan, workflow-seamlessness.md line 270).
 * Google answers a wrong field with an HTTP 400 that costs a round trip, so `search` and `searchStream` are read here first.
 *
 * What it refuses: a field path the pinned Google Ads document definitively lacks, with the close names of that message
 * (`campaign.start_date` is `campaign.start_date_time`), and one message that holds a value in SELECT (`campaign.maximize_conversions`: Google
 * answers PROHIBITED_FIELD_IN_SELECT_CLAUSE, field report RMF M.98, r25-google-rmf-fixes-2, 2026-12-10). The document says which field is one
 * message and which a value, not which message Google refuses, so the rule is the one the public v23 field tables bear out (they list the
 * values under every message that holds one, and never the message, except `keyword_plan.forecast_period`, which the table of the
 * generator lists): a message with no field, or only lists, a list of messages, and a filter or an ordering on a message are left to
 * Google. Which field is selectable is Google's answer per resource, which the document does not give: the fields of the bidding schemes of a campaign
 * are the one place this module holds Google's own list (below), and a field of them that Google does not list as selectable on campaign is refused
 * in SELECT as Google answers it (r25-google-rmf-fixes-3, RMF M.98 again, 2026-12-10). The table is generated from the pinned Discovery document
 * (tools/google-gaql-fields.mjs, generated/google-ads-gaql-fields.json), never read from `.mirror/` at run time. It lists every
 * field of every resource, `metrics` and `segments`, and a field is looked up in the schema of its own first name, so a
 * related resource's fields (`SELECT campaign.name FROM ad_group`) are legal. The table is a superset of what GAQL selects, so a
 * name it lacks is absent for certain; a name only the case or the underscores of which differ from a field, a resource it does
 * not list (a newer one, or a typo) and a query this module cannot read are never refused: the first two are warnings, the last
 * is left to Google.
 *
 * What it only warns about: three Google rules the document cannot settle (which field is selectable with which resource, which
 * may be filtered without being selected), seeded from the errors of the owner's White Friday launch (G9) and to be refined from
 * the live check LC-6. A warning never refuses. Warnings and issues are shown beside a dry run, and with a Google `queryError`,
 * where they say what the local pass found; a read that succeeds is never annotated.
 */
interface FieldTable {
  api_version: string;
  roots: Record<string, number>;
  /** Each message maps a field to the index of its message: 0 for a value, negative for a list of messages (see tools/google-gaql-fields.mjs). */
  messages: Record<string, number>[];
  /** The messages that hold a value and that Google selects as they are (`keyword_plan.forecast_period`). */
  selectable_messages: string[];
}
const fieldTable = () => pinnedJson<FieldTable>('generated/google-ads-gaql-fields.json');

export type GaqlClause = 'SELECT' | 'FROM' | 'WHERE' | 'ORDER BY';
export interface GaqlFinding {
  /** `error`: the query cannot succeed, so it is refused. `warning`: Google may refuse it, or the module cannot tell. */
  severity: 'error' | 'warning';
  /** Google's own QueryError name where there is one (UNRECOGNIZED_FIELD), else the name of the rule (MISSING_CAMPAIGN_FILTER). */
  rule: string;
  clause: GaqlClause;
  field: string;
  message: string;
  fix: string;
  did_you_mean?: string[];
}
export interface GaqlCheck {
  issues: GaqlFinding[];
  warnings: GaqlFinding[];
}
/** A query with more findings of one kind than this is reported on the first of them; the rest follow once these are fixed. */
const maxFindings = 25;
const show = (text: string) => (text.length <= 64 ? text : text.slice(0, 61) + '...');

interface Token {
  kind: 'word' | 'string' | 'number' | 'punct';
  text: string;
}
/** The tokens of a query, or undefined when some text is no GAQL token (an unterminated string, a symbol, a semicolon). */
function lex(query: string): Token[] | undefined {
  const pattern =
    /(\s+)|('(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*")|(-?\d+(?:\.\d+)?(?![\w.]))|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)|(!=|<=|>=|[=<>(),])/y;
  const out: Token[] = [];
  while (pattern.lastIndex < query.length) {
    const m = pattern.exec(query);
    if (!m) return undefined;
    if (m[2] !== undefined) out.push({kind: 'string', text: m[2]});
    else if (m[3] !== undefined) out.push({kind: 'number', text: m[3]});
    else if (m[4] !== undefined) out.push({kind: 'word', text: m[4]});
    else if (m[5] !== undefined) out.push({kind: 'punct', text: m[5]});
  }
  return out;
}

interface Parsed {
  from: string;
  select: string[];
  where: string[];
  order: string[];
  /** The fields a WHERE condition compares with `=`. */
  equal: Set<string>;
}
const clauseOrder: readonly string[] = ['SELECT', 'FROM', 'WHERE', 'ORDER BY', 'LIMIT', 'PARAMETERS'];
const fieldPaths = (tokens: Token[]) => tokens.filter(t => t.kind === 'word' && t.text.includes('.')).map(t => t.text);
/**
 * The clauses of a query and the dotted names in them. A name inside a string literal is one string token, so it is never read
 * as a field; the values a condition compares (a number, a quoted text, an enum or date word, a list) hold no dotted word. A
 * query that does not read as SELECT, FROM, [WHERE], [ORDER BY], [LIMIT], [PARAMETERS] in that order is not parsed.
 */
function parse(query: string): Parsed | undefined {
  const tokens = lex(query);
  if (!tokens) return undefined;
  const body: Token[][] = clauseOrder.map(() => []);
  let at = -1,
    depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (token.kind === 'punct' && (token.text === '(' || token.text === ')')) depth += token.text === '(' ? 1 : -1;
    if (depth < 0) return undefined;
    const word = token.kind === 'word' && depth === 0 ? token.text.toUpperCase() : '';
    const clause = word === 'ORDER' && tokens[i + 1]?.text.toUpperCase() === 'BY' ? 'ORDER BY' : word;
    const index = clauseOrder.indexOf(clause);
    if (index >= 0) {
      if (index <= at || (at < 0 && index > 0)) return undefined;
      at = index;
    } else if (at < 0) return undefined;
    else if (!(word === 'BY' && at === 3 && body[3]!.length === 0)) body[at]!.push(token);
  }
  const [select = [], from = [], where = [], order = []] = body,
    start = from[0];
  if (depth !== 0 || at < 1 || !select.length || select.length % 2 === 0) return undefined;
  if (select.some((t, i) => (i % 2 ? t.text !== ',' || t.kind !== 'punct' : t.kind !== 'word'))) return undefined;
  if (from.length !== 1 || start?.kind !== 'word' || start.text.includes('.')) return undefined;
  const equal = new Set<string>();
  for (const [i, t] of where.entries())
    if (t.kind === 'word' && t.text.includes('.') && where[i + 1]?.text === '=') equal.add(t.text);
  return {from: start.text, select: fieldPaths(select), where: fieldPaths(where), order: fieldPaths(order), equal};
}

/** A name without the underscore before a digit: the protocol buffer name has one only in a few fields (`google_analytics_4_settings`). */
const plain = (name: string) => name.replace(/_(?=\d)/g, '');
/** A name in lowercase and without underscores: two names that differ only in these are one spelling mistake apart. */
const loose = (name: string) => name.toLowerCase().replaceAll('_', '');
/** The field of a message by a name, spelled as the table spells it, with the index of its message. */
function child(message: Record<string, number>, name: string): {key: string; id: number} | undefined {
  if (Object.hasOwn(message, name)) return {key: name, id: message[name]!};
  const wanted = plain(name);
  for (const [key, id] of Object.entries(message)) if (plain(key) === wanted) return {key, id};
  return undefined;
}
type Walk =
  /** `end` is the index the path ends at (0 a value, positive one message, negative a list of messages); `path` is the path as the table spells it. */
  | {kind: 'ok'; end: number; path: string}
  | {kind: 'root'; name: string}
  | {kind: 'value'; at: string; name: string}
  | {kind: 'absent'; at: string; name: string; siblings: string[]};
/** The path walked from its first name down the table: it holds, or it names where it stops. */
function walk(path: string, table: FieldTable): Walk {
  const parts = path.split('.'),
    first = parts[0]!;
  if (!Object.hasOwn(table.roots, first)) return {kind: 'root', name: first};
  let id = table.roots[first]!;
  const spelled = [first];
  for (let i = 1; i < parts.length; i++) {
    const at = parts.slice(0, i).join('.'),
      name = parts[i]!;
    // A value (a string, a number, an enum, a list of those) has no fields: the table holds no free-form object.
    if (id === 0) return {kind: 'value', at, name};
    const message = table.messages[Math.abs(id) - 1]!,
      next = child(message, name);
    if (next === undefined) return {kind: 'absent', at, name, siblings: Object.keys(message)};
    id = next.id;
    spelled.push(next.key);
  }
  return {kind: 'ok', end: id, path: spelled.join('.')};
}
/** Whether a value can be reached from a message through the messages it holds one of: a list of messages is no value, Google selects it as it is. A message that holds itself is entered once. */
function holdsValue(table: FieldTable, id: number, held: number[] = [id]): boolean {
  return Object.values(table.messages[id - 1]!).some(
    next => next === 0 || (next > 0 && !held.includes(next) && holdsValue(table, next, [...held, next])),
  );
}
/** Whether a SELECT path is one message that Google refuses: it holds a value of its own or in a message it holds, and the table does not list it as selectable. */
const refusedMessage = (table: FieldTable, w: Extract<Walk, {kind: 'ok'}>) =>
  w.end > 0 && !table.selectable_messages.includes(w.path) && holdsValue(table, w.end);
/**
 * Which fields of a campaign Google lets a query select under its bidding schemes (r25-google-rmf-fixes-3, RMF M.98 again, the owner's showcase run on 057fa493,
 * 2026-12-10). The Discovery document lists every field of a message, and selectability is per resource: the state read of `update_mask: maximize_conversions`
 * selected `campaign.maximize_conversions.cpc_bid_ceiling_micros` and `.cpc_bid_floor_micros`, and Google answered HTTP 400 PROHIBITED_FIELD_IN_SELECT_CLAUSE,
 * because they are fields of `bidding_strategy` and not of `campaign`. This is Google's own list, the lead's reading of the v25 field reference of campaign
 * (https://developers.google.com/google-ads/api/fields/v25/campaign, fetched 2026-12-10): each field below has its own "Selectable: True" line there, and
 * manual_cpm, manual_cpv, manual_cpa and target_cpv are empty messages the page marks selectable, so they are selected whole. The page says nothing general about
 * the fields of a message, so a field of the document that the page does not list, under these schemes or any other message, is never selected on this evidence:
 * the fields of `maximize_conversions` and `maximize_conversion_value` that no section of the page lists are the four Google refuses (the first two seen live).
 * A test pins every row (tests/google-gaql-messages.test.mjs), and each of the sixteen schemes of src/google-state-reads.ts has one.
 */
const campaignScheme = (scheme: string, ...fields: string[]) => fields.map(field => 'campaign.' + scheme + '.' + field);
const campaignSelectable: ReadonlySet<string> = new Set([
  ...campaignScheme('maximize_conversions', 'target_cpa_micros'),
  ...campaignScheme('maximize_conversion_value', 'target_roas'),
  ...campaignScheme('target_cpa', 'target_cpa_micros', 'cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'),
  ...campaignScheme('target_roas', 'target_roas', 'cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'),
  ...campaignScheme('target_spend', 'target_spend_micros', 'cpc_bid_ceiling_micros'),
  ...campaignScheme('manual_cpc', 'enhanced_cpc_enabled'),
  ...campaignScheme('target_impression_share', 'location', 'location_fraction_micros', 'cpc_bid_ceiling_micros'),
  ...campaignScheme('commission', 'commission_rate_micros'),
  ...campaignScheme('percent_cpc', 'cpc_bid_ceiling_micros', 'enhanced_cpc_enabled'),
  ...campaignScheme('target_cpm', 'target_frequency_goal.target_count'),
  ...campaignScheme('fixed_cpm', 'goal'),
  ...campaignScheme('target_cpc', 'target_cpc_micros'),
]);
const campaignSelectedWhole: ReadonlySet<string> = new Set(
  ['manual_cpm', 'manual_cpv', 'manual_cpa', 'target_cpv'].map(scheme => 'campaign.' + scheme),
);
const campaignRefused: ReadonlySet<string> = new Set([
  ...campaignScheme('maximize_conversions', 'cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'),
  ...campaignScheme('maximize_conversion_value', 'cpc_bid_ceiling_micros', 'cpc_bid_floor_micros'),
]);

type MessageWalk = Extract<Walk, {kind: 'ok'}>;
/** The message a path names, or undefined for a path that is no message to read through: a value, a list of messages (Google selects it as it is), a message the table lists as selectable (`keyword_plan.forecast_period`), a path the table lacks, or a bare resource. */
function messageAt(table: FieldTable, path: string): MessageWalk | undefined {
  const w = path.includes('.') ? walk(path, table) : undefined;
  return w?.kind === 'ok' && w.end > 0 && !table.selectable_messages.includes(w.path) ? w : undefined;
}
/** Every value and every list of messages the table holds under a message, and the same inside each message it holds one of; a message that holds itself is entered once. */
function leavesUnder(table: FieldTable, w: MessageWalk): string[] {
  const out: string[] = [],
    enter = (at: string, id: number, held: number[]) => {
      for (const [name, next] of Object.entries(table.messages[id - 1]!))
        if (next <= 0) out.push(at + '.' + name);
        else if (!held.includes(next)) enter(at + '.' + name, next, [...held, next]);
    };
  enter(w.path, w.end, [w.end]);
  return out;
}
/** What a read through a message selects: the message itself where the evidence lists it whole, else the fields under it that the evidence lists. */
const readThrough = (table: FieldTable, w: MessageWalk): string[] =>
  campaignSelectedWhole.has(w.path) ? [w.path] : leavesUnder(table, w).filter(leaf => campaignSelectable.has(leaf));

/**
 * The fields a reader that has only a path (the mask of an update, src/google-state-reads.ts) selects to read the message the path names, without selecting the
 * message, which Google refuses (r25-google-rmf-fixes-2, RMF M.98, 2026-12-10): the values and the lists of messages under it, and the same inside each message it
 * holds one of, that the evidence above lists as selectable on its resource (r25-google-rmf-fixes-3). A message nothing is listed for gives [], never a field
 * without evidence that Google allows it on that resource; a message the evidence lists whole gives itself. Undefined for a path that is no message to read
 * through (see `messageAt`). A message that holds itself is entered once.
 */
export function gaqlMessageLeaves(path: string): string[] | undefined {
  const table = fieldTable(),
    w = messageAt(table, path);
  return w && readThrough(table, w);
}

/**
 * What a read through a path leaves out, which the review says it does not read (r25-google-rmf-fixes-3): the fields the table holds under the message that
 * `gaqlMessageLeaves` does not give, or, for a field Google refuses on campaign, the field itself. [] for anything read as it is.
 */
export function gaqlUnreadLeaves(path: string): string[] {
  const table = fieldTable(),
    w = messageAt(table, path);
  if (w) {
    const read = readThrough(table, w);
    return leavesUnder(table, w).filter(leaf => !read.includes(leaf));
  }
  const leaf = path.includes('.') ? walk(path, table) : undefined;
  return leaf?.kind === 'ok' && campaignRefused.has(leaf.path) ? [leaf.path] : [];
}

const closeNames = (name: string, candidates: string[]) => nameCandidates(name, candidates).did_you_mean as string[];
function unmapped(root: string, clause: GaqlClause, table: FieldTable): GaqlFinding {
  const close = closeNames(root, Object.keys(table.roots)),
    v = table.api_version;
  return {
    severity: 'warning',
    rule: 'UNMAPPED_RESOURCE',
    clause,
    field: show(root),
    message: 'Google Ads ' + v + ' has no resource named ' + show(root) + ', so AMCP cannot check its fields.',
    fix: close.length
      ? 'Check the spelling; close names: ' + close.join(', ') + '.'
      : 'Check the spelling; resource names are lowercase snake_case, such as campaign or ad_group_ad.',
    ...(close.length ? {did_you_mean: close} : {}),
  };
}
function absent(clause: GaqlClause, path: string, w: Extract<Walk, {kind: 'absent'}>, v: string): GaqlFinding {
  // The same name in other letters or with other underscores is a likely slip, not proof: Google's own rule is not read from the document.
  const near = w.siblings.find(s => loose(s) === loose(w.name)),
    close = (near ? [near] : closeNames(w.name, w.siblings)).map(n => w.at + '.' + n);
  return {
    severity: near ? 'warning' : 'error',
    rule: 'UNRECOGNIZED_FIELD',
    clause,
    field: show(path),
    message: near
      ? show(path) + ' differs from the Google Ads ' + v + ' field ' + close[0] + ' only in letters or underscores.'
      : show(path) +
        ' is not a Google Ads ' +
        v +
        ' field: ' +
        show(w.at) +
        ' has no field ' +
        show(w.name) +
        '. Google answers UNRECOGNIZED_FIELD.',
    fix: close.length
      ? 'Use ' + close.join(' or ') + '.'
      : 'Check the Google Ads ' + v + ' reference for the fields of ' + show(w.at) + '.',
    ...(close.length ? {did_you_mean: close} : {}),
  };
}

/**
 * One message that holds a value in SELECT: Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE (field report RMF M.98); its fields are what a query selects.
 * The fix names only fields Google lists as selectable on that resource (r25-google-rmf-fixes-3: it suggested the two the live prepare was refused for), or none.
 */
function selectedMessage(path: string, v: string): GaqlFinding {
  const leaves = gaqlMessageLeaves(path) ?? [];
  return {
    severity: 'error',
    rule: 'PROHIBITED_FIELD_IN_SELECT_CLAUSE',
    clause: 'SELECT',
    field: show(path),
    message:
      show(path) +
      ' is a message of Google Ads ' +
      v +
      ', not a value, and Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE to a message in SELECT.',
    fix:
      'Select a field of it' +
      (leaves.length
        ? ', such as ' + leaves.slice(0, 3).join(', ')
        : ', one the Google Ads ' + v + ' field reference lists as selectable') +
      '.',
  };
}
/** One campaign field that Google does not list as selectable on campaign (r25-google-rmf-fixes-3, RMF M.98 again): Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE, as the live prepare was answered. */
function refusedLeaf(path: string, v: string): GaqlFinding {
  return {
    severity: 'error',
    rule: 'PROHIBITED_FIELD_IN_SELECT_CLAUSE',
    clause: 'SELECT',
    field: show(path),
    message:
      show(path) +
      ' is not a field of Google Ads ' +
      v +
      ' that a query selects on campaign, and Google answers PROHIBITED_FIELD_IN_SELECT_CLAUSE.',
    fix: 'Leave it out of SELECT: Google lists it as selectable on bidding_strategy, not on campaign.',
  };
}

/** A date segment may filter a query without being selected (it narrows the range and splits no row). */
const dateSegment = /^segments\.(?:date|week|month|quarter|year)$/;
/**
 * Resources whose fields Google refuses in the SELECT of a query FROM another resource, and the resource that does allow them
 * (PROHIBITED_RESOURCE_TYPE_IN_SELECT_CLAUSE; seen with campaign_budget fields FROM ad_group, G9).
 */
const prohibitedSelects = [{from: 'ad_group', resource: 'campaign_budget', instead: 'campaign'}];

/** The findings of a query: `issues` are what no query can survive, `warnings` what Google may refuse or AMCP cannot settle. */
export function checkGaql(query: string): GaqlCheck {
  const table = fieldTable(),
    v = table.api_version,
    found: GaqlCheck = {issues: [], warnings: []},
    parsed = parse(query),
    seen = new Set<string>();
  if (!parsed) return found;
  const add = (f: GaqlFinding) => {
    const list = f.severity === 'error' ? found.issues : found.warnings,
      key = f.rule + '|' + f.field;
    if (list.length < maxFindings && !seen.has(key)) {
      seen.add(key);
      list.push(f);
    }
  };
  if (!Object.hasOwn(table.roots, parsed.from)) add(unmapped(parsed.from, 'FROM', table));
  const clauses: [GaqlClause, string[]][] = [
    ['SELECT', parsed.select],
    ['WHERE', parsed.where],
    ['ORDER BY', parsed.order],
  ];
  for (const [clause, paths] of clauses)
    for (const path of paths) {
      const w = walk(path, table);
      if (w.kind === 'root') add(unmapped(w.name, clause, table));
      else if (w.kind === 'absent') add(absent(clause, path, w, v));
      else if (w.kind === 'ok' && clause === 'SELECT' && refusedMessage(table, w)) add(selectedMessage(path, v));
      else if (w.kind === 'ok' && clause === 'SELECT' && campaignRefused.has(w.path)) add(refusedLeaf(path, v));
      else if (w.kind === 'value')
        add({
          severity: 'error',
          rule: 'UNRECOGNIZED_FIELD',
          clause,
          field: show(path),
          message: show(w.at) + ' is a plain value in Google Ads ' + v + ', so ' + show(path) + ' is not a field.',
          fix: 'Select ' + show(w.at) + ' itself.',
        });
    }
  // The rule table. Each rule is a warning, and each says what Google answers and the fix.
  const selected = new Set(parsed.select),
    rule = (name: string, clause: GaqlClause, field: string, message: string, fix: string) =>
      add({severity: 'warning', rule: name, clause, field: show(field), message, fix});
  for (const [clause, paths] of [
    ['WHERE', parsed.where],
    ['ORDER BY', parsed.order],
  ] as const)
    for (const path of paths)
      // Fields of the queried resource itself, metrics and date segments filter without being selected in queries AMCP
      // runs; the rest is the filter on `campaign.status` and `ad_group.status` that Google refused (G9). ORDER BY needs the field.
      if (
        !selected.has(path) &&
        (clause === 'ORDER BY' ||
          !(path.startsWith(parsed.from + '.') || path.startsWith('metrics.') || dateSegment.test(path)))
      )
        rule(
          'EXPECTED_REFERENCED_FIELD_IN_SELECT_CLAUSE',
          clause,
          path,
          clause +
            ' uses ' +
            show(path) +
            ', which SELECT does not name. Google can refuse this as EXPECTED_REFERENCED_FIELD_IN_SELECT_CLAUSE.',
          'Add ' + show(path) + ' to SELECT.',
        );
  for (const p of prohibitedSelects) {
    const path = parsed.from === p.from ? parsed.select.find(s => s.startsWith(p.resource + '.')) : undefined;
    if (path)
      rule(
        'PROHIBITED_RESOURCE_TYPE_IN_SELECT_CLAUSE',
        'SELECT',
        path,
        show(path) +
          ' comes from ' +
          p.resource +
          ', which Google does not allow in a query FROM ' +
          p.from +
          ' (PROHIBITED_RESOURCE_TYPE_IN_SELECT_CLAUSE).',
        'Query FROM ' +
          p.instead +
          ' to read ' +
          p.resource +
          ' fields, or select ' +
          p.instead +
          '.' +
          p.resource +
          ' here and read the ' +
          p.resource +
          ' in a second query.',
      );
  }
  if (parsed.from === 'shopping_product' && !parsed.equal.has('shopping_product.campaign')) {
    const path = parsed.select.find(
      s => s === 'shopping_product.campaign' || s === 'shopping_product.ad_group' || s.startsWith('campaign.'),
    );
    if (path)
      rule(
        'MISSING_CAMPAIGN_FILTER',
        'WHERE',
        'shopping_product.campaign',
        'A query FROM shopping_product that selects ' +
          show(path) +
          ' needs an equality filter on shopping_product.campaign; Google answers MISSING_CAMPAIGN_FILTER without it.',
        "Add WHERE shopping_product.campaign = 'customers/<customer_id>/campaigns/<campaign_id>', or select only fields of the whole account's products.",
      );
  }
  return found;
}

const searchPath = /^\/v\d+\/customers\/[^/]+\/googleAds:search(?:Stream)?$/;
/** The GAQL of a Google Ads `search` or `searchStream` request, or undefined for any other request. */
export function gaqlQuery(plan: CompiledRequest): string | undefined {
  if (
    plan.gateway !== 'google_ads_native_action' ||
    plan.method !== 'POST' ||
    plan.specialTransport ||
    !searchPath.test(plan.path)
  )
    return undefined;
  const query = (plan.body as JsonObject | undefined)?.query;
  return typeof query === 'string' ? query : undefined;
}

/**
 * Before the request is sent: a field the pinned document lacks is refused with INVALID_ARGUMENT, `details.field` and `clause` of the first
 * issue, the close names, and every issue and warning of the query. A dry run is not refused: it shows them (googleGaqlPreview).
 */
export function validateGoogleGaql(plan: CompiledRequest, input: JsonObject): void {
  const query = gaqlQuery(plan);
  if (query === undefined || input.dry_run === true) return;
  const {issues, warnings} = checkGaql(query),
    first = issues[0];
  if (!first) return;
  // A message in SELECT is a field Google Ads has and refuses to select: the sentence says which.
  const missing = issues.every(issue => issue.rule === 'UNRECOGNIZED_FIELD');
  throw new MirrorError(
    'INVALID_ARGUMENT',
    'The query ' +
      (missing
        ? 'names ' + (issues.length === 1 ? 'a field' : issues.length + ' fields') + ' that Google Ads does not have'
        : 'has ' + (issues.length === 1 ? 'a problem' : issues.length + ' problems') + ' that Google Ads refuses') +
      ', so AMCP did not send it. ' +
      first.message +
      ' ' +
      first.fix,
    {
      field: first.field,
      clause: first.clause,
      did_you_mean: first.did_you_mean ?? [],
      gaql_issues: issues,
      ...(warnings.length ? {gaql_warnings: warnings} : {}),
    },
  );
}
/** What a dry run of a Google search shows beside the request it did not send. */
export function googleGaqlPreview(plan: CompiledRequest): JsonObject | undefined {
  const query = gaqlQuery(plan);
  if (query === undefined) return undefined;
  const {issues, warnings} = checkGaql(query);
  return {gaql_issues: issues, gaql_warnings: warnings};
}
/** A Google refusal of the query itself (a `queryError`) with what the local pass found, as `details.gaql_issues`. */
export function googleGaqlSafeError(plan: CompiledRequest, error: unknown): unknown {
  const query = gaqlQuery(plan);
  if (query === undefined || !(error instanceof MirrorError)) return error;
  const rows = error.details.provider_errors;
  if (!Array.isArray(rows) || !rows.some(row => row?.code === 'QUERY_ERROR')) return error;
  const {issues, warnings} = checkGaql(query);
  if (issues.length || warnings.length) error.details = {...error.details, gaql_issues: [...issues, ...warnings]};
  return error;
}
