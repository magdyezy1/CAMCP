import fs from 'node:fs';
import {parsers} from 'prettier/plugins/babel';

// Every sentence the backend passes as a literal to a call or a `new`, found in the source of `src/` and `server/` rather
// than in what runs: a string literal (or a template literal with no `${}`) with a space in it, among the first three
// arguments of any call or `new` whose callee is a name. That is a superset of the places a refusal, a remedy or a hint is
// written (`new MirrorError(code, message, ...)`, a helper that takes the message second or third), so a test that runs
// each through the website's error formatter covers a sentence whichever function throws it. R25 en-only (2026-11-23): it
// replaces the two inspectors of tools/check-locales.mjs (4,719 sentences together; this finds all of them and more),
// whose English legs it carries.
const skip = new Set(['loc', 'extra', 'comments', 'tokens']);

/** The sentences, as a Set: those of the given source files, or of every file of src/ and server/. */
export function sourceSentences(files) {
  const out = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if ((node.type === 'NewExpression' || node.type === 'CallExpression') && node.callee?.type === 'Identifier')
      for (const argument of node.arguments.slice(0, 3)) {
        const text =
          argument.type === 'StringLiteral'
            ? argument.value
            : argument.type === 'TemplateLiteral' && !argument.expressions.length
              ? argument.quasis[0].value.cooked
              : undefined;
        if (text !== undefined && /\s/.test(text)) out.add(text);
      }
    for (const [key, value] of Object.entries(node))
      if (!skip.has(key)) for (const child of Array.isArray(value) ? value : [value]) walk(child);
  };
  const read = file => walk(parsers['babel-ts'].parse(fs.readFileSync(file, 'utf8')).program);
  if (files) files.forEach(read);
  else
    for (const directory of ['src', 'server'])
      for (const name of fs.readdirSync(directory, {recursive: true}))
        if (name.endsWith('.ts')) read(directory + '/' + String(name).replaceAll('\\', '/'));
  return out;
}
