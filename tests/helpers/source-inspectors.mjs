import fs from 'node:fs';
import path from 'node:path';
import {parsers} from 'prettier/plugins/babel';

// The inspectors of the backend's authored sentences that the English assertions of kept tests read (R25 en-only,
// 2026-11-23). They were exports of tools/check-locales.mjs, which checked the Arabic catalogue against these same
// sentences; the catalogue and its checks are gone and the inspectors are copied here unchanged. Each reads source text
// and returns the literal sentences (or hints) that a module authors, so a test can run them through the website's
// error formatter, or compare them with what the server answers.

/**
 * The recovery sentences of the operation journal (src/operation-journal.ts): one for each phase of its table and the one for a phase it lacks. The
 * media recovery page shows the one the server sends, so each is display copy the website translates (web/workspace.js; r25-field3-errors, the lead
 * review of 2026-11-21). Every string of the file that holds a space is a sentence; the phase names and the module path hold none.
 */
export function inspectJournalSentences(source) {
  const messages = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'StringLiteral' && /\s/.test(node.value)) messages.add(node.value);
    for (const [key, value] of Object.entries(node))
      if (!['loc', 'extra', 'comments', 'tokens'].includes(key))
        for (const child of Array.isArray(value) ? value : [value]) walk(child);
  };
  walk(parsers['babel-ts'].parse(source));
  return messages;
}
// The files whose authored report refusal and warning sentences the inspectors read.
export const reportingFailureSources = Object.freeze([
  'src/google-reporting.ts',
  'src/decision-reporting.ts',
  'src/meta-evidence.ts',
  'src/linkedin-evidence.ts',
  'src/tiktok-reporting.ts',
  'src/tiktok-report-pagination.ts',
  'src/tiktok-report-request.ts',
  'src/snapchat-evidence.ts',
]);
// Exported string constants that are display copy, by file (the sentences are not passed to a refusal call).
const authoredReportingConstants = {
  'src/tiktok-report-pagination.ts': [
    'tiktokPageCountMessage',
    'tiktokTotalsMismatchMessage',
    'tiktokTotalsMatchWarning',
    'tiktokTotalsGapTemplate',
  ],
  'src/tiktok-report-request.ts': ['tiktokStatusFilterRefusedWarning'],
};
// This exact collector owns direct refusal sentences. Dynamic diagnostics and fallback expressions stay native.
export function inspectReportingFailures(source, file) {
  const messages = new Set();
  const ownedCalls = {
    'src/google-reporting.ts': ['bad', 'incomplete'],
    'src/decision-reporting.ts': [
      'nativeDeviceMappingFailure',
      'nativeHourMappingFailure',
      'nativeCountryMappingFailure',
    ],
    'src/meta-evidence.ts': ['bad', 'incomplete'],
    'src/linkedin-evidence.ts': ['bad', 'incomplete'],
    'src/tiktok-reporting.ts': ['bad', 'incomplete'],
    'src/tiktok-report-pagination.ts': [],
    'src/tiktok-report-request.ts': [],
    'src/snapchat-evidence.ts': ['bad', 'incomplete', 'shape'],
  }[file.replaceAll('\\', '/')];
  if (!ownedCalls) return messages;
  const constants = authoredReportingConstants[file.replaceAll('\\', '/')] ?? [];
  const ast = parsers['babel-ts'].parse(source);
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      ownedCalls.includes(node.callee?.name) &&
      node.arguments[0]?.type === 'StringLiteral'
    )
      messages.add(node.arguments[0].value);
    if (node.type === 'VariableDeclarator' && constants.includes(node.id?.name) && node.init?.type === 'StringLiteral')
      messages.add(node.init.value);
    for (const [key, value] of Object.entries(node))
      if (!['loc', 'extra', 'comments', 'tokens'].includes(key))
        for (const child of Array.isArray(value) ? value : [value]) walk(child);
  };
  walk(ast);
  return messages;
}
// Exact authored measurement refusals. Native diagnostics, dynamic fallbacks and protocol fields stay outside translation.
export function inspectMeasurementFailures(source, file) {
  const owned = {
      'src/measurement-events.ts': ['bad', 'invalid'],
      'src/measurement-event-identity.ts': ['bad', 'invalid'],
      'src/linkedin-conversion-evidence.ts': ['bad', 'invalid'],
      'src/measurement-ledger.ts': ['bad', 'invalid'],
      // MSR-03 under owner direction P8: the shared ledger parts and the five provider adapters.
      'src/measurement-ledger-core.ts': ['bad', 'invalid'],
      'src/measurement-ledger-meta.ts': ['bad', 'invalid'],
      'src/measurement-ledger-snapchat.ts': ['bad', 'invalid'],
      'src/measurement-ledger-tiktok.ts': ['bad', 'invalid'],
      'src/measurement-ledger-search-console.ts': ['bad', 'invalid'],
      'src/measurement-ledger-adjust.ts': ['bad', 'invalid'],
      'src/gtm-consent-evidence.ts': [],
    }[file.replaceAll('\\', '/')],
    messages = new Set();
  if (!owned) return messages;
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      owned.includes(node.callee?.name) &&
      node.arguments[0]?.type === 'StringLiteral'
    )
      messages.add(node.arguments[0].value);
    if (
      file.replaceAll('\\', '/') === 'src/gtm-consent-evidence.ts' &&
      node.type === 'NewExpression' &&
      node.callee?.name === 'MirrorError' &&
      node.arguments[1]?.type === 'StringLiteral'
    )
      messages.add(node.arguments[1].value);
    for (const [key, value] of Object.entries(node))
      if (!['loc', 'extra', 'comments', 'tokens'].includes(key))
        for (const child of Array.isArray(value) ? value : [value]) walk(child);
  };
  walk(parsers['babel-ts'].parse(source));
  return messages;
}
/**
 * errorRemedy and the functions that hold its shared rules, in src/errors.ts (ARC-04 stage C split the rules into
 * three functions consulted in order); the inventories below read them as they read errorRemedy itself.
 */
export const errorRemedyFunctions = Object.freeze(['errorRemedy', 'workflowRemedy', 'reviewRemedy', 'workspaceRemedy']);
/**
 * The providers' remedy tables, which errorRemedy consults before its shared rules (src/provider-remedies.ts, ARC-04
 * stage C). Their remedies are shared recovery hints as errorRemedy's are.
 */
export const providerRemedyModules = Object.freeze([
  'src/google-remedies.ts',
  'src/google-business-remedies.ts',
  'src/google-merchant-remedies.ts',
  'src/linkedin-remedies.ts',
  'src/meta-remedies.ts',
  'src/microsoft-remedies.ts',
  'src/reddit-remedies.ts',
  'src/snapchat-remedies.ts',
  'src/tiktok-remedies.ts',
  'src/x-remedies.ts',
]);
// Exact shared recovery hints reached by the selected native capture collectors.
function inspectCaptureRemedies(source, file, otherProviders, measurement = false) {
  const messages = new Set();
  if (file.replaceAll('\\', '/') !== 'src/errors.ts') return messages;
  const statements = parsers['babel-ts'].parse(source).program.body;
  // The selected capture codes use the provider-data retry hint in place of the generic report-family hint.
  // Resolve only this authored, module-level literal; never collect a provider's dynamic message.
  const providerDataHint = statements
    .map(statement => (statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement))
    .filter(declaration => declaration?.type === 'VariableDeclaration')
    .flatMap(declaration => declaration.declarations)
    .find(value => value.id?.name === 'providerDataAction' && value.init?.type === 'StringLiteral')?.init.value;
  const remedyFunction = declaration => errorRemedyFunctions.includes(declaration.id.name);
  const visit = (node, callback) => {
    if (!node || typeof node !== 'object') return;
    callback(node);
    for (const [key, value] of Object.entries(node))
      if (!['loc', 'extra', 'comments', 'tokens'].includes(key))
        for (const child of Array.isArray(value) ? value : [value]) visit(child, callback);
  };
  for (const statement of statements) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.type !== 'FunctionDeclaration') continue;
    visit(declaration.body, node => {
      if (node.type === 'IfStatement') {
        let selected = false;
        visit(node.test, condition => {
          if (
            declaration.id.name === 'familyRemedy' &&
            condition.type === 'RegExpLiteral' &&
            [
              '_LIMIT$',
              '_MISMATCH$',
              'REPORT',
              ...(otherProviders ? ['_REQUIRED$'] : []),
              ...(measurement ? ['_INVALID$'] : []),
            ].includes(condition.pattern)
          )
            selected = true;
          if (
            remedyFunction(declaration) &&
            ((condition.type === 'StringLiteral' && condition.value === 'REPORT_SHAPE_CHANGED') ||
              (otherProviders &&
                condition.type === 'RegExpLiteral' &&
                condition.pattern === '^(INVALID|MISSING|CONFLICTING|UNSUPPORTED|UNKNOWN)_'))
          )
            selected = true;
        });
        if (selected)
          visit(node.consequent, value => {
            if (
              declaration.id.name === 'familyRemedy' &&
              value.type === 'CallExpression' &&
              value.callee?.name === 'r' &&
              value.arguments[1]?.type === 'StringLiteral'
            )
              messages.add(
                value.arguments[0]?.value === 'report' && providerDataHint
                  ? providerDataHint
                  : value.arguments[1].value,
              );
            if (
              remedyFunction(declaration) &&
              value.type === 'ObjectProperty' &&
              value.key?.name === 'action' &&
              value.value?.type === 'StringLiteral'
            )
              messages.add(value.value.value);
          });
      }
      if (
        declaration.id.name === 'errorResult' &&
        node.type === 'VariableDeclarator' &&
        node.id?.name === 'remediation' &&
        node.init?.type === 'ObjectExpression'
      )
        for (const property of node.init.properties)
          if (
            // Provider and measurement reads report a replaced login as CONNECTION_AUTHORITY_CHANGED (CON-01).
            (otherProviders
              ? ['CONNECTION_AUTHORITY_CHANGED', 'INSUFFICIENT_SCOPE']
              : ['REAUTHORIZATION_REQUIRED']
            ).includes(property.key?.name) &&
            property.value?.type === 'StringLiteral'
          )
            messages.add(property.value.value);
    });
    if (measurement && remedyFunction(declaration)) {
      // Only the two selected metadata refusals and the final authored fallback reached by measurement reads: the
      // state-read table of whichever function holds it, and errorRemedy's own last statement.
      for (const node of declaration.body.body) {
        if (node.type === 'VariableDeclaration')
          for (const value of node.declarations)
            if (value.id?.name === 'stateRead' && value.init?.type === 'ObjectExpression')
              for (const property of value.init.properties)
                if (
                  ['STATE_TOO_LARGE', 'STATE_TARGET_MISMATCH'].includes(property.key?.name) &&
                  property.value?.type === 'StringLiteral'
                )
                  messages.add(property.value.value);
      }
      const last = declaration.id.name === 'errorRemedy' ? declaration.body.body.at(-1) : undefined;
      if (last?.type === 'ReturnStatement' && last.argument?.type === 'ObjectExpression')
        for (const property of last.argument.properties) {
          const value = property.value;
          if (
            property.key?.name === 'action' &&
            value?.type === 'ConditionalExpression' &&
            value.test?.type === 'BinaryExpression' &&
            value.test.operator === '===' &&
            value.test.left?.type === 'MemberExpression' &&
            value.test.left.object?.name === 'e' &&
            value.test.left.property?.name === 'code' &&
            value.test.right?.type === 'StringLiteral' &&
            value.test.right.value === 'INTERNAL_ERROR' &&
            value.alternate?.type === 'StringLiteral'
          )
            messages.add(value.alternate.value);
        }
    }
  }
  return messages;
}
export const inspectGoogleCaptureRemedies = (source, file) => inspectCaptureRemedies(source, file, false);
export const inspectProviderCaptureRemedies = (source, file) => inspectCaptureRemedies(source, file, true);
export const inspectMeasurementRemedies = (source, file) => inspectCaptureRemedies(source, file, true, true);
export function inspectSharedRecoveryHints(source, file) {
  const messages = new Set(),
    name = file.replaceAll('\\', '/');
  if (name !== 'src/errors.ts' && !providerRemedyModules.includes(name)) return messages;
  const visit = (node, callback) => {
    if (!node || typeof node !== 'object') return;
    callback(node);
    for (const [key, value] of Object.entries(node))
      if (!['loc', 'extra', 'comments', 'tokens'].includes(key))
        for (const child of Array.isArray(value) ? value : [value]) visit(child, callback);
  };
  const literalBranches = node => {
    if (node?.type === 'StringLiteral') messages.add(node.value);
    else if (node?.type === 'ConditionalExpression') {
      literalBranches(node.consequent);
      literalBranches(node.alternate);
    }
  };
  const program = parsers['babel-ts'].parse(source).program;
  // A provider's remedy table (ARC-04 stage C): the action of each remedy it declares.
  if (name !== 'src/errors.ts') {
    visit(program, node => {
      if (node.type === 'ObjectProperty' && node.key?.name === 'action') literalBranches(node.value);
    });
    return messages;
  }
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (
      declaration?.type !== 'FunctionDeclaration' ||
      !['familyRemedy', ...errorRemedyFunctions, 'errorResult'].includes(declaration.id.name)
    )
      continue;
    const remedyFunction = errorRemedyFunctions.includes(declaration.id.name);
    visit(declaration.body, node => {
      if (
        declaration.id.name === 'familyRemedy' &&
        node.type === 'CallExpression' &&
        node.callee?.name === 'r' &&
        node.arguments[1]?.type === 'StringLiteral'
      )
        messages.add(node.arguments[1].value);
      if (remedyFunction && node.type === 'ObjectProperty' && node.key?.name === 'action') literalBranches(node.value);
      if (
        node.type === 'VariableDeclarator' &&
        node.init?.type === 'ObjectExpression' &&
        ((remedyFunction && node.id?.name === 'stateRead') ||
          (declaration.id.name === 'errorResult' && node.id?.name === 'remediation'))
      )
        for (const property of node.init.properties)
          if (/^[A-Z][A-Z_]*$/.test(property.key?.name ?? '') && property.value?.type === 'StringLiteral')
            messages.add(property.value.value);
    });
  }
  return messages;
}
/**
 * The shared recovery hints the website shows: those of errorRemedy in src/errors.ts and of the providers' remedy
 * tables it consults first.
 */
export function sharedRecoveryHints(root = process.cwd()) {
  const hints = new Set();
  for (const file of ['src/errors.ts', ...providerRemedyModules])
    for (const hint of inspectSharedRecoveryHints(fs.readFileSync(path.join(root, file), 'utf8'), file))
      hints.add(hint);
  return hints;
}
