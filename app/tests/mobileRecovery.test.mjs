import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import React from 'react';
import fixture from './iphone/fixtures.cjs';
import ts from 'typescript';

// Run the actual TS hooks with controlled native/network boundaries; no microphone or account is used.
function load(file, dependencies, window, globals = {}) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } });
  const module = { exports: {} };
  let networkModule;
  const require = (name) => {
    if (name === '@/utils/iphoneNetwork') return networkModule ??= dependencies[name] ?? load('utils/iphoneNetwork.ts', dependencies);
    if (name === '@/auth/webCallback') return load('auth/webCallback.ts', {}, window);
    if (name === '@/storage/deletedAccount') {
      return dependencies[name] ?? { resumeDeletedAccountCleanup: async () => {} };
    }
    if (name === '@/config/distribution') return dependencies[name] ?? { iosRelease: false };
    if (name === '@/config/recording') return load('config/recording.ts', {});
    if (name === '@/utils/audioDuration' && !(name in dependencies)) return durationUnavailable;
    if (name === 'expo-file-system' && !(name in dependencies)) return {};
    assert.ok(name in dependencies, `Missing test dependency: ${name}`);
    return dependencies[name];
  };
  new Function('require', 'module', 'exports', 'window', ...Object.keys(globals), outputText)(require, module, module.exports, window, ...Object.values(globals));
  return module.exports;
}

function hooks() {
  const slots = [];
  let cursor = 0;
  let focus;
  return {
    react: { ...React,
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
        return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
      },
      useRef(initial) {
        const i = cursor++;
        return slots[i] ??= { current: initial };
      },
      useCallback: callback => callback,
      useEffect() {},
    },
    router: { useFocusEffect: callback => { focus = callback; } },
    render(callback) { cursor = 0; return callback(); },
    focus: () => focus(),
  };
}

const consentGranted = { requestAIConsent: async () => true, hasAIConsent: async () => true };
const durationUnavailable = { async getAudioDuration() { throw new Error('Metadata unavailable'); } };
const goals = load('data/coachingGoals.ts', {});

const privacy = { requestAIConsent: async () => true, hasAIConsent: async () => true, withdrawAIConsent: async () => {} };
const confirmation = { confirmAction: async () => true };

const auth = { useAuth: () => ({ accessToken: 'test-token', user: { id: 'test-user' } }) };
const http = load('api/http.ts', { '@/config/env': { env: { backendUrl: 'http://test.invalid' } } });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('cross-tab logout keeps offline recordings, but deletion catches racing writes and retries failed cleanup', async () => {
  const owner = '00000000-0000-4000-8000-000000000001';
  const marker = '@mirra/deleted-owner/' + owner;
  const values = new Map();
  const storage = {
    async setItem(k, value) { values.set(k, value); },
    async removeItem(k) { values.delete(k); },
    async getAllKeys() { return [...values.keys()]; },
  };
  let changed, restored;
  const web = {
    localStorage: { getItem: key => values.get(key) ?? null },
    addEventListener(type, listener) {
      if (type === 'storage') changed = listener;
      else { assert.equal(type, 'pageshow'); restored = listener; }
    },
    removeEventListener(type, listener) {
      if (type === 'storage') { assert.equal(listener, changed); changed = null; }
      else { assert.equal(listener, restored); restored = null; }
    },
  };
  const forgotten = [];
  let purges = 0;
  let fail = false;
  let finish;
  const disk = {
    async clearPendingRecordings(userId) {
      assert.equal(userId, owner);
      purges++;
      if (fail) throw new Error('storage unavailable');
    },
    savePendingRecording: row => new Promise(resolve => { finish = () => resolve(row); }),
  };
  const cleanup = load('storage/deletedAccount.ts', {
    '@react-native-async-storage/async-storage': storage,
    '@/privacy/aiConsent': privacy, '@/storage/pendingRecordings': disk,
  }, web);
  const retained = [];
  const unsubscribe = cleanup.watchAccountRemoval('session', id => forgotten.push(id), id => retained.push(id));
  const event = { storageArea: web.localStorage, key: 'session', oldValue: JSON.stringify({ user: { id: owner } }), newValue: null };
  changed(event);
  assert.deepEqual(forgotten, [owner]);
  assert.equal(cleanup.deletedInThisSession(owner), false);
  assert.equal(purges, 0, 'Ordinary logout keeps pending audio');
  values.set('session', event.oldValue);
  changed(event);
  assert.equal(forgotten.length, 1, 'A later login wins over the old storage event');
  restored({ persisted: false });
  assert.deepEqual(retained, [], 'An ordinary page load does not read the session again');
  restored({ persisted: true });
  const another = '00000000-0000-4000-8000-000000000002';
  values.set('session', JSON.stringify({ user: { id: another } }));
  restored({ persisted: true });
  values.delete('session');
  restored({ persisted: true });
  values.set('session', 'broken');
  restored({ persisted: true });
  changed({ storageArea: web.localStorage, key: null });
  assert.deepEqual(retained, [owner, another, null, null, null]);
  assert.equal(purges, 0);
  values.set('session', event.oldValue);

  const state = hooks();
  const { usePendingRecordings } = load('hooks/usePendingRecordings.ts', {
    react: state.react, 'react-native': { Platform: { OS: 'web' } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: owner } }) },
    '@/api/client': {}, '@/api/http': http, '@/api/supabase': {},
    '@/storage/pendingRecordings': disk, '@/storage/deletedAccount': cleanup, '@/privacy/aiConsent': privacy,
  }, web);
  const queue = state.render(usePendingRecordings);
  const pending = queue.enqueue({ id: 'finishing', userId: owner });
  const deleted = { storageArea: web.localStorage, key: marker, newValue: '1' };
  changed(deleted);
  changed(deleted);
  await flush();
  assert.equal(purges, 1, 'Only the first deletion signal sweeps this tab');
  assert.equal(cleanup.deletedInThisSession(owner), true);
  assert.equal(cleanup.deletedInThisSession('someone-else'), false);
  fail = true;
  finish();
  await pending;
  assert.equal(purges, 2);
  assert.equal(values.get(marker), '1');
  await queue.enqueue({ id: 'too-late', userId: owner });
  fail = false;
  await cleanup.resumeDeletedAccountCleanup();
  assert.equal(values.has(marker), false);
  assert.equal(purges, 3);
  restored({ persisted: true });
  assert.equal(retained.at(-1), null, 'Deleted profiles cannot be restored from stale session storage');
  unsubscribe();
  assert.equal(changed, null);
  assert.equal(restored, null);
});

test('search snippets show a complete line without clipped speaker labels and preserve the exact match', () => {
  const { memoryExcerpt } = load('utils/memoryExcerpt.ts', {});
  function excerpt(text, term, passage = 90) {
    return memoryExcerpt({ excerpt: text, match_start: Array.from(text.split(term)[0]).length,
      match_length: Array.from(term).length, passage });
  }
  assert.deepEqual(excerpt('Speaker B: The team saved me a seat.', 'team'),
    { before: 'The ', match: 'team', after: ' saved me a seat.' });
  assert.deepEqual(excerpt('A: Hi.\nSpeaker part2_B: 🌿 team lunch\nSpeaker A: Nice', 'team'),
    { before: '🌿 ', match: 'team', after: ' lunch' });
  assert.equal(excerpt('aker A: My team', 'team').before, '…My ');
  assert.equal(excerpt('Speaker B: Welcome', 'Speaker').match, 'Speaker');
  assert.deepEqual(excerpt('Speaker part1_B: Welcome', 'part1_B'),
    { before: 'Speaker ', match: 'part1_B', after: ': Welcome' });
  assert.equal(excerpt('B: My team', 'team').before, '…My ');
  assert.equal(excerpt('part1_A: Our team', 'team').before, '…Our ');
  assert.equal(excerpt('My team worked all day', 'team', 3).before, 'My ');
  assert.equal(excerpt('Weekly team check-in', 'team', null).before, 'Weekly ');
  assert.deepEqual(excerpt('100%_C++', '100%_C++', 0), { before: '', match: '100%_C++', after: '' });
});

test('the iPhone sign-in screen stays idle, and leaving sign-up cancels its lookup and timeout', async () => {
  for (const mode of ['ios', 'reset', 'other']) {
    const state = hooks();
    const signals = [];
    const timers = new Set();
    let mount;
    const { AuthScreen } = load('screens/AuthScreen.tsx', {
      react: { ...state.react, useEffect: effect => { mount ??= effect; } },
      'react-native': { Platform: { OS: 'ios' }, StyleSheet: { create: value => value },
        ActivityIndicator: 'Spinner', KeyboardAvoidingView: 'Keyboard', Pressable: 'Pressable',
        ScrollView: 'Scroll', TextInput: 'Input', View: 'View' },
      '@/components/Typography': { Body: 'Body', Serif: 'Serif', Eyebrow: 'Eyebrow' },
      '@/theme/tokens': { colors: {}, fonts: {} },
      '@/config/env': { isSupabaseConfigured: true }, '@/config/legal': {},
      '@/config/distribution': { iosRelease: mode === 'ios' },
      '@/auth/AuthContext': { useAuth: () => ({ recovering: mode === 'reset' }) },
      '@/api/auth': { isEmail: () => false },
      '@/api/status': { fetchAuthStatus(signal) {
        signals.push(signal);
        return new Promise(() => {}); // Transport deliberately ignores abort.
      } },
    }, undefined, {
      setTimeout(callback) { timers.add(callback); return callback; },
      clearTimeout(id) { timers.delete(id); },
    });
    function button(node, name) {
      if (!React.isValidElement(node)) return;
      if (node.type === 'Pressable' && node.props.children?.props?.children === name) return node;
      for (const child of React.Children.toArray(node.props.children)) {
        const found = button(child, name);
        if (found) return found;
      }
    }
    const render = () => state.render(AuthScreen);
    const screen = render();
    const cleanup = mount();
    assert.equal(signals.length, mode === 'other' ? 1 : 0);
    assert.equal(timers.size, signals.length);
    if (mode === 'ios') {
      assert.equal(button(screen, 'Sign in').props.accessibilityLabel, 'Sign in form');
      assert.equal(button(screen, 'Sign up').props.accessibilityLabel, 'Sign up form');
      button(screen, 'Sign up').props.onPress();
      button(render(), 'Sign up').props.onPress();
      assert.equal(signals.length, 1, 'Tapping the selected form does not restart the lookup');
      assert.equal(timers.size, 1);
      button(render(), 'Sign in').props.onPress();
      assert.equal(signals[0].aborted, true);
      assert.equal(timers.size, 0);
      button(render(), 'Sign up').props.onPress();
      for (const timer of timers) timer();
      assert.equal(signals[1].aborted, true);
      assert.match(JSON.stringify(render()), /Verified sign-up is unavailable/);
    }
    cleanup();
    assert.equal(timers.size, 0);
  }
});

test('the web entry removes the callback before the router and consumes it only once', () => {
  const first = 'https://example.invalid/?code=example&tab=a#details';
  const location = { href: first };
  const window = { location, history: { state: { key: 1 },
    replaceState(s, _, href) { assert.equal(s.key, 1); location.href = href; },
  } };
  const { clearWebCallback, takeWebCallback } = load('auth/webCallback.ts', {}, window, { document: {} });
  assert.equal(location.href, 'https://example.invalid/?tab=a#details');
  assert.equal(takeWebCallback(), first);
  assert.equal(takeWebCallback(), null);
  assert.equal(clearWebCallback(), null);
  location.href = 'https://example.invalid/?type=planning#notes';
  assert.equal(clearWebCallback(), null);
  location.href = 'https://example.invalid/conversation?code=other';
  assert.equal(clearWebCallback(), null);
  location.href = 'https://example.invalid/?type=recovery#refresh_token=token&access_token=expired&status=ok';
  assert.ok(clearWebCallback());
  assert.equal(location.href, 'https://example.invalid/#status=ok');
});

test('OAuth callback removes credentials before session setup, preserves unrelated URL state, and cleans failed callbacks', async () => {
  const window = { location: { href: '', origin: 'http://localhost:8081' }, history: { state: { key: 'router' },
    replaceState(state, _, url) { assert.equal(state.key, 'router'); window.location.href = url; },
  } };
  let session;
  let exchanges = 0;
  const { createSessionFromUrl } = load('auth/AuthContext.tsx', {
    react: React, 'react-native': { Platform: { OS: 'web' } },
    '@react-native-async-storage/async-storage': {},
    'expo-auth-session': {}, 'expo-web-browser': { maybeCompleteAuthSession() {} },
    'expo-auth-session/build/QueryParams': { getQueryParams(input) {
      const url = new URL(input);
      return { params: Object.fromEntries([...url.searchParams, ...new URLSearchParams(url.hash.slice(1))]) };
    } },
    '@/api/pkce': { requirePkce() {} },
    '@/api/auth': {}, '@/api/supabase': { supabase: { auth: {
      async setSession(value) {
        assert.doesNotMatch(window.location.href, /access_token|refresh_token|provider_token/);
        session = value;
        return { error: null };
      },
      async exchangeCodeForSession(code) {
        exchanges++;
        if (code === 'unavailable') throw new Error('untrusted service response');
        assert.equal(code, 'test-code');
        assert.equal(new URL(window.location.href).searchParams.has('code'), false);
        return { error: null };
      },
    } } },
  }, window);
  const callback = 'http://localhost:8081/?tab=profile#access_token=test-access&refresh_token=test-refresh&provider_token=test-provider&expires_in=3600&tab=record';
  window.location.href = callback;
  await assert.rejects(createSessionFromUrl(callback), /new sign-in link/);
  assert.equal(session, undefined, 'Bearer credentials from a link cannot switch accounts');
  assert.equal(window.location.href, 'http://localhost:8081/?tab=profile#tab=record');
  window.location.href = 'http://localhost:8081/?code=test-code&tab=profile';
  const codeUrl = window.location.href;
  await Promise.all([createSessionFromUrl(codeUrl), createSessionFromUrl(codeUrl)]);
  await createSessionFromUrl(codeUrl);
  await createSessionFromUrl('http://localhost:8081/conversation?code=unrelated');
  await createSessionFromUrl('http://localhost:8081/conversation?error=unrelated');
  assert.equal(exchanges, 1);
  assert.equal(window.location.href, 'http://localhost:8081/?tab=profile');
  window.location.href = callback + '&error=expired';
  await assert.rejects(createSessionFromUrl(window.location.href), /expired/);
  assert.doesNotMatch(window.location.href, /test-access|test-refresh|test-provider/);
  window.location.href = 'http://localhost:8081/#error=access_denied&error_code=cancelled';
  await assert.rejects(createSessionFromUrl(window.location.href), /cancelled/);
  assert.equal(window.location.href, 'http://localhost:8081/');
  window.location.href += '?error=';
  await assert.rejects(createSessionFromUrl(window.location.href), /expired/);
  assert.equal(window.location.href, 'http://localhost:8081/');
  window.location.href += '?code=unavailable';
  await assert.rejects(createSessionFromUrl(window.location.href), /connection and request a new link/);
  assert.equal(window.location.href, 'http://localhost:8081/');
  assert.equal(exchanges, 2);
});

test('recording saves before upload, allows another offline clip, and retains the original if storage fails', async () => {
  const state = hooks();
  let stops = 0;
  let starts = 0;
  const saved = [];
  let diskFull = true;
  let owner = 'owner';
  let stoppedByOS = false;
  let createFails = false;
  const audioModes = [];
  const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
    react: state.react, 'react-native': { Platform: { OS: 'web' }, NativeModules: {} },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: owner }, accessToken: null }) }, '@/api/http': http,
    '@/storage/pendingRecordings': { recordingId: () => `recording-${starts}` },
    '@/privacy/aiConsent': privacy, '@/utils/confirm': confirmation,
    './usePendingRecordings': { usePendingRecordings: () => ({ async enqueue(recording) {
      saved.push(recording);
      if (diskFull) throw new Error('Storage full');
    } }) },
    'expo-audio': {
      AudioModule: { requestRecordingPermissionsAsync: async () => ({ granted: true }) },
      setAudioModeAsync: async mode => { audioModes.push(mode); }, RecordingPresets: { HIGH_QUALITY: {} },

      useAudioRecorder(options) {
        assert.equal(options.bitRate, 64000);
        assert.equal(options.numberOfChannels, 1);
        return {
          async prepareToRecordAsync() { starts++; if (createFails) throw Error('Microphone is unavailable'); }, record() {},
          async stop() { stops++; if (stoppedByOS) throw Error('Already stopped'); },
          getStatus: () => ({ isRecording: !stoppedByOS, durationMillis: 28_800_000 }), uri: 'blob:test-recording',
        };
      },
    },
  });
  const render = () => state.render(() => RecordingProvider({ children: null })).props.value;
  let hook = render();
  await Promise.all([hook.startRecording(), hook.startRecording()]);
  assert.equal(starts, 1);
  hook = render();
  await hook.stopRecording();
  hook = render();
  assert.equal(hook.isRecording, false);
  assert.equal(hook.hasUnsavedRecording, true);
  assert.match(hook.error, /not saved yet/);
  await hook.startRecording();
  assert.equal(starts, 1);
  owner = 'other';
  assert.equal(render().hasUnsavedRecording, false);
  await render().stopRecording();
  assert.equal(saved.length, 1, 'No foreign retry handle');
  owner = 'owner';
  assert.equal(render().hasUnsavedRecording, true);
  diskFull = false;
  await hook.toggleRecording();
  assert.equal(stops, 1);
  assert.deepEqual(saved[0], saved[1]);
  assert.equal(saved[1].seconds, 28_800);
  assert.equal(saved[1].userId, 'owner');
  hook = render();
  assert.equal(hook.hasUnsavedRecording, false);
  assert.equal(hook.error, null);
  await hook.startRecording();
  assert.equal(starts, 2);
  stoppedByOS = true;
  assert.equal(await render().stopRecording(), true);
  assert.equal(render().isRecording, false);
  assert.equal(saved.at(-1).seconds, 28_800);
  createFails = true;
  await render().startRecording();
  assert.equal(render().isRecording, false);
  assert.equal(render().isStartingRecording, false);
  assert.equal(audioModes.at(-1).allowsRecording, false, 'A failed start must restore the audio session');
  assert.equal(render().error, 'Microphone is unavailable');
});

test('Android SDK 57 blocks capture until notification access is granted and notification Stop saves the clip', async () => {
  const state = hooks();
  const events = [];
  const saved = [];
  let finished;
  let sequence = 0;
  let accountUser = null;
  let notifications = false;
  const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
    react: state.react, 'react-native': { Platform: { OS: 'android', Version: 33 },
      PermissionsAndroid: { RESULTS: { GRANTED: 'granted', NEVER_ASK_AGAIN: 'never' }, check: async () => notifications,
        PERMISSIONS: { POST_NOTIFICATIONS: 'notifications' }, async request(permission) {
        assert.equal(permission, 'notifications'); events.push('permission'); return 'never';
      } } },
    '@/auth/AuthContext': { useAuth: () => ({ user: accountUser }) }, '@/api/http': http,
    '@/storage/pendingRecordings': { recordingId: () => 'recording' },
    '@/privacy/aiConsent': privacy, '@/utils/confirm': confirmation,
    './usePendingRecordings': { usePendingRecordings() {
      const ownerId = accountUser?.id;
      return { async enqueue(row) { assert.equal(row.userId, ownerId, 'Completion must use the current account queue'); saved.push(row); } };
    } },
    'expo-audio': {
      AudioModule: { requestRecordingPermissionsAsync: async () => ({ granted: true }) },
      setAudioModeAsync: async mode => { if (mode.allowsRecording) assert.equal(mode.allowsBackgroundRecording, true); },
      RecordingPresets: { HIGH_QUALITY: {} },
      useAudioRecorder(_options, callback) {
        finished ??= callback;
        return { async prepareToRecordAsync() { sequence++; }, record() { events.push('capture'); },
          stop: async () => {}, get uri() { return `file:///test-${sequence}.m4a`; }, getStatus: () => ({ durationMillis: 1000 }) };
      },
    },
  });
  const render = () => state.render(() => RecordingProvider({ children: null })).props.value;
  render();
  accountUser = { id: 'owner' };
  await render().startRecording();
  assert.deepEqual(events, ['permission']);
  assert.equal(render().needsNotificationSettings, true);
  assert.equal(render().isRecording, false);
  notifications = true;
  await render().startRecording();
  assert.equal(render().needsNotificationSettings, false);
  assert.deepEqual(events, ['permission', 'capture']);
  assert.equal(render().isRecording, true);
  await render().stopRecording();
  await render().startRecording();
  assert.deepEqual(events, ['permission', 'capture', 'capture']);
  finished({ isFinished: true, url: 'file:///test-1.m4a' });
  assert.equal(render().isRecording, true, 'A stale completion must not stop the next session');
  finished({ isFinished: true, url: 'file:///test-2.m4a' });
  await flush();
  assert.equal(render().isRecording, false);
  assert.equal(saved.length, 2, 'Stopping from the OS notification saves to the durable queue');
  assert.equal(saved[1].audio.uri, 'file:///test-2.m4a');
  assert.equal(saved[1].seconds, 1);
});

test('import failures are returned as visible error state on web', async () => {
  const state = hooks();
  const { useImportAudio } = load('hooks/useImportAudio.ts', {
    react: state.react, '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) }, '@/api/http': http,
    '@/hooks/useRecordAudio': { useRecordAudio: () => ({}) }, '@/storage/pendingRecordings': {}, '@/utils/timeFormat': {}, 'expo-audio': {},
    '@/privacy/aiConsent': privacy, '@/utils/confirm': confirmation,
    'expo-document-picker': { async getDocumentAsync() { throw new Error('Could not open audio file'); } },
  });
  assert.equal(await state.render(useImportAudio).importAudio(), undefined);
  assert.equal(state.render(useImportAudio).error, 'Could not open audio file');
  assert.equal(state.render(useImportAudio).importing, false);
});

test('import saves an account-owned copy to the offline queue and uses upstream AI consent', async () => {
  const state = hooks();
  let allowed = false;
  let asked = 0;
  let picks = 0;
  let size = 256 * 1024 * 1024;
  const saved = [];
  const { useImportAudio } = load('hooks/useImportAudio.ts', {
    react: state.react, '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) }, '@/api/http': http,
    '@/privacy/aiConsent': { requestAIConsent: async () => { asked++; return allowed; }, hasAIConsent: async () => allowed },
    '@/storage/pendingRecordings': { recordingId: () => 'stable-id' },
    '@/hooks/useRecordAudio': { useRecordAudio: () => ({ enqueue: async row => saved.push(row) }) },
    '@/utils/timeFormat': { titleFromFilename: () => 'Imported conversation' },
    'expo-audio': { createAudioPlayer: () => { throw Error('Browser cannot read duration'); } },
    'expo-document-picker': { getDocumentAsync: async () => { picks++; return { assets: [{ uri: 'file://original', name: '../unsafe.mp3', size }] }; } },
  });
  const render = () => state.render(useImportAudio);
  await render().importAudio();
  assert.equal(asked, 1); assert.equal(picks, 0);
  assert.equal(saved.length, 0);
  allowed = true;
  const hook = render();
  await Promise.all([hook.importAudio(), hook.importAudio()]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, 'stable-id');
  assert.equal(saved[0].userId, 'owner');
  assert.equal(saved[0].audio.name, 'mirra-import-stable-id.mp3');
  assert.equal(saved[0].audio.uri, 'file://original');
  assert.equal(render().error, null);
  size = 2 * 1024 ** 3 + 1;
  await render().importAudio();
  assert.equal(saved.length, 1);
  assert.match(render().error, /2 GiB/);
});

test('large native uploads read bounded ranges, resume lost acknowledgements, refresh tokens and close files', async () => {
  const chunk = 4 * 1024 * 1024;
  const size = 7 * chunk + 17;
  const reads = [];
  let closed = 0;
  const storage = load('storage/audioSource.ts', { 'expo-file-system': { File: class {
    exists = true;
    size = size;
    open() { return { offset: 0, readBytes(length) {
      assert.ok(length <= chunk);
      reads.push([this.offset, length]);
      return new Uint8Array(length);
    }, close() { closed++; } }; }
  } } });
  let offset = 0;
  let lostAck = true;
  let polls = 0;
  let tokens = 0;
  let requests = 0;
  const complete = { status: 'completed', used_this_month: 1, remaining: 4,
    debrief: { id: 'saved', stats: { session_duration_minutes: 480, user_speech_duration_minutes: 240 } } };
  const client = load('api/client.ts', { '@/api/http': http, '@/storage/audioSource': storage }, undefined, {
    setTimeout: (fn, ms) => setTimeout(fn, ms === 5000 ? 0 : ms),
    async fetch(url, init) {
      requests++;
      if (url.endsWith('/recordings')) assert.equal(JSON.parse(init.body).retry_failed, false);
      assert.equal(init.headers.Authorization, `Bearer fresh-${requests}`);
      const state = { status: 'uploading', uploaded_bytes: offset, chunk_bytes: chunk };
      if (url.includes('/audio?')) {
        assert.equal(Number(new URL(url).searchParams.get('offset')), offset);
        offset += init.body.byteLength;
        state.uploaded_bytes = offset;
        if (lostAck) { lostAck = false; throw Error('Lost acknowledgement'); }
      } else if (url.endsWith('/complete')) state.status = 'queued';
      else if (init.method !== 'POST') {
        if (++polls > 1) return Response.json(complete);
        state.status = 'processing'; state.progress = 90;
      } else if (polls > 1) return Response.json(complete);
      return Response.json(state);
    },
  });
  const options = { accessToken: async () => `fresh-${++tokens}` };
  const audio = { uri: 'file://long.m4a', name: 'long.m4a', type: 'audio/mp4' };
  await assert.rejects(client.uploadSession('expired', audio, { recordingId: 'stable' }, undefined, options), /Lost acknowledgement/);
  assert.equal(closed, 1);
  const result = await client.uploadSession('expired', audio, { recordingId: 'stable' }, undefined, options);
  assert.equal(result.debrief.id, 'saved');
  assert.equal(result.usedThisMonth, 1);
  assert.equal(closed, 2);
  assert.deepEqual(reads.map(([start]) => start), Array.from({ length: 8 }, (_, i) => i * chunk));
  assert.equal(offset, size);
  await client.uploadSession('expired', audio, { recordingId: 'stable' }, undefined, options);
  assert.equal(reads.length, 8, 'An already saved debrief must not reupload or reread the audio');
  assert.equal(closed, 3);
});

test('leaving a long-running job aborts polling and closes its file without deleting audio', async () => {
  const controller = new AbortController();
  let closed = false;
  let requests = 0;
  const client = load('api/client.ts', {
    '@/api/http': http,
    '@/storage/audioSource': { openAudioSource: async () => ({ size: 100, close() { closed = true; }, read() { assert.fail('Already uploaded'); } }) },
  }, undefined, { fetch: async () => { requests++; return Response.json({ status: 'processing', progress: 20 }); } });
  await assert.rejects(client.uploadSession('token', { uri: 'file://audio' }, { recordingId: 'one' }, controller.signal,
    { onProgress() { controller.abort(); } }), /paused/);
  assert.equal(closed, true);
  assert.equal(requests, 1);
});

test('focus refresh recovers a failed tab and an older request cannot overwrite newer data', async () => {
  const state = hooks();
  const requests = [];
  const fetcher = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  const { useAuthedFetch } = load('hooks/useAuthedFetch.ts', {
    react: state.react, 'expo-router': state.router, '@/auth/AuthContext': auth, '@/api/http': http,
  });
  const render = () => state.render(() => useAuthedFetch(fetcher, [], 'Could not load data'));
  render();
  const blur = state.focus();
  requests[0].reject(new TypeError('Failed to fetch'));
  await flush();
  assert.equal(render().error, 'Could not reach Mirra. Please try again.');
  blur();
  state.focus();
  requests[1].resolve(['new conversation']);
  await flush();
  assert.deepEqual(render().data, ['new conversation']);
  assert.equal(render().error, null);
  const older = render().refresh();
  const newer = render().refresh();
  requests[3].resolve(['latest']);
  await newer;
  requests[2].resolve(['outdated']);
  await older;
  assert.deepEqual(render().data, ['latest']);
});

test('a direct account change hides earlier data immediately and a failed refresh cannot restore it', async () => {
  const state = hooks();
  let account = 'first';
  let finish;
  let delay = false;
  const fetcher = async token => {
    if (delay && token === 'first') return new Promise(resolve => { finish = resolve; });
    if (token === 'second') throw new Error('Offline');
    return ['private history'];
  };
  const { useAuthedFetch } = load('hooks/useAuthedFetch.ts', {
    react: state.react, 'expo-router': state.router, '@/api/http': http,
    '@/auth/AuthContext': { useAuth: () => ({ accessToken: account, user: { id: account } }) },
  });
  const render = () => state.render(() => useAuthedFetch(fetcher, [], 'Could not load data'));
  const old = render();
  await old.refresh();
  assert.deepEqual(render().data, ['private history']);
  delay = true;
  const pending = old.refresh();
  account = 'second';
  assert.deepEqual(render().data, []);
  await render().refresh();
  finish(['former owner']);
  await pending;
  old.setData(['late arrival']);
  assert.equal(render().error, 'Offline');
  assert.deepEqual(render().data, []);
});

test('rapid privacy setting changes save in order and a failure restores actual server state', async () => {
  const state = hooks();
  let settings = { saveTranscripts: false, includeTranscriptInReflect: false };
  const server = { saveTranscripts: true, includeTranscriptInReflect: false };
  const requests = [];
  const { useUserSettings } = load('hooks/useUserSettings.ts', {
    react: state.react, '@/api/http': http,
    '@/api/client': { updateUserSettings: (token, patch) => new Promise((resolve, reject) => requests.push({ token, patch, resolve, reject })) },
    './useAuthedFetch': { useAuthedFetch: () => ({ data: settings,
      setData: value => { settings = typeof value === 'function' ? value(settings) : value; }, refresh: async () => { settings = server; } }) },
  });
  const render = () => state.render(() => useUserSettings('owner-token'));
  const hook = render();
  const first = hook.updateSettings({ saveTranscripts: true });
  const second = hook.updateSettings({ includeTranscriptInReflect: true });
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(settings.includeTranscriptInReflect, true);
  requests[0].resolve(server);
  await first; await flush();
  assert.equal(requests.length, 2);
  assert.equal(settings.includeTranscriptInReflect, true, 'Older response must not erase the newer choice');
  requests[1].reject(Error('Could not save privacy setting'));
  await second;
  assert.deepEqual(settings, server);
  assert.equal(render().saving, false);
  assert.match(render().error, /Could not save privacy setting/);
});

test('profile restores the $8 Pro offer and plan navigation even when account settings are offline', () => {
  const state = hooks();
  let summaryState = { summary: null, error: 'Offline' };
  const distribution = { iosRelease: false };
  const { ProfileScreen } = load('screens/ProfileScreen.tsx', {
    '@/config/distribution': distribution,
    '@/data/coachingGoals': goals,
    react: state.react, 'react-native': { StyleSheet: { create: styles => styles } },
    'expo-router': { useRouter: () => ({}), useLocalSearchParams: () => ({}) }, 'expo-linear-gradient': {}, 'react-native-svg': {}, '@/components/Screen': {},
    '@/components/ui': {}, '@/components/Typography': {}, '@/components/Icon': { Icon: {} },
    '@/theme/tokens': { colors: {}, fonts: {} }, '@/api/client': {}, '@/auth/AuthContext': auth,
    '@/utils/exportData': {}, '@/utils/confirm': confirmation, '@/storage/pendingRecordings': {}, '@/config/legal': {},
    '@/privacy/aiConsent': privacy, '@/hooks/useRecordAudio': { useRecordAudio: () => ({}) },
    '@/hooks/useProfileSummary': { useProfileSummary: () => summaryState },
    '@/hooks/useUserSettings': { useUserSettings: () => ({ settings: {}, loading: true, saving: true, loadError: 'Offline', error: 'Offline' }) },
  });
  const tree = state.render(ProfileScreen);
  function text(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    if (Array.isArray(node)) return node.map(text).join(' ');
    return [node.props?.value, node.props?.hint, text(node.props?.children)].filter(Boolean).join(' ');
  }
  const rendered = text(tree);
  assert.match(rendered, /—/);
  assert.match(rendered, /Mirra\s+Pro/);
  assert.match(rendered, /\$8/);
  assert.match(rendered, /per month/);
  assert.doesNotMatch(rendered, /Retry plan|Stripe|Transcripts saved/);

  function find(node, predicate) {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) { const found = find(child, predicate); if (found) return found; }
  }
  const sheet = () => find(state.render(ProfileScreen), node => node.type?.name === 'SettingsSheet');
  const menu = () => find(state.render(ProfileScreen), node => node.type?.name === 'AccountMenu');
  find(tree, node => node.props?.accessibilityLabel === 'View Mirra plans').props.onPress();
  let plan = sheet();
  assert.equal(plan.props.panel, 'plan');
  assert.equal(plan.props.loading, false);
  assert.equal(plan.props.saving, false);
  assert.equal(plan.props.error, null);
  const details = text(plan.type(plan.props));
  assert.match(details, /Mirra Free/);
  assert.match(details, /5 debriefs per month/);
  assert.match(details, /\$8 per month/);
  assert.match(details, /Unlimited conversation debriefs/);
  assert.match(details, /Full history and weekly patterns/);
  assert.match(details, /Energy and vocabulary insights/);
  assert.match(details, /Coaching tailored to your goals/);
  assert.match(details, /purchases are not available/);
  plan.props.onClose();
  assert.equal(sheet().props.panel, null);

  find(state.render(ProfileScreen), node => node.props?.accessibilityLabel === 'Account actions').props.onPress();
  assert.equal(menu().props.visible, true);
  const account = menu();
  find(account.type(account.props), node => node.props?.label === 'Plans').props.onPress();
  assert.equal(menu().props.visible, false);
  assert.equal(sheet().props.panel, 'plan');

  summaryState = { summary: { totalConversations: 7, usedThisMonth: 2 } };
  const loaded = text(state.render(ProfileScreen));
  assert.match(loaded, /7/);
  assert.match(loaded, /2/);
  assert.match(loaded, /\$8/);
  distribution.iosRelease = true;
  summaryState.summary.remaining = 3;
  assert.match(text(state.render(ProfileScreen)), /3 debriefs left/);
  assert.doesNotMatch(text(state.render(ProfileScreen)), /\$8|Mirra\s+Pro/);
  assert.equal(find(account.type(account.props), node => node.props?.label === 'Plans'), undefined);
});

test('conversation goals round-trip through the API and profile choices save the selected goal', async (t) => {
  const api = load('api/client.ts', { '@/api/http': http, '@/storage/audioSource': {} });
  let stored = {};
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    if (options.method === 'PATCH') stored = { ...stored, ...JSON.parse(options.body) };
    return new Response(JSON.stringify(stored));
  });
  assert.equal((await api.fetchUserSettings('owner')).coachingGoal, 'general');
  let settings = await api.updateUserSettings('owner', { coachingGoal: 'make_friends' });
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { coaching_goal: 'make_friends' });
  assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer owner');
  assert.equal((await api.fetchUserSettings('owner')).coachingGoal, 'make_friends');
  const state = hooks();
  let saving = false;
  const changes = [];
  const { ProfileScreen } = load('screens/ProfileScreen.tsx', {
    react: state.react, 'react-native': { StyleSheet: { create: styles => styles } },
    'expo-router': { useRouter: () => ({}), useLocalSearchParams: () => ({}) },
    'expo-linear-gradient': {}, 'react-native-svg': {}, '@/components/Screen': {}, '@/components/ui': {},
    '@/components/Typography': {}, '@/components/Icon': { Icon: {} }, '@/theme/tokens': { colors: {}, fonts: {} },
    '@/api/client': api, '@/auth/AuthContext': auth, '@/data/coachingGoals': goals,
    '@/utils/exportData': {}, '@/utils/confirm': confirmation, '@/storage/pendingRecordings': {}, '@/config/legal': {},
    '@/privacy/aiConsent': privacy, '@/hooks/useRecordAudio': { useRecordAudio: () => ({}) },
    '@/hooks/useProfileSummary': { useProfileSummary: () => ({ summary: null }) },
    '@/hooks/useUserSettings': { useUserSettings: () => ({ settings, saving,
      updateSettings: async patch => { changes.push(patch); settings = await api.updateUserSettings('owner', patch); } }) },
  });
  function find(node, predicate) {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) { const found = find(child, predicate); if (found) return found; }
  }
  find(state.render(ProfileScreen), node => node.props?.label === 'Your conversation goal').props.onPress();
  const sheet = find(state.render(ProfileScreen), node => node.type?.name === 'SettingsSheet');
  assert.equal(sheet.props.panel, 'goal');
  const tree = sheet.type(sheet.props);
  for (const option of goals.COACHING_GOALS) {
    const choice = find(tree, node => node.props?.label === option.label);
    assert.equal(choice.props.selected, option.value === 'make_friends');
    choice.props.onPress();
    await flush();
    assert.equal(settings.coachingGoal, option.value);
  }
  assert.deepEqual(changes.map(patch => patch.coachingGoal), goals.COACHING_GOALS.map(goal => goal.value));
  saving = true;
  const busy = find(state.render(ProfileScreen), node => node.type?.name === 'SettingsSheet');
  const busyTree = busy.type(busy.props);
  assert.equal(find(busyTree, node => node.props?.children?.props?.children === 'Done').props.disabled, true);
});

test('account actions save audio before sign-out and clear local data only after confirmed server deletion', async () => {
  const state = hooks();
  const events = [];
  let recording = true;
  let canSave = false;
  let deleteSucceeds = false;
  let diskFails = false;
  const cleanup = load('storage/deletedAccount.ts', {
    '@react-native-async-storage/async-storage': { setItem: async () => {}, removeItem: async () => {} },
    '@/storage/pendingRecordings': { clearPendingRecordings: async user => {
      assert.equal(user, 'owner'); events.push('clear-local'); if (diskFails) throw Error('Disk error');
    } },
    '@/privacy/aiConsent': { withdrawAIConsent: async () => events.push('clear-consent') },
  });
  const { ProfileScreen } = load('screens/ProfileScreen.tsx', {
    '@/data/coachingGoals': goals,
    react: state.react, 'react-native': { Platform: { OS: 'ios' }, Alert: { alert: () => events.push('alert') }, StyleSheet: { create: value => value } },
    'expo-router': { useRouter: () => ({}), useLocalSearchParams: () => ({}) }, 'expo-linear-gradient': {}, 'react-native-svg': {},
    '@/components/Screen': {}, '@/components/ui': {}, '@/components/Typography': {}, '@/components/Icon': { Icon: {} },
    '@/theme/tokens': { colors: {}, fonts: {} }, '@/utils/exportData': {}, '@/config/legal': {},
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' }, accessToken: 'owner-token', signOut: async () => events.push('sign-out') }) },
    '@/api/client': { deleteAccount: async token => { assert.equal(token, 'owner-token'); events.push('server-delete'); if (!deleteSucceeds) throw Error('Server unavailable'); } },
    '@/utils/confirm': { confirmAction: async () => true },
    '@/storage/deletedAccount': cleanup,
    '@/privacy/aiConsent': { withdrawAIConsent: async () => events.push('clear-consent') },
    '@/hooks/useRecordAudio': { useRecordAudio: () => ({ isRecording: recording,
      stopRecording: async () => { events.push('save-recording'); return canSave; },
      pauseUploads: () => events.push('pause'), unpauseUploads: () => events.push('resume') }) },
    '@/hooks/useProfileSummary': { useProfileSummary: () => ({ summary: null }) },
    '@/hooks/useUserSettings': { useUserSettings: () => ({ settings: {} }) },
  });
  function findMenu(node) {
    if (!node || typeof node !== 'object') return;
    if (node.props?.onDelete) return node.props;
    for (const child of [node.props?.children].flat(Infinity)) { const found = findMenu(child); if (found) return found; }
  }
  const menu = () => findMenu(state.render(ProfileScreen));
  function footerSignOut(node) {
    if (!node || typeof node !== 'object') return;
    if (node.props?.accessibilityLabel === 'Sign out') return node.props;
    for (const child of [node.props?.children].flat(Infinity)) { const found = footerSignOut(child); if (found) return found; }
  }
  await footerSignOut(state.render(ProfileScreen)).onPress();
  assert.deepEqual(events, ['save-recording'], 'The secondary sign-out path must preserve unsaved audio too');
  events.length = 0;
  await menu().onSignOut();
  assert.deepEqual(events, ['save-recording']);
  assert.match(menu().error, /not saved yet/);
  canSave = true;
  await menu().onSignOut();
  assert.deepEqual(events.slice(-2), ['save-recording', 'sign-out']);
  events.length = 0;
  await menu().onDelete(); await flush();
  assert.equal(events.length, 0, 'Active capture blocks account deletion');
  recording = false;
  await menu().onDelete(); await flush();
  assert.deepEqual(events, ['pause', 'server-delete', 'resume']);
  assert.match(menu().error, /Server unavailable/);
  events.length = 0; deleteSucceeds = true;
  await menu().onDelete(); await flush();
  assert.deepEqual(events, ['pause', 'server-delete', 'clear-local', 'clear-consent', 'sign-out', 'resume']);
  events.length = 0; diskFails = true;
  await menu().onDelete(); await flush();
  assert.deepEqual(events, ['pause', 'server-delete', 'clear-local', 'clear-consent', 'alert', 'sign-out', 'resume']);
});

test('website statistics reach the conversation screen, without fabricated legacy measurements', () => {
  const api = load('api/client.ts', { '@/api/http': http, '@/storage/audioSource': {} });
  const state = hooks();
  const raw = { id: 'statistics', created_at: '2026-09-16T00:00:00Z', transcript: 'Other speaker words must not inflate yours.',
    stats: { talk_listen_ratio: 1, question_count: 6, open_question_count: 4, closed_question_count: 2, interruption_count: 2,
      average_turn_offset_ms: -160, turn_offset_series: [{ t: '0:10', ms: -160 }],
      session_duration_minutes: 12, user_speech_duration_minutes: 3, other_speech_duration_minutes: 3,
      estimated_wpm: 140, other_estimated_wpm: 110, user_volume_dbfs: -21.6, other_volume_dbfs: -28,
      user_pitch_hz: 180, other_pitch_hz: 220, energy_score: 0, energy_series_user: [1, 3, 2], energy_series_other: [2, 1, 4],
      total_word_count: 420, unique_word_count: 186, repeated_words: [{ phrase: 'week', count: 7 }],
      filler_counts: [{ phrase: 'like', count: 7 }, { phrase: 'um', count: 3 }], metadata: { coaching_goal: 'make_friends' } } };
  let debrief = api.toDebrief(raw);
  const { AnalyticsScreen } = load('screens/AnalyticsScreen.tsx', {
    react: state.react, 'react-native': { Platform: { OS: 'web' }, StyleSheet: { create: s => s }, useWindowDimensions: () => ({ width: 320 }) },
    'expo-router': { useLocalSearchParams: () => ({ id: 'statistics' }), useRouter: () => ({}) },
    '@/auth/AuthContext': auth, '@/api/client': api, '@/api/http': http, '@/data/coachingGoals': goals,
    '@/hooks/useAuthedFetch': { useAuthedFetch: () => ({ data: debrief, loading: false, error: null }) },
    '@/hooks/useDebriefs': { toConversationListItem: () => ({ title: 'Conversation' }) },
    '@/utils/talkListen': { talkListenPercent: () => 50 }, '@/theme/tokens': { colors: {}, fonts: {} },
    '@/components/Screen': {}, '@/components/ui': {}, '@/components/Typography': {}, '@/components/Icon': { Icon: {} },
    '@/components/FloatingTabBar': {}, '@/components/ExpandableMetric': { ExpandableMetric: 'Metric' },
    '@/components/ReflectCTA': {}, '@/components/charts': { EnergyWave: 'Wave' }, '@/components/meters': { FillerBars: 'Words' },
  });
  function nodes(node) {
    return node && typeof node === 'object' ? [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)] : [];
  }
  const tree = state.render(AnalyticsScreen);
  const cards = Object.fromEntries(nodes(tree).filter(n => n.type === 'Metric').map(n => [n.props.eyebrow, n.props]));
  for (const name of ['Speaking share', 'Questions', 'Turn-taking', 'Vocal energy', 'Vocabulary', 'Filler words']) assert.ok(cards[name], name);
  assert.equal(cards.Questions.value, '6');
  assert.equal(cards['Turn-taking'].value, '-160');
  assert.equal(cards['Vocal energy'].value, 140);
  assert.equal(cards['Filler words'].value, 10);
  assert.match(cards.Vocabulary.summary, /186 unique across 420 words/);
  assert.ok(nodes(tree).some(n => n.type === 'Wave'), 'Valid energy data is visible even when a legacy composite score is zero');
  assert.deepEqual(nodes(tree).find(n => n.type === 'Words').props.items, [{ phrase: 'week', count: 7 }]);
  assert.match(JSON.stringify(tree), /-21.6 dBFS/);
  assert.match(JSON.stringify(tree), /220 Hz/);
  assert.doesNotMatch(JSON.stringify(tree), /Healthy range|ideal smooth|high LSM|Outside the balanced/);
  for (const n of nodes(tree)) if (n.props.width) assert.ok(n.props.width <= 224, 'Charts fit a 320px screen');

  debrief = api.toDebrief({ ...raw, stats: { talk_listen_ratio: 1, question_count: 0, interruption_count: 1,
    session_duration_minutes: 12, user_speech_duration_minutes: 0, estimated_wpm: 0 } });
  assert.equal(debrief.stats.repeatedWords, null);
  assert.equal(debrief.stats.userVolumeDbfs, null);
  assert.equal(debrief.stats.averageTurnOffsetMs, 0);
  assert.equal(debrief.stats.otherSpeechDurationMinutes, null);
  const legacyTree = state.render(AnalyticsScreen);
  assert.match(JSON.stringify(legacyTree), /Word frequencies were not saved/);
  assert.match(JSON.stringify(legacyTree), /No word detail available/);
  assert.match(JSON.stringify(legacyTree), /No speaking time available/);
});

test('turn chart includes long gaps and overlaps without an ideal timing target', () => {
  const { TurnOffsetChart } = load('components/charts.tsx', {
    react: React, 'react-native': {}, './Typography': {}, '@/theme/tokens': { colors: {}, fonts: {} },
    'react-native-svg': { __esModule: true, default: 'svg', Circle: 'circle', Line: 'line', Path: 'path', Text: 'text', Rect: 'rect' },
  });
  const tree = TurnOffsetChart({ data: [{ t: '0:01', ms: -1200 }, { t: '0:10', ms: 10000 }] });
  const circles = tree.props.children.flat(Infinity).filter(n => n?.type === 'circle');
  assert.equal(circles.length, 2);
  assert.ok(circles.every(n => n.props.cy >= 8 && n.props.cy <= 148));
  assert.doesNotMatch(JSON.stringify(tree), /target/);
});

test('conversation deletion confirms on web and native, retains failures, and navigates only after success', async (t) => {
  const api = load('api/client.ts', { '@/api/http': http, '@/storage/audioSource': {} });
  const state = hooks();
  let id = 'saved-conversation';
  let confirmed = false;
  const requests = [];
  const destinations = [];
  const platform = { OS: 'web' };
  let buttons;
  t.mock.method(globalThis, 'fetch', (url, options) => new Promise(resolve => requests.push({ url, options, resolve })));
  const debrief = api.toDebrief({
    id, session_id: 'session', created_at: '2026-09-13T00:00:00Z',
    observation: 'A conversation.', pattern_to_reduce: 'Interruptions', thing_to_try_next: 'Pause',
    stats: { talk_listen_ratio: 1, question_count: 1, interruption_count: 0,
      session_duration_minutes: 2, user_speech_duration_minutes: 1, estimated_wpm: 120 },
  });
  const { AnalyticsScreen, transcriptPages, locatePassage } = load('screens/AnalyticsScreen.tsx', {
    '@/data/coachingGoals': goals,
    react: state.react,
    'react-native': { Platform: platform, Alert: { alert: (_title, _message, actions) => { buttons = actions; } },
      StyleSheet: { create: styles => styles }, useWindowDimensions: () => ({ width: 393 }) },
    'expo-router': { useLocalSearchParams: () => ({ id }), useRouter: () => ({ replace: path => destinations.push(path) }) },
    '@/auth/AuthContext': auth, '@/api/client': api, '@/api/http': http,
    '@/hooks/useAuthedFetch': { useAuthedFetch: () => ({ data: debrief, loading: false, error: null }) },
    '@/hooks/useDebriefs': { toConversationListItem: () => ({ title: 'A conversation', when: 'Today', duration: '2 min' }) },
    '@/utils/talkListen': { talkListenPercent: () => 50 },
    '@/theme/tokens': { colors: {}, fonts: {} }, '@/components/Screen': {},
    '@/components/ui': {}, '@/components/Typography': {}, '@/components/Icon': { Icon: {} },
    '@/components/FloatingTabBar': {}, '@/components/ExpandableMetric': {},
    '@/components/ReflectCTA': {}, '@/components/charts': {}, '@/components/meters': {},
  }, { confirm: () => confirmed });
  const transcript = 'x'.repeat(2399) + '🙂' + 'Speaker A: text.\n'.repeat(4000);
  const context = '🌿'.repeat(65) + 'a'.repeat(2300) + 'Tea☕' + 'z'.repeat(180);
  const focus = locatePassage(context, 2365, 4);
  assert.equal(focus.start, 2430);
  assert.equal(focus.match, 'Tea☕');
  assert.ok(focus.before.length < 100 && focus.after.length < 145);
  assert.equal(locatePassage(context, -1, 4), null);
  assert.equal(locatePassage(context, 99000, 4), null);
  const walk = 'Speaker B: My team is going hiking this weekend. I can’t wait.\nSpeaker A: What are you looking forward to?\nSpeaker B: The view from the ridge.\nSpeaker A: You should bring a spare jacket.';
  const around = locatePassage(walk, walk.indexOf('team'), 4);
  assert.equal(around.before + around.match + around.after, walk.split('\n').slice(0, 3).join('\n'));
  const long = 'Speaker A: ' + 'Another sentence. '.repeat(18) + '\n' + walk;
  assert.equal(locatePassage(long, long.indexOf('team'), 4).before, 'Speaker B: My ');
  assert.equal(around.start, walk.indexOf('team'));
  const partial = 'Before '.repeat(24) + '\nSpeaker B: ' + 'x'.repeat(78) + 'team lunch.';
  assert.equal(locatePassage(partial, partial.indexOf('team'), 4).before, 'Speaker B: ' + 'x'.repeat(78));
  const pages = transcriptPages(transcript);
  assert.equal(pages.join(''), transcript);
  assert.ok(pages.every(page => page.length <= 2400 && !/[\uD800-\uDBFF]$/.test(page)));
  const render = () => state.render(AnalyticsScreen);
  function deleteButton(node) {
    if (!node || typeof node !== 'object') return;
    if (node.props?.accessibilityLabel === 'Delete conversation') return node;
    for (const child of [node.props?.children].flat(Infinity)) {
      const found = deleteButton(child);
      if (found) return found;
    }
  }

  deleteButton(render()).props.onPress();
  assert.equal(requests.length, 0);
  confirmed = true;
  const button = deleteButton(render());
  button.props.onPress();
  button.props.onPress();
  assert.equal(requests.length, 1);
  assert.equal(deleteButton(render()).props.disabled, true);
  assert.equal(requests[0].url, 'http://test.invalid/debriefs/saved-conversation');
  assert.equal(requests[0].options.method, 'DELETE');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(destinations, []);
  requests[0].resolve(new Response('{"detail":"Could not delete"}', { status: 500 }));
  await flush();
  assert.equal(render().props.error, 'Could not delete');
  assert.equal(deleteButton(render()).props.disabled, false);
  assert.deepEqual(destinations, []);

  platform.OS = 'ios';
  deleteButton(render()).props.onPress();
  assert.equal(requests.length, 1);
  assert.equal(buttons[0].style, 'cancel');
  assert.equal(buttons[1].style, 'destructive');
  buttons[1].onPress();
  requests[1].resolve(new Response(null, { status: 204 }));
  await flush();
  assert.equal(render().props.error, null);
  assert.deepEqual(destinations, ['/insights']);

  // A missing/deleted ID must never silently select another conversation to delete.
  id = 'missing-conversation';
  assert.equal(deleteButton(render()), undefined);
});

test('AI consent requires explicit approval, survives restart per account, and can be withdrawn', async () => {
  const saved = new Map();
  const dialogs = [];
  let storageFails = false;
  const storage = {
    async getItem(key) { return saved.get(key) ?? null; },
    async setItem(key, value) {
      if (storageFails) throw new Error('Storage full');
      saved.set(key, value);
    },
    async removeItem(key) { saved.delete(key); },
  };
  const dependencies = {
    '@react-native-async-storage/async-storage': storage,
    'react-native': { Platform: { OS: 'ios' }, Alert: { alert(title, message, buttons, options) {
      dialogs.push({ title, message, buttons, options });
    } } },
  };
  const consent = load('privacy/aiConsent.ts', dependencies);
  const denied = consent.requestAIConsent('alice', true);
  const duplicate = consent.requestAIConsent('alice', true);
  await flush();
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /We don’t sell your data/);
  assert.match(dialogs[0].message, /audio, transcripts, metrics, and chats with OpenAI/);
  assert.match(dialogs[0].message, /Recording continues when your screen locks/);
  dialogs[0].options.onDismiss();
  assert.deepEqual(await Promise.all([denied, duplicate]), [false, false]);
  assert.equal(saved.size, 0);
  assert.equal(await consent.hasAIConsent('alice'), false);

  const accepted = consent.requestAIConsent('alice', true);
  await flush();
  dialogs.at(-1).buttons.find(button => button.text === 'I understand and allow AI').onPress();
  assert.equal(await accepted, true);
  assert.equal(await consent.hasAIConsent('alice'), true);
  const restarted = load('privacy/aiConsent.ts', dependencies);
  assert.equal(await restarted.requestAIConsent('alice', true), true);
  assert.equal(dialogs.length, 2);

  const bob = restarted.requestAIConsent('bob');
  await flush();
  assert.doesNotMatch(dialogs.at(-1).message, /screen locks/);
  dialogs.at(-1).buttons[1].onPress();
  assert.equal(await bob, true);
  const firstRecording = restarted.requestAIConsent('bob', true);
  await flush();
  assert.equal(dialogs.at(-1).title, 'Before you record');
  dialogs.at(-1).buttons[0].onPress();
  assert.equal(await firstRecording, false);
  assert.equal(await restarted.requestAIConsent('bob'), true);

  await restarted.withdrawAIConsent('alice');
  assert.equal(await restarted.hasAIConsent('alice'), false);
  const revoked = restarted.requestAIConsent('alice');
  await flush();
  assert.equal(dialogs.at(-1).title, 'Privacy & AI');
  dialogs.at(-1).buttons[0].onPress();
  assert.equal(await revoked, false);
  assert.equal(await restarted.requestAIConsent(), false);

  storageFails = true;
  const failed = assert.rejects(restarted.requestAIConsent('alice'), /Could not save your privacy choice/);
  await flush();
  dialogs.at(-1).buttons[1].onPress();
  await failed;
  assert.equal(saved.size, 2); // Alice's paused choice and Bob's earlier approval remain.
  assert.equal((await restarted.readConsent('alice')).completed, true);
  assert.equal(await restarted.hasAIConsent('alice'), false);

  storageFails = false;
  let allowWeb = false;
  const web = load('privacy/aiConsent.ts', {
    ...dependencies, 'react-native': { Platform: { OS: 'web' } },
  }, { confirm(message) { assert.match(message, /Privacy & AI/); return allowWeb; } });
  assert.equal(await web.requestAIConsent('web-user'), false);
  allowWeb = true;
  assert.equal(await web.requestAIConsent('web-user'), true);
});


test('Reflect preserves the draft and sends no message or fallback when consent is declined or unavailable', async () => {
  const state = hooks();
  let choice = false;
  const sent = [];
  const { ReflectScreen } = load('screens/ReflectScreen.tsx', {
    '@/components/RecordingBar': { RecordingBar: 'RecordingBar' },
    '@/utils/confirm': confirmation,
    react: state.react,
    'react-native': { TextInput: 'TextInput', Platform: { OS: 'ios' }, StyleSheet: { create: styles => styles } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'expo-router': { useRouter: () => ({}), useLocalSearchParams: () => ({}) },
    'react-native-svg': {}, '@/components/Typography': {}, '@/components/Icon': { Icon: {} },
    '@/theme/tokens': { colors: {}, fonts: {} }, '@/auth/AuthContext': auth, '@/hooks/useDebriefs': {},
    '@/api/http': http,
    '@/data/reflect': { SEED_MESSAGES: [], STARTER_PROMPTS: [], CANNED_REPLIES: ['fallback'] },
    '@/privacy/aiConsent': { async requestAIConsent() { if (choice instanceof Error) throw choice; return choice; } },
    '@/api/client': { async sendReflection(_, payload) { sent.push(payload); return { usedModel: true, reply: 'reply' }; } },
  });
  function findInput(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'TextInput') return node;
    for (const child of React.Children.toArray(node.props?.children)) {
      const input = findInput(child);
      if (input) return input;
    }
  }
  const render = () => state.render(ReflectScreen);
  findInput(render()).props.onChangeText('Keep this draft');
  await findInput(render()).props.onSubmitEditing();
  assert.equal(sent.length, 0);
  assert.equal(findInput(render()).props.value, 'Keep this draft');
  assert.doesNotMatch(JSON.stringify(render()), /fallback/);
  choice = new Error('Privacy choice unavailable');
  await findInput(render()).props.onSubmitEditing();
  assert.equal(sent.length, 0);
  assert.equal(findInput(render()).props.value, 'Keep this draft');
  assert.match(JSON.stringify(render()), /Privacy choice unavailable/);
  choice = true;
  await findInput(render()).props.onSubmitEditing();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].prompt, 'Keep this draft');
  assert.deepEqual(sent[0].messages, []);
  assert.equal(findInput(render()).props.value, '');
});

test('Reflect keeps a newer draft through failed replies, retries and removal of the failed message', async () => {
  const state = hooks();
  const requests = [];
  const { ReflectScreen } = load('screens/ReflectScreen.tsx', {
    '@/components/RecordingBar': { RecordingBar: 'RecordingBar' },
    '@/utils/confirm': confirmation,
    react: state.react,
    'react-native': { TextInput: 'TextInput', Platform: { OS: 'ios' }, StyleSheet: { create: styles => styles } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'expo-router': { useRouter: () => ({}), useLocalSearchParams: () => ({}) },
    'react-native-svg': {}, '@/components/Typography': {}, '@/components/Icon': { Icon: {} },
    '@/theme/tokens': { colors: {}, fonts: {} }, '@/auth/AuthContext': auth, '@/hooks/useDebriefs': {},
    '@/api/http': http, '@/data/reflect': { SEED_MESSAGES: [], STARTER_PROMPTS: [] },
    '@/privacy/aiConsent': privacy,
    '@/api/client': { sendReflection(_, payload) {
      return new Promise((resolve, reject) => requests.push({ payload, resolve, reject }));
    } },
  });
  function find(node, label) {
    if (!node || typeof node !== 'object') return;
    if (node.props?.accessibilityLabel === label) return node;
    for (const child of React.Children.toArray(node.props?.children)) {
      const result = find(child, label);
      if (result) return result;
    }
  }
  const render = () => state.render(ReflectScreen);
  const input = () => find(render(), 'Message to Mirra');
  input().props.onChangeText('First question');
  const first = input().props.onSubmitEditing();
  await flush();
  input().props.onChangeText('New unsent draft');
  requests[0].reject(Error('Network unavailable'));
  await first;
  assert.equal(input().props.value, 'New unsent draft');
  assert.match(JSON.stringify(render()), /First question/);
  await input().props.onSubmitEditing();
  assert.equal(requests.length, 1, 'Resolve the failed message before sending another');

  const retry = find(render(), 'Retry failed message').props.onPress();
  await flush();
  assert.deepEqual(requests[1].payload, requests[0].payload, 'A retry must not duplicate the failed question in history');
  assert.equal(input().props.value, 'New unsent draft');
  requests[1].resolve({ usedModel: true, reply: 'A reply' });
  await retry;
  assert.equal(find(render(), 'Retry failed message'), undefined);
  assert.equal(input().props.value, 'New unsent draft');

  const next = input().props.onSubmitEditing();
  await flush();
  input().props.onChangeText('Another draft');
  requests[2].reject(Error('Network unavailable'));
  await next;
  find(render(), 'Remove failed message').props.onPress();
  assert.equal(input().props.value, 'Another draft');
  assert.equal(find(render(), 'Send message').props.disabled, false);
  assert.doesNotMatch(JSON.stringify(render()), /New unsent draft/);
  await find(render(), 'Clear chat').props.onPress();
  assert.equal(input().props.value, 'Another draft');
  assert.doesNotMatch(JSON.stringify(render()), /First question|A reply/);
  assert.equal(find(render(), 'Clear chat'), undefined);
});
test('native interruptions retain one original, including after media reset and missing metadata', async () => {
  const state = hooks();
  const effects = [];
  const saved = [];
  let account = 'test-user';
  let listener;
  let starts = 0;
  let stops = 0;
  let fileSeconds = 7.5;
  let status = { durationMillis: 0, isRecording: false, canRecord: false };
  const recorder = {
    uri: 'file:///initial.m4a',
    // iOS reuses the old file unless preparation receives recording options.
    async prepareToRecordAsync(options) { assert.equal(options.sampleRate, 24000); assert.equal(options.bitRate, 64000); assert.equal(options.numberOfChannels, 1); if (options) this.uri = `file:///clip-${starts + 1}.m4a`; },
    record(options) {
      assert.equal(options.forDuration, 86400);
      starts++; status = { durationMillis: 0, isRecording: true, canRecord: true };
    },
    async stop() {
      stops++;
      status = { durationMillis: 0, isRecording: false, canRecord: false };
      listener({ isFinished: true, hasError: false, url: this.uri });
    },
    getStatus: () => status,
  };
  const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
    react: { ...state.react, useEffect: effect => effects.push(effect) },
    'react-native': { Platform: { OS: 'android', Version: 32 }, AppState: {
      currentState: 'active', addEventListener: () => ({ remove() {} }),
    } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: account } }) }, '@/api/http': http, '@/privacy/aiConsent': consentGranted,
    '@/utils/audioDuration': { async getAudioDuration() {
      if (fileSeconds === null) throw new Error('Metadata unavailable');
      return fileSeconds;
    } },
    '@/storage/pendingRecordings': { recordingId: () => `recording-${starts}` },
    './usePendingRecordings': { usePendingRecordings: () => ({ async enqueue(clip) { saved.push(clip); } }) },
    'expo-audio': {
      AudioModule: { requestRecordingPermissionsAsync: async () => ({ granted: true }) },
      setAudioModeAsync: async () => {}, RecordingPresets: { HIGH_QUALITY: {} },
      // SDK 57 retains the first callback for the lifetime of this recorder.
      useAudioRecorder: (_, callback) => { listener ??= callback; return recorder; },
    },
  }, undefined, { setInterval: () => 1, clearInterval() {} });
  function render() {
    const result = state.render(() => RecordingProvider({ children: null })).props.value;
    effects.splice(0).forEach(effect => effect());
    return result;
  }
  await render().startRecording();
  status = { durationMillis: 7500, isRecording: false, canRecord: true };
  render();
  assert.equal(starts, 1, 'An interruption must not force a microphone resume');
  assert.equal(render().isRecordingPaused, true);
  const completed = { isFinished: true, url: recorder.uri };
  status = { durationMillis: 0, isRecording: false, canRecord: false };
  listener(completed);
  listener(completed);
  await flush();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].seconds, 7.5, 'Native Stop resets its timer, so probe the file');
  assert.equal(stops, 0);

  await render().startRecording();
  assert.notEqual(recorder.uri, completed.url, 'Preparation creates a fresh file');
  listener(completed);
  assert.equal(render().isRecording, true, 'A late finish cannot stop the next clip');
  const interruptedUri = recorder.uri;
  // Expo recreates its recorder before emitting mediaServicesDidReset with no URL.
  recorder.uri = 'file:///new-empty-recorder.m4a';
  status = { durationMillis: 0, isRecording: false, canRecord: false };
  listener({ isFinished: true, mediaServicesDidReset: true, url: null });
  await flush();
  assert.equal(saved.length, 2);
  assert.equal(saved[1].audio.uri, interruptedUri, 'Keep the partial original, never the new empty file');
  assert.equal(render().isRecording, false);

  await render().startRecording();
  status = { durationMillis: 3500, isRecording: true, canRecord: true };
  fileSeconds = null;
  await render().stopRecording();
  assert.equal(saved.length, 3, 'Missing metadata cannot prevent saving the source');
  assert.equal(saved[2].seconds, 3.5);
  assert.equal(saved[2].audio.uri, recorder.uri);
  assert.equal(stops, 1);
});

test('microphone denial can recover after Settings without recreating the recorder', async () => {
  const state = hooks();
  let permission = { granted: false, canAskAgain: false };
  let prepared = 0;
  let starts = 0;
  let requests = 0;
  const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
    react: state.react, 'react-native': { Platform: { OS: 'ios' } },
    '@/auth/AuthContext': auth, '@/api/http': http, '@/privacy/aiConsent': consentGranted,
    '@/utils/audioDuration': durationUnavailable,
    '@/storage/pendingRecordings': { recordingId: () => 'recording' },
    './usePendingRecordings': { usePendingRecordings: () => ({}) },
    'expo-audio': {
      AudioModule: { async requestRecordingPermissionsAsync() { requests++; return permission; } },
      setAudioModeAsync: async () => {}, setIsAudioActiveAsync: async () => {}, RecordingPresets: { HIGH_QUALITY: {} },
      useAudioRecorder: () => ({
        async prepareToRecordAsync() { prepared++; }, record() { starts++; }, uri: 'file:///clip.m4a',
        get isRecording() { return starts > 1; }, async stop() {},
      }),
    },
  });
  const render = () => state.render(() => RecordingProvider({ children: null })).props.value;
  await render().startRecording();
  assert.equal(prepared, 0);
  assert.equal(starts, 0);
  assert.equal(render().isStartingRecording, false);
  assert.equal(render().isRecording, false);
  assert.equal(render().needsMicrophoneSettings, true);
  assert.match(render().error, /Settings/);
  permission = { granted: true, canAskAgain: true }; // User grants access in device Settings.
  await render().startRecording();
  assert.equal(requests, 2);
  assert.equal(prepared, 1);
  assert.equal(starts, 1);
  assert.equal(render().needsMicrophoneSettings, false);
  assert.equal(render().isRecording, false);
  assert.match(render().error, /microphone did not start/);

  await render().startRecording();
  assert.equal(starts, 2);
  assert.equal(render().error, null);
  assert.equal(render().isRecording, true);
});


test('Record screen exposes Settings recovery and explains an interrupted microphone', async () => {
  const state = hooks();
  let opened = 0;
  let fail = false;
  const dialogs = [];
  const announcements = [];
  let recording = { needsMicrophoneSettings: true, pendingRecordings: [] };
  const { HomeScreen } = load('screens/HomeScreen.tsx', {
    react: { ...state.react, useEffect: callback => callback() },
    'react-native': { Platform: { OS: 'ios' }, StyleSheet: { create: styles => styles },
      AccessibilityInfo: { announceForAccessibility: text => announcements.push(text) },
      Pressable: 'Pressable', View: 'View', Linking: { async openSettings() {
        opened++; if (fail) throw new Error('Unavailable');
      } }, Alert: { alert: (...args) => dialogs.push(args) } },
    'expo-router': { useRouter: () => ({}), useIsFocused: () => true }, 'react-native-svg': {},
    '@/components/Screen': { Screen: 'Screen' }, '@/components/Typography': { Body: 'Body', Serif: 'Serif', Eyebrow: 'Eyebrow' },
    '@/components/Icon': { Icon: {} }, '@/theme/tokens': { colors: {}, fonts: {} },
    '@/auth/AuthContext': auth, '@/hooks/useDebriefs': { useDebriefs: () => ({ listItems: [] }) },
    '@/hooks/useUserSettings': { useUserSettings: () => ({ settings: { coachingGoal: 'general' } }) },
    '@/data/coachingGoals': goals, '@/utils/timeFormat': { formatDuration: () => '1m' },
    '@/hooks/useImportAudio': { useImportAudio: () => ({}) },
    '@/hooks/useRecordAudio': { useRecordAudio: () => recording },
  });
  function settingsButton(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Pressable' && node.props?.children?.props?.children === 'Open microphone settings') return node;
    for (const child of React.Children.toArray(node.props?.children)) {
      const found = settingsButton(child);
      if (found) return found;
    }
  }
  const render = () => state.render(HomeScreen);
  settingsButton(render()).props.onPress();
  await flush();
  assert.equal(opened, 1);
  fail = true;
  settingsButton(render()).props.onPress();
  await flush();
  assert.match(dialogs[0][1], /allow microphone access/);
  recording = { ...recording, needsMicrophoneSettings: false, isRecording: true, isRecordingPaused: true };
  const interrupted = render();
  assert.equal(settingsButton(interrupted), undefined);
  assert.match(JSON.stringify(interrupted), /Microphone interrupted · tap to stop and save/);
  assert.deepEqual(announcements, ['Microphone interrupted. Stop to save your recording.']);
});


test('first-run setup remembers approvals and skips independently, including after AI-only opt-in and deletion', async () => {
  const key = id => '@mirra/ai-consent/v1/' + id;
  const db = new Map([[key('returning'), 'recording-ack-v1'], [key('legacy'), 'allowed']]);
  let full = false;
  let dialogs = 0;
  const loadChoices = () => load('privacy/aiConsent.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async k => db.get(k) ?? null,
      async setItem(k, value) {
        if (full) throw new Error('Full');
        db.set(k, value);
      },
      removeItem: async k => db.delete(k),
    },
    'react-native': { Platform: { OS: 'ios' }, Alert: { alert(_, __, actions) {
      dialogs++;
      actions[1].onPress();
    } } },
  });
  const setup = loadChoices();
  assert.equal((await setup.readConsent('returning')).completed, true);
  assert.equal((await setup.readConsent('legacy')).completed, false);
  assert.equal((await setup.readConsent('new')).completed, false);
  const changes = [];
  const stop = setup.onAIConsentChange((owner, allowed) => changes.push([owner, allowed]));
  full = true;
  await assert.rejects(setup.saveSetupChoice('new', true), /Full/);
  assert.equal((await setup.readConsent('new')).completed, false);
  assert.equal(changes.length, 0);
  full = false;
  await setup.saveSetupChoice('new', true);
  await setup.saveSetupChoice('other', false);
  assert.deepEqual(changes, [['new', true], ['other', false]]);
  stop();
  const restarted = loadChoices();
  for (const id of ['new', 'returning']) {
    assert.equal((await restarted.readConsent(id)).completed, true);
    assert.equal(await restarted.hasAIConsent(id, true), true);
    assert.equal(await restarted.requestAIConsent(id), true);
  }
  assert.equal((await restarted.readConsent('other')).completed, true);
  assert.equal(await restarted.hasAIConsent('other', true), false);
  assert.equal(await restarted.hasAIConsent('other'), false);
  assert.equal(dialogs, 0);
  assert.equal(await restarted.requestAIConsent('other'), true);
  assert.equal(dialogs, 1);
  assert.equal((await loadChoices().readConsent('other')).completed, true);
  assert.equal(await restarted.hasAIConsent('other', true), false);
  await restarted.withdrawAIConsent('new');
  assert.equal((await loadChoices().readConsent('new')).completed, true);
  assert.equal(await restarted.hasAIConsent('new', true), false);
  await restarted.withdrawAIConsent('new', true);
  assert.equal(db.has(key('new')), false);
  assert.equal(await restarted.hasAIConsent('other'), true);
  full = true;
  assert.equal(await restarted.withdrawAIConsent('returning'), false);
  assert.equal(await restarted.hasAIConsent('returning'), false);
  assert.equal((await restarted.readConsent('returning')).completed, true);
  assert.equal(await loadChoices().hasAIConsent('returning'), false);
  assert.equal(await restarted.saveSetupChoice('guest', false), false);
  assert.equal((await restarted.readConsent('guest')).completed, true);
  assert.equal(await restarted.hasAIConsent('guest'), false);
  assert.equal(await restarted.hasAIConsent('guest', true), false);
  assert.equal(await loadChoices().hasAIConsent('guest'), false);
});

test('old AI and lock-screen choices require recording acknowledgement on every platform', async () => {
  for (const OS of ['web', 'android', 'ios']) {
    for (const legacy of ['recording', 'allowed']) {
      const key = '@mirra/ai-consent/v1/owner';
      const db = new Map([[key, legacy]]);
      let allow = false;
      const prompts = [];
      const prompt = message => { prompts.push(message); return allow; };
      const create = () => load('privacy/aiConsent.ts', {
        '@react-native-async-storage/async-storage': {
          getItem: async k => db.get(k), setItem: async (k, value) => db.set(k, value), removeItem: async k => db.delete(k),
        },
        'react-native': { Platform: { OS }, Alert: { alert(title, message, actions) {
          assert.equal(title, 'Before you record');
          actions[prompt(message) ? 1 : 0].onPress();
        } } },
      }, { confirm: prompt });
      const consent = create();
      assert.equal(await consent.hasAIConsent('owner'), true);
      assert.equal(await consent.hasAIConsent('owner', true), false);
      assert.equal(await consent.requestAIConsent('owner', true), false);
      assert.match(prompts[0], /responsible.*local recording laws.*everyone’s consent/);
      assert.match(prompts[0], /full conversation.*OpenAI/);
      assert.equal(prompts[0].includes('screen locks'), OS !== 'web');
      assert.equal(db.get(key), legacy);
      allow = true;
      assert.equal(await consent.requestAIConsent('owner', true), true);
      assert.equal(await create().requestAIConsent('owner', true), true);
      assert.equal(prompts.length, 2);
      await consent.withdrawAIConsent('owner');
      assert.equal(await create().hasAIConsent('owner', true), false);
    }
  }
});

test('denial, account switches, backgrounding and withdrawal during permission prompts cannot start the mic', async () => {
  for (const scenario of ['declined', 'lock-consent', 'lock-permission', 'lock-mode', 'switched', 'withdrawn', 'background', 'success']) {
    const state = hooks();
    const appState = { currentState: 'active' };
    let owner = 'owner';
    let listener;
    const calls = [];
    const recorder = {
      uri: '', getStatus: () => ({ durationMillis: 0, isRecording: false }),
      async prepareToRecordAsync() {
        calls.push('prepare');
        if (scenario === 'switched') { owner = 'other'; render(); }
        if (scenario === 'background') appState.currentState = 'background';
      },
      record() { calls.push('start'); }, async stop() { calls.push('release'); },
    };
    const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
      react: state.react, 'react-native': { Platform: { OS: 'web' }, AppState: appState },
      '@/auth/AuthContext': { useAuth: () => ({ user: { id: owner } }) }, '@/api/http': http,
      '@/privacy/aiConsent': {
        async requestAIConsent() { assert.fail('Record must never prompt for terms'); },
        async hasAIConsent(id, recording) {
          assert.equal(recording, true);
          if (calls.includes('prepare')) return scenario !== 'withdrawn';
          calls.push('consent');
          if (scenario === 'lock-consent') appState.currentState = 'background';
          return scenario !== 'declined';
        },
      },
      '@/storage/pendingRecordings': { recordingId: () => 'clip' },
      './usePendingRecordings': { usePendingRecordings: () => ({}) },
      'expo-audio': {
        AudioModule: { async requestRecordingPermissionsAsync() {
          calls.push('permission');
          if (scenario === 'lock-permission') appState.currentState = 'background';
          return { granted: true };
        } },
        setAudioModeAsync: async options => {
          if (scenario !== 'lock-mode') return;
          if (options.allowsRecording) appState.currentState = 'background';
          else calls.push('deactivate');
        }, RecordingPresets: { HIGH_QUALITY: {} },
        useAudioRecorder: (_, callback) => { listener ??= callback; return recorder; },
      },
    });
    const render = () => state.render(() => RecordingProvider({ children: null })).props.value;
    const tap = render().toggleRecording;
    await Promise.all([tap(), tap()]);
    if (scenario === 'declined' || scenario === 'lock-consent') assert.deepEqual(calls, ['consent']);
    else if (scenario === 'lock-permission') assert.deepEqual(calls, ['consent', 'permission']);
    else if (scenario === 'lock-mode') assert.deepEqual(calls, ['consent', 'permission', 'deactivate']);
    else if (scenario === 'success') {
      assert.deepEqual(calls, ['consent', 'permission', 'prepare', 'start']);
      listener({ isFinished: true, hasError: true, url: null });
      assert.equal(render().hasUnsavedRecording, false, 'No permanent lock after terminal event without audio');
      await render().toggleRecording();
      assert.equal(render().isRecording, true);
    } else assert.deepEqual(calls, ['consent', 'permission', 'prepare', 'release']);
  }
});

test('signup checks the actual project policy before sending and refuses unexpected immediate sessions', async () => {
  const calls = [];
  const url = 'https://test.supabase.co';
  let policy;
  let reply;
  const { authFetch } = load('api/supabase.ts', {
    'react-native-url-polyfill/auto': {}, 'react-native': { Platform: { OS: 'ios' } }, '@react-native-async-storage/async-storage': {},
    '@supabase/supabase-js': { createClient(_, __, options) {
      assert.equal(options.auth.flowType, 'pkce');
      assert.equal(options.auth.autoRefreshToken, false);
      assert.equal(typeof options.global.fetch, 'function');
    } },
    '@/config/env': { env: { supabaseUrl: url, supabaseAnonKey: 'test' }, isSupabaseConfigured: true },
  }, undefined, { fetch: async input => {
    calls.push(input);
    return Response.json(input.endsWith('/settings') ? policy : reply);
  } });
  const path = url + '/auth/v1/signup?redirect_to=mirra%3A%2F%2Fauth';
  const enabled = { external: { email: true }, disable_signup: false, mailer_autoconfirm: false };
  for (policy of [{}, { ...enabled, mailer_autoconfirm: true }, { ...enabled, disable_signup: true }, { ...enabled, external: {} }]) {
    assert.equal((await authFetch(path)).status, 422);
  }
  assert.ok(calls.every(input => input.endsWith('/settings')));
  policy = enabled;
  reply = { access_token: 'unexpected', refresh_token: 'unexpected' };
  const blocked = await authFetch(path);
  assert.equal(blocked.ok, false);
  assert.doesNotMatch(await blocked.text(), /unexpected/);
  reply = { id: 'pending', email_confirmed_at: null };
  assert.deepEqual(await (await authFetch(path)).json(), reply);
  await authFetch(url + '/auth/v1/token');
  assert.deepEqual(calls.slice(-2), [path, url + '/auth/v1/token']);
});

test('email signup and resend never adopt a session, while legacy login and PKCE recovery preserve account identity', async () => {
  const state = hooks();
  const effects = [];
  const events = [];
  let authEvent;
  const stored = new Map();
  const api = load('api/auth.ts', { '@/api/http': http });
  const methods = {
    getSession: async () => ({ data: { session: null } }),
    onAuthStateChange(callback) { authEvent = callback; return { data: { subscription: { unsubscribe() {} } } }; },
  };
  for (const name of ['signUp', 'resend', 'signInWithPassword', 'resetPasswordForEmail', 'updateUser', 'setSession']) {
    methods[name] = async (...args) => { events.push([name, ...args]); return { data: { session: null }, error: null }; };
  }
  const { AuthProvider } = load('auth/AuthContext.tsx', {
    react: { ...state.react, useEffect: cb => effects.push(cb), useMemo: fn => fn() },
    'react-native': { Platform: { OS: 'ios' }, Linking: { getInitialURL: async () => null, addEventListener() {} } },
    'expo-auth-session': { makeRedirectUri: () => 'mirra://auth' }, 'expo-auth-session/build/QueryParams': {},
    'expo-web-browser': { maybeCompleteAuthSession() {} },
    '@react-native-async-storage/async-storage': { getItem: async k => stored.get(k) ?? null,
      setItem: async (k, v) => stored.set(k, v), removeItem: async k => stored.delete(k) },
    '@/api/pkce': { requirePkce() {} },
    '@/api/auth': { ...api, usernameSignIn: async () => ({ access_token: 'old', refresh_token: 'legacy' }) },
    '@/config/distribution': load('config/distribution.ts', { 'react-native': { Platform: { OS: 'ios' } } }, undefined, { __DEV__: false }),
    '@/api/supabase': { authStorageKey: 'auth', supabase: { auth: methods } },
  });
  const render = () => state.render(() => AuthProvider({ children: null })).props.value;
  render(); effects.splice(0).forEach(effect => effect()); await flush();
  for (const id of ['fake', 'a@b', 'a@users.mirra.local', 'user@bad..domain', 'invalid email@example.org']) {
    await assert.rejects(render().signUpWithPassword(id, 'password'), /email/);
  }
  const email = 'reader@example.org';
  await render().signUpWithPassword(' ' + email + ' ', 'password');
  await render().resendConfirmation(email);
  assert.equal(render().session, null);
  assert.deepEqual(events, [
    ['signUp', { email, password: 'password', options: { emailRedirectTo: 'mirra://auth' } }],
    ['resend', { email, type: 'signup', options: { emailRedirectTo: 'mirra://auth' } }],
  ]);
  await render().signInWithPassword('old_user', 'password');
  assert.deepEqual(events.at(-1), ['setSession', { access_token: 'old', refresh_token: 'legacy' }]);
  await render().signInWithPassword(email, 'password');
  assert.equal(events.at(-1)[0], 'signInWithPassword');
  await assert.rejects(render().signInWithGoogle(), /email and password/);
  await render().requestPasswordReset(email);
  assert.deepEqual(events.at(-1), ['resetPasswordForEmail', email, { redirectTo: 'mirra://auth' }]);
  await assert.rejects(render().updatePassword('new-password'), /reset email/);
  const session = { user: { id: 'owner' }, access_token: 'test' };
  authEvent('PASSWORD_RECOVERY', session);
  assert.equal(render().recovering, true);
  assert.equal(render().user, null, 'Do not upload audio during password reset');
  assert.equal(stored.get('auth-password-recovery'), 'owner');
  authEvent('TOKEN_REFRESHED', session);
  assert.equal(render().recovering, true);
  await render().updatePassword('new-password');
  assert.deepEqual(events.at(-1), ['updateUser', { password: 'new-password' }]);
  assert.equal(render().recovering, false);
  assert.equal(stored.size, 0);
  assert.equal(render().user.id, 'owner');
  authEvent('PASSWORD_RECOVERY', session);
  authEvent('SIGNED_IN', session);
  assert.equal(render().recovering, true, 'Rehydrating the same session must not bypass password recovery');
  assert.equal(render().user, null);
  authEvent('SIGNED_IN', { ...session, user: { id: 'other' } });
  assert.equal(render().user.id, 'other', 'An unrelated account is not in password recovery');
  stored.set('auth', JSON.stringify({ user: { id: 'other' } }));
  methods.signOut = async () => { throw new Error('Offline'); };
  await render().signOut('owner');
  assert.equal(render().user.id, 'other');
  assert.ok(stored.has('auth'));
  await render().signOut('other');
  assert.equal(render().user, null);
  assert.ok(!stored.has('auth'));
  authEvent('SIGNED_OUT', null);
  assert.equal(render().recovering, false);
  assert.equal(stored.size, 0);
});


test('Insights keeps every conversation regardless of date formatting and shows short clips in seconds', () => {
  const time = load('utils/timeFormat.ts', {});
  const week = load('models/week.ts', { '@/utils/timeFormat': time });
  const items = ['2026-07-07T16:00:00', '2026-07-06T08:30:00', '2026-07-06T07:45:00'].map((createdAt, id) =>
    week.toConvListItem({ id, createdAt, durationMinutes: 0.1 }));
  items[1].when = 'lundi 6 juillet';
  const short = week.weekPositions([58, 63, 129], 3, 390);
  assert.equal(short.fits, true);
  const expanded = week.weekPositions([60, 130, 82], 3, 390);
  assert.equal(expanded.fits, false);
  assert.equal(expanded.offsets[1], 127, 'Center the long middle date clear of both arrows');
  const enlarged = week.weekPositions([78, 74, 168], 3, 390);
  assert.equal(enlarged.offsets[2], 248, 'Recompute after text size increases');
  assert.deepEqual(week.weekPositions([78, 74], 3, 390).offsets, [], 'Wait for all widths');
  assert.equal(week.consecutiveWeeks('2026-06-29', '2026-07-06'), true);
  assert.equal(week.consecutiveWeeks('2026-06-22', '2026-07-06'), false);
  assert.equal(week.consecutiveWeeks('2026-07-06', '2026-06-29'), false);
  const groups = week.groupConversations(items);
  assert.deepEqual(groups.map(group => group.items.map(item => item.id)), [[1, 2], [0]]);
  assert.equal(items[0].duration, '6 sec');
});

test('recording controls on a different tab stop or retry the same clip without starting another', async () => {
  let stops = 0;
  const control = { isRecording: true, async stopRecording() { stops++; } };
  let focused = false;
  const { RecordingBar } = load('components/RecordingBar.tsx', {
    'expo-router': { useIsFocused: () => focused, useRouter: () => ({}), useSegments: () => ['(tabs)', 'insights'] },
    react: React, 'react-native': { View: 'View', Pressable: 'Pressable', StyleSheet: { create: value => value } },
    '@/components/Typography': { Body: 'Body' }, '@/theme/tokens': { colors: {}, fonts: {} },
    '@/hooks/useRecordAudio': { useRecordAudio: () => control, RecordingTime: 'RecordingTime' },
  });
  assert.equal(RecordingBar(), null);
  focused = true;
  assert.match(JSON.stringify(RecordingBar()), /Recording · /);
  assert.equal(RecordingBar().props.children[0].props.accessibilityLabel, 'Recording. Return to recorder');
  control.isRecordingPaused = true;
  assert.equal(RecordingBar().props.children[0].props.accessibilityLabel, 'Microphone interrupted. Return to recorder');
  assert.doesNotMatch(JSON.stringify(RecordingBar()), /RecordingTime/);
  control.isRecordingPaused = false;
  RecordingBar().props.children[1].props.onPress();
  assert.equal(stops, 1);
  control.isRecording = false;
  control.isSavingRecording = true;
  assert.equal(RecordingBar().props.children[1], null);
  control.isSavingRecording = false;
  control.hasUnsavedRecording = true;
  assert.match(JSON.stringify(RecordingBar()), /Save again/);
  control.hasUnsavedRecording = false;
  assert.equal(RecordingBar(), null);
});

test('a stalled analysis yields the local queue without losing its audio', async () => {
  let elapsed = 0;
  let closed = false;
  const client = load('api/client.ts', {
    '@/api/http': http,
    '@/storage/audioSource': { openAudioSource: async () => ({ size: 10, close() { closed = true; } }) },
  }, undefined, {
    Date: { now: () => elapsed },
    fetch: async () => Response.json({ status: 'processing', progress: 25 }),
    setTimeout: (fn, ms) => {
      if (ms === 5000) { elapsed += 600000; return setTimeout(fn, 0); }
      return setTimeout(fn, ms);
    },
  });
  await assert.rejects(client.uploadSession('test', { uri: 'file://saved' }, { recordingId: 'stable' }),
    error => error.status === 503 && error.retryOthers && /check again/.test(error.message));
  assert.ok(closed);
});

test('native PKCE supports incomplete runtimes and refuses an unavailable digest without breaking launch', async () => {
  const expo = {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    getRandomValues: target => target.fill(23),
    digest: (name, bytes) => crypto.subtle.digest(name, bytes),
  };
  const install = (target, OS = 'ios') => load('api/pkce.ts', {
    'expo-crypto': expo, 'react-native': { Platform: { OS } },
  }, undefined, { globalThis: target }).requirePkce;
  for (const runtime of [{}, { crypto: {} }, { crypto: { subtle: {} } }]) {
    install(runtime)();
    const values = new Uint32Array(56);
    assert.equal(runtime.crypto.getRandomValues(values), values);
    assert.ok(values.every(n => n === 23));
    const bytes = new TextEncoder().encode('test verifier');
    assert.deepEqual(await runtime.crypto.subtle.digest({ name: 'SHA-256' }, bytes), await crypto.subtle.digest('SHA-256', bytes));
    await assert.rejects(runtime.crypto.subtle.digest('other', bytes));
  }
  const builtIn = Object.freeze({ getRandomValues() {}, subtle: { digest() {} } });
  const runtime = { crypto: builtIn };
  install(runtime)();
  assert.equal(runtime.crypto.getRandomValues, builtIn.getRandomValues);
  assert.equal(runtime.crypto.subtle.digest, builtIn.subtle.digest);
  assert.throws(install({ crypto: Object.freeze({}) }), { code: 'pkce_unavailable' });
  assert.throws(install({}, 'web'), { code: 'pkce_unavailable' });
});

test('the installed Supabase client sends an S256 challenge from the native adapter', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { webcrypto, createHash } = await import('node:crypto');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const storage = new Map();
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
    const { requirePkce } = load('api/pkce.ts', {
      'react-native': { Platform: { OS: 'android' } },
      'expo-crypto': { CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
        getRandomValues: bytes => webcrypto.getRandomValues(bytes),
        digest: (name, bytes) => webcrypto.subtle.digest(name, bytes) },
    });
    requirePkce();
    const client = createClient('https://fixture.example.org', 'fixture', {
      auth: { flowType: 'pkce', autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'fixture',
        storage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) } },
      global: { fetch() { throw new Error('Unexpected network request'); } },
    });
    const { data, error } = await client.auth.signInWithOAuth({ provider: 'google', options: { skipBrowserRedirect: true } });
    assert.ifError(error);
    const verifier = JSON.parse(storage.get('fixture-code-verifier'));
    const params = new URL(data.url).searchParams;
    assert.equal(params.get('code_challenge_method'), 's256');
    assert.equal(params.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
    assert.ok(!data.url.includes(verifier));
  } finally {
    if (original) Object.defineProperty(globalThis, 'crypto', original);
    else delete globalThis.crypto;
  }
});

test('history pages retry, de-duplicate and never replace a newer refresh', async () => {
  const state = hooks();
  const row = id => ({ id, observation: 'Asked a question.', stats: { metadata: {}, sessionDurationMinutes: 1 } });
  let data = [row('a'), row('b')];
  const calls = [];
  const { useDebriefs } = load('hooks/useDebriefs.ts', {
    react: { ...state.react, useMemo: fn => fn() }, '@/auth/AuthContext': auth,
    '@/api/client': { HISTORY_PAGE_SIZE: 2, fetchDebriefs: (_, offset) => new Promise((resolve, reject) => {
      calls.push({ offset, resolve, reject });
    }) },
    '@/utils/timeFormat': { formatConversationWhen: () => '', formatDuration: () => '' },
    '@/utils/talkListen': { talkListenPercent: () => 40 },
    './useAuthedFetch': { useAuthedFetch: () => ({ data, setData: fn => { data = fn(data); } }) },
  });
  const render = () => state.render(useDebriefs);
  const page = render().loadMore();
  await render().loadMore();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].offset, 2);
  calls[0].reject(new Error('offline'));
  await page;
  assert.equal(render().pageError, true);
  const retry = render().loadMore();
  calls[1].resolve([row('b'), row('c')]);
  await retry;
  assert.equal(render().pageError, false);
  assert.deepEqual(data.map(item => item.id), ['a', 'b', 'c']);
  const late = render().loadMore();
  assert.equal(calls[2].offset, 3);
  data = [row('new'), row('a')];
  calls[2].resolve([row('stale')]);
  await late;
  assert.deepEqual(data.map(item => item.id), ['new', 'a']);
  const last = render().loadMore();
  calls[3].resolve([row('b')]);
  await last;
  assert.equal(render().hasMore, false);
});

test('account exports distinguish completed receipts from retryable audio on old and current APIs', async () => {
  const pending = { id: 'later', status: 'failed' };
  const receipt = { id: 'finished', status: 'completed' };
  for (const data of [
    { pending_recordings: [pending, receipt] },
    { pending_recordings: [pending], completed_upload_receipts: [receipt] },
  ]) {
    const client = load('api/client.ts', { '@/api/http': http, '@/storage/audioSource': {} }, undefined, {
      fetch: async () => Response.json({ ...data, debriefs: [], settings: {}, profile: {} }),
    });
    const result = await client.exportAccountData('fixture');
    assert.deepEqual(result.pendingRecordings, [pending]);
    assert.deepEqual(result.completedUploadReceipts, [receipt]);
  }
});

test('the iPhone walkthrough uses the active conversation and the actual Reflect client', async () => {
  const { respond } = fixture.fixtures(Date.parse('2027-01-04T21:00:00Z'));
  const history = await (await respond(fixture.API + '/debriefs')).json();
  const { STARTER_PROMPTS } = load('data/reflect.ts', {});
  const client = load('api/client.ts', {
    '@/api/http': { ...http, endpoint: path => fixture.API + path }, '@/storage/audioSource': {},
  }, undefined, { fetch: respond });
  const prompt = STARTER_PROMPTS.find(value => value === 'Help me practice a follow-up');
  const reply = await client.sendReflection('fixture', { conversationId: history[0].id, prompt, messages: [] });
  assert.match(reply.reply, /Stay with that moment/);
  await assert.rejects(client.sendReflection('fixture', { conversationId: history[1].id, prompt, messages: [] }));
});

test('weekly coaching fails safely on older servers and never retries against the latest debrief', async () => {
  const requests = [];
  const client = load('api/client.ts', { '@/api/http': http, '@/storage/audioSource': {} }, undefined, {
    fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      return Response.json({ detail: 'Not Found' }, { status: 404 });
    },
  });
  await assert.rejects(client.sendReflection('fixture', {
    weekKey: '2026-06-29', prompt: 'What stands out?', messages: [],
  }), /Weekly coaching is unavailable/);
  assert.deepEqual(requests, [{
    url: 'http://test.invalid/reflect/week/2026-06-29', body: { prompt: 'What stands out?', messages: [] },
  }]);
});

test('failed account cleanup retries on next launch, restricted to the confirmed deleted owner', async () => {
  const owner = '00000000-0000-4000-9000-000000000001';
  const keys = new Set(['other-data', '@mirra/deleted-owner/..']);
  const calls = [];
  let diskError = true;
  const cleanup = load('storage/deletedAccount.ts', {
    '@react-native-async-storage/async-storage': {
      setItem: async key => keys.add(key), removeItem: async key => keys.delete(key), getAllKeys: async () => [...keys],
    },
    '@/storage/pendingRecordings': { clearPendingRecordings: async id => { calls.push(id); if (diskError) throw Error(); } },
    '@/privacy/aiConsent': { withdrawAIConsent: async id => calls.push('consent:' + id) },
  });
  assert.equal(await cleanup.cleanDeletedAccount(owner), false);
  diskError = false;
  await cleanup.resumeDeletedAccountCleanup();
  await cleanup.resumeDeletedAccountCleanup();
  assert.deepEqual(calls, [owner, 'consent:' + owner, owner, 'consent:' + owner]);
  assert.equal(keys.size, 2);
});
