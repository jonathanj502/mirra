import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { discardRecording, uploadSession } from '@/api/client';
import { ApiError, friendlyErrorMessage } from '@/api/http';
import { supabase } from '@/api/supabase';
import { useAuth } from '@/auth/AuthContext';
import { MAX_RECORDING_SECONDS } from '@/config/recording';
import { hasAIConsent, onAIConsentChange, requestAIConsent } from '@/privacy/aiConsent';
import { DebriefCard } from '@/models/debrief';
import { cleanDeletedAccount, deletedInThisSession } from '@/storage/deletedAccount';
import {
  PendingRecording, listPendingRecordings, savePendingRecording, markRecording,
  readPendingAudio, releasePendingAudio, removePendingRecording,
} from '@/storage/pendingRecordings';

const QUOTA_MESSAGE = 'Monthly limit reached. Kept on this device until your allowance resets.';

function nextAllowanceReset() {
  // Match backend/app/usage.py, including December rollover.
  const now = new Date(Date.now());
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

export function usePendingRecordings() {
  const { user, accessToken } = useAuth();
  const [paused, setPaused] = useState(false);
  const pauseRequested = useRef(false);
  const closingOwners = useRef(new Set<string>());
  const saving = useRef(new Map<Promise<PendingRecording>, string>());
  const abortUpload = useRef<AbortController | null>(null);
  const userId = user?.id;
  const currentOwner = useRef(userId);
  currentOwner.current = userId;
  const recovering = useRef<string | null>(null);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const [pending, setPending] = useState<(PendingRecording & { error?: string })[]>([]);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadMessage, setUploadMessage] = useState('Uploading and analyzing…');
  const [completed, setCompleted] = useState<{ userId: string; debrief: DebriefCard } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsAIConsent, setNeedsAIConsent] = useState(false);
  const quotaResets = useRef(new Map<string, number>());
  const running = useRef(false);
  const rerun = useRef(false);
  // An upload may be waiting for auth, storage or consent when Discard is tapped.
  const userRetries = useRef(new Set<string>());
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
      // Some months exceed the maximum signed 32-bit timer. Rearm only
      // the timer at that boundary, without waking storage or the network.
      retryTimer = setTimeout(() => {
        cancelRetry();
        if (Date.now() < at) schedule(at);
        else void pump();
      }, Math.min(2_147_000_000, Math.max(0, at - Date.now())));
    }

    function suspend() {
      generation++;
      cancelRetry();
      activeRequest?.abort();
    }

    function stopWatching() {
      network?.remove();
      network = undefined;
      // An old NWPathMonitor value must not suppress the monthly reset
      // timer. A new monitor samples the route when there is work again.
      if (Platform.OS === 'ios') online = true;
    }

    function waitingForQuota() {
      const reset = userId && quotaResets.current.get(userId);
      if (!reset || reset <= Date.now()) return false;
      if (!deletionPending) {
        stopWatching();
        cancelRetry();
        schedule(reset);
      }
      return true;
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
      const version = generation;
      const allowed = await hasAIConsent(userId!);
      if (cancelled || generation !== version) return false;
      awaitingConsent = !allowed;
      setNeedsAIConsent(!allowed);
      return allowed;
    }

    async function pump() {
      if (!userId || closingOwners.current.has(userId) || !canRun()) return;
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
          (!row.needsRecovery && !row.rejected && !blocked.current.has(row.id) && failures.current.get(row.id)?.retryAt !== Infinity)).map(row => row.id));
        setPending(rows.map(row => ({ ...row, error: failures.current.get(row.id)?.message ??
          (row.rejected ? 'This file could not be analyzed. Discard it or import a different recording.' : undefined) })));
        setError(unreadable ? 'One recording could not be read. It is still on this device. Other recordings can upload.' : null);
        if (!outstanding.size) return;
        if (!deletionPending && waitingForQuota()) {
          setPending(items => items.map(row => row.rejected ? row : { ...row, error: QUOTA_MESSAGE }));
          return;
        }
        watchConnectivity();
        if (stopped()) return;
        // Deletion works without AI approval and takes priority over new uploads.
        for (const row of rows.filter(row => row.discardRequested)) {
          if (stopped()) return;
          await discard(row);
        }
        if (waitingForQuota()) return;
        quotaResets.current.delete(userId);
        for (const row of rows) {
          if (stopped()) break;
          const failure = failures.current.get(row.id);
          if (failure && failure.retryAt > Date.now()) {
            if (!row.discardRequested && !row.rejected) schedule(failure.retryAt);
            continue;
          }
          const isBlocked = () => blocked.current.has(row.id);
          if (row.discardRequested || row.needsRecovery || row.rejected || isBlocked()) continue;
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
                retryFailed: userRetries.current.has(row.id),
                onAdmitted: () => userRetries.current.delete(row.id),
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
            if (status === 402) {
              quotaResets.current.set(userId, nextAllowanceReset());
              failures.current.delete(row.id);
              setPending(items => items.map(item => item.discardRequested || item.rejected ? item : { ...item, error: QUOTA_MESSAGE }));
              waitingForQuota();
              break;
            }
            const manual = err instanceof ApiError && err.needsUserRetry;
            const permanent = [400, 410, 413, 415, 422].includes(status);
            const attempts = (failure?.attempts ?? 0) + 1;
            const baseDelay = status >= 500 || status === 429 ? 60_000 : 15_000;
            const delay = permanent || manual ? Infinity : Math.min(300_000, baseDelay * 2 ** Math.min(attempts - 1, 5));
            const message = manual ? 'Processing stopped. Your audio is safe here. Wait 15 minutes before retrying.'
              : stage === 'privacy' ? 'Could not check your privacy choice. Upload is paused.'
              : status || stage === 'storage' ? friendlyErrorMessage(err, 'Could not access saved audio.')
              : 'Waiting for a connection. Upload resumes automatically.';
            const retryAt = Date.now() + delay;
            failures.current.set(row.id, { retryAt, message, attempts, connection: !status && stage !== 'storage' && stage !== 'privacy' });
            if (permanent || manual) outstanding.delete(row.id);
            else schedule(retryAt);
            setPending(items => items.map(item => item.id === row.id ? { ...item, error: message } : item));
            if (permanent) {
              await markRecording(row, 'rejected').catch(() => {
                if (!cancelled) setError('Could not save the upload error. This file may retry after restart.');
              });
              setPending(items => items.map(item => item.id === row.id ? { ...item, rejected: true } : item));
            }
            // A stalled job is specific to this clip. A connection failure
            // or a quota response still pauses the entire upload pass.
            if (stage !== 'storage' && !permanent && !(err instanceof ApiError && err.retryOthers)) break;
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
      if (!needsScan && !deletionPending && waitingForQuota()) return;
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
        // Invalidate pending consent reads as well as an active request.
        suspend();
        if (deletionPending) wake.current();
        else stopWatching();
      } else {
        generation++;
        reconnect();
      }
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
    if (Platform.OS === 'web' && deletedInThisSession(recording.userId)) return;
    if (closingOwners.current.has(recording.userId)) throw new Error('Account deletion is in progress.');
    const write = savePendingRecording(recording);
    saving.current.set(write, recording.userId);
    const saved = await write.finally(() => saving.current.delete(write));
    if (Platform.OS === 'web' && deletedInThisSession(recording.userId)) {
      // Re-establish the durable cleanup marker if a late write survives
      // the original deletion pass and storage is temporarily unavailable.
      if (!await cleanDeletedAccount(recording.userId)) {
        setError('Local cleanup is incomplete. Reopen Mirra to retry.');
      }
      return;
    }
    if (closingOwners.current.has(recording.userId)) return;
    if (!blocked.current.has(saved.id)) setPending(items => [...items.filter(item => item.id !== saved.id), saved]);
    wake.current();
  }

  async function discard(recording: PendingRecording) {
    if (currentOwner.current !== userId || recording.userId !== userId ||
        discarding.current.has(recording.id) || recovering.current === recording.id) return;
    discarding.current.add(recording.id);
    blocked.current.add(recording.id);
    userRetries.current.delete(recording.id);
    if (busyId.current === recording.id) abortUpload.current?.abort();
    setError(null);
    let marked = recording.discardRequested;
    try {
      if (recording.needsRecovery && !marked) {
        // An interrupted draft has never been submitted. Deleting it works
        // offline and must not create a remote deletion or a retry timer.
        await removePendingRecording(recording);
        setPending(items => items.filter(item => item.id !== recording.id || item.userId !== recording.userId));
        return;
      }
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
      if (recording.needsRecovery && !marked) {
        blocked.current.delete(recording.id);
        setError('Could not remove this local recording. Try discarding it again.');
        return;
      }
      if (marked) retryDeletion.current();
      else {
        // Keep the clip paused until an explicit choice. Never send it merely
        // because the phone lacked enough space to remember a discard request.
        const message = 'Discard failed. Try discarding again or choose Retry to upload.';
        failures.current.set(recording.id, { retryAt: Infinity, message, attempts: 0, connection: false });
        setPending(items => items.map(item => item.id === recording.id ? { ...item, error: message } : item));
      }
      setError(marked ? 'Deletion pending. Mirra will retry when connected. Already sent audio may still be processed.'
        : 'Could not save your deletion request. Free some space and retry before closing Mirra.');
    } finally {
      discarding.current.delete(recording.id);
    }
  }

  async function recoverRecording(recording: PendingRecording) {
    if (!userId || currentOwner.current !== userId || recording.userId !== userId || !recording.needsRecovery || recording.missingAudio ||
        recovering.current || discarding.current.has(recording.id) || blocked.current.has(recording.id)) return;
    recovering.current = recording.id;
    setRecoveringId(recording.id);
    try {
      // No probing or uploading a crash remnant until its owner taps Recover.
      const { getAudioDuration } = require('@/utils/audioDuration') as typeof import('@/utils/audioDuration');
      const seconds = await getAudioDuration(recording.audio.uri, 5000);
      if (currentOwner.current !== userId || closingOwners.current.has(userId)) return;
      await enqueue({ id: recording.id, userId, startedAt: recording.startedAt,
        audio: recording.audio, seconds, needsRecovery: true });
    } catch {
      if (currentOwner.current === userId) setPending(rows => rows.map(row => row.id === recording.id
        ? { ...row, error: 'Couldn’t recover this file. It’s still here. Try again or discard it.' } : row));
    } finally {
      recovering.current = null;
      setRecoveringId(null);
    }
  }

  function retryUpload(id: string) {
    if (!userId || discarding.current.has(id) || !pending.some(row =>
      row.id === id && row.userId === userId && !row.needsRecovery && !row.rejected && !row.discardRequested)) return;
    if (failures.current.get(id)?.retryAt === Infinity) userRetries.current.add(id);
    blocked.current.delete(id);
    quotaResets.current.delete(userId);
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
    needsAIConsent, resumeUploads, retryUpload, recoverRecording, recoveringId,
    pauseUploads: async () => {
      pauseRequested.current = true;
      abortUpload.current?.abort();
      setPaused(true);
      if (userId) closingOwners.current.add(userId);
      // An import started on Home may still be copying when Profile opens.
      await Promise.allSettled([...saving.current].filter(([, owner]) => owner === userId).map(([write]) => write));
    },
    unpauseUploads: (deleted = false) => {
      if (!deleted && userId) closingOwners.current.delete(userId);
      pauseRequested.current = false;
      setPaused(false);
      wake.current();
    },
    pendingRecordings: pending.filter(row => row.userId === userId),
    uploadingId, uploadMessage, queueError: error, enqueue, discard,
    latestDebrief: completed && completed.userId === userId ? completed.debrief : null,
  };
}
