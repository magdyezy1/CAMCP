// r25-media-frictions F3: the 1.91:1 preset (Google's landscape marketing image, 1200 x 628, minimum 600 x 314:
// https://support.google.com/google-ads/answer/17091269) and the custom crop (an aspect ratio, or width and height).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createMediaVariant,
  ffmpegPath,
  inspectMediaPlacement,
  parseCustomVariant,
  runMediaProcess,
  sizeFromRatio,
  variantFilter,
  variantPresetMinimums,
  variantPresets,
} from '../dist/src/media-variants.js';
import {removeTestDirectory} from '../dist/tests/temp.js';
import {assertRefused} from './helpers/assert-refused.mjs';

test('the 1.91:1 preset is Google’s recommended landscape size and keeps its documented minimum', () => {
  assert.deepEqual(variantPresets.landscape_191, [1200, 628]);
  assert.deepEqual(variantPresetMinimums.landscape_191, [600, 314]);
  // The four earlier presets are unchanged.
  assert.deepEqual(
    [variantPresets.square, variantPresets.portrait, variantPresets.vertical, variantPresets.landscape],
    [
      [1080, 1080],
      [1080, 1350],
      [1080, 1920],
      [1920, 1080],
    ],
  );
  assert.equal(
    variantFilter({width: 1920, height: 1080, filter: undefined}, 'landscape_191', 'crop'),
    'crop=1920:1004,scale=1200:628,setsar=1',
  );
});

test('a custom crop is an aspect ratio, a ratio with a width, or a width and height, within bounds', () => {
  assert.deepEqual(parseCustomVariant({width: 1200, height: 628}).size, [1200, 628]);
  assert.deepEqual(parseCustomVariant({aspect_ratio: '1.91:1', width: 1200}).size, [1200, 628]);
  assert.equal(parseCustomVariant({aspect_ratio: '4:5'}).size, undefined);
  assert.equal(parseCustomVariant({aspect_ratio: '4:5'}).ratio, 0.8);
  for (const bad of [
    {},
    {width: 1200},
    {height: 628},
    {aspect_ratio: 'wide'},
    {aspect_ratio: '10:1'},
    {aspect_ratio: '1:10'},
    {aspect_ratio: '0:1'},
    {aspect_ratio: '1.91:1', width: 1200, height: 628},
    {width: 1201, height: 628},
    {width: 4098, height: 628},
    {width: 0, height: 2},
    {width: 4096, height: 2},
    {width: 1200.5, height: 628},
  ])
    assert.throws(
      () => parseCustomVariant(bad),
      e => assertRefused(e, 'INVALID_VARIANT'),
      JSON.stringify(bad),
    );
});

test('a ratio-only crop takes the largest region of that shape, or for contain the smallest box around the picture', () => {
  const crop = sizeFromRatio({width: 1920, height: 1080}, 1.91, 'crop');
  // 1920 / 1080 = 1.78 is narrower than 1.91, so the region keeps the width and loses height.
  assert.deepEqual(crop, [1920, 1006]);
  assert.deepEqual(sizeFromRatio({width: 1000, height: 1000}, 2, 'crop'), [1000, 500]);
  assert.deepEqual(sizeFromRatio({width: 1000, height: 1000}, 2, 'contain'), [2000, 1000]);
  // Never past the side limit.
  assert.deepEqual(sizeFromRatio({width: 8000, height: 4000}, 2, 'crop'), [4096, 2048]);
});

const ffmpegReady = async () => {
  try {
    await runMediaProcess(ffmpegPath(), ['-version'], 5000);
    return true;
  } catch {
    return false;
  }
};
const png = async (directory, size) => {
  const file = path.join(directory, 'source-' + size + '.png');
  await runMediaProcess(ffmpegPath(), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=' + size + ':rate=1',
    '-frames:v',
    '1',
    file,
  ]);
  return fs.readFileSync(file);
};

test('real FFmpeg: the 1.91:1 preset, a custom size and a custom ratio produce exactly those shapes', async t => {
  if (!(await ffmpegReady())) return t.skip('FFmpeg is not available');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'amcp-variant-custom-'));
  try {
    const source = await png(directory, '1920x1080');
    const preset = await createMediaVariant(source, 'landscape_191', 'crop');
    assert.deepEqual([preset.width, preset.height, preset.preset], [1200, 628, 'landscape_191']);
    const sized = await createMediaVariant(source, undefined, 'crop', {width: 600, height: 314});
    assert.deepEqual([sized.width, sized.height, sized.preset], [600, 314, 'custom']);
    const ratio = await createMediaVariant(source, undefined, 'crop', {aspect_ratio: '4:5'});
    assert.deepEqual([ratio.width, ratio.height], [864, 1080]);
    const padded = await createMediaVariant(source, undefined, 'contain', {aspect_ratio: '1:1'});
    assert.deepEqual([padded.width, padded.height], [1920, 1920]);
    await assert.rejects(createMediaVariant(source, 'square', 'crop', {aspect_ratio: '4:5'}), e =>
      assertRefused(e, 'INVALID_VARIANT'),
    );
    await assert.rejects(createMediaVariant(source, undefined, 'crop', {}), e => assertRefused(e, 'INVALID_VARIANT'));
    await assert.rejects(createMediaVariant(source, 'nope', 'crop'), e => assertRefused(e, 'INVALID_VARIANT'));
    // Eligibility for the preset uses its documented 600 x 314 minimum, not the 1200 x 628 recommendation.
    const small = await png(directory, '800x419');
    const check = await inspectMediaPlacement(small, 'landscape_191');
    assert.equal(check.checks.find(c => c.name === 'minimum_resolution').passed, true);
    assert.equal(check.checks.find(c => c.name === 'minimum_resolution').target, '600×314');
    const tiny = await png(directory, '400x210');
    assert.equal(
      (await inspectMediaPlacement(tiny, 'landscape_191')).checks.find(c => c.name === 'minimum_resolution').passed,
      false,
    );
  } finally {
    removeTestDirectory(directory, 'amcp-variant-custom-');
  }
});
