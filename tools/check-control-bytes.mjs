// Control-byte check (R2.5 M5, S4-7): a tracked text file holds no TAB and no C0 control byte except LF and CR. A stray one is nearly always a
// shell or template escape that went wrong (a backtick-t in PowerShell, `\v2` for "v2"), and it travels unseen into source, docs and fixtures.
// Scans the tracked text files under the directories below; prints each finding as file:line and exits 1. A fixture that needs such a byte is named in
// `allowlist` with the reason.
//   node tools/check-control-bytes.mjs [--root <dir>]
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const directories = ['src', 'server', 'web', 'tests', 'tools', 'codegen', 'docs', 'Skills'];
// shortcut: text is told by extension, not by sniffing, so a binary never needs an allowlist entry; a new text extension is added here.
export const textExtensions = new Set([
  '.md',
  '.json',
  '.mjs',
  '.cjs',
  '.js',
  '.ts',
  '.css',
  '.html',
  '.svg',
  '.xml',
  '.csv',
  '.tsv',
  '.txt',
  '.yml',
  '.yaml',
  '.sh',
  '.ps1',
  '.py',
  '.sample',
]);
/** Path (as git lists it) to the reason a tracked text file may hold a control byte. Empty: no fixture needs one at the base. */
export const allowlist = {};

/** The findings in one text: each control byte with its 1-based line and its code. LF and CR are line ends and never findings. */
export function controlBytes(text) {
  const found = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) line++;
    else if (code < 32 && code !== 13) found.push({line, code});
  }
  return found;
}
/** Every finding of the given files under `root`, as {file, line, code}; a file in `allowed` is skipped. */
export function scanFiles(root, files, allowed = allowlist) {
  const out = [];
  for (const file of files) {
    if (!textExtensions.has(path.extname(file).toLowerCase()) || Object.hasOwn(allowed, file)) continue;
    for (const f of controlBytes(fs.readFileSync(path.join(root, file), 'latin1'))) out.push({file, ...f});
  }
  return out;
}
export function trackedFiles(root) {
  const git = spawnSync('git', ['ls-files', '-z', '--', ...directories], {cwd: root, maxBuffer: 1 << 28});
  if (git.status === 0) return git.stdout.toString().split('\0').filter(Boolean);
  // The release copy (container parity, Railway) has no .git and holds only the release scope, so there a walk of the same directories is the tracked set.
  // Any other failure (git missing, a broken checkout) still throws.
  if (git.error || fs.existsSync(path.join(root, '.git')))
    throw git.error ?? new Error(`git ls-files failed (status ${git.status}): ${git.stderr}`);
  return directories.flatMap(d => walk(root, d)).sort();
}
function walk(root, dir) {
  const out = [];
  if (!fs.existsSync(path.join(root, dir))) return out;
  for (const e of fs.readdirSync(path.join(root, dir), {withFileTypes: true})) {
    const rel = `${dir}/${e.name}`;
    if (e.isSymbolicLink() || ['node_modules', 'dist', '.git'].includes(e.name)) continue;
    if (e.isDirectory()) out.push(...walk(root, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const at = process.argv.indexOf('--root'),
    root = at > 0 ? path.resolve(process.argv[at + 1]) : fileURLToPath(new URL('..', import.meta.url)),
    findings = scanFiles(root, trackedFiles(root));
  for (const f of findings)
    console.error(
      `${f.file}:${f.line}: control byte 0x${f.code.toString(16).padStart(2, '0')} (a TAB or C0 byte other than LF and CR)`,
    );
  if (findings.length) {
    console.error(
      `${findings.length} control byte(s). Remove them, or name the fixture in allowlist (tools/check-control-bytes.mjs) with the reason.`,
    );
    process.exit(1);
  }
  console.log('control bytes: none in the tracked text files');
}
