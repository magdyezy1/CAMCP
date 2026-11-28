'use strict';
// The website is English only (owner decision of 2026-11-23). A message is written once, in English, and fills its
// {slots}; provider values, IDs, payloads and user content stay untouched.
const uiLocale = 'en';
function uiText(message, values = {}) {
  return String(message ?? '').replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (placeholder, key) =>
    Object.hasOwn(values, key) ? String(values[key]) : placeholder,
  );
}
/**
 * First-party templates fill their slots. Provider messages stay literal, with AMCP's explanation and next step below.
 */
function uiOwnedError(error) {
  if (!error || typeof error !== 'object') return {message: '', nextAction: ''};
  const local = error.message_localization,
    provider = error.provider && typeof error.provider === 'object' ? error.provider : null,
    message =
      typeof provider?.message === 'string' ? provider.message : typeof error.message === 'string' ? error.message : '';
  return {
    message:
      provider && (typeof provider.message === 'string' || !local)
        ? message
        : uiText(local?.key ?? message, local?.values),
    nextAction: [
      local && typeof provider?.message === 'string' && uiText(local.key, local.values),
      typeof error.next_action === 'string' && uiText(error.next_action),
    ]
      .filter(Boolean)
      .join(' '),
  };
}
/**
 * A JSON field's value, or a refusal in the interface language that names the field (WEB-03): the browser's parser
 * text never reaches the page. `kind` 'object' or 'array' also checks the shape; 'any' accepts any JSON value.
 */
function parseJsonField(label, text, kind = 'object') {
  let value;
  try {
    value = JSON.parse(String(text ?? ''));
  } catch {
    throw Error(uiText('{field} is not valid JSON. Check its braces, quotes and commas.', {field: label}));
  }
  if (kind === 'object' && (!value || typeof value !== 'object' || Array.isArray(value)))
    throw Error(uiText('{field} must be one JSON object in braces.', {field: label}));
  if (kind === 'array' && !Array.isArray(value))
    throw Error(uiText('{field} must be a JSON list in square brackets.', {field: label}));
  return value;
}
/** The workspace's name; the unedited default ("<owner>’s workspace") reads in the interface language (WEB-05). */
function uiWorkspaceName(name, owner) {
  if (typeof name !== 'string' || !name) return uiText('AMCP workspace');
  return typeof owner === 'string' && owner && name === owner + '’s workspace'
    ? uiText('{name}’s workspace', {name: owner})
    : name;
}
/** A list with English's conjunction and separators. */
function uiList(items) {
  const values = [...items].map(String);
  try {
    return new Intl.ListFormat(uiLocale, {style: 'long', type: 'conjunction'}).format(values);
  } catch {
    return values.join(', ');
  }
}
// Digits are Latin (owner decision D27); the numbering system is named so that no runtime default changes them (WEB-05).
function uiNumber(value, options = {}) {
  return (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'bigint'
    ? new Intl.NumberFormat(uiLocale, {numberingSystem: 'latn', ...options}).format(value)
    : String(value ?? '');
}
/** The default minor units of an ISO 4217 currency (KWD 3, JPY 0, SAR 2), or null when the code is not known. */
function uiCurrencyDigits(currency) {
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return null;
  try {
    return new Intl.NumberFormat('en', {style: 'currency', currency}).resolvedOptions().maximumFractionDigits;
  } catch {
    return null;
  }
}
/**
 * One precision-preserving number format (RPT-05). A decimal string is formatted at its exact value: Intl formats the
 * string itself, never a binary double, so long values keep every digit. `currency` shows the currency in its own
 * minor units (KWD 3, JPY 0, SAR 2); `minorUnitsOf` rounds to a currency's minor units without its symbol, for columns
 * whose header names the currency. Anything that is not a number is shown as it is.
 */
function uiDecimal(value, {currency, minorUnitsOf, maximumFractionDigits = 2} = {}) {
  if (value === null || value === undefined || value === '') return '';
  const exact = typeof value === 'string' ? value.trim() : value,
    numeric =
      typeof exact === 'string'
        ? /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(exact)
        : typeof exact === 'bigint' || (typeof exact === 'number' && Number.isFinite(exact));
  if (!numeric) return String(value);
  const code = currency ?? minorUnitsOf,
    digits = uiCurrencyDigits(code),
    options =
      digits === null
        ? {maximumFractionDigits}
        : currency
          ? {style: 'currency', currency}
          : {minimumFractionDigits: digits, maximumFractionDigits: digits};
  try {
    const text = new Intl.NumberFormat(uiLocale, {numberingSystem: 'latn', ...options}).format(exact);
    return currency && digits === null ? text + ' ' + currency : text;
  } catch {
    return String(value);
  }
}
/** `uiDecimal` as markup: the exact original value stays available on hover and to assistive technology. */
function uiDecimalMarkup(value, options) {
  const text = uiDecimal(value, options);
  return text === String(value ?? '')
    ? uiEscape(text)
    : '<data value="' + uiEscape(value) + '" title="' + uiEscape(value) + '">' + uiEscape(text) + '</data>';
}
/**
 * A counted message in the right plural form (RPT-05): `Intl.PluralRules` picks the English form, and the catalog
 * translates each form. `{count}` is the count in the interface's digits.
 */
function uiPlural(count, one, other, values = {}) {
  const n = Number(count) || 0;
  return uiText(new Intl.PluralRules('en-US').select(n) === 'one' ? one : other, {...values, count: uiNumber(n)});
}
function uiRole(role) {
  switch (role) {
    case 'owner':
      return uiText('Owner');
    case 'admin':
      return uiText('Admin');
    case 'operator':
      return uiText('Operator');
    case 'reader':
    case 'viewer':
      return uiText('Viewer');
    default:
      return String(role ?? '');
  }
}
function uiDate(value, options = {dateStyle: 'medium', timeStyle: 'short'}) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(uiLocale, {numberingSystem: 'latn', ...options}).format(date)
    : uiText('Date unavailable');
}
/** An audit, session or token time with its time zone, so a reader elsewhere cannot misread it (WEB-05, D27). */
function uiDateZoned(value) {
  return uiDate(value, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}
/** The viewer's own IANA time zone, or UTC when the runtime does not report one. */
function uiViewerTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
/** A wall-clock time in `timeZone` with that zone's abbreviation for that date (EDT or EST, for example). */
function uiZonedTime(value, timeZone) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return uiText('Date unavailable');
  try {
    return new Intl.DateTimeFormat(uiLocale, {
      numberingSystem: 'latn',
      timeZone,
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return uiDateZoned(value);
  }
}
/**
 * A schedule time (EXP-04, owner policy P6): the delivery time zone first, named, then the viewer's own time when the
 * viewer is elsewhere. A time shown without its zone made an 08:00 Riyadh delivery read as 06:00 in London.
 */
function uiScheduleTime(value, timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return uiDateZoned(value);
  const zoned = uiZonedTime(value, timeZone) + ' (' + timeZone + ')',
    viewer = uiViewerTimeZone();
  return viewer === timeZone
    ? zoned
    : uiText('{time} · your time: {local}', {time: zoned, local: uiZonedTime(value, viewer)});
}
const uiEscape = value =>
  String(value).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
// Escape-by-default markup (WEB-07, docs/PRODUCT-WORKFLOWS.md): html`…` escapes each value that is not markup itself;
// null, undefined and false insert nothing. setHtml and insertHtml take only html`…` or raw() markup.
const {html, raw, setHtml, insertHtml, isSafeHtml} = (() => {
  const safe = new WeakSet();
  class SafeHtml {
    #markup;
    constructor(markup) {
      this.#markup = markup;
      safe.add(this);
      Object.freeze(this);
    }
    toString() {
      return this.#markup;
    }
  }
  const piece = value =>
    safe.has(value)
      ? String(value)
      : Array.isArray(value)
        ? value.map(piece).join('')
        : value === false
          ? ''
          : uiEscape(value ?? '');
  const markup = (value, sink) => {
    if (!safe.has(value)) throw TypeError(sink + ' takes html`…` or raw() markup, not a string');
    return String(value);
  };
  return Object.freeze({
    html(strings, ...values) {
      let out = strings[0];
      for (let index = 0; index < values.length; index++) out += piece(values[index]) + strings[index + 1];
      return new SafeHtml(out);
    },
    raw: value => (safe.has(value) ? value : new SafeHtml(String(value ?? ''))),
    setHtml(element, value) {
      element.innerHTML = markup(value, 'setHtml');
    },
    insertHtml(element, position, value) {
      element.insertAdjacentHTML(position, markup(value, 'insertHtml'));
    },
    isSafeHtml: value => safe.has(value),
  });
})();
/**
 * Escaped text in its own direction (WEB-05): a name or label decides its direction from its first strong character,
 * and an identifier, address or native value (`'ltr'`) always reads left to right inside right-to-left text.
 */
function uiBidi(value, direction = 'auto') {
  return (direction === 'ltr' ? '<bdi dir="ltr">' : '<bdi>') + uiEscape(value ?? '') + '</bdi>';
}
/** A message as markup: its text is escaped and each {slot} receives the given markup (WEB-05). */
function uiMarkup(message, markup = {}) {
  return uiEscape(uiText(message)).replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (placeholder, key) =>
    Object.hasOwn(markup, key) ? String(markup[key]) : placeholder,
  );
}
function authLegalNotice() {
  return `<p class="auth-legal" lang="en" dir="ltr">${uiEscape(uiText('By continuing, you agree to AMCP’s'))} <a href="/terms">${uiEscape(uiText('Terms'))}</a> ${uiEscape(uiText('and'))} <a href="/privacy">${uiEscape(uiText('Privacy Policy'))}</a>.</p>`;
}
function appearanceControls() {
  return `<div class="appearance-controls">${themeControl()}</div>`;
}
function themeControl() {
  const preference = typeof AMCPTheme === 'object' ? AMCPTheme.preference : 'system';
  const themeLabels = {system: 'System', light: 'Light', dark: 'Dark'};
  return `<label class="theme-control"><span>${uiEscape(uiText('Appearance'))}</span><select data-theme-select aria-label="${uiEscape(uiText('Appearance'))}">${Object.entries(
    themeLabels,
  )
    .map(
      ([value, label]) =>
        `<option value="${value}" ${preference === value ? 'selected' : ''}>${uiEscape(uiText(label))}</option>`,
    )
    .join('')}</select></label>`;
}
/** Writes the text of the elements that carry their message as an attribute (`data-ui-text` and the label markers). */
function applyUILocale() {
  document.querySelectorAll('[data-ui-text]').forEach(el => {
    el.textContent = uiText(el.getAttribute('data-ui-text'));
  });
  for (const [marker, attribute] of [
    ['data-ui-label', 'aria-label'],
    ['data-ui-placeholder', 'placeholder'],
    ['data-ui-title', 'title'],
  ])
    document.querySelectorAll('[' + marker + ']').forEach(el => {
      el.setAttribute(attribute, uiText(el.getAttribute(marker)));
    });
  if (typeof AMCPTheme === 'object') AMCPTheme.sync();
}
function uiHasUnsavedEdits() {
  if (document.querySelector('.recovery-key') || document.querySelector('.token-secret')) return true;
  return [...document.querySelectorAll('input,select,textarea')].some(el => {
    // A read-only or derived field holds what the page computed, never something the person typed (WEB-05).
    if (
      el.matches('[data-theme-select],[data-derived]') ||
      el.readOnly ||
      ['hidden', 'button', 'submit', 'reset'].includes(el.type)
    )
      return false;
    if (el.type === 'file') return !!el.files?.length;
    if (['checkbox', 'radio'].includes(el.type)) return el.checked !== el.defaultChecked;
    // A colour field reports its value in lower case whatever case its markup used.
    if (el.type === 'color') return el.value.toLowerCase() !== el.defaultValue.toLowerCase();
    if (el.tagName === 'SELECT') {
      const options = [...el.options],
        explicit = options.some(option => option.defaultSelected);
      return options.some(
        (option, index) => option.selected !== (explicit || el.multiple ? option.defaultSelected : index === 0),
      );
    }
    return el.value !== el.defaultValue;
  });
}
/** Fills a field as part of the page's starting state, so the value is not mistaken for an unsaved edit (WEB-05). */
function uiSetInitialValue(field, value) {
  field.value = value;
  if (field.tagName === 'SELECT') for (const option of field.options) option.defaultSelected = option.selected;
  else field.defaultValue = field.value;
}
/** Marks every field in a form the page just filled from saved data as its starting state (WEB-05). */
function uiMarkPristine(root) {
  for (const field of root.querySelectorAll('input,select,textarea'))
    if (field.tagName === 'SELECT') for (const option of field.options) option.defaultSelected = option.selected;
    else if (['checkbox', 'radio'].includes(field.type)) field.defaultChecked = field.checked;
    else if (field.type !== 'file') field.defaultValue = field.value;
}
