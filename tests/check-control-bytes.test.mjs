import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {controlBytes, scanFiles} from '../tools/check-control-bytes.mjs';

const tool = fileURLToPath(new URL('../tools/check-control-bytes.mjs', import.meta.url));
const repo = files => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'amcp-ctl-'));
  execFileSync('git', ['init', '-q'], {cwd: root});
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    fs.writeFileSync(path.join(root, name), text, 'latin1');
  }
  execFileSync('git', ['add', '-A'], {cwd: root});
  return root;
};
const run = root => spawnSync(process.execPath, [tool, '--root', root], {encoding: 'utf8'});

test('a TAB, a form feed and a NUL are findings with their line; LF and CR LF are not', () => {
  assert.deepEqual(controlBytes('a\tb\nc\u000cd\n\u0000'), [
    {line: 1, code: 9},
    {line: 2, code: 12},
    {line: 3, code: 0},
  ]);
  assert.deepEqual(controlBytes('one\r\ntwo\r\n'), []);
  assert.deepEqual(controlBytes('line one\n\n  indented\n'), []);
});
test('the tool names the file and line of a tracked file with a control byte, and passes a clean tree', () => {
  const dirty = repo({'src/a.ts': 'ok\n', 'docs/b.md': 'first\r\nsecond\tcell\r\n', 'tests/c.mjs': 'x\u0000\n'});
  const bad = run(dirty);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /docs\/b\.md:2: control byte 0x09/);
  assert.match(bad.stderr, /tests\/c\.mjs:1: control byte 0x00/);
  assert.doesNotMatch(bad.stderr, /src\/a\.ts/);
  const clean = repo({'src/a.ts': 'ok\r\nfine\r\n', 'docs/b.md': 'text\n'});
  assert.equal(run(clean).status, 0);
  // Outside the scanned directories, and binary extensions, are not read.
  const outside = repo({'other/x.md': 'a\tb\n', 'web/mark.png': 'a\u0000\u0001'});
  assert.equal(run(outside).status, 0);
});
test('an allowlisted fixture is skipped, and only that one', () => {
  const root = repo({'tests/fixtures/tsv.txt': 'a\tb\n', 'tests/other.txt': 'a\tb\n'});
  const found = scanFiles(root, ['tests/fixtures/tsv.txt', 'tests/other.txt'], {
    'tests/fixtures/tsv.txt': 'a tab-separated capture',
  });
  assert.deepEqual(found, [{file: 'tests/other.txt', line: 1, code: 9}]);
});
test('outside a Git checkout (the release copy) the same directories are walked', () => {
  const plain = files => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'amcp-ctl-nogit-'));
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
      fs.writeFileSync(path.join(root, name), text, 'latin1');
    }
    return root;
  };
  assert.equal(run(plain({'src/a.ts': 'clean text\n'})).status, 0);
  const bad = run(plain({'src/a.ts': 'ok\nx\ty\n', 'src/node_modules/m.ts': 'a\tb\n'}));
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /src\/a\.ts:2: control byte 0x09/);
  assert.doesNotMatch(bad.stderr, /node_modules/);
});
test('the tracked tree has no control byte', () => {
  const r = run(fileURLToPath(new URL('..', import.meta.url)));
  assert.equal(r.status, 0, r.stderr);
});
