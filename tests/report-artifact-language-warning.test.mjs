import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../dist/src/store.js';
import {Registry} from '../dist/src/catalog.js';
import {MirrorService} from '../dist/src/service.js';
import {NativeTransport} from '../dist/src/transport.js';
import {packFixture} from './fixtures/report-pack-data.mjs';
import {assertRefused} from './helpers/assert-refused.mjs';

// r25-report-en (owner, 2026-11-23): report files are English only. A presentation that says `artifact_language: "ar"` is still
// accepted, whether a call sends it or an earlier call stored it and this one reads it back, and the answer says in
// meta.argument_warnings that the files are English and which value to send. Nothing stored is rewritten. Synthetic data only.
const actor = {tenantId: 'local', userId: 'operator', role: 'operator'},
  style = {brand_name: 'Example client', accent_color: '#354B67', footer: '', template: 'standard'};
function fixture() {
  const store = new Store(':memory:', Buffer.alloc(32, 86).toString('base64'));
  store.putConnection(
    {...actor, role: 'admin'},
    {
      id: 'meta',
      tenantId: actor.tenantId,
      gateway: 'meta_native_action',
      accounts: ['00100'],
      enabled: true,
      label: 'Synthetic',
      scopes: [],
    },
    {accessToken: 'synthetic'},
  );
  const service = new MirrorService(
      new Registry(),
      store,
      new NativeTransport(async () => {
        throw Error('Unexpected network');
      }),
    ),
    report = packFixture();
  store.putDocument(actor.tenantId, 'overview_report', report.id, report);
  return {
    store,
    report,
    overview: args => service.call('amcp_reporting_overview', args, actor),
    workspace: args => service.call('amcp_workspace', args, actor),
  };
}
const warningsOf = result =>
  (result.meta?.argument_warnings ?? []).filter(w => w.code === 'ARTIFACT_LANGUAGE_DEPRECATED');
const bind = (key, presentation) => ({
  action: 'bind_file_destination',
  idempotency_key: key,
  confirmed: true,
  file_destination: {name: 'Client files ' + key, formats: ['pdf', 'xlsx'], presentation: {...style, ...presentation}},
});

test('a file destination that asks for "ar" is saved as asked, and the answer warns and names "en"', async () => {
  const f = fixture();
  try {
    const sent = await f.overview(bind('files-ar-1', {artifact_language: 'ar'}));
    assert.equal(sent.success, true, JSON.stringify(sent));
    assert.equal(sent.data.presentation.artifact_language, 'ar', 'stored as sent: nothing is rewritten');
    const [warning, ...rest] = warningsOf(sent);
    assert.equal(rest.length, 0);
    assert.equal(warning.field, 'data.presentation.artifact_language');
    assert.equal(warning.used, 'ar');
    assert.equal(warning.canonical, 'en');
    assert.match(warning.message, /English/);
    assert.match(warning.message, /"en"/);
    // The same call again is answered from the stored destination, and says the same.
    assert.equal(warningsOf(await f.overview(bind('files-ar-1', {artifact_language: 'ar'}))).length, 1);
    // English, and a presentation that says nothing, draw no warning.
    assert.deepEqual(warningsOf(await f.overview(bind('files-en-1', {artifact_language: 'en'}))), []);
    assert.deepEqual(warningsOf(await f.overview(bind('files-none-1', {}))), []);
    assert.equal(f.store.documents(actor.tenantId, 'report_file_destination').length, 3);
  } finally {
    f.store.close();
  }
});

test('any other file language is still refused, and nothing is saved', async () => {
  const f = fixture();
  try {
    for (const language of ['fr', 'ar-SA', 'EN', null, true])
      assertRefused(await f.overview(bind('files-other', {artifact_language: language})), 'INVALID_ARGUMENT');
    assert.equal(f.store.documents(actor.tenantId, 'report_file_destination').length, 0);
  } finally {
    f.store.close();
  }
});

test('a stored "ar" is read back as stored, with the warning, by every read that shows it', async () => {
  const f = fixture();
  try {
    await f.overview(bind('files-ar-2', {artifact_language: 'ar'}));
    const stored = JSON.stringify(f.store.documents(actor.tenantId, 'report_file_destination'));
    const booted = await f.overview({action: 'bootstrap'});
    assert.equal(booted.data.file_destinations.length, 1);
    assert.equal(booted.data.file_destinations[0].presentation.artifact_language, 'ar');
    const [warning, ...rest] = warningsOf(booted);
    assert.equal(rest.length, 0);
    assert.match(warning.field, /^data\.file_destinations\[0\]\.presentation\.artifact_language$/);
    assert.equal(warning.canonical, 'en');
    assert.equal(warning.count, 1);
    assert.equal(JSON.stringify(f.store.documents(actor.tenantId, 'report_file_destination')), stored);
    // A workspace with no "ar" anywhere reads back without a warning.
    const clean = fixture();
    try {
      await clean.overview(bind('files-en-2', {artifact_language: 'en'}));
      assert.deepEqual(warningsOf(await clean.overview({action: 'bootstrap'})), []);
    } finally {
      clean.store.close();
    }
  } finally {
    f.store.close();
  }
});

test('a report pack saved with "ar" answers the save and every later read with the warning, and keeps "ar" stored', async () => {
  const f = fixture(),
    id = f.report.id;
  try {
    const saved = await f.overview({
      action: 'save_presentation',
      id,
      presentation: {...style, artifact_language: 'ar'},
      presentation_revision: 0,
      confirmed: true,
    });
    assert.equal(saved.success, true, JSON.stringify(saved));
    assert.equal(warningsOf(saved)[0].field, 'data.presentation.artifact_language');
    const pack = await f.overview({action: 'report_pack', id});
    assert.equal(pack.data.presentation.artifact_language, 'ar');
    assert.equal(warningsOf(pack).length, 1);
    assert.equal(warningsOf(pack)[0].canonical, 'en');
    assert.equal(f.store.document(actor.tenantId, 'report_presentation', id).presentation.artifact_language, 'ar');
    // A pack whose presentation says English, or nothing, is read without one.
    const other = {...packFixture(), id: 'synthetic-pack-2'};
    f.store.putDocument(actor.tenantId, 'overview_report', other.id, other);
    assert.deepEqual(warningsOf(await f.overview({action: 'report_pack', id: other.id})), []);
  } finally {
    f.store.close();
  }
});

test('an approved client profile with "ar" warns when it is saved and when its branding is listed for a pack', async () => {
  const f = fixture();
  try {
    const saved = await f.workspace({
      action: 'save_profile',
      confirmed: true,
      profile: {name: 'Client A', report_presentation: {...style, artifact_language: 'ar'}},
    });
    assert.equal(saved.success, true, JSON.stringify(saved));
    assert.equal(warningsOf(saved)[0].field, 'data.report_presentation.artifact_language');
    const listed = await f.overview({action: 'presentation_profiles', id: f.report.id});
    assert.equal(listed.data.profiles[0].presentation.artifact_language, 'ar');
    assert.equal(warningsOf(listed)[0].field, 'data.profiles[0].presentation.artifact_language');
  } finally {
    f.store.close();
  }
});
