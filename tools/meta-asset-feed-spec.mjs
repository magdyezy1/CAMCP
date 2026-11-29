// Offline qualification of the creative fields r25-fr-meta-creatives accepts (asset_feed_spec with
// asset_customization_rules, and product_set_id with object_story_spec.template_data) against Meta's versioned public SDK.
// No credentials or network: the operator downloads the adobjects files of the pinned release
// (facebook-python-business-sdk 26.0.2) into a directory and runs
//   node tools/meta-asset-feed-spec.mjs --source-dir <directory>          (pins the fixture)
//   node tools/meta-asset-feed-spec.mjs --source-dir <directory> --check  (fails when the pinned fixture differs)
// The committed fixture is TRANSCRIBED from Meta's reference pages (evidence "transcribed", no hashes) until the owner
// pins it: it only narrows what AMCP sends. It is deliberately not a stage of tools/qualify.mjs, which would fail a
// release on it; pinning it (and adding that stage) is the owner's step, as the creative features' pin was on 2026-10-16.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {argumentDirectory, metaSdkTag, metaVersion, readSdk, sdkClass} from './meta-sdk.mjs';

export const fixturePath = 'tests/fixtures/meta-asset-feed-spec-sdk-v26.json';
/** The SDK module of each class whose fields the allowlist must be a subset of. */
export const sdkModules = {
  feed: 'adassetfeedspec',
  rule: 'adassetfeedspecassetcustomizationrule',
  spec: 'adcustomizationrulespec',
  label: 'adassetfeedspecassetlabel',
  image: 'adassetfeedspecimage',
  video: 'adassetfeedspecvideo',
  body: 'adassetfeedspecbody',
  title: 'adassetfeedspectitle',
  description: 'adassetfeedspecdescription',
  link: 'adassetfeedspeclinkurl',
  template: 'adcreativelinkdata',
};

/** What the allowlist must be a subset of, class by class: the accepted keys come from the compiled module. */
export function acceptedLists(m) {
  return {
    feed: m.metaAssetFeedKeys,
    rule: m.metaRuleKeys,
    spec: m.metaCustomizationKeys,
    label: ['name'],
    image: m.metaAssetItemKeys.images,
    video: m.metaAssetItemKeys.videos,
    body: m.metaAssetItemKeys.bodies,
    title: m.metaAssetItemKeys.titles,
    description: m.metaAssetItemKeys.descriptions,
    link: m.metaAssetItemKeys.link_urls,
    template: m.metaTemplateDataKeys,
  };
}

/** Why a fixture is not yet the hashed SDK evidence (as tools/meta-creative-features.mjs states it). */
export function pinnedEvidenceProblems(fixture) {
  const problems = [],
    sources = fixture && typeof fixture.sources === 'object' && fixture.sources ? fixture.sources : {};
  if (fixture?.evidence !== 'sdk_files')
    problems.push('evidence is ' + JSON.stringify(fixture?.evidence ?? null) + ', not sdk_files');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fixture?.checked_at ?? ''))) problems.push('checked_at holds no pin date');
  for (const name of Object.values(sdkModules))
    if (!/^[0-9a-f]{64}$/.test(String(sources[name]?.sha256 ?? ''))) problems.push(name + ' has no SHA-256');
  return problems;
}

/** The pinned evidence for the accepted lists, from the SDK modules' text and sources. Throws when the SDK disagrees. */
export function assetFeedEvidence({sources, text}, accepted, checkedAt) {
  const fields = {};
  for (const [key, module] of Object.entries(sdkModules)) {
    const cls = sdkClass(text[module]);
    if (!cls.fields.length) throw Error(module + ' changed shape.');
    const missing = accepted[key].filter(field => !cls.fields.includes(field));
    if (missing.length) throw Error('Accepted fields are not fields of ' + cls.class + ': ' + missing.join(', '));
    fields[key] = {class: cls.class, accepted: [...accepted[key]].sort(), sdk_fields: [...cls.fields].sort()};
  }
  return {
    api_version: metaVersion,
    sdk_tag: metaSdkTag,
    evidence: 'sdk_files',
    checked_at: checkedAt,
    sources,
    classes: fields,
    meaning:
      'Field names of the official SDK generated from Meta’s API specification: the accepted fields exist at this release. The placement values, label closure, the two-rule minimum and live acceptance are not SDK evidence; they come from Meta’s placement asset customization guide and native acceptance.',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const accepted = acceptedLists(await import('../dist/src/meta-creative-assets.js'));
  const sdk = readSdk(
    argumentDirectory('--source-dir', 'the facebook-python-business-sdk ' + metaSdkTag + ' adobjects files'),
    Object.values(sdkModules),
  );
  const pinned = fs.existsSync(fixturePath) ? JSON.parse(fs.readFileSync(fixturePath, 'utf8')) : {};
  const checkedAt =
    process.argv.includes('--check') && pinned.evidence === 'sdk_files'
      ? pinned.checked_at
      : new Date().toISOString().slice(0, 10);
  const out = JSON.stringify(assetFeedEvidence(sdk, accepted, checkedAt), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(fixturePath) || fs.readFileSync(fixturePath, 'utf8') !== out)
      throw Error('Meta asset feed evidence differs from the pinned fixture ' + fixturePath + '. Review the change.');
  } else fs.writeFileSync(fixturePath, out);
  console.log('Qualified the asset_feed_spec and template_data lists against SDK ' + metaSdkTag + '.');
}
