// V2-WEB-01: the Arabic font. The website's own browser subset went with the Arabic interface (owner decision of
// 2026-11-23); the original TTF that the report PDFs embed stays unchanged.
// always-run: lists the stylesheets in web/ for a font face
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';

test('the website declares no font face: the Arabic subset went with the Arabic interface', () => {
  for (const sheet of fs.readdirSync('web').filter(file => file.endsWith('.css')))
    assert.doesNotMatch(fs.readFileSync('web/' + sheet, 'utf8'), /@font-face/, sheet);
  assert.equal(fs.existsSync('web/fonts/NotoSansArabic-subset.woff2'), false);
});
test('the PDF font is the unchanged original TTF', () => {
  const original = fs.readFileSync('web/fonts/NotoSansArabic.ttf');
  assert.equal(original.length, 844676);
  assert.equal(
    createHash('sha256').update(original).digest('hex'),
    '63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e',
  );
  assert.match(fs.readFileSync('src/report-artifacts.ts', 'utf8'), /NotoSansArabic\.ttf/);
});
