import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {openSync} from 'fontkit';
import {reportWorkbook, reportPdf} from '../dist/src/report-artifacts.js';
import {presentationStyle, defaultPresentation} from '../dist/src/report-packs.js';
import {packFixture} from './fixtures/report-pack-data.mjs';
import {inflateSync} from 'node:zlib';
import {reportEvidence} from '../dist/src/report-quality.js';
import {chartRow} from './helpers/chart-rows.mjs';
import {charts, of} from './helpers/chart-specimens.mjs';
import {pdfActualText} from './helpers/pdf-actual-text.mjs';
import {pdfPlainText} from './helpers/pdf-plain-text.mjs';

test('artifact language is explicit and optional; legacy presentation bytes keep their original shape', () => {
  assert.deepEqual(presentationStyle({}), defaultPresentation);
  assert.equal(Object.hasOwn(presentationStyle({}), 'artifact_language'), false);
  assert.equal(presentationStyle({artifact_language: 'ar'}).artifact_language, 'ar');
  assert.equal(presentationStyle({artifact_language: 'en'}).artifact_language, 'en');
  for (const language of ['fr', null, 'ar-SA', {}, true])
    assert.throws(() => presentationStyle({artifact_language: language}));
});

// r25-report-en (owner, 2026-11-23): report files are English only. `ar` from an earlier call is still accepted and gives the
// English file, so the workbook is held to the English one, cell for cell.
test('artifact_language "ar" from an earlier call gives the English workbook: same sheets, same cells, left to right, numbers and evidence exact', async () => {
  const report = packFixture();
  report.config.custom_metrics = [{id: 'client_cost', label: 'Spend', expression: 'spend / clicks'}];
  for (const row of [...report.rows, ...report.summary]) row.metrics.client_cost = 6.25;
  const original = JSON.stringify(report),
    english = new ExcelJS.Workbook(),
    legacy = new ExcelJS.Workbook();
  await english.xlsx.load(await reportWorkbook(report));
  await legacy.xlsx.load(await reportWorkbook(report, {artifact_language: 'ar'}));
  assert.deepEqual(
    legacy.worksheets.map(s => s.name),
    ['Report', 'Account summaries', 'Campaign rows', 'Source coverage', 'Evidence'],
  );
  for (const sheet of legacy.worksheets) assert.notEqual(sheet.views[0].rightToLeft, true, sheet.name);
  assert.equal(legacy.getWorksheet('Campaign rows').getCell('B1').value, 'Account ID');
  assert.equal(legacy.getWorksheet('Campaign rows').getCell('A1').font.name, 'Calibri');
  const customColumn = legacy.getWorksheet('Account summaries').getRow(1).values.indexOf('client_cost');
  assert.ok(customColumn > 0);
  assert.equal(legacy.getWorksheet('Account summaries').getCell(2, customColumn).value, 6.25);
  for (let sheet = 0; sheet < english.worksheets.length; sheet++) {
    const a = legacy.worksheets[sheet],
      b = english.worksheets[sheet];
    assert.equal(a.rowCount, b.rowCount, b.name);
    for (let row = 1; row <= b.rowCount; row++) assert.deepEqual(a.getRow(row).values, b.getRow(row).values);
  }
  assert.equal(legacy.getWorksheet('Campaign rows').getCell('D2').type, ExcelJS.ValueType.String);
  assert.equal(JSON.stringify(report), original);
});

/** The streams of a PDF, inflated. */
function streamsOf(bytes) {
  const raw = bytes.toString('latin1');
  return [...raw.matchAll(/<<[^]*?\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/g)].map(match => {
    const start = match.index + match[0].length;
    return inflateSync(bytes.subarray(start, start + Number(match[1])));
  });
}
/** The text of an ActualText literal: UTF-16 with a byte-order mark, its escapes undone. */
function actualText(literal) {
  const escapes = {n: '\n', r: '\r', t: '\t', b: '\b', f: '\f'},
    value = Buffer.from(
      literal.replace(/\\([\\()nrtbf])/g, (_, c) => escapes[c] ?? c),
      'latin1',
    );
  if (value[0] === 254 && value[1] === 255) return value.subarray(2).swap16().toString('utf16le');
  return value.toString('latin1');
}
/** For each marked span of a PDF whose logical text is `actual`: how many glyph codes (four hex digits each) its text shows. */
function glyphsOfSpans(bytes, actual) {
  const counts = [];
  for (const stream of streamsOf(bytes))
    for (const span of stream
      .toString('latin1')
      .matchAll(/\/Span\s*<<\s*\/ActualText\s*\(((?:\\[\s\S]|[^\\)])*)\)\s*>>\s*BDC([\s\S]*?)\bEMC\b/g)) {
      if (actualText(span[1]) !== actual) continue;
      let glyphs = 0;
      for (const shown of span[2].matchAll(/\[((?:<[0-9a-f]*>|\s|-?[\d.]+)*)\]\s*TJ/g))
        for (const hex of shown[1].matchAll(/<([0-9a-f]*)>/g)) glyphs += hex[1].length / 4;
      counts.push(glyphs);
    }
  return counts;
}

// An Arabic name is data, not a language: a title or a campaign a user or a provider wrote in Arabic must print in an English
// report, with the embedded Arabic-script font and the shaping of src/pdf-text.ts (both stay).
test('a PDF in English, or asked for with "ar", declares English and keeps the logical text, the evidence and the font of an Arabic name', async () => {
  const report = packFixture();
  report.config.name = 'تقرير الأداء - AMCP 2026';
  for (const options of [{}, {artifact_language: 'ar'}]) {
    const bytes = await reportPdf(report, options),
      text = bytes.toString('latin1'),
      streams = streamsOf(bytes);
    assert.match(text, /\/Lang \(en\)/, JSON.stringify(options));
    assert.ok(
      streams.some(s => s.toString('latin1').includes('/ActualText')),
      'Logical text must be retained in marked PDF content.',
    );
    assert.ok(
      streams.some(s => s.toString('utf8') === JSON.stringify(reportEvidence(report), null, 2)),
      'The original source-evidence attachment must remain byte-identical.',
    );
    assert.match(text, /\/FontFile2/);
    assert.doesNotMatch(text, /\/JavaScript|\/OpenAction/);
    assert.ok((text.match(/\/Type \/Page\b/g) ?? []).length <= 4);
  }
});

const arabicName = 'حملة الأسبوع',
  // What the embedded font makes of the whole name, as src/pdf-text.ts shapes it (one run, no mirroring).
  shapedGlyphs = openSync('web/fonts/NotoSansArabic.ttf').layout(arabicName, {rtlm: false}).glyphs.length;
/** A report with a chart that names `arabicName`, as a PDF made with `options`. */
const pdfOfArabicName = options =>
  reportPdf(
    {
      ...packFixture(),
      charts: [
        of(
          charts([
            chartRow('c1', '100', '2', {campaign_name: arabicName}),
            chartRow('c2', '50', '2', {campaign_name: 'Plain name'}),
            chartRow('c3', '10', '2', {campaign_name: 'Other name'}),
          ]),
          'spend_by_entity',
        )[0],
      ],
    },
    options,
  );

test('an Arabic name a provider wrote is shaped in an English PDF: each copy of it shows the glyphs the font makes of the whole name', async () => {
  assert.notEqual(shapedGlyphs, [...arabicName].length, 'unshaped, the name would show one glyph for each letter');
  const counts = glyphsOfSpans(await pdfOfArabicName({}), arabicName);
  // The name is drawn twice: as the label of its bar and in the table under the chart. Each is the one shaped run.
  assert.ok(counts.length >= 2, 'the name is drawn ' + counts.length + ' times');
  assert.deepEqual(
    counts,
    counts.map(() => shapedGlyphs),
  );
});

test('a PDF asked for with "ar" is the English PDF: the English Charts section, and the same shaped name', async () => {
  const bytes = await pdfOfArabicName({artifact_language: 'ar'}),
    words = (pdfPlainText(bytes).join(' ') + ' ' + pdfActualText(bytes)).replace(/\s+/g, ' ');
  assert.ok(words.includes('Charts'), 'the section has its English heading');
  assert.ok(words.includes('Plain name'));
  assert.deepEqual(glyphsOfSpans(bytes, arabicName), glyphsOfSpans(await pdfOfArabicName({}), arabicName));
});
