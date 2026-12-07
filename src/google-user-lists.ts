import {MirrorError} from './errors.js';
import type {JsonObject} from './types.js';
import {violationSet} from './violation-set.js';

/**
 * Rule-based Google Ads user lists (website and app visitors), per the v23 UserList, RuleBasedUserListInfo,
 * FlexibleRuleUserListInfo, FlexibleRuleOperandInfo, UserListRuleInfo and rule item references, the user_list GAQL
 * field reference and the "Visitors to your website" guide (checked 2026-09-26). membership_life_span is ignored for
 * rule-based lists, so each rule states its lookback window; flexible rules support only OR of ANDs; a date rule's
 * value overrides offset_in_days. Customer Match lists are created empty from CrmBasedUserListInfo (r25-google-crm-lists,
 * v23 UserList, CrmBasedUserListInfo and the key and source enums); people are loaded through the Data Manager route.
 * Lookalike, logical and basic lists, and removal, stay outside.
 */
const obj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const order = (a: unknown, b: unknown) => {
  const x = JSON.stringify(a),
    y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
function invalid(message: string): never {
  throw new MirrorError('INVALID_GOOGLE_USER_LIST', message);
}
const stringOps = [
  'CONTAINS',
  'EQUALS',
  'STARTS_WITH',
  'ENDS_WITH',
  'NOT_CONTAINS',
  'NOT_EQUALS',
  'NOT_STARTS_WITH',
  'NOT_ENDS_WITH',
];
const numberOps = ['EQUALS', 'NOT_EQUALS', 'GREATER_THAN', 'GREATER_THAN_OR_EQUAL', 'LESS_THAN', 'LESS_THAN_OR_EQUAL'];
const dateOps = ['EQUALS', 'NOT_EQUALS', 'BEFORE', 'AFTER'];
/** AMCP bounds on rule size; Google documents none. */
const maxOperands = 10,
  maxGroups = 10,
  maxItems = 10;
/** Rule variable names begin with an ASCII letter, underscore or non-ASCII character; built-ins are url__ and ref_url__. */
const ruleName = /^[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]{0,99}$/;
const integer = (v: unknown, min: number, max: number) => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
};
function keys(v: JsonObject, allowed: string[], at: string) {
  const extra = Object.keys(v).find(k => !allowed.includes(k));
  if (extra) invalid('"' + at + '.' + extra + '" is outside the rule-based user list contract.');
}

/** Operation-level checks, before the generic configuration field checks, so each refusal says why. */
export function assertGoogleUserListOperation(kind: string, op: JsonObject): void {
  if (kind !== 'userLists') return;
  // r25-violations-waves-2a: every broken rule at once.
  const set = violationSet('INVALID_GOOGLE_USER_LIST');
  set.rule('remove', () => {
    if (op.remove !== undefined)
      invalid('User list removal is not qualified: a removed list stops the campaigns and ad groups that target it.');
  });
  const r = op.create ?? op.update;
  if (obj(r)) {
    set.rule('create', () => {
      const other = ['logicalUserList', 'basicUserList', 'lookalikeUserList', 'similarUserList'].find(
        k => r[k] !== undefined,
      );
      // A Customer Match list (crmBasedUserList) is created here (r25-google-crm-lists); people are loaded into it afterwards through the Data Manager route (src/google-data-manager.ts).
      if (other) invalid('"' + other + '" lists are not qualified; create a rule-based or a Customer Match list.');
    });
    // Customer Match lists take membershipLifeSpan (0-540 days, checked with the record); other lists ignore it. A create names its list type;
    // an update does not, so an update is judged by the type of the list the review read (validateGoogleUserListState), never here.
    set.rule('membershipLifeSpan', () => {
      if (op.create && r.membershipLifeSpan !== undefined && r.crmBasedUserList === undefined)
        invalid('membershipLifeSpan is ignored for rule-based lists; set lookbackWindowDays on each rule instead.');
    });
  }
  set.done();
}
type RuleSet = ReturnType<typeof violationSet>;
/** One rule item; the type and the kind object guard what reads them, and the URL rule reads a value that held. */
function ruleItem(item: unknown, at: string, set: RuleSet) {
  if (!set.rule(at, () => !obj(item) && invalid(at + ' must be a rule item object.'))) return;
  const it = item as JsonObject;
  set.rule(at, () => keys(it, ['name', 'stringRuleItem', 'numberRuleItem', 'dateRuleItem'], at));
  set.rule(at + '.name', () => {
    if (typeof it.name !== 'string' || !ruleName.test(it.name))
      invalid(
        at +
          '.name must be a tag parameter name such as url__ or ref_url__ (letters, digits and underscores, not starting with a digit).',
      );
  });
  const kinds = ['stringRuleItem', 'numberRuleItem', 'dateRuleItem'].filter(k => it[k] !== undefined);
  if (
    !set.rule(at, () => {
      if (kinds.length !== 1) invalid(at + ' needs exactly one of stringRuleItem, numberRuleItem and dateRuleItem.');
    })
  )
    return;
  const kind = kinds[0]!,
    v = it[kind];
  if (!set.rule(at + '.' + kind, () => !obj(v) && invalid(at + '.' + kind + ' must be an object.'))) return;
  const o = v as JsonObject;
  if (kind === 'stringRuleItem') {
    set.rule(at + '.' + kind, () => keys(o, ['operator', 'value'], at + '.' + kind));
    set.rule(at + '.stringRuleItem.operator', () => {
      if (!stringOps.includes(o.operator))
        invalid(at + '.stringRuleItem.operator must be one of ' + stringOps.join(', ') + '.');
    });
    const text = set.rule(at + '.stringRuleItem.value', () => {
      if (typeof o.value !== 'string' || !o.value || [...o.value].length > 1024 || /[\u0000-\u001f]/.test(o.value))
        invalid(at + '.stringRuleItem.value must be nonempty text of at most 1024 characters.');
    });
    if (text)
      set.rule(at + '.stringRuleItem.value', () => {
        if (['url__', 'ref_url__'].includes(it.name) && /["'()\t\n\r]/.test(o.value))
          invalid(at + '.stringRuleItem.value: URL rules cannot contain quotes, parentheses, tabs or newlines.');
      });
  } else if (kind === 'numberRuleItem') {
    set.rule(at + '.' + kind, () => keys(o, ['operator', 'value'], at + '.' + kind));
    set.rule(at + '.numberRuleItem.operator', () => {
      if (!numberOps.includes(o.operator))
        invalid(at + '.numberRuleItem.operator must be one of ' + numberOps.join(', ') + '.');
    });
    set.rule(at + '.numberRuleItem.value', () => {
      if (typeof o.value !== 'number' || !Number.isFinite(o.value))
        invalid(at + '.numberRuleItem.value must be a number.');
    });
  } else {
    set.rule(at + '.' + kind, () => keys(o, ['operator', 'value', 'offsetInDays'], at + '.' + kind));
    set.rule(at + '.dateRuleItem.operator', () => {
      if (!dateOps.includes(o.operator))
        invalid(at + '.dateRuleItem.operator must be one of ' + dateOps.join(', ') + '.');
    });
    set.rule(at + '.dateRuleItem', () => {
      if ((o.value === undefined) === (o.offsetInDays === undefined))
        invalid(at + '.dateRuleItem needs value or offsetInDays, not both; Google lets value override offsetInDays.');
    });
    set.rule(at + '.dateRuleItem.value', () => {
      if (o.value !== undefined && (typeof o.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.value)))
        invalid(at + '.dateRuleItem.value must be YYYY-MM-DD, in the customer time zone.');
    });
    set.rule(at + '.dateRuleItem.offsetInDays', () => {
      if (o.offsetInDays !== undefined && !integer(o.offsetInDays, -3650, 3650))
        invalid(at + '.dateRuleItem.offsetInDays must be a whole number of days.');
    });
  }
}
function operand(op: unknown, at: string, set: RuleSet) {
  if (!set.rule(at, () => !obj(op) && invalid(at + ' must be an operand object.'))) return;
  const o = op as JsonObject;
  set.rule(at, () => keys(o, ['rule', 'lookbackWindowDays'], at));
  set.rule(at + '.lookbackWindowDays', () => {
    if (!integer(o.lookbackWindowDays, 1, 540))
      invalid(
        at +
          '.lookbackWindowDays must be 1-540 days: rule-based lists ignore membershipLifeSpan, so each rule states how far back visits count.',
      );
  });
  const r = o.rule;
  if (!set.rule(at + '.rule', () => !obj(r) && invalid(at + '.rule must be an object.'))) return;
  const rule = r as JsonObject;
  set.rule(at + '.rule', () => keys(rule, ['ruleType', 'ruleItemGroups'], at + '.rule'));
  set.rule(at + '.rule.ruleType', () => {
    if (rule.ruleType !== undefined && rule.ruleType !== 'OR_OF_ANDS')
      invalid(at + '.rule.ruleType: flexible rule lists support only OR_OF_ANDS.');
  });
  const groups = rule.ruleItemGroups;
  if (
    !set.rule(at + '.rule.ruleItemGroups', () => {
      if (!Array.isArray(groups) || !groups.length || groups.length > maxGroups)
        invalid(at + '.rule.ruleItemGroups must hold 1-' + maxGroups + ' groups.');
    })
  )
    return;
  (groups as unknown[]).forEach((g: unknown, i: number) => {
    const gat = at + '.rule.ruleItemGroups[' + i + ']';
    if (!set.rule(gat, () => !obj(g) && invalid(gat + ' must be an object.'))) return;
    const group = g as JsonObject;
    set.rule(gat, () => keys(group, ['ruleItems'], gat));
    const items = group.ruleItems;
    if (
      !set.rule(gat + '.ruleItems', () => {
        if (!Array.isArray(items) || !items.length || items.length > maxItems)
          invalid(gat + '.ruleItems must hold 1-' + maxItems + ' items.');
      })
    )
      return;
    (items as unknown[]).forEach((item: unknown, j: number) => ruleItem(item, gat + '.ruleItems[' + j + ']', set));
  });
}
const uploadKeys = ['CONTACT_INFO', 'CRM_ID', 'MOBILE_ADVERTISING_ID'];
const sources = ['FIRST_PARTY', 'THIRD_PARTY_CREDIT_BUREAU', 'THIRD_PARTY_PARTNER_DATA', 'THIRD_PARTY_VOTER_FILE'];
/** v23 CrmBasedUserListInfo: the upload key type is required on create and one list holds one kind of key; app_id for mobile IDs. */
function crmRecord(r: JsonObject, set: RuleSet): void {
  const c = r.crmBasedUserList;
  if (!set.rule('crmBasedUserList', () => !obj(c) && invalid('crmBasedUserList must be an object.'))) return set.done();
  const b = c as JsonObject;
  set.rule('crmBasedUserList', () => keys(b, ['uploadKeyType', 'appId', 'dataSourceType'], 'crmBasedUserList'));
  set.rule('crmBasedUserList.uploadKeyType', () => {
    if (!uploadKeys.includes(b.uploadKeyType))
      invalid('crmBasedUserList.uploadKeyType is required: one of ' + uploadKeys.join(', ') + '.');
  });
  set.rule('crmBasedUserList.appId', () => {
    const mobile = b.uploadKeyType === 'MOBILE_ADVERTISING_ID';
    if (mobile && (typeof b.appId !== 'string' || !b.appId))
      invalid(
        'crmBasedUserList.appId is required for MOBILE_ADVERTISING_ID (the App Store ID or the Android package name).',
      );
    if (!mobile && b.appId !== undefined && uploadKeys.includes(b.uploadKeyType))
      invalid('crmBasedUserList.appId applies only to MOBILE_ADVERTISING_ID lists.');
  });
  set.rule('crmBasedUserList.dataSourceType', () => {
    if (b.dataSourceType !== undefined && !sources.includes(b.dataSourceType))
      invalid('crmBasedUserList.dataSourceType is one of ' + sources.join(', ') + ' (FIRST_PARTY when omitted).');
  });
  set.rule('membershipLifeSpan', () => lifeSpanRule(r.membershipLifeSpan));
  set.done();
}
/**
 * The Customer Match life span rule, one for a create (crmRecord) and an update of a list the review read as CRM_BASED (validateGoogleUserListState).
 * Google's UserList reference, v23 (https://developers.google.com/google-ads/api/reference/rpc/v23/UserList, read 2026-12-07): "This field must be
 * between 0 and 540 inclusive", and it is "ignored for logical_user_list and rule_based_user_list types". The Customer Match guide
 * (https://developers.google.com/google-ads/api/docs/remarketing/audience-segments/customer-match/get-started, read 2026-12-07): "no more than 540,
 * which is also the default"; unlimited membership ended on April 7, 2025. Neither page marks the field immutable, so an update is sent and Google decides.
 */
function lifeSpanRule(n: unknown): void {
  if (n !== undefined && !(typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 540))
    invalid(
      'membershipLifeSpan is a whole number of days from 0 to 540 (Google ended infinite membership for Customer Match lists on 2025-04-07).',
    );
}
/** Record checks after the generic field checks: an open rule-based list with explicit operators and lookback windows. */
export function assertGoogleUserListRecord(kind: string, r: JsonObject, creating: boolean): void {
  if (kind !== 'userLists') return;
  const set = violationSet('INVALID_GOOGLE_USER_LIST');
  set.rule('description', () => {
    if (
      r.description !== undefined &&
      (typeof r.description !== 'string' || [...r.description].length > 1024 || /[\u0000\r\n]/.test(r.description))
    )
      invalid('description must be at most 1024 characters without line breaks.');
  });
  set.rule('membershipStatus', () => {
    if (r.membershipStatus !== undefined && !(creating ? ['OPEN'] : ['OPEN', 'CLOSED']).includes(r.membershipStatus))
      invalid(
        creating ? 'Create the list OPEN; a CLOSED list collects no one.' : 'membershipStatus must be OPEN or CLOSED.',
      );
  });
  if (!creating) return set.done();
  if (
    !set.rule('ruleBasedUserList', () => {
      if ((r.ruleBasedUserList === undefined) === (r.crmBasedUserList === undefined))
        invalid(
          'Send exactly one of ruleBasedUserList (website or app visitors) and crmBasedUserList (Customer Match).',
        );
    })
  )
    return set.done();
  if (r.crmBasedUserList !== undefined) return crmRecord(r, set);
  const rb = r.ruleBasedUserList;
  if (!set.rule('ruleBasedUserList', () => !obj(rb) && invalid('ruleBasedUserList must be an object.')))
    return set.done();
  const b = rb as JsonObject;
  set.rule('ruleBasedUserList', () => keys(b, ['prepopulationStatus', 'flexibleRuleUserList'], 'ruleBasedUserList'));
  set.rule('ruleBasedUserList.prepopulationStatus', () => {
    if (b.prepopulationStatus !== undefined && b.prepopulationStatus !== 'REQUESTED')
      invalid(
        'prepopulationStatus is REQUESTED (include matching visitors from the last 30 days, Display only) or omitted.',
      );
  });
  const flex = b.flexibleRuleUserList;
  if (
    !set.rule(
      'ruleBasedUserList.flexibleRuleUserList',
      () => !obj(flex) && invalid('ruleBasedUserList.flexibleRuleUserList is required.'),
    )
  )
    return set.done();
  const f = flex as JsonObject;
  set.rule('flexibleRuleUserList', () =>
    keys(f, ['inclusiveRuleOperator', 'inclusiveOperands', 'exclusiveOperands'], 'flexibleRuleUserList'),
  );
  set.rule('flexibleRuleUserList.inclusiveRuleOperator', () => {
    if (f.inclusiveRuleOperator !== 'AND' && f.inclusiveRuleOperator !== 'OR')
      invalid('flexibleRuleUserList.inclusiveRuleOperator must be AND or OR.');
  });
  const inclusive = set.rule('flexibleRuleUserList.inclusiveOperands', () => {
    if (!Array.isArray(f.inclusiveOperands) || !f.inclusiveOperands.length || f.inclusiveOperands.length > maxOperands)
      invalid('flexibleRuleUserList.inclusiveOperands must hold 1-' + maxOperands + ' operands.');
  });
  const exclusive = set.rule('flexibleRuleUserList.exclusiveOperands', () => {
    if (
      f.exclusiveOperands !== undefined &&
      (!Array.isArray(f.exclusiveOperands) || f.exclusiveOperands.length > maxOperands)
    )
      invalid('flexibleRuleUserList.exclusiveOperands holds at most ' + maxOperands + ' operands.');
  });
  // An operand list is walked only when its own size rule held.
  if (inclusive)
    f.inclusiveOperands.forEach((o: unknown, i: number) => operand(o, 'inclusiveOperands[' + i + ']', set));
  if (exclusive)
    (f.exclusiveOperands ?? []).forEach((o: unknown, i: number) => operand(o, 'exclusiveOperands[' + i + ']', set));
  set.done();
}
/** The list type a review read of an existing list, when it says one. */
const listType = (found: JsonObject | undefined): string | undefined =>
  typeof found?.type === 'string' && found.type && found.type !== 'UNKNOWN' && found.type !== 'UNSPECIFIED'
    ? found.type
    : undefined;
/**
 * For updates: the existing list is a rule-based or Customer Match list this account can edit. A membershipLifeSpan in the update is judged as a
 * create of the list's own type is (r25-small-fixes 3): the Customer Match bounds for CRM_BASED, ignored (refused, as on create) for RULE_BASED,
 * and for a list whose type the read does not say it is left to Google.
 */
export function validateGoogleUserListState(found: JsonObject, op?: JsonObject): void {
  if (found.readOnly === true)
    throw new MirrorError(
      'INVALID_GOOGLE_USER_LIST',
      'This user list is read-only for the account (shared or external).',
    );
  const type = listType(found);
  if (type !== undefined && type !== 'RULE_BASED' && type !== 'CRM_BASED')
    throw new MirrorError(
      'INVALID_GOOGLE_USER_LIST',
      'Only rule-based and Customer Match user lists are edited under this contract; this list is ' + type + '.',
    );
  const span = op?.update?.membershipLifeSpan;
  if (span === undefined) return;
  if (type === 'CRM_BASED') lifeSpanRule(span);
  else if (type === 'RULE_BASED')
    invalid('membershipLifeSpan is ignored for rule-based lists; set lookbackWindowDays on each rule instead.');
}
/** What the review says of an update's membershipLifeSpan: the list type it was judged by, or that the read gave none and Google decides. */
export function userListLifeSpanNote(found: JsonObject | undefined): string {
  const type = listType(found);
  return type === undefined
    ? 'The review’s read of the list did not say its type, so AMCP did not check membershipLifeSpan (Customer Match lists take 0 to 540 days); Google decides.'
    : 'Checked as a ' + type + ' list, the type the review read.';
}
function item(v: JsonObject): JsonObject {
  const out: JsonObject = {name: v.name};
  if (obj(v.stringRuleItem)) out.stringRuleItem = {operator: v.stringRuleItem.operator, value: v.stringRuleItem.value};
  if (obj(v.numberRuleItem))
    out.numberRuleItem = {operator: v.numberRuleItem.operator, value: Number(v.numberRuleItem.value)};
  if (obj(v.dateRuleItem))
    out.dateRuleItem = {
      operator: v.dateRuleItem.operator,
      ...(v.dateRuleItem.value !== undefined ? {value: v.dateRuleItem.value} : {}),
      ...(v.dateRuleItem.offsetInDays !== undefined ? {offsetInDays: String(v.dateRuleItem.offsetInDays)} : {}),
    };
  return out;
}
function operandCanonical(o: JsonObject): JsonObject {
  const r = obj(o.rule) ? o.rule : {};
  return {
    lookbackWindowDays: o.lookbackWindowDays === undefined ? null : String(o.lookbackWindowDays),
    rule: {
      ruleType: r.ruleType ?? 'OR_OF_ANDS',
      ruleItemGroups: (Array.isArray(r.ruleItemGroups) ? r.ruleItemGroups : [])
        .map((g: JsonObject) => ({ruleItems: (Array.isArray(g?.ruleItems) ? g.ruleItems : []).map(item).sort(order)}))
        .sort(order),
    },
  };
}
/**
 * The list in comparable form, for sent and read values alike: operands, groups and items as sets (AND and OR do not
 * depend on order), 64-bit numbers as strings, the documented OR_OF_ANDS default, empty exclusions as absent, and any
 * prepopulation outcome as the request that caused it. Only fields present are changed. Idempotent.
 */
export function googleUserListCanonical(value: unknown): any {
  if (!obj(value)) return value;
  const out: JsonObject = {...value},
    rb = out.ruleBasedUserList;
  // int64 reads as a string; an omitted data source is FIRST_PARTY (v23 CrmBasedUserListInfo).
  if (
    out.membershipLifeSpan !== undefined &&
    out.membershipLifeSpan !== null &&
    /^\d+$/.test(String(out.membershipLifeSpan))
  )
    out.membershipLifeSpan = Number(out.membershipLifeSpan);
  if (obj(out.crmBasedUserList)) out.crmBasedUserList = {dataSourceType: 'FIRST_PARTY', ...out.crmBasedUserList};
  if (obj(rb)) {
    const c: JsonObject = {...rb};
    if (['REQUESTED', 'FINISHED', 'FAILED'].includes(c.prepopulationStatus)) c.prepopulationStatus = 'REQUESTED';
    if (obj(c.flexibleRuleUserList)) {
      const f: JsonObject = {...c.flexibleRuleUserList};
      for (const k of ['inclusiveOperands', 'exclusiveOperands']) {
        if (Array.isArray(f[k]) && f[k].length) f[k] = f[k].map(operandCanonical).sort(order);
        else delete f[k];
      }
      c.flexibleRuleUserList = f;
    }
    out.ruleBasedUserList = c;
  }
  return out;
}
export function googleUserListImpact(
  body: JsonObject,
  read?: (resourceName: unknown) => JsonObject | undefined,
): JsonObject {
  const ops = (Array.isArray(body.operations) ? body.operations : []) as JsonObject[];
  const lists = ops.map(op => {
    const r = op.create ?? op.update ?? {},
      f = r.ruleBasedUserList?.flexibleRuleUserList;
    return {
      operation: op.create ? 'create' : 'update',
      name: r.name ?? null,
      ...(op.update && r.membershipLifeSpan !== undefined
        ? {membership_life_span: {days: r.membershipLifeSpan, check: userListLifeSpanNote(read?.(r.resourceName))}}
        : {}),
      ...(f
        ? {
            inclusive_rules: f.inclusiveOperands?.length ?? 0,
            inclusive_rule_operator: f.inclusiveRuleOperator,
            exclusive_rules: f.exclusiveOperands?.length ?? 0,
            lookback_window_days: (f.inclusiveOperands ?? []).map((o: JsonObject) => Number(o.lookbackWindowDays)),
          }
        : {}),
      ...(r.crmBasedUserList
        ? {
            customer_match: {
              upload_key_type: r.crmBasedUserList.uploadKeyType,
              data_source_type: r.crmBasedUserList.dataSourceType ?? 'FIRST_PARTY',
              ...(r.crmBasedUserList.appId !== undefined ? {app_id: r.crmBasedUserList.appId} : {}),
              membership_life_span_days: r.membershipLifeSpan ?? null,
            },
            purpose:
              'A Customer Match list: it starts empty and holds people only once they are uploaded; nothing is loaded or targeted by this write.',
            loaded_by:
              'Load people with DATA_MANAGER_INGEST_AUDIENCE_MEMBERS (Data Manager route); its own review covers what is uploaded.',
            google_decides:
              'Google requires the Customer Match terms accepted and an eligible account; a refusal for that reason is Google’s answer about this account, not an error of the request.',
          }
        : {}),
      ...(r.ruleBasedUserList?.prepopulationStatus === 'REQUESTED'
        ? {prepopulation: 'Matching visitors from the last 30 days are added (Display Network only).'}
        : {}),
      ...(r.membershipStatus !== undefined ? {membership_status: r.membershipStatus} : {}),
    };
  });
  return {
    provider: 'google',
    scope: 'userLists',
    may_affect_serving: ops.some(op => op.update?.membershipStatus === 'CLOSED'),
    effect:
      'Creates or edits rule-based remarketing lists, or creates an empty Customer Match list. Lists collect visitors through the Google tag; nothing is targeted until a campaign or ad group criterion uses the list. Closing a list stops it collecting and it can no longer be targeted.',
    lists,
    verification:
      'Exact selected-customer user list read-back; list size, tag installation and eligibility are not claimed.',
    source: 'https://developers.google.com/google-ads/api/docs/remarketing/audience-segments/website-visitors',
  };
}
