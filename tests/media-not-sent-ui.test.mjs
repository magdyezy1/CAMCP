// MED-02 Stage A (review 2026-10-08): a queued media upload whose job failed before any claim sent nothing, so the
// Media library shows "Not sent — try again" and offers to queue the same review again. Before
// this the page showed the job as failed and advised "No safe upload retry is available… Do not create another upload".
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, Script} from 'node:vm';

function load(locale) {
  const context = createContext({
    Intl,
    Date,
    WeakMap,
    esc: value =>
      String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;'),
    reviewTable: () => '<table></table>',
    document: {addEventListener() {}, querySelector: () => null, querySelectorAll: () => []},
    addEventListener() {},
  });
  const run = source => new Script(source).runInContext(context);
  run(readFileSync('web/localization.js', 'utf8'));
  run(readFileSync('web/workspace.js', 'utf8'));
  return run;
}

test('a job that failed before any claim is shown as not sent, with a way to try again', () => {
  const run = load('en'),
    unsent = run(
      `mediaJobPanel({state: 'failed', not_submitted: true, error: {code: 'MEDIA_MEMORY_BUSY', message: 'busy'}, progress: {}}, 'review-1')`,
    ),
    sent = run(
      `mediaJobPanel({state: 'failed', not_submitted: false, error: {code: 'WRITE_OUTCOME_UNCERTAIN', message: 'lost'}, progress: {}}, 'review-2')`,
    );
  assert.match(unsent, /Not sent — try again/);
  assert.match(unsent, />Try again<\/button>/);
  assert.match(unsent, /role="status"/);
  // A job that may have reached the platform keeps the inspection path and never says it was not sent.
  assert.doesNotMatch(sent, /Not sent/);
  assert.match(sent, />Inspect recovery<\/button>/);
  assert.match(run(`mediaNotSentNotice({state: 'not_submitted'})`), /role="status"/);
  assert.equal(run(`mediaNotSentNotice({state: 'uncertain'})`), '');
  assert.equal(run(`mediaNotSentNotice({state: 'queued'})`), '');
});

test('a refusal that repeats is shown with its own remedy and no Try again; the busy copy is for contention only', () => {
  const run = load('en'),
    busy = run(
      `mediaJobPanel({state: 'failed', not_submitted: true, busy: true, retry_available: true, error: {code: 'MEDIA_PROCESSOR_BUSY', message: 'busy'}, progress: {}}, 'review-1')`,
    ),
    repeats = run(
      `mediaJobPanel({state: 'failed', not_submitted: true, busy: false, retry_available: false, error: {code: 'UPLOAD_DEADLINE_TOO_CLOSE', message: 'Too little time is left before this upload’s deadline to send it safely, so nothing was sent. Upload the file again for a new 30-minute window, then prepare it again.'}, progress: {}}, 'review-2')`,
    ),
    denied = run(
      `mediaJobPanel({state: 'failed', not_submitted: true, busy: false, retry_available: true, error: {code: 'WRITE_ACCOUNT_FORBIDDEN', message: 'Grant this account write access.'}, progress: {}}, 'review-3')`,
    ),
    contention =
      'Nothing reached the platform: AMCP was busy with other media work. Try again while the review is valid; the same reviewed file is queued again.';
  assert.ok(busy.includes(contention), 'en');
  assert.ok(!repeats.includes(contention), 'en');
  assert.ok(!denied.includes(contention), 'a permission refusal is not described as busy media work');
  assert.ok(
    repeats.includes(
      'Nothing reached the platform, and queueing this review again would stop the same way. Prepare the upload again.',
    ),
  );
  assert.match(repeats, />Inspect recovery<\/button>/);
  assert.ok(repeats.includes('Not sent'), 'en');
  assert.match(denied, />Try again<\/button>/);
  assert.ok(
    run(`mediaNotSentNotice({state: 'not_submitted', can_execute: false})`).includes(
      'Nothing reached the platform, and queueing this review again would stop the same way. Prepare the upload again.',
    ),
  );
});
