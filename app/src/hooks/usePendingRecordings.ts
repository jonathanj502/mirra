import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { discardRecording, uploadSession } from '@/api/client';
import { ApiError, friendlyErrorMessage } from '@/api/http';
import { supabase } from '@/api/supabase';
import { useAuth } from '@/auth/AuthContext';
import { MAX_RECORDING_SECONDS } from '@/config/recording';
import { hasAIConsent, onAIConsentChange, requestAIConsent } from '@/privacy/aiConsent';
import { DebriefCard } from '@/models/debrief';
import {
  PendingRecording, listPendingRecordings, savePendingRecording, markRecording,
  readPendingAudio, releasePendingAudio, removePendingRecording,
} from '@/storage/pendingRecordings';

export function usePendingRecordings() {
  const { user, accessToken } = useAuth();
  const [paused, setPaused] = useState(false);
  const pauseRequested = useRef(false);
  const abortUpload = useRef<AbortController | null>(null);
  const userId = user?.id;
  const [pending, setPending] = useState<(PendingRecording & { error?: string })[]>([]);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadMessage, setUploadMessage] = useState('Uploading and analyzing…');
  const [completed, setCompleted] = useState<{ userId: string; debrief: DebriefCard } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsAIConsent, setNeedsAIConsent] = useState(false);
  const running = useRef(false);
  const rerun = useRef(false);
  // An upload may be waiting for auth, storage or consent when Discard is tapped.
  const blocked = useRef(new Set<string>());
  const busyId = useRef<string | null>(null);
  const discarding = useRef(new Set<string>());
  const failures = useRef(new Map<string, { retryAt: number; message: string; attempts: number; connection: boolean }>());
  const retryDeletion = useRef<() => void>(() => {});
  const wake = useRef<() => void>(() => {});
  const waitingForAuth = useRef<string | null>(null);

  useEffect(() => {
    if (!accessToken || !waitingForAuth.current) return;
    failures.current.delete(waitingForAuth.current);
    waitingForAuth.current = null;
    wake.current();
  }, [accessToken]);

  useEffect(() => {
    let cancelled = false;
    let activeRequest: AbortController | undefined;
    let foreground = AppState.currentState !== 'background';
    let awaitingConsent = false;
    let deletionPending = false;
    let deleteDelay = 30_000;
    let online = Platform.OS !== 'web' || navigator.onLine;
    let generation = 0;
    let needsScan = true;
    let outstanding = new Set<string>();
    let network: { remove(): void } | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let nextRetry = Infinity;
    const canRun = () => !cancelled && foreground && !paused && !pauseRequested.current;
    const hasWork = () => needsScan || outstanding.size > 0;

    function cancelRetry() {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      nextRetry = Infinity;
    }

    function schedule(at: number) {
      if (!canRun() || !online || at >= nextRetry) return;
      cancelRetry();
      nextRetry = at;
      retryTimer = setTimeout(() => {
        cancelRetry();
        void pump();
      }, Math.max(0, at - Date.now()));
    }

    function suspend() {
      generation++;
      cancelRetry();
      activeRequest?.abort();
    }

    function stopWatching() {
      network?.remove();
      network = undefined;
    }

    function watchConnectivity() {
      if (network || !canRun() || Platform.OS !== 'ios') return;
      try {
        // NWPathMonitor emits route changes locally. Older installed builds
        // without ExpoNetwork can still recover through timed retries.
        const { addNetworkStateListener } = require('expo-network') as typeof import('expo-network');
        network = addNetworkStateListener(state => {
          if (!network || !canRun() || state.isConnected == null || state.isConnected === online) return;
          online = state.isConnected;
          if (online) reconnect();
          else suspend();
        });
      } catch { /* Native module absent on an older build. */ }
    }

    setPending(rows => rows.filter(row => row.userId === userId));
    setCompleted(null);
    setUploadingId(null);
    setError(null);
    setNeedsAIConsent(false);

    async function checkConsent() {
      const allowed = await hasAIConsent(userId!);
      if (cancelled) return false;
      awaitingConsent = !allowed;
      setNeedsAIConsent(!allowed);
      return allowed;
    }

    async function pump() {
      if (!userId || !canRun()) return;
      if (running.current) {
        rerun.current = true;
        return;
      }
      running.current = true;
      cancelRetry();
      const started = generation;
      const stopped = () => !canRun() || !online || generation !== started;
      try {
        let unreadable = false;
        const rows = await listPendingRecordings(userId, () => { unreadable = true; });
        if (!canRun() || generation !== started) return;
        needsScan = false;
        deletionPending = rows.some(row => row.discardRequested);
        if (!deletionPending) deleteDelay = 30_000;
        outstanding = new Set(rows.filter(row => row.discardRequested ||
          (!row.rejected && !blocked.current.has(row.id))).map(row => row.id));
        setPending(rows.map(row => ({ ...row, error: failures.current.get(row.id)?.message ??
          (row.rejected ? 'This file could not be analyzed. Discard it or import a different recording.' : undefined) })));
        setError(unreadable ? 'One recording could not be read. It is still on this device. Other recordings can upload.' : null);
        if (!outstanding.size) return;
        watchConnectivity();
        if (stopped()) return;
        // Deletion works without AI approval and takes priority over new uploads.
        for (const row of rows.filter(row => row.discardRequested)) {
          if (stopped()) return;
          await discard(row);
        }
        for (const row of rows) {
          if (stopped()) break;
          const failure = failures.current.get(row.id);
          if (failure && failure.retryAt > Date.now()) {
            if (!row.discardRequested && !row.rejected) schedule(failure.retryAt);
            continue;
          }
          const isBlocked = () => blocked.current.has(row.id);
          if (row.discardRequested || row.rejected || isBlocked()) continue;
          let audio: PendingRecording['audio'] | undefined;
          let stage = 'auth';
          busyId.current = row.id;
          try {
            // Refresh expired credentials before sending; never upload another account's audio.
            const { data, error: authError } = await supabase.auth.getSession();
            if (stopped()) break;
            if (isBlocked()) continue;
            if (authError) throw authError;
            if (!data.session || data.session.user.id !== row.userId) {
              waitingForAuth.current = row.id;
              break;
            }
            waitingForAuth.current = null;
            stage = 'privacy';
            if (!await checkConsent()) break;
            if (stopped() || isBlocked()) continue;
            setUploadingId(row.id);
            setUploadMessage('Preparing upload…');
            stage = 'storage';
            audio = await readPendingAudio(row);
            if (stopped()) break;
            stage = 'privacy';
            if (!await checkConsent()) break;
            if (stopped() || isBlocked()) continue;
            stage = 'upload';
            const controller = new AbortController();
            activeRequest = controller;
            abortUpload.current = controller;
            let response;
            try {
              response = await uploadSession(data.session.access_token, audio, {
                title: row.title || 'Recorded conversation', clientDurationSeconds: row.seconds > 0 ? Math.min(row.seconds, MAX_RECORDING_SECONDS) : undefined,
                recordingId: row.id, startedAt: row.startedAt,
              }, controller.signal, {
                onProgress: message => { if (!cancelled) setUploadMessage(message); },
                accessToken: async () => {
                  const refreshed = await supabase.auth.getSession();
                  if (stopped() || isBlocked() || refreshed.data.session?.user.id !== row.userId) {
                    throw new ApiError('Upload is paused until you sign in to this account.', 401);
                  }
                  if (refreshed.error) throw refreshed.error;
                  if (!await checkConsent()) throw new ApiError('AI processing is paused until you allow it.', 403);
                  return refreshed.data.session.access_token;
                },
              });
            } finally {
              activeRequest = undefined;
              abortUpload.current = null;
            }
            // Delete only after the server acknowledges a saved debrief, even if sign-out intervened.
            if (isBlocked()) continue;
            stage = 'storage';
            await removePendingRecording(row);
            outstanding.delete(row.id);
            failures.current.delete(row.id);
            if (!cancelled && !isBlocked()) {
              setCompleted({ userId, debrief: response.debrief });
              setPending(items => items.filter(item => item.id !== row.id));
            }
          } catch (err) {
            if (stopped() || awaitingConsent) break;
            if (isBlocked()) continue;
            const status = err instanceof ApiError ? err.status : 0;
            if (status === 401) waitingForAuth.current = row.id;
            const permanent = [400, 410, 413, 415, 422].includes(status);
            const attempts = (failure?.attempts ?? 0) + 1;
            const baseDelay = status === 402 ? 300_000 : status >= 500 || status === 429 ? 60_000 : 15_000;
            const delay = permanent ? Infinity : Math.min(300_000, baseDelay * 2 ** Math.min(attempts - 1, 5));
            const message = status === 402 ? 'Monthly limit reached. Kept on this device until your allowance resets.'
              : stage === 'privacy' ? 'Could not check your privacy choice. Upload is paused.'
              : status || stage === 'storage' ? friendlyErrorMessage(err, 'Could not access saved audio.')
              : 'Waiting for a connection. Upload resumes automatically.';
            const retryAt = Date.now() + delay;
            failures.current.set(row.id, { retryAt, message, attempts, connection: !status && stage !== 'storage' && stage !== 'privacy' });
            if (permanent) outstanding.delete(row.id);
            else schedule(retryAt);
            setPending(items => items.map(item => item.id === row.id ? { ...item, error: message } : item));
            if (permanent) {
              await markRecording(row, 'rejected').catch(() => {
                if (!cancelled) setError('Could not save the upload error. This file may retry after restart.');
              });
              setPending(items => items.map(item => item.id === row.id ? { ...item, rejected: true } : item));
            }
            if (stage !== 'storage' && !permanent) break;
          } finally {
            if (audio) releasePendingAudio(audio);
            busyId.current = null;
            if (!cancelled) setUploadingId(null);
          }
        }
      } catch (err) {
        if (!stopped()) {
          needsScan = true;
          setError(friendlyErrorMessage(err, 'Could not read saved recordings.'));
          schedule(Date.now() + 60_000);
        }
      } finally {
        if (!hasWork() || (awaitingConsent && !deletionPending)) {
          cancelRetry();
          stopWatching();
        }
        running.current = false;
        if (rerun.current) {
          rerun.current = false;
          wake.current();
        }
      }
    }

    function reconnect() {
      online = Platform.OS !== 'web' || navigator.onLine;
      if (!canRun() || !hasWork()) return;
      for (const [id, failure] of failures.current) {
        if (failure.connection) failures.current.delete(id);
      }
      void pump();
    }
    function goOffline() {
      online = false;
      suspend();
    }
    retryDeletion.current = () => {
      needsScan = true;
      watchConnectivity();
      deletionPending = true;
      schedule(Date.now() + deleteDelay);
      deleteDelay = Math.min(300_000, deleteDelay * 2);
    };
    wake.current = () => { needsScan = true; void pump(); };
    const unsubscribeConsent = onAIConsentChange((owner, allowed) => {
      if (owner !== userId || !hasWork()) return;
      awaitingConsent = !allowed;
      setNeedsAIConsent(!allowed);
      if (!allowed) {
        activeRequest?.abort();
        if (!deletionPending) {
          cancelRetry();
          stopWatching();
        }
      } else reconnect();
    });
    const subscription = AppState.addEventListener('change', state => {
      // Control Center, a permission sheet or a call banner can briefly make
      // iOS inactive without backgrounding. Avoid aborting and resending a chunk.
      if (state === 'inactive' && Platform.OS === 'ios') return;
      const wasActive = foreground;
      foreground = state === 'active';
      if (wasActive === foreground) return;
      if (foreground) reconnect();
      else {
        suspend();
        stopWatching();
      }
    });
    if (Platform.OS === 'web') {
      window.addEventListener('online', reconnect);
      window.addEventListener('offline', goOffline);
    }
    void pump();
    return () => {
      cancelled = true;
      suspend();
      stopWatching();
      subscription.remove();
      unsubscribeConsent();
      if (Platform.OS === 'web') {
        window.removeEventListener('online', reconnect);
        window.removeEventListener('offline', goOffline);
      }
    };
  }, [userId, paused]);

  async function enqueue(recording: PendingRecording) {
    // Keep the queue visible while an earlier upload is finishing.
    const saved = await savePendingRecording(recording);
    if (!blocked.current.has(saved.id)) setPending(items => [...items.filter(item => item.id !== saved.id), saved]);
    wake.current();
  }

  async function discard(recording: PendingRecording) {
    if (recording.userId !== userId || discarding.current.has(recording.id)) return;
    discarding.current.add(recording.id);
    blocked.current.add(recording.id);
    if (busyId.current === recording.id) abortUpload.current?.abort();
    setError(null);
    let marked = recording.discardRequested;
    try {
      if (!marked) {
        await markRecording(recording, 'discard');
        marked = true;
        setPending(items => items.map(item => item.id === recording.id ? { ...item, discardRequested: true } : item));
      }
      const { data, error: authError } = await supabase.auth.getSession();
      if (authError) throw authError;
      if (data.session?.user.id !== recording.userId) throw new Error('Sign in to this account to discard its recording.');
      await discardRecording(data.session.access_token, recording.id);
      await removePendingRecording({ ...recording, discardRequested: true });
      failures.current.delete(recording.id);
      setPending(items => items.filter(item => item.id !== recording.id));
      wake.current();
    } catch (err) {
      if (marked) retryDeletion.current();
      setError(marked ? 'Deletion pending. Mirra will retry when connected. Already sent audio may still be processed.'
        : 'Could not save your deletion request. Free some space and retry before closing Mirra.');
    } finally {
      discarding.current.delete(recording.id);
    }
  }

  function retryUpload(id: string) {
    failures.current.delete(id);
    wake.current();
  }

  async function resumeUploads() {
    try {
      if (await requestAIConsent(userId)) {
        setNeedsAIConsent(false);
        wake.current();
      }
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not save your privacy choice.'));
    }
  }

  return {
    needsAIConsent, resumeUploads, retryUpload,
    pauseUploads: () => { pauseRequested.current = true; abortUpload.current?.abort(); setPaused(true); },
    unpauseUploads: () => { pauseRequested.current = false; setPaused(false); wake.current(); },
    pendingRecordings: pending.filter(row => row.userId === userId),
    uploadingId, uploadMessage, queueError: error, enqueue, discard,
    latestDebrief: completed && completed.userId === userId ? completed.debrief : null,
  };
}
