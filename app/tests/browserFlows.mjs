// Run with npm run check:browser. Requires Chrome or a CHROME_PATH to Chromium.
// Isolated browser storage, synthetic microphone and intercepted HTTP only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve('.expo/browser-flows');
const base = 'http://localhost:8081';
const auth = 'https://auth.example.invalid';
const backend = 'https://api.example.invalid';
// Metro can reuse inlined environment values across exports. Give the fixture
// a separate cache so it cannot read or contaminate a developer's next build.
const cache = mkdtempSync(resolve(tmpdir(), 'mirra-browser-'));
try {
  execFileSync(process.execPath, [
    'node_modules/expo/bin/cli', 'export', '--platform', 'web', '--max-workers', '2', '--output-dir', root,
  ], {
    stdio: 'inherit',
    env: { ...process.env, TMP: cache, TEMP: cache, TMPDIR: cache, EXPO_NO_DOTENV: '1', EXPO_OFFLINE: '1',
      EXPO_NO_TELEMETRY: '1', EXPO_PUBLIC_MIRRA_BACKEND_URL: backend,
      EXPO_PUBLIC_SUPABASE_URL: auth, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture' },
  });
} finally {
  if (cache.startsWith(resolve(tmpdir(), 'mirra-browser-'))) rmSync(cache, { recursive: true, force: true, maxRetries: 3 });
}

const user = {
  id: '00000000-0000-4000-8000-000000000010', email: 'reader@example.org',
  user_metadata: {}, app_metadata: { provider: 'email' }, created_at: new Date().toISOString(),
};
const session = {
  access_token: 'synthetic-token', refresh_token: 'test-only', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user,
};
const debrief = {
  id: '00000000-0000-4000-8000-000000000001', created_at: new Date().toISOString(), user_id: user.id,
  session_id: 'sample', observation: 'You asked an open question.', pattern_to_reduce: 'Long setup.',
  thing_to_try_next: 'Ask about their day.',
  stats: { session_duration_minutes: 0.1, user_speech_duration_minutes: 0.08, talk_listen_ratio: 1,
    question_count: 1, interruption_count: 0, estimated_wpm: 100 },
};

const week = {
  week_key: '2026-07-06', label: 'This week', conversation_count: 1, total_minutes: 12,
  daily_minutes: [12, 0, 0, 0, 0, 0, 0], daily_questions: [1, 0, 0, 0, 0, 0, 0],
  daily_interruptions: [0, 0, 0, 0, 0, 0, 0], talk_listen_percent: 48, average_questions: 1,
  total_questions: 1, interruption_count: 0, top_fillers: [], wins: [], nudges: [], conversations: [],
};
const systemChrome = process.platform === 'win32' && resolve(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe');
const executablePath = process.env.CHROME_PATH || (systemChrome && existsSync(systemChrome) ? systemChrome : undefined);
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : { channel: 'chrome' }),
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-background-networking'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 360, height: 730 }, permissions: ['microphone'], serviceWorkers: 'block',
  });
  context.setDefaultTimeout(30_000);
  const page = await context.newPage();
  const prompts = [];
  const errors = [];
  let accept = false;
  let offline = true;
  let bytes = 0;
  let signupMethod;
  let resetMethod;
  let savedPassword;
  let uploadedId;
  let deletingId;
  let discardId;
  let challenge;
  const exchanged = [];
  const searches = [];
  const remembered = 'C++ 100%_';
  const passagePrefix = 'Speaker A: 🌄 Hello.\n'.repeat(320);
  const oldId = '00000000-0000-4000-8000-000000000078';
  let failSearch = true;
  let confirmDeletion;
  const serverAck = new Promise(resolve => { confirmDeletion = resolve; });

  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    const open = devices.getUserMedia.bind(devices);
    window.micRequests = 0;
    devices.getUserMedia = (...args) => {
      window.micRequests++;
      return open(...args);
    };
  });

  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const { origin, pathname, searchParams } = new URL(request.url());
    const json = body => route.fulfill({ json: body });
    if (origin === base) {
      const file = resolve(root, pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1)));
      if (file.startsWith(root + sep) && existsSync(file)) return route.fulfill({ path: file });
      return route.fulfill({ status: 404 });
    }
    if (origin === auth) {
      switch (pathname) {
        case '/auth/v1/settings': return json({ disable_signup: false, mailer_autoconfirm: false, external: { email: true } });
        case '/auth/v1/signup':
          signupMethod = request.postDataJSON().code_challenge_method;
          return json(user);
        case '/auth/v1/token': {
          const { auth_code, code_verifier } = request.postDataJSON();
          if (searchParams.get('grant_type') !== 'pkce' || !code_verifier ||
              createHash('sha256').update(code_verifier).digest('base64url') !== challenge) {
            errors.push('Invalid proof key exchange');
          }
          exchanged.push(auth_code);
          return json(session);
        }
        case '/auth/v1/user':
          if (request.method() === 'PUT') savedPassword = request.postDataJSON().password;
          return json(user);
        case '/auth/v1/recover':
          resetMethod = request.postDataJSON().code_challenge_method;
          challenge = request.postDataJSON().code_challenge;
          return json({});
        case '/auth/v1/resend':
          challenge = request.postDataJSON().code_challenge;
          return json({});
      }
    }
    if (origin === backend) {
      if (request.method() === 'DELETE' && pathname === '/account') return route.fulfill({ status: 204 });
      if (pathname === '/auth/status') return json({ email_signup_ready: true, email_enabled: true });
      if (pathname === '/profile/summary') return json({
        total_conversations: 1, total_minutes: 12, average_questions: 4, talk_listen_percent: 42,
        used_this_month: 1, remaining: 4, resets_at: new Date(Date.now() + 604800000).toISOString(),
      });
      if (pathname === '/settings') return json({ coaching_goal: 'general', save_transcripts: true });
      if (pathname === '/analytics/progress') return json({
        weeks: bytes ? [week, { ...week, week_key: '2026-06-29', label: 'Jun 29 - Jul 5' },
          { ...week, week_key: '2026-06-22', label: 'Jun 22 - Jun 28' }] : [],
        current_week_index: 0,
      });
      if (pathname === '/reflect/week/2026-06-29') {
        const data = request.postDataJSON();
        if (data.conversation_id || data.messages.length) errors.push('Leaked conversation into weekly coaching');
        return json({ reply: 'Weekly fixture reply', used_model: true });
      }
      if (pathname === '/debriefs/search') {
        const body = request.postDataJSON();
        if (request.method() !== 'POST' || searchParams.size || 'user_id' in body) errors.push('Search privacy regression');
        searches.push(body);
        if (failSearch) { failSearch = false; return route.abort(); }
        if (body.query !== remembered || body.source === 'debrief' || body.days === 7) return json({ items: [], next: null });
        const item = { created_at: debrief.created_at, title: 'An earlier call', source: 'transcript',
          excerpt: 'Remember C++ 100%_ on Friday', match_start: 9, match_length: remembered.length, passage: Array.from(passagePrefix).length };
        return json(body.before ? { items: [{ ...item, id: oldId }], next: null }
          : { items: [{ ...item, id: debrief.id, title: 'A newer call' }], next: { at: debrief.created_at, id: debrief.id } });
      }
      if (pathname === '/debriefs/' + oldId) return json({ ...debrief, id: oldId, stats: { ...debrief.stats, metadata: { title: 'An earlier call' } },
        transcript: passagePrefix + remembered + ' on Friday. Bring examples.' });
      if (pathname === '/debriefs/' + debrief.id) return json({ ...debrief, transcript: 'Speaker A: Hello.\n'.repeat(350) });
      if (pathname === '/debriefs') {
        if (searchParams.get('include_transcript') !== 'false') errors.push('Unexpected transcript in history request');
        return json(bytes ? [debrief] : []);
      }
      if (pathname.startsWith('/recordings/') && request.method() === 'DELETE') {
        if (offline) deletingId = pathname;
        else if (deletingId !== pathname) errors.push('Deletion changed recording ID');
        if (offline) return route.abort();
        await serverAck;
        return route.fulfill({ status: 204 });
      }
      if (pathname === '/recordings') {
        const id = request.postDataJSON().recording_id;
        if (offline && !uploadedId) uploadedId = id;
        if (offline && bytes > 0) discardId = id;
        if (deletingId || (!offline && id !== uploadedId)) errors.push('Unexpected recording upload');
        return offline ? route.abort() : json({ status: 'uploading', uploaded_bytes: 0, chunk_bytes: 4194304 });
      }
      if (offline && pathname.startsWith('/recordings/')) {
        errors.push('Tried sending audio after a failed upload request');
        return route.abort();
      }
      if (pathname.endsWith('/audio')) {
        bytes += request.postDataBuffer().length;
        return json({ status: 'uploading', uploaded_bytes: bytes, chunk_bytes: 4194304 });
      }
      if (pathname.endsWith('/complete')) return json({ status: 'completed', debrief, used_this_month: 1, remaining: 4 });
    }
    errors.push('Unexpected request to ' + origin + pathname);
    return route.abort();
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const waitText = text => page.getByText(text).filter({ visible: true }).first().waitFor();
  const waitDelete = () => page.waitForRequest(request => request.method() === 'DELETE');
  await page.goto(base);
  const identifier = page.getByLabel('Email or username', { exact: true });
  const currentPassword = page.getByLabel('Password', { exact: true });
  await identifier.fill(user.email);
  await currentPassword.fill('synthetic-only');
  await click('Sign in form');
  assert.equal(await button('Sign in').count(), 1, 'Only the submit button is named Sign in');
  assert.equal(await currentPassword.inputValue(), 'synthetic-only');
  await click('Sign up form');
  assert.equal(await page.getByLabel('New password', { exact: true }).inputValue(), '', 'Switching modes clears the old password');
  await page.getByLabel('Email address').fill(user.email);
  await page.getByLabel('New password').fill('synthetic-only');
  await click('Send confirmation email');
  await waitText('Check your inbox.');
  assert.equal(signupMethod, 's256');
  assert.equal(await button('Start recording').count(), 0);
  assert.equal(exchanged.length, 0);
  await click('Resend confirmation');
  await waitText(/Check your inbox and spam/);
  await page.goto(base + '/?code=synthetic-code');
  await waitText(/Welcome to/);
  await waitText(/everyone’s consent/);
  assert.deepEqual(exchanged, ['synthetic-code']);
  assert.equal(await button('Start recording').count(), 0);
  assert.equal(await page.evaluate(() => window.micRequests), 0);
  await click('I understand and allow AI');
  await button('Start recording').waitFor();
  assert.equal(await page.evaluate(() => window.micRequests), 0);
  assert.equal(await page.getByText(/Ask everyone before|everyone’s consent/).count(), 0);
  assert.equal(prompts.length, 0);
  assert.equal(new URL(page.url()).searchParams.has('code'), false, 'The router must not put the spent code back');
  await page.getByRole('tab', { name: 'Insights' }).click();
  await page.waitForURL(base + '/insights');
  await page.goBack();
  await button('Start recording').waitFor();
  assert.deepEqual(exchanged, ['synthetic-code']);
  assert.equal(await page.evaluate(() => window.micRequests), 0);
  assert.equal(new URL(page.url()).searchParams.has('code'), false);
  await page.reload();
  await button('Start recording').waitFor();
  await click('Start recording');
  await button('Stop recording').waitFor();
  assert.ok(await page.evaluate(() => window.micRequests > 0));
  await waitText(/^0:0[1-9] · tap to stop$/i); // Verify the mounted foreground clock and a nonempty sample.
  await page.getByRole('tab', { name: 'Insights' }).click();
  // Simulate a busy mobile browser whose popstate takes more than
  // React Navigation's 100 ms fallback. The live capture must survive.
  const captureDocument = await page.evaluate(() => {
    const go = history.go.bind(history);
    history.go = delta => {
      window.addEventListener('popstate', () => { window.finishedHistory = true; }, { once: true });
      setTimeout(() => go(delta), 200);
    };
    return performance.timeOrigin;
  });
  await click('Recording. Return to recorder');
  await button('Stop recording').waitFor();
  await click('Search conversations');
  await click('Recording. Return to recorder');
  await page.waitForFunction(() => window.finishedHistory && location.pathname === '/');
  await button('Stop recording').waitFor();
  assert.equal(await page.evaluate(() => performance.timeOrigin), captureDocument, 'Tab changes must preserve the live microphone document');
  await page.getByRole('tab', { name: 'Insights' }).click();
  const uploadFailed = page.waitForRequest(request => request.url() === backend + '/recordings');
  await click('Stop and save');
  await page.getByRole('tab', { name: 'Record', exact: true }).click();
  await uploadFailed;
  await waitText(/saved on this device/);
  assert.equal(bytes, 0);
  offline = false;
  await page.reload();
  await waitText(/Ask about their day/);
  assert.ok(uploadedId && bytes > 0);
  assert.equal(prompts.length, 0);
  await click('Open latest debrief');
  await click('Read saved transcript');
  await click('Next');
  await waitText('2 / 3');

  await click('Go back');
  await click('Search conversations');
  const memory = page.getByLabel('Search saved conversations');
  await memory.fill(remembered);
  await click('Retry search');
  await waitText('A newer call');
  await click('Debriefs');
  await waitText('No matching conversations');
  await click('Transcripts');
  await waitText('A newer call');
  await click('Filter by date saved, Any time');
  await click('7 days');
  await waitText('No matching conversations');
  await click('Reset filters');
  await click('Show older matches');
  await page.getByText('An earlier call', { exact: true }).click();
  await waitText('Matching passage');
  await waitText(/Bring examples/);
  assert.equal(searches.at(-1).before.id, debrief.id);
  assert.equal(new URL(page.url()).searchParams.get('id'), oldId);
  assert.equal(decodeURIComponent(page.url()).includes(remembered), false);
  await click('Read in context');
  await waitText('3 / 3');
  await click('Go back');
  await memory.waitFor({ state: 'visible' });
  assert.equal(await memory.inputValue(), remembered, 'Search is restored without storing the query in a URL');
  await click('Clear search');
  await waitText('What do you remember?');
  assert.equal(await memory.inputValue(), '');
  assert.equal(await page.evaluate(term => JSON.stringify(localStorage).includes(term), remembered), false);

  // Start signed out in this disposable context.
  await page.evaluate(() => localStorage.clear());
  await page.goto(base);
  await click('Forgot your password?');
  await page.getByLabel('Email address').fill(user.email);
  await click('Send reset link');
  await waitText(/If this email belongs/);
  assert.equal(resetMethod, 's256');
  await page.goto(base + '/?code=reset-test');
  await waitText('Choose a new password.');
  assert.equal(new URL(page.url()).searchParams.has('code'), false);
  await page.reload();
  await waitText('Choose a new password.');
  await page.getByLabel('New password').fill('changed-for-fixture');
  await click('Save new password');
  await click('Continue without AI');
  await button('Start recording').waitFor();
  await page.reload();
  await click('Start recording');
  await waitText(/Recording is off/);
  assert.equal(await page.evaluate(() => window.micRequests), 0);
  assert.equal(prompts.length, 0);
  await page.getByRole('tab', { name: 'You' }).click();
  await page.getByRole('button', { name: /Voice & privacy/ }).click();
  accept = true;
  await click('Enable recording and AI');
  await waitText(/Recording is enabled/);
  assert.equal(prompts.length, 1, 'Only explicit re-enabling in settings can reopen the disclosure');
  assert.match(prompts[0], /everyone’s consent/);
  assert.equal(await page.evaluate(() => window.micRequests), 0);
  await click('Done');
  await page.getByRole('tab', { name: 'Record', exact: true }).click();
  await button('Start recording').waitFor();
  assert.equal(await page.getByText(/Recording is off/).count(), 0);
  assert.deepEqual(exchanged, ['synthetic-code', 'reset-test']);
  assert.equal(savedPassword, 'changed-for-fixture');

  // Navigating from a deep search result into another tab may keep an
  // earlier Home mounted. It must not subscribe to the active timer.
  await click('Search conversations');
  await memory.fill(remembered);
  await page.getByText('A newer call', { exact: true }).click();
  await page.getByRole('tab', { name: 'Progress' }).click();
  await page.getByRole('tab', { name: 'Record', exact: true }).click();
  await button('Start recording').waitFor();
  assert.equal(await page.getByText(/^Tap to record · works offline$/i).count(), 1, 'The original Home is reused');
  offline = true;
  const previous = bytes;
  await click('Start recording');
  await button('Stop recording').waitFor();
  await waitText(/^0:0[1-9] · tap to stop$/i);
  assert.equal(await page.getByText(/^0:0[1-9] · tap to stop$/i).count(), 1, 'Only the focused screen renders a clock');
  assert.equal(prompts.length, 1, 'Subsequent recordings do not prompt');
  const failedAgain = page.waitForRequest(request => request.url() === backend + '/recordings');
  await click('Stop recording');
  await failedAgain;
  await waitText(/saved on this device/);
  await Promise.all([waitDelete(), click('Discard saved recording')]);
  await waitText(/Waiting for deletion/);
  await waitText(/Deletion pending/);
  assert.ok(discardId && discardId !== uploadedId);
  assert.equal(deletingId, '/recordings/' + discardId);
  offline = false;
  await Promise.all([waitDelete(), page.reload()]);
  await button('Start recording').waitFor();
  await waitText(/Waiting for deletion/);
  confirmDeletion();
  await page.getByText(/Waiting for deletion/).filter({ visible: true }).waitFor({ state: 'hidden' });
  assert.equal(bytes, previous);

  await page.getByRole('tab', { name: 'Progress' }).click();
  await waitText(/Talk through this week/);
  await click('This week');
  const previousWeeks = page.getByRole('button', { name: 'Jun 29 - Jul 5', exact: true });
  await previousWeeks.nth(1).click();
  await waitText(/Talk through the week of Jun 29/);
  await click('Next week');
  await waitText(/Talk through this week/);
  await page.setViewportSize({ width: 390, height: 844 });
  await click('Previous week');
  await waitText(/Talk through the week of Jun 29/);
  for (const width of [390, 320, 430, 360]) {
    await page.setViewportSize({ width, height: 730 });
    await page.waitForFunction(() => {
      const rect = document.querySelector('[aria-selected="true"][aria-label="Jun 29 - Jul 5"]')?.getBoundingClientRect();
      return rect && rect.left >= 44 && rect.right <= innerWidth - 44;
    });
  }
  await page.setViewportSize({ width: 320, height: 730 });
  await previousWeeks.first().hover();
  await page.mouse.wheel(-240, 0);
  await waitText(/Talk through the week of Jun 22/);
  await click('Next week');
  await waitText(/Talk through the week of Jun 29/);
  await page.setViewportSize({ width: 360, height: 730 });
  await page.getByText('Reflect with Mirra').click();
  await waitText('Week of 2026-06-29');
  await click('What stands out this week?');
  await waitText('Weekly fixture reply');
  await click('Clear chat');
  await page.getByText('Weekly fixture reply').waitFor({ state: 'hidden' });
  // Withdrawal also survives a new session and never prompts on Record.
  await page.goto(base);
  await page.getByRole('tab', { name: 'You' }).click();
  await page.getByRole('button', { name: /Voice & privacy/ }).click();
  await click('Withdraw AI consent');
  await waitText(/Recording and new uploads are paused/);
  await click('Done');
  const dialogsBefore = prompts.length;
  await page.goto(base);
  await click('Start recording');
  await waitText(/Recording is off/);
  assert.equal(prompts.length, dialogsBefore);
  assert.equal(await page.evaluate(() => window.micRequests), 0);

  // A failed write must never grant access or lock the user out of history.
  await page.evaluate(id => localStorage.removeItem('@mirra/ai-consent/v1/' + id), user.id);
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('@mirra/ai-consent/')) throw new DOMException('Storage full', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await page.goto(base);
  await click('I understand and allow AI');
  await waitText(/Couldn’t save your choice/);
  assert.equal(await button('Start recording').count(), 0);
  await click('Continue without AI');
  await waitText(/enough space to remember/);
  await click('Continue');
  await click('Start recording');
  await waitText(/Recording is off/);
  assert.equal(await page.evaluate(() => window.micRequests), 0);
  assert.equal(prompts.length, dialogsBefore);

  // Delete only the synthetic test account, while another tab displays its
  // saved conversation. The second tab must lose the private view immediately.
  const observer = await context.newPage();
  observer.on('pageerror', error => errors.push(error.message));
  await observer.goto(base);
  await observer.getByRole('button', { name: 'Continue without AI' }).click();
  await observer.getByRole('button', { name: 'Open latest debrief' }).click();
  await observer.getByText(/Ask about their day/).filter({ visible: true }).first().waitFor();
  await page.bringToFront();
  await page.getByRole('tab', { name: 'You' }).click();
  await click('Account actions');
  await page.getByRole('button', { name: /^Delete account/ }).click();
  await page.getByLabel('Email or username').waitFor();
  await observer.bringToFront();
  await observer.getByLabel('Email or username').waitFor();
  assert.equal(await observer.getByText(/Ask about their day/).count(), 0);
  await observer.close();
  assert.deepEqual(errors, []);
  console.log('PASS signup, recovery, once-only setup, withdrawal, full storage, cross-tab recording, offline retry, debrief, transcript, discard, private search, matched passages, weekly coaching and two-tab deletion.');
} finally {
  await browser.close();
}
