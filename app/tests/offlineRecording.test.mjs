import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import ts from 'typescript';
import React from 'react';

function load(file, dependencies, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const module = { exports: {} };
  let networkModule;
  new Function('require', 'module', 'exports', ...Object.keys(globals), outputText)(name => {
    if (name === '@/privacy/aiConsent') return { onAIConsentChange: () => () => {}, ...dependencies[name] };
    if (name === '@/utils/iphoneNetwork') return networkModule ??= dependencies[name] ?? load('utils/iphoneNetwork.ts', dependencies);
    if (name === '@/auth/webCallback') return load('auth/webCallback.ts', {});
    if (name === '@/storage/deletedAccount') {
      return dependencies[name] ?? { resumeDeletedAccountCleanup: async () => {} };
    }
    if (name === '@/config/distribution') return dependencies[name] ?? { iosRelease: false };
    if (name === '@/config/recording') return load('config/recording.ts', {});
    assert.ok(name in dependencies, `Missing dependency ${name}`);
    return dependencies[name];
  }, module, module.exports, ...Object.values(globals));
  return module.exports;
}

function hooks() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  return {
    react: { ...React,
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
        return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
      },
      useRef(initial) { return slots[cursor++] ??= { current: initial }; },
      useEffect(callback, deps) {
        const i = cursor++;
        if (!slots[i] || deps.some((dep, n) => dep !== slots[i].deps[n])) {
          effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: callback() }; });
        }
      },
      useCallback: callback => callback,
      useMemo: callback => callback(),
    },
    render(callback) { cursor = 0; const result = callback(); const run = effects; effects = []; run.forEach(effect => effect()); return result; },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
  };
}

const http = load('api/http.ts', { '@/config/env': { env: { backendUrl: 'http://test.invalid' } } });
async function until(check) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 5)); }
  assert.fail('Timed out waiting for recovery');
}

function queueHarness(upload, initialRows, privacy = {}) {
  const state = hooks();
  const controls = { now: 0, account: 'owner', token: 'fresh-token', scans: 0, foreground() {}, timers: new Map(), network: null,
    tick() {
      for (const [callback, at] of this.timers) if (at <= this.now) { this.timers.delete(callback); callback(); }
    },
  };
  let rows = initialRows ?? [{ id: 'clip', userId: 'owner', seconds: 0, title: 'Imported meeting',
    startedAt: '2026-09-18T00:00:00Z', audio: { uri: 'file:///original', name: 'clip.webm', type: 'audio/webm' } }];
  const { usePendingRecordings } = load('hooks/usePendingRecordings.ts', {
    react: state.react,
    'react-native': { Platform: { OS: 'ios' }, AppState: { currentState: 'active',
      addEventListener: (_, callback) => { controls.foreground = callback; return { remove() {} }; },
    } },
    'expo-network': { addNetworkStateListener(callback) {
      controls.network = callback;
      return { remove() { controls.network = null; } };
    } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: controls.account } }) },
    '@/api/supabase': { supabase: { auth: { getSession: async () => ({ data: {
      session: { user: { id: controls.account }, access_token: controls.token },
    } }) } } },
    '@/privacy/aiConsent': { hasAIConsent: async () => true, ...privacy }, '@/api/http': http,
    '@/utils/audioDuration': { getAudioDuration: async () => {
      controls.probes = (controls.probes ?? 0) + 1;
      return controls.probe ? controls.probe() : 12;
    } },
    '@/storage/pendingRecordings': {
      listPendingRecordings: async owner => { controls.scans++; return rows.filter(row => row.userId === owner); },
      async savePendingRecording(row) {
        const saved = { ...row, needsRecovery: false };
        rows = rows.filter(item => item.id !== row.id);
        rows.push(saved);
        return saved;
      },
      readPendingAudio: async row => row.audio, releasePendingAudio() {}, markRecording: async () => { if (controls.diskFull) throw Error('Storage full'); },
      async removePendingRecording(row) { rows = rows.filter(item => item.id !== row.id); },
    },
    '@/api/client': { uploadSession: upload, discardRecording: async () => { if (controls.discardOffline) throw Error('Offline'); } },
  }, {
    Date: class extends Date { static now() { return controls.now; } },
    setInterval() { assert.fail('The upload queue must not poll'); },
    setTimeout(callback, ms) { controls.timers.set(callback, controls.now + ms); return callback; },
    clearTimeout(id) { controls.timers.delete(id); },
  });
  return { controls, rows: () => rows, render: () => state.render(usePendingRecordings), unmount: state.unmount };
}

test('discard aborts active processing, keeps audio on deletion failure and removes it only after server acknowledgement', async () => {
  const state = hooks();
  let rows = [{ id: 'long', userId: 'owner', seconds: 7200, audio: { uri: 'file://long' } }];
  let uploading = false;
  let aborted = false;
  let failDeletion = true;
  let acknowledge;
  const { usePendingRecordings } = load('hooks/usePendingRecordings.ts', {
    react: state.react,
    'react-native': { Platform: { OS: 'ios' }, AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) },
    '@/api/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'owner' }, access_token: 'fresh' } } }) } } },
    '@/privacy/aiConsent': { hasAIConsent: async () => true }, '@/api/http': http,
    '@/storage/pendingRecordings': {
      listPendingRecordings: async () => [...rows], readPendingAudio: async row => row.audio, releasePendingAudio() {},
      async markRecording(row, action) {
        assert.equal(action, 'discard');
        rows = rows.map(item => item.id === row.id ? { ...item, discardRequested: true } : item);
      },
      async removePendingRecording(row) { rows = rows.filter(item => item.id !== row.id); },
    },
    '@/api/client': {
      uploadSession(_, __, ___, signal) {
        uploading = true;
        return new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(Error('paused')); }, { once: true }));
      },
      async discardRecording(token, id) {
        assert.equal(token, 'fresh'); assert.equal(id, 'long');
        if (failDeletion) throw Error('Offline');
        await new Promise(resolve => { acknowledge = resolve; });
      },
    },
  }, { setInterval: () => 1, clearInterval() {} });
  const render = () => state.render(usePendingRecordings);
  try {
    render(); await until(() => uploading);
    await render().discard(rows[0]);
    assert.equal(aborted, true);
    assert.equal(rows.length, 1);
    assert.match(render().queueError, /Deletion pending/);
    assert.equal(rows[0].discardRequested, true);
    failDeletion = false;
    const discard = render().discard(rows[0]);
    await until(() => acknowledge);
    assert.equal(rows.length, 1);
    acknowledge(); await discard;
    assert.equal(rows.length, 0);
    assert.equal(render().latestDebrief, null);
  } finally { state.unmount(); }
});

test('durable native queue survives restart, isolates accounts, serializes reconnect uploads and deletes only acknowledged audio', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'mirra-recording-test-'));
  const disk = {
    documentDirectory: root.replaceAll('\\', '/') + '/',
    makeDirectoryAsync: path => fs.mkdir(path, { recursive: true }),
    copyAsync: ({ from, to }) => fs.copyFile(from, to),
    writeAsStringAsync: (path, text) => fs.writeFile(path, text),
    moveAsync: ({ from, to }) => fs.rename(from, to),
    readAsStringAsync: path => fs.readFile(path, 'utf8'),
    readDirectoryAsync: path => fs.readdir(path),
    async getInfoAsync(path) { try { await fs.stat(path); return { exists: true }; } catch { return { exists: false }; } },
    async deleteAsync(path) {
      assert.ok(resolve(path).startsWith(resolve(root) + sep));
      await fs.rm(path, { recursive: true, force: true });
    },
  };
  const storage = () => load('storage/pendingRecordings.ts', { 'expo-file-system/legacy': disk });
  const source = join(root, 'capture.m4a');
  await fs.writeFile(source, 'actual saved audio bytes');
  const clip = (id, userId = 'owner') => ({ id, userId, startedAt: '2026-09-13T12:00:00Z', seconds: 7.5,
    audio: { uri: source, name: 'recording.m4a', type: 'audio/mp4' } });
  let mounted;
  try {
    await storage().savePendingRecording(clip('one'));
    await storage().savePendingRecording(clip('two'));
    await storage().savePendingRecording(clip('private', 'other'));
    await fs.unlink(source); // Temporary recording cache is gone after restart.
    const uploads = [];
    let offline = true;
    let releaseUpload;
    let releaseLast;
    let account = 'owner';
    let sessionAccount = 'owner';
    let foreground;
    function mount() {
      const state = hooks();
      const { usePendingRecordings } = load('hooks/usePendingRecordings.ts', {
        react: state.react, 'react-native': { Platform: { OS: 'ios' }, AppState: {
          currentState: 'active', addEventListener: (_, callback) => { foreground = callback; return { remove() {} }; },
        } },
        '@/auth/AuthContext': { useAuth: () => ({ user: { id: account }, accessToken: 'expired-token' }) },
        '@/api/supabase': { supabase: { auth: { getSession: async () => ({ data: {
          session: { user: { id: sessionAccount }, access_token: 'refreshed-token' },
        } }) } } },
        '@/privacy/aiConsent': { hasAIConsent: async () => true },
        '@/api/http': http, '@/storage/pendingRecordings': storage(),
        '@/api/client': { async uploadSession(token, audio, metadata) {
          uploads.push({ token, metadata });
          assert.equal(await fs.readFile(audio.uri, 'utf8'), 'actual saved audio bytes');
          if (offline) throw new TypeError('Network request failed');
          if (metadata.recordingId === 'one') await new Promise(r => { releaseUpload = r; });
          if (metadata.recordingId === 'three') await new Promise(r => { releaseLast = r; });
          return { debrief: { id: metadata.recordingId } };
        } },
      });
      const render = () => state.render(usePendingRecordings);
      render();
      return { render, unmount: state.unmount };
    }
    mounted = mount();
    await until(() => mounted.render().pendingRecordings[0]?.error);
    assert.equal((await storage().listPendingRecordings('owner')).length, 2);
    const originalRequest = uploads[0];
    mounted.unmount();

    account = 'other'; sessionAccount = 'other';
    mounted = mount();
    await until(() => mounted.render().pendingRecordings[0]?.error);
    assert.deepEqual(mounted.render().pendingRecordings.map(row => row.id), ['private']);
    mounted.unmount();

    account = 'owner'; // A mismatched refreshed session must never receive this owner's audio.
    mounted = mount();
    await until(() => mounted.render().pendingRecordings.length === 2);
    const attempts = uploads.length;
    foreground('background');
    foreground('active');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(uploads.length, attempts);
    sessionAccount = 'owner'; offline = false;
    foreground('background');
    foreground('active');
    await until(() => releaseUpload);
    foreground('active');
    assert.equal((await storage().listPendingRecordings('owner')).length, 2);
    assert.equal(uploads.length, attempts + 1);
    assert.deepEqual(uploads.at(-1), originalRequest);
    await mounted.render().enqueue({ ...(await storage().listPendingRecordings('owner'))[0], id: 'three' });
    assert.equal(mounted.render().pendingRecordings.length, 3, 'New saved clips must appear while an earlier upload is running');
    releaseUpload();
    // Hold the last acknowledgement so the test never races a manifest deletion.
    await until(() => releaseLast);
    assert.equal(mounted.render().latestDebrief?.id, 'two');
    assert.deepEqual((await storage().listPendingRecordings('owner')).map(row => row.id), ['three']);
    releaseLast();
    await until(() => mounted.render().latestDebrief?.id === 'three');
    assert.deepEqual(await storage().listPendingRecordings('owner'), []);
    assert.deepEqual(uploads.slice(-3).map(row => row.metadata.recordingId), ['one', 'two', 'three']);
    assert.equal((await storage().listPendingRecordings('other')).length, 1);
    assert.equal(uploads.at(-1).token, 'refreshed-token');
  } finally {
    mounted?.unmount();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'mirra-recording-test-'));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('expired cached sign-in opens offline and a later sign-out wins over initialization', async () => {
  const state = hooks();
  const cached = { user: { id: 'owner' }, access_token: 'expired', refresh_token: 'refresh', expires_at: 1 };
  let finishSession;
  let authEvent;
  const { AuthProvider } = load('auth/AuthContext.tsx', {
    react: state.react, 'react-native': { Platform: { OS: 'ios' }, AppState: {
      currentState: 'active', addEventListener: () => ({ remove() {} }),
    }, Linking: {
      getInitialURL: async () => null, addEventListener: () => ({ remove() {} }),
    } },
    '@react-native-async-storage/async-storage': { getItem: async key => key === 'test' ? JSON.stringify(cached) : null, removeItem: async () => {} },
    'expo-auth-session': {}, 'expo-auth-session/build/QueryParams': {},
    'expo-web-browser': { maybeCompleteAuthSession() {} }, '@/api/auth': {}, '@/api/pkce': { requirePkce() {} },
    '@/api/supabase': { authStorageKey: 'test', supabase: { auth: {
      getSession: () => new Promise(r => { finishSession = r; }),
      onAuthStateChange: callback => { authEvent = callback; return { data: { subscription: { unsubscribe() {} } } }; },
    } } },
  });
  const render = () => state.render(() => AuthProvider({ children: null })).props.value;
  render();
  await until(() => !render().initializing);
  assert.equal(render().user.id, 'owner');
  authEvent('INITIAL_SESSION', null);
  finishSession({ data: { session: null }, error: new TypeError('Network request failed') });
  await new Promise(r => setImmediate(r));
  assert.equal(render().user.id, 'owner');
  authEvent('SIGNED_OUT', null);
  assert.equal(render().session, null);
  state.unmount();
});


test('queued recordings wait for consent and remain saved when consent is withdrawn during preparation or between uploads', async () => {
  const state = hooks();
  const choices = new Map();
  const dialogs = [];
  const privacy = load('privacy/aiConsent.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async key => choices.get(key) ?? null,
      setItem: async (key, value) => { choices.set(key, value); },
      removeItem: async key => { choices.delete(key); },
    },
    'react-native': { Platform: { OS: 'ios' }, Alert: {
      alert: (_, __, buttons) => dialogs.push(buttons),
    } },
  });
  let rows = ['one', 'two'].map(id => ({ id, userId: 'owner', seconds: 5,
    startedAt: '2026-09-13T12:00:00Z', audio: { uri: `file:///${id}.m4a`, name: `${id}.m4a`, type: 'audio/mp4' } }));
  const uploads = [];
  let withdrawOnRead = true;
  let released = 0;
  const { usePendingRecordings } = load('hooks/usePendingRecordings.ts', {
    react: state.react,
    'react-native': { Platform: { OS: 'ios' }, AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) },
    '@/api/supabase': { supabase: { auth: { getSession: async () => ({ data: {
      session: { user: { id: 'owner' }, access_token: 'token' },
    } }) } } },
    '@/privacy/aiConsent': privacy, '@/api/http': http,
    '@/storage/pendingRecordings': {
      listPendingRecordings: async () => [...rows],
      async readPendingAudio(row) {
        if (withdrawOnRead) { withdrawOnRead = false; await privacy.withdrawAIConsent('owner'); }
        return row.audio;
      },
      releasePendingAudio() { released++; },
      async removePendingRecording(row) { rows = rows.filter(item => item.id !== row.id); },
    },
    '@/api/client': { async uploadSession(_, audio, metadata) {
      uploads.push(metadata.recordingId);
      if (metadata.recordingId === 'one') await privacy.withdrawAIConsent('owner');
      return { debrief: { id: metadata.recordingId } };
    } },
  }, { setTimeout() { assert.fail('A privacy decision should not schedule retries'); } });
  const render = () => state.render(usePendingRecordings);
  async function choose(allow) {
    const action = render().resumeUploads();
    const count = dialogs.length;
    await until(() => dialogs.length > count);
    dialogs.at(-1)[allow ? 1 : 0].onPress();
    await action;
  }
  try {
    render();
    await until(() => render().needsAIConsent);
    assert.equal(dialogs.length, 0, 'Automatic retries must not open consent dialogs');
    assert.equal(uploads.length, 0);
    assert.equal(rows.length, 2);
    await choose(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(uploads.length, 0);
    assert.equal(dialogs.length, 1);

    await choose(true);
    await until(() => released === 1 && render().needsAIConsent);
    assert.equal(uploads.length, 0, 'Withdrawing while loading audio must prevent the request');
    assert.equal(rows.length, 2);
    await choose(true);
    await until(() => uploads.length === 1 && render().needsAIConsent);
    assert.deepEqual(rows.map(row => row.id), ['two']);
    assert.equal(dialogs.length, 3, 'Withdrawal pauses remaining uploads without prompting');
    await choose(true);
    await until(() => rows.length === 0);
    assert.deepEqual(uploads, ['one', 'two']);
  } finally {
    state.unmount();
  }
});
test('401 refresh retry and an account switch abort preserve the original account queue', async () => {
  const requests = [];
  let aborts = 0;
  const queue = queueHarness(async (token, audio, metadata, signal) => {
    requests.push({ token, metadata });
    if (requests.length === 1) throw new http.ApiError('Expired token', 401);
    if (requests.length === 2) return new Promise((_, reject) => {
      signal.addEventListener('abort', () => { aborts++; reject(new Error('Aborted')); });
    });
    return { debrief: { id: metadata.recordingId } };
  });
  try {
    queue.render();
    await until(() => queue.render().pendingRecordings[0]?.error === 'Expired token');
    queue.controls.token = 'refreshed-token';
    queue.controls.now += 15_000;
    queue.controls.tick();
    await until(() => requests.length === 2);
    assert.equal(requests[1].token, 'refreshed-token');
    queue.controls.account = 'other';
    queue.controls.token = 'other-account-token';
    queue.render();
    await until(() => aborts === 1);
    assert.equal(queue.render().pendingRecordings.length, 0);
    assert.equal(queue.rows().length, 1);
    queue.controls.tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 2);
    queue.controls.account = 'owner';
    queue.controls.token = 'owner-returned-token';
    queue.render();
    queue.controls.tick();
    await until(() => queue.rows().length === 0);
    assert.equal(requests.at(-1).token, 'owner-returned-token');
    assert.ok(requests.every(request => request.token !== 'other-account-token'));
  } finally {
    queue.unmount();
  }
});


test('cold-start drafts stay private and idle until the owner chooses recovery, including after an account switch', async () => {
  const draft = { id: 'interruption', userId: 'owner', needsRecovery: true, seconds: 0, audio: { uri: 'file:///recording.m4a' } };
  let resolveProbe;
  const uploads = [];
  const queue = queueHarness(async (_, __, metadata) => {
    uploads.push(metadata);
    return { debrief: { id: 'ready' } };
  }, [draft]);
  const { controls, render } = queue;
  try {
    render();
    await until(() => render().pendingRecordings.length === 1);
    const scans = controls.scans;
    controls.foreground('background');
    controls.foreground('active');
    controls.tick();
    assert.equal(controls.scans, scans);
    assert.equal(controls.probes, undefined);
    assert.equal(controls.network, null);
    assert.equal(controls.timers.size, 0);
    assert.equal(uploads.length, 0);
    controls.probe = () => new Promise(resolve => { resolveProbe = resolve; });
    const old = render();
    const recovery = old.recoverRecording(draft);
    await old.recoverRecording(draft);
    assert.equal(controls.probes, 1);
    controls.account = 'other';
    render();
    resolveProbe(12);
    await recovery;
    await old.discard(draft);
    assert.equal(render().pendingRecordings.length, 0);
    assert.equal(queue.rows()[0].needsRecovery, true);
    controls.account = 'owner';
    render();
    await until(() => render().pendingRecordings.length === 1);
    controls.probe = async () => { throw new Error('no playable audio'); };
    await render().recoverRecording(draft);
    assert.match(render().pendingRecordings[0].error, /still here/);
    assert.equal(uploads.length, 0);
    controls.probe = null;
    await render().recoverRecording(draft);
    await until(() => queue.rows().length === 0);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].recordingId, draft.id);
    assert.equal(uploads[0].clientDurationSeconds, 12);
  } finally { queue.unmount(); }
});

test('an unrecovered draft can be discarded offline without contacting the server', async () => {
  const draft = { id: 'local', userId: 'owner', needsRecovery: true, audio: { uri: 'file:///local' } };
  const queue = queueHarness(() => assert.fail('No upload'), [draft]);
  try {
    queue.controls.discardOffline = true;
    queue.render();
    await until(() => queue.render().pendingRecordings.length === 1);
    await queue.render().discard(draft);
    assert.equal(queue.rows().length, 0);
    assert.equal(queue.controls.timers.size, 0);
    assert.equal(queue.controls.probes, undefined);
  } finally { queue.unmount(); }
});

test('native save failures preserve source bytes; restart recovers a temporary manifest and legacy filenames', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'mirra-storage-reliability-'));
  const cache = join(root, 'cache');
  await fs.mkdir(cache);
  const source = join(cache, 'original.m4a');
  let failAt;
  const disk = {
    documentDirectory: `${root}/`, cacheDirectory: cache + sep,
    makeDirectoryAsync: path => fs.mkdir(path, { recursive: true }),
    async copyAsync({ from, to }) { if (failAt === 'copy') throw new Error('Storage full'); await fs.copyFile(from, to); },
    async writeAsStringAsync(path, text) { if (failAt === 'write') throw new Error('Storage full'); await fs.writeFile(path, text); },
    async moveAsync({ from, to }) { if (failAt === 'move') throw new Error('Storage full'); await fs.rename(from, to); },
    readAsStringAsync: path => fs.readFile(path, 'utf8'), readDirectoryAsync: path => fs.readdir(path),
    async getInfoAsync(path) {
      return fs.stat(path).then(s => ({ exists: true, size: s.size, isDirectory: s.isDirectory() }), () => ({ exists: false }));
    },
    deleteAsync: path => fs.rm(path, { recursive: true, force: true }),
  };
  const storage = () => load('storage/pendingRecordings.ts', { 'expo-file-system/legacy': disk });
  const clip = id => ({ id, userId: 'owner', startedAt: '2026-09-18T00:00:00Z', seconds: 4,
    audio: { uri: source, name: '../recording.json', type: 'audio/mp4' } });
  try {
    const userId = '00000000-0000-4000-8000-000000000001';
    const owner = storage();
    const direct = { ...clip('direct'), userId };
    await assert.rejects(owner.reserveIPhoneCapture({ ...direct, id: '../other' }), /identity/);
    failAt = 'write';
    await assert.rejects(owner.reserveIPhoneCapture(direct), /Storage full/);
    failAt = undefined;
    const first = owner.reserveIPhoneCapture(direct);
    await assert.rejects(owner.reserveIPhoneCapture(direct), /already in use/);
    const reservation = await first;
    await fs.writeFile(reservation.uri, 'interrupted audio');
    assert.deepEqual(await owner.listPendingRecordings(userId), [], 'A live capture is never uploaded');
    await assert.rejects(owner.reserveIPhoneCapture(direct), /already in use/);
    const restartedOwner = storage();
    const [interrupted] = await restartedOwner.listPendingRecordings(userId);
    assert.equal(interrupted.needsRecovery, true);
    assert.equal(interrupted.audio.uri, reservation.uri);
    assert.deepEqual(await restartedOwner.listPendingRecordings('other'), []);
    await assert.rejects(restartedOwner.readPendingAudio(interrupted), /Recover/);
    failAt = 'write';
    await assert.rejects(restartedOwner.savePendingRecording(interrupted), /Storage full/);
    assert.equal(await fs.readFile(reservation.uri, 'utf8'), 'interrupted audio');
    failAt = 'copy';
    const recoveredDirect = await restartedOwner.savePendingRecording({ ...interrupted, seconds: 8 });
    assert.equal(recoveredDirect.audio.uri, reservation.uri, 'No second copy of a long native recording');
    assert.equal(recoveredDirect.needsRecovery, undefined);
    await assert.rejects(restartedOwner.savePendingRecording(interrupted), /no longer awaiting/);
    await assert.rejects(restartedOwner.removePendingRecording(interrupted), /already recovered/);
    assert.equal((await storage().listPendingRecordings(userId))[0].seconds, 8);
    const next = { ...direct, id: 'next' };
    const final = await restartedOwner.reserveIPhoneCapture(next);
    await fs.writeFile(final.uri, 'finished audio');
    await restartedOwner.savePendingRecording({ ...next, audio: { ...next.audio, uri: final.uri } });
    assert.equal((await storage().listPendingRecordings(userId)).length, 2);
    const unused = await restartedOwner.reserveIPhoneCapture({ ...direct, id: 'unused' });
    await unused.abandon(false);
    assert.equal((await storage().listPendingRecordings(userId)).length, 2);
    const reset = { ...direct, id: 'reset' };
    const resetFile = await restartedOwner.reserveIPhoneCapture(reset);
    await fs.writeFile(resetFile.uri, 'unverified bytes');
    const unverified = await restartedOwner.savePendingRecording({ ...reset, needsRecovery: true });
    assert.equal(unverified.needsRecovery, true);
    await assert.rejects(fs.access(join(resetFile.uri, '..', 'recording.json')));
    await restartedOwner.reserveIPhoneCapture({ ...direct, id: 'empty' });
    const drafts = await storage().listPendingRecordings(userId);
    assert.equal(drafts.find(row => row.id === 'reset').needsRecovery, true);
    assert.equal(drafts.find(row => row.id === 'empty').missingAudio, true);
    const late = { ...direct, id: 'late' };
    const delayed = await restartedOwner.reserveIPhoneCapture(late);
    await fs.writeFile(delayed.uri, 'late finish');
    await delayed.abandon(true);
    const lateSaved = await restartedOwner.savePendingRecording({ ...late, audio: { ...late.audio, uri: delayed.uri } });
    assert.equal(lateSaved.audio.uri, delayed.uri);
    assert.equal(await fs.readFile(delayed.uri, 'utf8'), 'late finish');
    await restartedOwner.clearPendingRecordings(userId);
    await assert.rejects(fs.access(reservation.uri));
    await assert.rejects(fs.access(final.uri));
    failAt = undefined;
    await fs.writeFile(source, 'original audio');
    for (failAt of ['copy', 'write', 'move']) {
      await assert.rejects(storage().savePendingRecording(clip(failAt)), /Storage full/);
      assert.equal(await fs.readFile(source, 'utf8'), 'original audio');
    }
    const recovered = await storage().listPendingRecordings('owner');
    assert.deepEqual(recovered.map(row => row.id), ['move']);
    assert.equal(await fs.readFile((await storage().readPendingAudio(recovered[0])).uri, 'utf8'), 'original audio');
    failAt = undefined;
    const saved = await storage().savePendingRecording(clip('saved'));
    assert.equal(saved.audio.name, '../recording.json');
    assert.equal(saved.audio.uri, `${root}/pending-recordings/owner/saved/audio`);
    assert.equal(await fs.readFile(saved.audio.uri, 'utf8'), 'original audio');
    await assert.rejects(fs.access(source)); // Only the cache copy is removed after commit.
    const racing = await storage().savePendingRecording({ ...saved, id: 'racing' });
    await storage().markRecording(racing, 'discard');
    await storage().removePendingRecording(racing); // A racing upload acknowledgement.
    await storage().markRecording(recovered[0], 'rejected');
    const restarted = await storage().listPendingRecordings('owner');
    const marker = restarted.find(item => item.id === 'racing');
    assert.equal(marker.discardRequested, true);
    await storage().removePendingRecording(marker);
    assert.ok(!(await storage().listPendingRecordings('owner')).some(item => item.id === 'racing'));
    assert.equal(restarted.find(item => item.id === 'move').rejected, true);
    const folder = `${root}/pending-recordings/owner/saved`;
    await fs.rename(saved.audio.uri, `${folder}/legacy.m4a`);
    await fs.writeFile(`${folder}/recording.json`, JSON.stringify({ ...saved,
      audio: { ...saved.audio, name: 'legacy.m4a', uri: 'file:///previous-ios-container/legacy.m4a' },
    }));
    const restored = (await storage().listPendingRecordings('owner')).find(row => row.id === 'saved');
    assert.equal(await fs.readFile(restored.audio.uri, 'utf8'), 'original audio');
    await fs.writeFile(`${folder}/recording.json`, JSON.stringify({ ...saved, audio: { ...saved.audio, uri: 'file:///..' } }));
    await assert.rejects(storage().listPendingRecordings('owner'), /Could not read saved recordings/);
    let warning = false;
    const healthy = await storage().listPendingRecordings('owner', () => { warning = true; });
    assert.ok(warning);
    assert.deepEqual(healthy.map(row => row.id), ['move']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('encoder padding in local duration metadata cannot reject an otherwise valid upload', async () => {
  const clip = { id: 'padded', userId: 'owner', seconds: 86400.076, startedAt: '2026-09-18T00:00:00Z',
    audio: { uri: 'file:///padded.mp3', name: 'padded.mp3', type: 'audio/mpeg' } };
  const queue = queueHarness(async (_, __, metadata) => {
    assert.equal(metadata.clientDurationSeconds, 86400);
    return { debrief: { id: 'saved' } };
  }, [clip]);
  try { queue.render(); await until(() => queue.rows().length === 0); }
  finally { queue.unmount(); }
});


test('a restored deletion takes priority without AI consent, even if the original audio is gone', async () => {
  const state = hooks();
  let rows = [{ id: 'bad', userId: 'owner', rejected: true }, { id: 'remove', userId: 'owner', discardRequested: true }];
  const events = [];
  const { usePendingRecordings } = load('hooks/usePendingRecordings.ts', {
    react: state.react,
    'react-native': { Platform: { OS: 'ios' }, AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) },
    '@/api/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'owner' }, access_token: 'fresh' } } }) } } },
    '@/privacy/aiConsent': { hasAIConsent: async () => false }, '@/api/http': http,
    '@/storage/pendingRecordings': {
      listPendingRecordings: async () => [...rows],
      readPendingAudio: async () => { events.push('read'); },
      async removePendingRecording(row) {
        assert.equal(row.discardRequested, true);
        events.push('removed');
        rows = rows.filter(item => item.id !== row.id);
      },
    },
    '@/api/client': {
      uploadSession() { events.push('upload'); },
      async discardRecording(token, id) { events.push([token, id]); },
    },
  }, { setInterval: () => 1, clearInterval() {} });
  try {
    state.render(usePendingRecordings);
    await until(() => rows.length === 1);
    assert.deepEqual(events, [['fresh', 'remove'], 'removed']);
    assert.equal(rows[0].id, 'bad');
  } finally { state.unmount(); }
});

test('compiled iOS reserves before capture, saves a lost finish on foreground and never adopts a different file', async () => {
  for (const scenario of ['locked-finish', 'lost-finish', 'reset', 'wrong-folder', 'withdrawn', 'failed-start']) {
    const state = hooks();
    const owner = '00000000-0000-4000-8000-000000000001';
    const uri = 'file:///Documents/pending-recordings/' + owner + '/clip/recording.m4a';
    const saved = [];
    const calls = [];
    let finish, running = false, prepared = false;
    const appState = { currentState: 'active', addEventListener(_, listener) {
      this.change = value => { this.currentState = value; listener(value); };
      return { remove() {} };
    } };
    const recorder = {
      id: 'capture', mirraCaptureVersion: 1, uri: '',
      async prepareToRecordAsync(options) {
        assert.equal(options.ios.mirraCapture, owner + '/clip');
        assert.equal(options.directory, 'document');
        calls.push('prepare');
        this.uri = scenario === 'wrong-folder' ? 'file:///cache/other.m4a' : uri;
        prepared = true;
      },
      record(options) {
        assert.equal(options.forDuration, 86400);
        calls.push('record');
        if (scenario === 'failed-start') throw new Error('The microphone did not start.');
        running = true;
      },
      async stop() { running = false; prepared = false; calls.push('stop'); },
      get isRecording() { return running; },
      getStatus() {
        if (!running && scenario === 'reset') throw new Error('Native media service reset');
        return { canRecord: prepared, isRecording: running, durationMillis: running ? 1500 : 0 };
      },
    };
    const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
      react: state.react, 'react-native': { Platform: { OS: 'ios' }, AppState: appState },
      '@/auth/AuthContext': { useAuth: () => ({ user: { id: owner } }) }, '@/api/http': http,
      '@/privacy/aiConsent': { hasAIConsent: async () => !prepared || scenario !== 'withdrawn' },
      '@/storage/pendingRecordings': { recordingId: () => 'clip', reserveIPhoneCapture: async clip => {
        assert.equal(clip.userId, owner);
        calls.push('reserve');
        return { uri, async abandon(attempted) { assert.equal(attempted, false); calls.push('abandon'); } };
      } },
      '@/utils/audioDuration': { getAudioDuration: async () => 10 },
      './usePendingRecordings': { usePendingRecordings: () => ({ enqueue: async clip => saved.push(clip) }) },
      'expo-audio': {
        AudioModule: { requestRecordingPermissionsAsync: async () => ({ granted: true }) },
        setAudioModeAsync: async () => {}, setIsAudioActiveAsync: async () => {},
        RecordingPresets: { HIGH_QUALITY: { ios: {} } },
        useAudioRecorder: (_, callback) => { finish ??= callback; return recorder; },
      },
    }, { setInterval: () => 1, clearInterval() {} });
    const render = () => state.render(() => RecordingProvider({ children: null })).props.value;
    try {
      await render().startRecording();
      if (scenario === 'failed-start') {
        assert.deepEqual(calls, ['reserve', 'prepare', 'record', 'stop', 'abandon']);
        assert.equal(saved.length, 0);
        assert.equal(render().isRecording, false);
        continue;
      }
      if (scenario === 'wrong-folder' || scenario === 'withdrawn') {
        assert.deepEqual(calls, ['reserve', 'prepare', 'stop', 'abandon']);
        assert.equal(saved.length, 0);
        assert.equal(render().isRecording, false);
        continue;
      }
      assert.deepEqual(calls, ['reserve', 'prepare', 'record']);
      assert.equal(render().isRecording, true);
      appState.change('background');
      running = false;
      prepared = false;
      const event = { isFinished: true, hasError: true, url: uri, mediaServicesDidReset: scenario === 'reset' };
      if (scenario !== 'lost-finish') finish(event);
      appState.change('active');
      finish(event);
      await until(() => saved.length === 1 && !render().isSavingRecording);
      assert.equal(saved[0].audio.uri, uri);
      assert.equal(saved[0].userId, owner);
      assert.equal(saved[0].seconds, scenario === 'locked-finish' ? 10 : 0);
      assert.equal(!!saved[0].needsRecovery, scenario !== 'locked-finish');
      assert.equal(render().isRecording, false);
    } finally { state.unmount(); }
  }
});

test('the iPhone recorder only samples while visible and saves native finishes while locked', async () => {
  const state = hooks();
  const appState = {
    currentState: 'active',
    addEventListener(_, callback) {
      this.change = next => { this.currentState = next; callback(next); };
      return { remove() {} };
    },
  };
  const intervals = new Set();
  const saved = [];
  const audioSession = [];
  let seconds = 0;
  let reads = 0;
  let listener;
  let recording = false;
  const recorder = {
    uri: 'file:///sample.m4a',
    async prepareToRecordAsync(options) { assert.equal(options.isMeteringEnabled, false); },
    record() { recording = true; },
    async stop() { recording = false; },
    getStatus() { reads++; return { isRecording: recording, durationMillis: seconds * 1000, canRecord: true }; },
    get isRecording() { return recording; },
  };
  const { RecordingProvider } = load('hooks/useRecordAudio.ts', {
    react: state.react, 'react-native': { Platform: { OS: 'ios' }, AppState: appState },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) },
    '@/api/http': http,
    '@/storage/pendingRecordings': { recordingId: () => 'clip' },
    '@/privacy/aiConsent': { hasAIConsent: async () => true, requestAIConsent: async () => true },
    '@/utils/audioDuration': { getAudioDuration: async () => seconds },
    './usePendingRecordings': { usePendingRecordings: () => ({ enqueue: async clip => saved.push(clip) }) },
    'expo-audio': {
      RecordingPresets: { HIGH_QUALITY: {} },
      AudioModule: { requestRecordingPermissionsAsync: async () => ({ granted: true }) },
      setAudioModeAsync: async () => {},
      setIsAudioActiveAsync: async active => { audioSession.push(active); },
      useAudioRecorder: (_, callback) => { listener ??= callback; return recorder; },
    },
  }, {
    setInterval(fn, ms) { assert.equal(ms, 1000); intervals.add(fn); return fn; },
    clearInterval(fn) { intervals.delete(fn); },
  });
  const render = () => state.render(() => RecordingProvider({ children: null })).props.value;
  const advance = value => { seconds = value; intervals.forEach(fn => fn()); };
  try {
    render(); render();
    assert.equal(intervals.size, 0);
    assert.equal(reads, 0);
    await render().startRecording();
    const clock = render().clock;
    let ticks = 0;
    const unsubscribe = clock.subscribe(() => ticks++);
    assert.equal(intervals.size, 1);
    advance(1);
    assert.equal(clock.get(), 1);
    advance(1.5);
    assert.equal(ticks, 1);
    appState.change('inactive');
    appState.change('background');
    const beforeLock = reads;
    advance(7200);
    assert.equal(intervals.size, 0);
    assert.equal(reads, beforeLock);
    assert.equal(recording, true);
    assert.deepEqual(audioSession, []);
    appState.change('active');
    appState.change('active');
    assert.equal(clock.get(), 7200);
    assert.equal(intervals.size, 1);
    unsubscribe();
    appState.change('background');
    advance(7300);
    recording = false;
    listener({ isFinished: true, url: recorder.uri });
    await until(() => audioSession.length === 1);
    assert.deepEqual(audioSession, [false]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].seconds, 7300);
    assert.equal(render().isRecording, false);
    assert.equal(intervals.size, 0);
    await render().startRecording();
    assert.equal(recording, false, 'A delayed start cannot activate the microphone while locked');
    assert.deepEqual(audioSession, [false]);
    appState.currentState = 'active'; // The previous capture has removed its observer.
    seconds = 0;
    await render().startRecording();
    assert.equal(render().isRecording, true);
    recording = false; // A call can land before the first duration sample.
    advance(0);
    assert.equal(render().isRecordingPaused, true);
    assert.equal(intervals.size, 0);
    const pausedReads = reads;
    advance(60);
    assert.equal(reads, pausedReads);
    assert.equal(recording, false);
    await render().stopRecording();
    assert.equal(render().isRecording, false);
    assert.equal(saved.length, 2);
    assert.deepEqual(audioSession, [false, false]);
  } finally { state.unmount(); }
});

test('empty, acknowledged and rejected queues have no recurring scans, network monitors or timers', async () => {
  for (const rows of [[], undefined, [{ id: 'rejected', userId: 'owner', rejected: true }]]) {
    const queue = queueHarness(async () => ({ debrief: { id: 'result' } }), rows);
    try {
      queue.render();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(queue.controls.scans, 1);
      assert.equal(queue.controls.timers.size, 0);
      assert.equal(queue.controls.network, null);
      queue.controls.foreground('background');
      queue.controls.now += 8 * 3600_000;
      queue.controls.tick();
      queue.controls.foreground('active');
      assert.equal(queue.controls.scans, 1);
    } finally { queue.unmount(); }
  }
});

test('iPhone queue backs off, sleeps offline and wakes on a route change', async () => {
  let attempts = 0;
  const queue = queueHarness(async () => {
    if (++attempts < 3) throw new TypeError('Network request failed');
    return { debrief: { id: 'result' } };
  });
  const c = queue.controls;
  try {
    queue.render();
    await until(() => c.timers.size === 1);
    assert.deepEqual([...c.timers.values()], [15_000]);
    c.now = 15_000;
    c.tick();
    await until(() => attempts === 2 && c.timers.size === 1);
    assert.deepEqual([...c.timers.values()], [45_000]);
    c.network({ isConnected: false });
    assert.equal(c.timers.size, 0);
    c.now += 3600_000;
    c.tick();
    assert.equal(attempts, 2);
    c.network({ isConnected: true });
    await until(() => queue.rows().length === 0);
    assert.equal(attempts, 3);
    assert.equal(c.timers.size, 0);
    assert.equal(c.network, null);
  } finally { queue.unmount(); }
});

test('locking during a transfer aborts polling, defers new work and resumes the original ID on unlock', async () => {
  const ids = [];
  let aborted = false;
  const queue = queueHarness(async (_, __, metadata, signal) => {
    ids.push(metadata.recordingId);
    if (ids.length === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => {
      aborted = true;
      reject(Error('Suspended'));
    }));
    return { debrief: { id: metadata.recordingId } };
  });
  const c = queue.controls;
  try {
    queue.render();
    await until(() => ids.length === 1);
    c.foreground('inactive');
    c.foreground('active');
    assert.equal(aborted, false, 'Brief system overlays should not restart a transfer');
    assert.equal(c.scans, 1);
    c.foreground('background');
    await queue.render().enqueue({ ...queue.rows()[0], id: 'later' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(aborted, true);
    assert.equal(c.timers.size, 0);
    assert.equal(c.network, null);
    assert.equal(c.scans, 1);
    assert.equal(queue.rows().length, 2);
    c.foreground('active');
    await until(() => queue.rows().length === 0);
    assert.deepEqual(ids, ['clip', 'clip', 'later']);
    assert.equal(c.timers.size, 0);
  } finally { queue.unmount(); }
});

for (const platform of ['ios', 'web']) test(platform + ' auth schedules one near-expiry check, none when hidden, and renews on return', async () => {
  const state = hooks();
  let now = 1_000_000;
  const timers = new Map();
  let changed;
  let visibility;
  let reads = 0;
  const session = { user: { id: 'owner' }, access_token: 'sample', refresh_token: 'fixture', expires_at: 4600 };
  const { AuthProvider } = load('auth/AuthContext.tsx', {
    react: state.react, 'react-native': { Platform: { OS: platform }, AppState: {
      currentState: 'active', addEventListener(_, fn) { visibility = fn; return { remove() {} }; },
    }, Linking: { getInitialURL: async () => null, addEventListener: () => ({ remove() {} }) } },
    '@react-native-async-storage/async-storage': { getItem: async () => null, removeItem: async () => {} },
    'expo-auth-session': {}, 'expo-auth-session/build/QueryParams': {}, 'expo-web-browser': { maybeCompleteAuthSession() {} },
    '@/api/auth': {}, '@/api/pkce': {}, '@/api/supabase': { authStorageKey: 'sample', supabase: { auth: {
      async getSession() {
        reads++;
        if (reads === 1) return { data: { session } };
        const fresh = { ...session, access_token: 'fresh', expires_at: now / 1000 + 3600 };
        // In a browser another tab may have already exchanged the token.
        if (platform !== 'web') changed('TOKEN_REFRESHED', fresh);
        return { data: { session: fresh } };
      },
      onAuthStateChange(fn) { changed = fn; return { data: { subscription: { unsubscribe() {} } } }; },
    } } },
  }, {
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    setInterval() { assert.fail('No periodic session timer'); },
  });
  const render = () => state.render(() => AuthProvider({ children: null })).props.value;
  try {
    render();
    await until(() => render().accessToken === 'sample');
    assert.deepEqual([...timers.values()], [3540_000]);
    visibility('background');
    now += 7200_000;
    assert.equal(timers.size, 0);
    assert.equal(reads, 1);
    visibility('active');
    assert.deepEqual([...timers.values()], [0]);
    await [...timers.keys()][0]();
    assert.equal(render().accessToken, 'fresh');
    assert.equal(reads, 2);
    assert.deepEqual([...timers.values()], [3540_000]);
    changed('SIGNED_OUT', null);
    assert.equal(render().accessToken, null);
    assert.equal(timers.size, 0);
  } finally { state.unmount(); }
});

test('a pending upload and a late session retry share one iPhone route until the last consumer leaves', async () => {
  const streams = [];
  let removed = 0;
  const { observeIPhoneNetwork } = load('utils/iphoneNetwork.ts', {
    'expo-network': { addNetworkStateListener(fn) { streams.push(fn); return { remove() { removed++; } }; } },
  });
  const upload = [], auth = [];
  const first = observeIPhoneNetwork(route => upload.push(route.isConnected));
  streams[0]({ isConnected: false });
  const later = observeIPhoneNetwork(route => auth.push(route.isConnected));
  await Promise.resolve();
  assert.equal(streams.length, 1);
  assert.deepEqual(auth, [false], 'Session retry sees an already-offline iPhone');
  first.remove();
  assert.equal(removed, 0);
  streams[0]({ isConnected: true });
  assert.deepEqual(auth, [false, true]);
  assert.deepEqual(upload, [false]);
  later.remove();
  later.remove();
  assert.equal(removed, 1);
  const again = observeIPhoneNetwork(route => upload.push(route.isConnected));
  streams[0]({ isConnected: false });
  await Promise.resolve();
  assert.deepEqual(upload, [false], 'A suspended observer cannot feed a new session');
  streams[1]({ isConnected: false });
  const pending = observeIPhoneNetwork(route => auth.push(route.isConnected));
  streams[1]({ isConnected: true });
  await Promise.resolve();
  assert.deepEqual(auth, [false, true, true], 'A late offline replay must not block a newer connection');
  pending.remove();
  again.remove();
  assert.equal(removed, 2);
});

for (const scenario of ['iPhone offline', 'browser offline', 'service outage', 'older iPhone']) {
  test(scenario + ' session renewal avoids idle retry loops and releases the connection listener', async () => {
    const state = hooks();
    const web = scenario === 'browser offline';
    const timers = new Map();
    let visibility, connection, notify;
    let reads = 0;
    let now = 1_000_000;
    let working = false;
    const initial = { user: { id: 'owner' }, access_token: 'valid', expires_at: now / 1000 + 30 * 86400 };
    const browser = { navigator: { onLine: false },
      addEventListener(name, fn) { assert.equal(name, 'online'); connection = fn; },
      removeEventListener(_, fn) { if (connection === fn) connection = undefined; },
    };
    const { AuthProvider } = load('auth/AuthContext.tsx', {
      react: state.react, 'react-native': { Platform: { OS: web ? 'web' : 'ios' },
        AppState: { currentState: 'active', addEventListener(_, fn) { visibility = fn; return { remove() {} }; } },
        Linking: { getInitialURL: async () => null, addEventListener: () => ({ remove() {} }) } },
      'expo-network': { addNetworkStateListener(fn) {
        if (scenario === 'older iPhone') throw Error('No native network module');
        connection = fn;
        fn({ isConnected: scenario === 'service outage' });
        return { remove() { if (connection === fn) connection = undefined; } };
      } },
      '@/storage/deletedAccount': { resumeDeletedAccountCleanup: async () => {}, watchAccountRemoval: () => () => {},
        deletedInThisSession: () => false },
      '@react-native-async-storage/async-storage': { getItem: async () => null, removeItem: async () => {} },
      'expo-auth-session': {}, 'expo-auth-session/build/QueryParams': {}, 'expo-web-browser': { maybeCompleteAuthSession() {} },
      '@/api/auth': {}, '@/api/pkce': {}, '@/api/supabase': { authStorageKey: 'sample', supabase: { auth: {
        async getSession() {
          if (++reads === 1) return { data: { session: initial } };
          if (!working) return { data: { session: null }, error: Error('Temporary failure') };
          return { data: { session: { ...initial, access_token: 'renewed', expires_at: now / 1000 + 3600 } } };
        },
        onAuthStateChange(fn) { notify = fn; return { data: { subscription: { unsubscribe() {} } } }; },
      } } },
    }, {
      window: web ? browser : undefined,
      Date: class extends Date { static now() { return now; } },
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
      setInterval() { assert.fail('No repeating timer'); },
    });
    const fire = async () => {
      assert.equal(timers.size, 1);
      const [fn, delay] = [...timers][0];
      timers.delete(fn);
      now += delay;
      await fn();
    };
    const render = () => state.render(() => AuthProvider({ children: null })).props.value;
    try {
      render();
      await until(() => render().accessToken === 'valid');
      assert.equal(connection, undefined);
      assert.deepEqual([...timers.values()], [2_147_000_000]);
      await fire();
      assert.equal(reads, 1, 'The signed timer boundary is not an early refresh');
      await fire();
      assert.equal(render().accessToken, 'valid', 'Keep the offline owner');
      if (scenario.endsWith('offline')) {
        assert.equal(reads, web ? 1 : 2);
        assert.equal(timers.size, 0);
        assert.equal(typeof connection, 'function');
        const stale = connection;
        visibility('background');
        assert.equal(connection, undefined);
        stale({ isConnected: true });
        assert.equal(timers.size, 0);
        visibility('active');
        await fire();
        assert.equal(timers.size, 0);
        stale({ isConnected: true });
        assert.equal(timers.size, 0, 'Ignore a late notification from the previous subscription');
        browser.navigator.onLine = true;
        connection({ isConnected: true });
        assert.deepEqual([...timers.values()], [0]);
      } else {
        assert.deepEqual([...timers.values()], [60_000], 'A reachable network does not bypass service backoff');
      }
      assert.equal(connection, undefined);
      working = true;
      await fire();
      assert.equal(render().accessToken, 'renewed');
      assert.deepEqual([...timers.values()], [3540_000]);
      notify('SIGNED_OUT', null);
      assert.equal(render().accessToken, null);
      assert.equal(timers.size, 0);
    } finally { state.unmount(); }
  });
}

test('installed Supabase SDK refreshes within one minute of expiry with native polling disabled', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const user = { id: 'fixture' };
  const storage = new Map([['sample', JSON.stringify({
    user, refresh_token: 'sample-refresh', access_token: 'sample-expiring', expires_at: Math.floor(Date.now() / 1000) + 60,
  })]]);
  const events = [];
  let refreshCount = 0;
  const client = createClient('https://offline.example.invalid', 'fixture', {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: true, storageKey: 'sample',
      storage: { getItem: key => storage.get(key) ?? null, setItem: (key, item) => storage.set(key, item),
        removeItem: key => storage.delete(key) } },
    global: { async fetch(url) {
      assert.equal(new URL(url).searchParams.get('grant_type'), 'refresh_token');
      refreshCount++;
      return Response.json({ user, access_token: 'sample-fresh', refresh_token: 'next-fixture', expires_in: 3600, token_type: 'bearer' });
    } },
  });
  const { data } = client.auth.onAuthStateChange(event => { events.push(event); });
  try {
    const result = await client.auth.getSession();
    assert.ifError(result.error);
    assert.equal(result.data.session.access_token, 'sample-fresh');
    assert.equal(refreshCount, 1);
    assert.ok(events.includes('TOKEN_REFRESHED'));
  } finally { data.subscription.unsubscribe(); }
});

test('unchanged analysis polls slow down and new progress resets the delay', async () => {
  const delays = [];
  const percentages = [5, 5, 5, 5, 5, 60];
  const client = load('api/client.ts', {
    '@/api/http': http, '@/storage/audioSource': { openAudioSource: async () => ({ size: 5, close() {} }) },
  }, {
    setTimeout(fn, ms) {
      if (ms < 120_000) { delays.push(ms); queueMicrotask(fn); }
      return 1;
    },
    clearTimeout() {},
    fetch: async () => Response.json(percentages.length
      ? { status: 'processing', progress: percentages.shift() }
      : { status: 'completed', debrief: { id: 'done', stats: {} } }),
  });
  const result = await client.uploadSession('fixture', { uri: 'file:///sample' }, { recordingId: 'clip' });
  assert.equal(result.debrief.id, 'done');
  assert.deepEqual(delays, [5000, 10000, 20000, 30000, 30000, 5000]);
});


test('search only runs for focused requests, ignores stale replies and stays asleep after a lock', async () => {
  const state = hooks();
  let query = '';
  let user = 'owner';
  let accessToken = 'original';
  let visibility;
  let serial = 0;
  const timers = new Map();
  const calls = [];
  const react = {
    ...state.react,
    useCallback(fn, deps) {
      const saved = state.react.useRef(null);
      if (!saved.current || deps.some((v, i) => v !== saved.current.deps[i])) saved.current = { fn, deps };
      return saved.current.fn;
    },
  };
  const runTimer = ms => {
    const entry = [...timers].find(([, item]) => item.ms === ms);
    assert.ok(entry, 'Expected a single pending timer for ' + ms);
    timers.delete(entry[0]);
    entry[1].fn();
  };
  const { useMemorySearch } = load('hooks/useMemorySearch.ts', {
    react, 'expo-router': { useFocusEffect: fn => react.useEffect(fn, [fn]) },
    'react-native': { AppState: { currentState: 'active', addEventListener(_, fn) {
      visibility = fn;
      return { remove() { visibility = undefined; } };
    } } },
    '@/auth/AuthContext': { useAuth: () => ({ user: { id: user }, accessToken }) },
    '@/api/http': http,
    '@/api/search': { searchConversations: (token, text, source, days, cursor, signal) =>
      new Promise(resolve => calls.push({ token, text, cursor, signal, resolve })) },
  }, {
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  });
  const render = () => state.render(() => useMemorySearch(query, 'all', null));
  render();
  assert.equal(timers.size, 0);
  query = 'fi'; render();
  query = 'first'; render();
  assert.equal(timers.size, 1);
  runTimer(400);
  query = 'second'; render();
  assert.ok(calls[0].signal.aborted);
  runTimer(400);
  calls[0].resolve({ items: [{ id: 'stale' }], next: null });
  calls[1].resolve({ items: [{ id: 'second' }], next: { id: 'cursor' } });
  await until(() => render().items.length);
  accessToken = 'rotated';
  assert.deepEqual(render().items, [{ id: 'second' }]);
  assert.equal(timers.size, 0);
  render().more();
  assert.equal(calls[2].token, 'rotated');
  assert.equal(calls[2].cursor.id, 'cursor');
  visibility('inactive');
  assert.equal(render().obscured, true);
  visibility('background');
  assert.ok(calls[2].signal.aborted);
  assert.equal(timers.size, 0);
  visibility('active');
  assert.equal(render().paused, true);
  assert.equal(timers.size, 0);
  render().submit();
  assert.equal(calls.length, 4);
  user = 'other';
  accessToken = 'other-account';
  assert.deepEqual(render().items, []);
  assert.ok(calls[3].signal.aborted);
  calls[3].resolve({ items: [{ id: 'other person’s private text' }], next: null });
  await Promise.resolve();
  assert.deepEqual(render().items, []);
  query = ''; render();
  assert.equal(timers.size, 0);
  query = 'fresh'; render();
  runTimer(400);
  runTimer(15000);
  assert.match(render().error, /too long/);
  render().submit();
  state.unmount();
  assert.ok(calls.at(-1).signal.aborted);
  assert.equal(timers.size, 0);
  assert.equal(visibility, undefined);
});

test('a stale privacy read cannot authorize an upload after withdrawal', async () => {
  let listener, resolveRead;
  let checks = 0, uploads = 0;
  const q = queueHarness(async () => { uploads++; }, undefined, {
    onAIConsentChange(fn) { listener = fn; return () => {}; },
    hasAIConsent: () => ++checks === 1 || new Promise(resolve => { resolveRead = resolve; }),
  });
  try {
    q.render();
    await until(() => resolveRead);
    listener('owner', false);
    resolveRead(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(uploads, 0);
    assert.equal(q.render().needsAIConsent, true);
    assert.equal(q.rows().length, 1);
    assert.equal(q.controls.timers.size, 0);
  } finally { q.unmount(); }
});

test('a stalled recording allows the next one to upload in the same pass', async () => {
  const ids = [];
  const q = queueHarness(async (_, __, m) => {
    ids.push(m.recordingId);
    if (ids.length === 1) throw new http.ApiError('Processing', 503, true);
    return { debrief: { id: m.recordingId } };
  });
  q.rows().push({ ...q.rows()[0], id: 'second' });
  try {
    q.render();
    await until(() => q.rows().length === 1);
    assert.deepEqual(ids, ['clip', 'second']);
    assert.equal(q.rows()[0].id, 'clip');
    assert.equal(q.controls.timers.size, 1);
  } finally { q.unmount(); }
});

test('an exhausted monthly allowance sleeps until UTC rollover, even across long timers, reconnect and a second clip', async () => {
  let attempts = 0;
  const q = queueHarness(async (_, __, m) => {
    if (++attempts === 1) throw new http.ApiError('Limit', 402);
    return { debrief: { id: m.recordingId } };
  });
  const c = q.controls;
  try {
    c.now = Date.UTC(2026, 11, 1);
    q.render();
    await until(() => q.render().pendingRecordings[0]?.error);
    assert.equal(c.network, null);
    c.foreground('background');
    assert.equal(c.timers.size, 0);
    c.foreground('active');
    await q.render().enqueue({ ...q.rows()[0], id: 'later' });
    await until(() => q.render().pendingRecordings.length === 2 && c.timers.size === 1);
    const scans = c.scans;
    const [deadline] = c.timers.values();
    assert.ok(deadline - c.now <= 2147483647 && deadline - c.now > 86400000);
    c.now = deadline;
    c.tick();
    assert.deepEqual([...c.timers.values()], [Date.UTC(2027, 0, 1)]);
    assert.equal(c.scans, scans);
    assert.equal(attempts, 1);
    c.now = Date.UTC(2027, 0, 1);
    c.tick();
    await until(() => q.rows().length === 0);
    assert.equal(attempts, 3);
    assert.equal(c.timers.size, 0);
  } finally { q.unmount(); }
});

test('quota pause still allows immediate discard or a deliberate retry', async () => {
  for (const discard of [false, true]) {
    let attempts = 0;
    const q = queueHarness(async () => {
      if (++attempts === 1) throw new http.ApiError('Limit', 402);
      return { debrief: { id: 'clip' } };
    });
    try {
      q.render();
      await until(() => q.render().pendingRecordings[0]?.error);
      if (discard) await q.render().discard(q.rows()[0]);
      else q.render().retryUpload('clip');
      await until(() => q.rows().length === 0);
      assert.equal(attempts, discard ? 1 : 2);
    } finally { q.unmount(); }
  }
});

test('a failed processing batch waits for an explicit retry without timers or a path monitor', async () => {
  const retries = [];
  const q = queueHarness(async (_, __, metadata, signal, options) => {
    retries.push(options.retryFailed);
    if (!options.retryFailed) throw new http.ApiError('Batch failed', 503, true, true);
    return { debrief: { id: metadata.recordingId } };
  });
  try {
    q.render();
    await until(() => !!q.render().pendingRecordings[0]?.error);
    assert.equal(q.controls.timers.size, 0);
    assert.equal(q.controls.network, null);
    q.controls.foreground('background');
    q.controls.foreground('active');
    assert.deepEqual(retries, [false]);
    q.render().retryUpload('clip');
    await until(() => !q.rows().length);
    assert.deepEqual(retries, [false, true]);
  } finally { q.unmount(); }
});

test('a failed discard cannot silently resume uploading, but a deliberate retry can', async () => {
  let attempts = 0;
  const q = queueHarness(async () => {
    if (++attempts === 1) throw new http.ApiError('Network', 503);
    return { debrief: { id: 'ok' } };
  });
  try {
    q.render();
    await until(() => q.controls.timers.size === 1);
    q.controls.diskFull = true;
    await q.render().discard(q.rows()[0]);
    q.controls.now = 100_000;
    q.controls.tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
    q.render().retryUpload('clip');
    await until(() => !q.rows().length);
  } finally { q.unmount(); }
});

test('an import finishing after deletion cannot save more local audio for that owner', async () => {
  const q = queueHarness(async () => {}, []);
  try {
    await q.render().pauseUploads();
    q.render().unpauseUploads(true);
    await assert.rejects(q.render().enqueue({ userId: 'owner', id: 'late' }), /deletion/);
    assert.equal(q.rows().length, 0);
  } finally { q.unmount(); }
});

test('an interrupted admission POST retains a deliberate retry until the server answers', async () => {
  const flags = [];
  const q = queueHarness(async (_, __, m, signal, options) => {
    flags.push(options.retryFailed);
    if (flags.length === 1) {
      options.onAdmitted();
      throw new http.ApiError('Processing stopped', 503, true, true);
    }
    if (flags.length === 2) throw new Error('Lost connection');
    options.onAdmitted();
    return { debrief: { id: m.recordingId } };
  });
  try {
    q.render();
    await until(() => !!q.render().pendingRecordings[0]?.error);
    q.render().retryUpload('clip');
    await until(() => q.controls.timers.size === 1);
    q.controls.now = 60_000;
    q.controls.tick();
    await until(() => !q.rows().length);
    assert.deepEqual(flags, [false, true, true]);
  } finally { q.unmount(); }
});

test('a route loss during deletion cannot strand another clip at quota rollover', async () => {
  let attempts = 0;
  const q = queueHarness(async (_, __, m) => {
    if (++attempts === 1) throw new http.ApiError('Limit', 402);
    return { debrief: { id: m.recordingId } };
  });
  const c = q.controls;
  c.now = Date.UTC(2026, 11, 31, 23, 59);
  q.rows().push({ ...q.rows()[0], id: 'to-discard' });
  try {
    q.render();
    await until(() => !!q.render().pendingRecordings[0]?.error);
    const discarded = q.rows()[1];
    c.discardOffline = true;
    await q.render().discard(discarded);
    c.network({ isConnected: false });
    c.discardOffline = false;
    await q.render().discard({ ...discarded, discardRequested: true });
    await until(() => c.network === null && c.timers.size === 1);
    assert.equal(attempts, 1);
    c.now = Date.UTC(2027, 0, 1);
    c.tick();
    await until(() => q.rows().length === 0);
    assert.equal(attempts, 2);
  } finally { q.unmount(); }
});
