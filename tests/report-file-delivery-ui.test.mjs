import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createContext, Script} from 'node:vm';

function fixture() {
  const root = {innerHTML: '', textContent: ''},
    bindings = new Map(),
    calls = [],
    pending = [];
  const element = () => ({
    value: '',
    hidden: false,
    dataset: {},
    addEventListener() {},
    closest: () => ({hidden: false}),
  });
  const form = {
    elements: Object.fromEntries(
      [
        'report_name',
        'partial_delivery',
        'schedule_kind',
        'hour',
        'minute',
        'weekday',
        'day',
        'timezone',
        'preset',
        'days',
        'offset_days',
        'window_timezone',
      ].map(k => [k, element()]),
    ),
    addEventListener() {},
  };
  const dialog = {
    open: false,
    isConnected: true,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };
  const fields = new Map([
    ['#report-delivery-content', root],
    ['#delivery-status', root],
    ['#report-delivery-dialog', dialog],
    ['#report-schedule', form],
  ]);
  const b = {sheets_connections: [], destinations: [], file_destinations: [], views: [], schedules: [], platforms: []};
  const c = createContext({
    Intl,
    URLSearchParams,
    structuredClone,
    console,
    clearTimeout() {},
    setTimeout() {},
    deliveryTimer: null,
    navigationGeneration: 1,
    identityGeneration: 1,
    location: {pathname: '/reporting-overview'},
    session: {workspaceRole: 'operator'},
    document: {querySelector: () => null, addEventListener() {}},
    $: s => {
      if (!fields.has(s)) fields.set(s, element());
      return fields.get(s);
    },
    esc: v =>
      String(v ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;'),
    overviewState: {
      config: {
        name: 'Client report',
        client_name: '<img src=x>',
        sources: [{}],
        date_range: {preset: 'last_complete_days', days: 7, timezone: 'UTC'},
      },
      selection: null,
      report: null,
      deliveryDraft: null,
    },
    overviewCall: async args => {
      calls.push(args);
      if (pending.length) return pending.shift()(args);
      return b;
    },
    deliveryBind: (s, fn) => bindings.set(s, fn),
    authBind() {},
    updateSavedReportChoices() {},
    overviewLabel: c => c.name,
    deliveryAccountSummary: () => ['Meta · 00100'],
    pretty: String,
    reportLabel: String,
    date: String,
    reportWindowLabel: () => '',
    reportWindowOptions: () => '',
    deliveryKey: () => 'file-target-test',
    FormData: class {
      constructor(f) {
        this.values = f.values ?? {};
      }
      get(k) {
        return this.values[k] ?? null;
      }
      getAll(k) {
        return this.values[k] ?? [];
      }
      *[Symbol.iterator]() {
        yield* Object.entries(this.values);
      }
    },
  });
  const source = process.env.AMCP_TEST_WEB_ROOT ?? 'web';
  new Script(readFileSync(join(source, 'localization.js'), 'utf8')).runInContext(c);
  new Script(readFileSync(join(source, 'report-delivery.js'), 'utf8')).runInContext(c);
  return {c, root, dialog, bindings, calls, pending, bootstrap: b, run: s => new Script(s).runInContext(c)};
}

test('a report with no Sheets login can choose files and schedule; formats and retention consent stay explicit', async () => {
  const f = fixture();
  await f.run('renderReportDelivery()');
  assert.match(f.root.innerHTML, /id="report-schedule"/);
  assert.match(f.root.innerHTML, /id="report-bind-files"/);
  assert.match(f.root.innerHTML, /&lt;img/);
  assert.doesNotMatch(f.root.innerHTML, /<img/);
  assert.doesNotMatch(f.root.innerHTML, /name="formats"[^>]*checked|name="confirmed"[^>]*checked/);
  await assert.rejects(f.bindings.get('#report-bind-files')({values: {name: 'Files', formats: []}}), /Choose/);
  await assert.rejects(f.bindings.get('#report-bind-files')({values: {name: 'Files', formats: ['pdf']}}), /Confirm/);
  assert.equal(f.calls.length, 1);
});

test('a file destination saves the presentation fields it shows, and the form offers no file language', async () => {
  const f = fixture();
  await f.run('renderReportDelivery()');
  assert.doesNotMatch(f.root.innerHTML, /artifact_language/);
  await f.bindings.get('#report-bind-files')({
    values: {
      name: 'Client files',
      formats: ['pdf'],
      brand_name: 'Client',
      accent_color: '#354B67',
      footer: '',
      template: 'standard',
      confirmed: 'on',
    },
  });
  const request = f.calls.find(v => v.action === 'bind_file_destination');
  // The request was made in the page's own realm, so it is copied before it is compared.
  assert.deepEqual(
    {...request.file_destination.presentation},
    {brand_name: 'Client', accent_color: '#354B67', footer: '', template: 'standard'},
  );
  assert.equal(request.confirmed, true);
});

test('file destination response cannot attach a destination after identity change or a closed dialog', async () => {
  for (const reason of ['identity', 'closed']) {
    const f = fixture();
    await f.run('renderReportDelivery()');
    let release;
    f.pending.push(() => new Promise(r => (release = r)));
    const saving = f.bindings.get('#report-bind-files')({
      values: {
        name: 'Files',
        formats: ['pdf'],
        confirmed: 'on',
        brand_name: 'Client',
        accent_color: '#354B67',
        footer: '',
        template: 'standard',
      },
    });
    if (reason === 'identity') f.c.identityGeneration++;
    else f.dialog.close();
    release({id: 'old-destination'});
    await saving;
    assert.equal(f.c.overviewState.destinationId, undefined, reason);
    assert.equal(f.calls.length, 2, reason);
  }
});

test('a late bootstrap cannot paint delivery details on a newer route', async () => {
  const f = fixture();
  let release;
  f.pending.push(() => new Promise(r => (release = r)));
  const loading = f.run('renderReportDelivery()');
  f.c.navigationGeneration++;
  release(f.bootstrap);
  await loading;
  assert.equal(f.root.innerHTML, '');
  assert.equal(f.dialog.open, false);
});

test('a dialog refresh disables old controls before its async bootstrap so a click cannot disappear into stale handlers', async () => {
  const f = fixture(),
    oldButton = {disabled: false};
  f.root.querySelectorAll = () => [oldButton];
  let release;
  f.pending.push(
    () =>
      new Promise(resolve => {
        release = resolve;
      }),
  );
  const loading = f.run('renderReportDelivery()');
  assert.equal(oldButton.disabled, true);
  assert.equal(f.root.innerHTML, '');
  release(f.bootstrap);
  await loading;
  assert.ok(f.root.innerHTML.includes('report-schedule'));
  assert.equal(f.dialog.open, true);
});

test('the dialog’s Close button stays enabled while a refresh waits, and closing wins over a stalled refresh', async () => {
  // F-L6-11: the refresh disabled every control, Close included, and had no timeout, so on a stalled request the visible
  // Close was dead. It stays usable; and a close during the refresh must not be undone when the answer finally arrives.
  const f = fixture(),
    close = f.c.$('#report-delivery-close'),
    handlers = {};
  close.id = 'report-delivery-close';
  close.disabled = false;
  close.addEventListener = (type, handler) => (handlers[type] = handler);
  await f.run('renderReportDelivery()');
  assert.equal(f.dialog.open, true);
  assert.equal(typeof handlers.click, 'function', 'the rendered Close button is bound');
  const other = {id: 'report-schedule-submit', disabled: false};
  f.root.querySelectorAll = () => [other, close];
  let release;
  f.pending.push(
    () =>
      new Promise(resolve => {
        release = resolve;
      }),
  );
  const refreshing = f.run('renderReportDelivery()');
  assert.equal(other.disabled, true, 'every other control waits for the refresh');
  assert.equal(close.disabled, false, 'Close does not');
  handlers.click();
  assert.equal(f.dialog.open, false);
  release(f.bootstrap);
  await refreshing;
  assert.equal(f.dialog.open, false, 'the late answer does not reopen a dialog the person closed');
});

test('a failed dialog refresh closes inactive content and a new explicit opening can recover', async () => {
  const f = fixture();
  f.dialog.open = true;
  f.pending.push(async () => {
    throw new Error('Synthetic bootstrap failure');
  });
  await assert.rejects(f.run('renderReportDelivery()'), /Synthetic bootstrap failure/);
  assert.equal(f.dialog.open, false);
  await f.run('renderReportDelivery()');
  assert.equal(f.dialog.open, true);
});

test('a snapshot replacement during dialog bootstrap cannot change the snapshot offered for export', async () => {
  const f = fixture();
  f.c.overviewState.report = {id: 'first', config: f.c.overviewState.config};
  let release;
  f.pending.push(
    () =>
      new Promise(resolve => {
        release = resolve;
      }),
  );
  const loading = f.run("renderReportDelivery('sheets_now')");
  f.c.overviewState.report = {id: 'second', config: f.c.overviewState.config};
  release(f.bootstrap);
  await loading;
  assert.equal(f.root.innerHTML, '');
  assert.equal(f.dialog.open, false);
});

test('delivery history names stored formats and binds downloads to the original export without trusting supplied URLs', () => {
  const f = fixture(),
    source = process.env.AMCP_TEST_WEB_ROOT ?? 'web';
  const separate = createContext({esc: f.c.esc, document: {addEventListener() {}}});
  new Script(readFileSync(join(source, 'localization.js'), 'utf8')).runInContext(separate);
  new Script(readFileSync(join(source, 'report-library.js'), 'utf8')).runInContext(separate);
  new Script(readFileSync(join(source, 'reporting-overview.js'), 'utf8')).runInContext(separate);
  separate.record = {
    notices: [{message: 'Collection changed <img src=notice>'}],
    exports: [
      {
        id: 'original export',
        state: 'complete',
        destination_kind: 'report_files',
        destination_name: '<img src=x>',
        files: [{format: 'pdf', size_bytes: 1234, download_path: 'javascript:private'}],
      },
    ],
  };
  const html = new Script('renderExportHistory(record)').runInContext(separate);
  assert.match(html, /Download PDF/);
  assert.match(html, /original%20export\.pdf/);
  assert.match(html, /&lt;img/);
  assert.match(html, /Collection changed &lt;img src=notice&gt;/);
  assert.doesNotMatch(html, /javascript:|<img/);
});
