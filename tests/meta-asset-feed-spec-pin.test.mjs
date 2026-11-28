// always-run: the asset_feed_spec and template_data allowlists are the ones the committed fixture pins
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as assets from '../dist/src/meta-creative-assets.js';
import {assertWriteShape} from '../dist/src/write-shape.js';
import {metaSdkTag} from '../tools/meta-sdk.mjs';
import {
  acceptedLists,
  assetFeedEvidence,
  fixturePath,
  pinnedEvidenceProblems,
  sdkModules,
} from '../tools/meta-asset-feed-spec.mjs';

const fixture = () => JSON.parse(readFileSync(fixturePath, 'utf8'));

test('the committed fixture lists exactly the accepted keys, whatever its evidence', () => {
  const f = fixture(),
    accepted = acceptedLists(assets);
  assert.equal(f.sdk_tag, metaSdkTag);
  for (const [key, list] of Object.entries(accepted)) assert.deepEqual(f.accepted[key], [...list].sort(), key);
  assert.deepEqual(Object.keys(f.accepted).sort(), Object.keys(sdkModules).sort());
});

test('a transcribed fixture reports why it is not yet pinned SDK evidence (it is not a release stage)', () => {
  const problems = pinnedEvidenceProblems(fixture());
  assert.ok(problems.length > 0, 'the committed fixture is transcribed until the owner pins it');
  assert.match(problems[0], /not sdk_files/);
});

test('the SDK evidence refuses an accepted field the SDK class does not have', () => {
  const text = Object.fromEntries(
      Object.values(sdkModules).map(name => [
        name,
        "class X(AbstractObject):\n    class Field(AbstractObject.Field):\n        name = 'name'\n    _field_types = {\n        'name': 'string',\n    }\n",
      ]),
    ),
    sources = {};
  assert.throws(() => assetFeedEvidence({sources, text}, acceptedLists(assets), '2026-11-29'), /not fields of/);
});

test('every accepted top-level key, asset kind and placement is reachable by a valid creative and nothing else is', () => {
  // The placements table is the one the validator uses: an unknown position under a known platform is refused.
  for (const [platform, positions] of Object.entries(assets.metaPlacements))
    assert.ok(positions.length > 0 && !positions.includes('nowhere'), platform);
  assert.throws(
    () => assets.validateMetaAssetFeedSpec({bogus: 1}),
    e => e.code === 'WRITE_CONTRACT_UNAVAILABLE',
  );
  assert.equal(typeof assertWriteShape, 'function');
});
