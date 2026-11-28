// WEB-05: account names, logins and IDs in running markup go through the isolating helpers (accountHtml, accountLabelHtml,
// recordAccountLabelHtml), so a name a provider writes in any script, or a numeric ID, keeps its own order inside the
// sentence around it. Option labels are plain text and keep the text helpers.
export function accountMarkupProblems(source, file) {
  const problems = [];
  for (const m of source.matchAll(/esc\((accountText|accountLabel|recordAccountLabel)\(/g)) {
    const tag = source.lastIndexOf('<', m.index);
    if (tag >= 0 && /^<option\b/.test(source.slice(tag))) continue;
    problems.push(
      file +
        ':' +
        source.slice(0, m.index).split('\n').length +
        ': ' +
        m[1] +
        ' in markup; use ' +
        (m[1] === 'accountText' ? 'accountHtml' : m[1] + 'Html') +
        ' so the name and ID are isolated',
    );
  }
  return problems;
}
