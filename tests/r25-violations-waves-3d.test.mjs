import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {catalogMappingSettings} from '../dist/src/catalog-mapping.js';
import {catalogDestinations, catalogSourceFields} from '../dist/src/catalog-destinations.js';
import {validatePlaybook} from '../dist/src/client-playbooks.js';
import {measurementEvents} from '../dist/src/measurement-events.js';
import {measurementEventIdentity} from '../dist/src/measurement-event-identity.js';
import {measurementGoogleGoals} from '../dist/src/measurement-google-goals.js';
import {searchOverlap} from '../dist/src/search-overlap.js';
import {clientBriefs} from '../dist/src/recipe-context.js';
import {toolHelp} from '../dist/src/tool-help.js';
import {calibrateAllocation} from '../dist/src/allocation-calibration.js';
import {listPlans} from '../dist/src/campaign-inventory.js';
import {auditCampaign} from '../dist/src/campaign-audit.js';
import {responseControls} from '../dist/src/projection.js';
import {creativeLibrary} from '../dist/src/creative-library.js';
import {dashboard} from '../dist/src/dashboard.js';
import {evidenceIndex} from '../dist/src/evidence-index.js';
import {capabilities} from '../dist/src/capability-graph.js';
import {assertPlatformFile} from '../dist/src/media-upload.js';
import {connectionDisconnect} from '../dist/src/connection-disconnect.js';
import {syncMeasurementConnection} from '../dist/src/measurement-connection-sync.js';
import {connectionDiagnostics} from '../dist/src/connection-diagnostics.js';
import {authorizeExecution} from '../dist/src/preflight.js';

// r25-violations-waves-3d: AMCP's own tools (recipe, campaign, measurement, allocation, media, overview and the rest). Each site answers every
// broken independent rule at once, each entry naming its field, and keeps the old first refusal as the envelope; a rule that reads what
// another refused does not run on it. Every test sends two or more independent violations, so the throw-first mutant of its site answers one.
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};
const caughtAsync = async fn => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return assert.fail('expected a refusal');
};
const fieldsOf = e => e.details.violations.map(v => v.field);
const together = (e, code, expected, count, first) => {
  assertRefused(e, code);
  assert.ok(Array.isArray(e.details.violations), 'violations listed: ' + e.message);
  assert.equal(e.details.violations_count, e.details.violations.length);
  for (const f of expected) assert.ok(fieldsOf(e).includes(f), f + ' missing from ' + fieldsOf(e).join(', '));
  if (count !== undefined) assert.equal(e.details.violations_count, count, fieldsOf(e).join(', '));
  // The envelope is the first violation, as the old throw-first code gave it.
  if (first !== undefined) assert.equal(e.details.field, first, 'first refusal');
  assert.ok(e.details.violations.every(v => v.message && v.field !== undefined));
  return e;
};
const alone = (e, code, field) => {
  assertRefused(e, code);
  assert.equal(e.details.violations, undefined, 'one violation, not a list: ' + e.message);
  if (field !== undefined) assert.equal(e.details.field, field);
  return e;
};
const store = {assertActorActive() {}};
const admin = {role: 'admin', tenantId: 't1', userId: 'u1'};

test('catalog mapping: every column, currency and image rule together; the column rules need the columns shape', () => {
  const d = Object.values(catalogDestinations)[0],
    first = catalogSourceFields(d)[0];
  together(
    caught(() =>
      catalogMappingSettings(d, {columns: {[first]: ' padded ', nope: 'x'}, fixed_currency: 'usd', image_mode: 'wide'}),
    ),
    'INVALID_CATALOG_MAPPING',
    ['columns', first, 'fixed_currency', 'image_mode'],
    undefined,
    'columns',
  );
  together(
    caught(() => catalogMappingSettings(d, {columns: 'x', image_mode: 'wide'})),
    'INVALID_CATALOG_MAPPING',
    ['columns', 'image_mode'],
    2,
    'columns',
  );
});

test('client playbook: every shape, UTM, template and defaults rule together; a rule waits for its field shape', () => {
  together(
    caught(() =>
      validatePlaybook({
        utm: {utm_source: 5, bogus: 'x'},
        defaults: {recipes: {a: 1}, common: 'x'},
        templates: {t: []},
        naming: 7,
        variables: 'v',
      }),
    ),
    'INVALID_PROFILE',
    ['variables', 'naming', 'utm.utm_source', 'utm.bogus', 'templates.t', 'defaults.recipes', 'defaults.common'],
    7,
    'variables',
  );
  together(
    caught(() => validatePlaybook({utm: 'x', templates: 'y', defaults: 'z'})),
    'INVALID_PROFILE',
    ['utm', 'templates', 'defaults'],
    3,
  );
  alone(
    caught(() => validatePlaybook({defaults: {common: {budget: 1}}}, () => ['budget'])),
    'INVALID_PROFILE',
    'defaults',
  );
});

test('GA4 recent events: the names, the window and the stream rule together', async () => {
  const input = {
    gateway: 'ga4_native_action',
    account_id: '123',
    requirements: {event_names: [], minutes: 99, stream_id: 'x'},
  };
  together(
    await caughtAsync(() => measurementEvents({}, {}, admin, input)),
    'INVALID_ARGUMENT',
    ['event_names', 'minutes', 'stream_id'],
    3,
    'event_names',
  );
});

test('GA4 test identity: the mode, names and counts together; a mode that names no window leaves the window unjudged', async () => {
  const input = requirements => ({gateway: 'ga4_native_action', account_id: '123', requirements});
  together(
    await caughtAsync(() =>
      measurementEventIdentity(
        {},
        {},
        admin,
        input({mode: 'bogus', event_name: '1x', test_id: 'no', stream_id: 'x', expected_count: 0, minutes: 5}),
      ),
    ),
    'INVALID_ARGUMENT',
    ['mode', 'event_name', 'test_id', 'stream_id', 'expected_count'],
    5,
    'mode',
  );
  together(
    await caughtAsync(() =>
      measurementEventIdentity(
        {},
        {},
        admin,
        input({
          mode: 'realtime_user_scope',
          event_name: 'ok',
          test_id: 'amcp-test-12345678',
          date_from: '2026-01-01',
          minutes: 99,
        }),
      ),
    ),
    'INVALID_ARGUMENT',
    ['date_from', 'minutes'],
    2,
    'date_from',
  );
});

test('Google conversion goals: the currency and the customer ID together', async () => {
  together(
    await caughtAsync(() =>
      measurementGoogleGoals({}, {}, {}, {}, admin, {
        gateway: 'google_ads_native_action',
        account_id: 'abc',
        requirements: {currency: 'usd'},
      }),
    ),
    'INVALID_ARGUMENT',
    ['currency', 'account_id'],
    2,
    'currency',
  );
});

test('search overlap: the property, dates, limits and flag together', async () => {
  together(
    await caughtAsync(() =>
      searchOverlap({}, {}, admin, {
        gateway: 'google_ads_native_action',
        account_id: '123',
        requirements: {site_url: 'bad', date_from: '2026-01-01', row_limit: 0, max_rows: 0, include_pages: 'x'},
      }),
    ),
    'INVALID_ARGUMENT',
    ['site_url', 'date_from', 'row_limit', 'max_rows', 'include_pages'],
    5,
    'site_url',
  );
});

test('client brief: the name, recipe and business rules together, each with its own code', () => {
  const e = together(
    caught(() => clientBriefs(store, admin, {action: 'save_brief', brief: {name: ' ', recipe: 'nope', business: 'x'}})),
    'INVALID_ARGUMENT',
    ['name', 'recipe', 'business'],
    3,
    'name',
  );
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['INVALID_ARGUMENT', 'RECIPE_NOT_FOUND', 'RECIPE_INPUT_REQUIRED'],
  );
});

test('tool help: unknown arguments, names, the flag and the topic conflict together', () => {
  together(
    caught(() => toolHelp({}, {bogus: 1, gateway: '', topic: 'x', include_guidance: 'y'})),
    'INVALID_ARGUMENT',
    ['bogus', 'gateway', 'include_guidance', 'topic'],
    4,
    'bogus',
  );
  alone(
    caught(() => toolHelp({}, {operation: 'x'})),
    'INVALID_ARGUMENT',
    'operation',
  );
});

test('allocation calibration: the options and the entity IDs together', () => {
  together(
    caught(() => calibrateAllocation({}, [], {training_days: 99})),
    'INVALID_ARGUMENT',
    ['options', 'ids'],
    2,
    'options',
  );
});

test('campaign plan list: the page size, state, flags and filters together', () => {
  together(
    caught(() => listPlans(store, admin, {limit: 0, state: 'zzz', archived: 'x', search: ' '})),
    'INVALID_ARGUMENT',
    ['limit', 'state', 'archived', 'search'],
    4,
    'limit',
  );
});

test('campaign audit: the observation date and the check names together, with their own codes', () => {
  const e = together(
    caught(() =>
      auditCampaign({platform: 'google', account_id: '1', campaign_id: '1', campaign: {}, as_of: 'x', checks: ['zzz']}),
    ),
    'INVALID_DATE_RANGE',
    ['as_of', 'checks'],
    2,
    'as_of',
  );
  assert.equal(e.details.violations[1].code, 'INVALID_AUDIT_CHECK');
});

test('response controls: the field list, its paths, the item limit and the flag together', () => {
  together(
    caught(() => responseControls('google_ads_native_action', 'x', {result_fields: 'x', max_items: 0, compact: 'y'})),
    'INVALID_PARAMETER',
    ['result_fields', 'max_items', 'compact'],
    3,
    'result_fields',
  );
  together(
    caught(() => responseControls('google_ads_native_action', 'x', {result_fields: [''], max_items: 0})),
    'INVALID_PARAMETER',
    ['result_fields', 'max_items'],
    2,
    'result_fields',
  );
});

test('creative library: the metadata and revision together; the list filters together, the platform waiting for its text rule', () => {
  together(
    caught(() =>
      creativeLibrary(store, admin, {
        action: 'save_asset_metadata',
        confirmed: true,
        asset_id: 'a',
        metadata: {name: ' ', tags: 'x'},
        revision: -1,
      }),
    ),
    'INVALID_ARGUMENT',
    ['metadata', 'revision'],
    2,
    'metadata',
  );
  together(
    caught(() => creativeLibrary(store, admin, {action: 'list', limit: 0, search: 5, platform: 5, original_sha256: 'x'})),
    'INVALID_ARGUMENT',
    ['limit', 'search', 'platform', 'original_sha256'],
    4,
    'limit',
  );
});

test('dashboard: the view, offset, filters and sections together; full takes no filters', () => {
  together(
    caught(() => dashboard(store, admin, false, {view: 'x', offset: 1, gateway: '', sections: ['nope'], limit: 5})),
    'INVALID_ARGUMENT',
    ['view', 'offset', 'gateway', 'sections'],
    4,
    'view',
  );
  together(
    caught(() => dashboard(store, admin, false, {view: 'full', offset: 1, limit: 5, gateway: 'a'})),
    'INVALID_ARGUMENT',
    ['offset', 'gateway', 'limit'],
    3,
    'offset',
  );
});

test('evidence index: the page, offset, search, account scope and preset together', () => {
  together(
    caught(() => evidenceIndex(store, admin, {limit: 0, offset: 5, search: 5, account_id: 'a', preset: 'zz'})),
    'INVALID_ARGUMENT',
    ['limit', 'offset', 'search', 'account_id', 'preset'],
    5,
    'limit',
  );
});

test('capabilities: the view, offset and page together; the graph takes no paging', () => {
  together(
    caught(() => capabilities(store, {}, admin, false, {view: 'x', offset: 1, limit: 0})),
    'INVALID_ARGUMENT',
    ['view', 'offset', 'limit'],
    3,
    'view',
  );
  together(
    caught(() => capabilities(store, {}, admin, false, {view: 'graph', offset: 1, limit: 5, cursor: 'c'})),
    'INVALID_ARGUMENT',
    ['offset', 'limit', 'cursor'],
    3,
    'offset',
  );
});

test('media file checks: the planned hash, the format and the size together, each with its own code', () => {
  const e = together(
    caught(() =>
      assertPlatformFile(
        {platform: 'linkedin', expected_sha256: 'a'},
        {sha256: 'b', size: 1e12, mime: 'video/quicktime', kind: 'image'},
        false,
      ),
    ),
    'MEDIA_CHANGED',
    ['expected_sha256', 'file'],
    3,
    'expected_sha256',
  );
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['MEDIA_CHANGED', 'MEDIA_TYPE_UNSUPPORTED', 'MEDIA_TOO_LARGE'],
  );
});

test('connection disconnect and discovery sync: the arguments and the connection ID together', async () => {
  const e = together(
    caught(() =>
      connectionDisconnect(store, 'google_ads_native_action', 'nope', {action: 'x', connection_id: 'bad'}, admin),
    ),
    'INVALID_ARGUMENT',
    ['arguments', 'connection_id'],
    2,
    'arguments',
  );
  assert.equal(e.details.violations[1].code, 'CONNECTION_ID_REQUIRED');
  const s = together(
    await caughtAsync(() =>
      syncMeasurementConnection(store, {}, {}, 'ga4_native_action', 'nope', {connection_id: 'bad'}, admin, 'r'),
    ),
    'INVALID_ARGUMENT',
    ['arguments', 'connection_id'],
    2,
    'arguments',
  );
  assert.equal(s.details.violations[1].code, 'CONNECTION_ID_REQUIRED');
});

test('live execution: the dry-run flag, the confirmation and the idempotency key together, each with its own code', () => {
  const e = together(
    caught(() => authorizeExecution({role: 'operator'}, {readOnly: false}, {}, {allowWrites: true})),
    'DRY_RUN_REQUIRED',
    ['dry_run', 'confirmed', 'idempotency_key'],
    3,
    'dry_run',
  );
  assert.deepEqual(
    e.details.violations.map(v => v.code),
    ['DRY_RUN_REQUIRED', 'CONFIRMATION_REQUIRED', 'IDEMPOTENCY_REQUIRED'],
  );
  // A call that states them all passes this stage; one that misses a single rule is refused with that rule alone.
  alone(
    caught(() =>
      authorizeExecution({role: 'operator'}, {readOnly: false}, {dry_run: false, confirmed: true}, {allowWrites: true}),
    ),
    'IDEMPOTENCY_REQUIRED',
    'idempotency_key',
  );
});

test('connection status: the arguments, the flag and the connection ID together', () => {
  together(
    caught(() =>
      connectionDiagnostics(
        store,
        'ga4_native_action',
        'ga4_connection_ops',
        {action: 'status', bogus: 1, dry_run: 'x', connection_id: 5},
        admin,
        false,
      ),
    ),
    'INVALID_ARGUMENT',
    ['arguments', 'dry_run', 'connection_id'],
    3,
    'arguments',
  );
});
