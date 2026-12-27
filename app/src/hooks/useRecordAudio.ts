import { createContext, createElement, useContext, useEffect, useRef, useState, useSyncExternalStore, ReactNode } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { AudioModule, RecordingPresets, RecordingStatus, setAudioModeAsync, setIsAudioActiveAsync, useAudioRecorder } from 'expo-audio';
import { friendlyErrorMessage } from '@/api/http';
import { useAuth } from '@/auth/AuthContext';
import { PendingRecording, recordingId } from '@/storage/pendingRecordings';
import { hasAIConsent, onAIConsentChange } from '@/privacy/aiConsent';
import { MAX_RECORDING_SECONDS } from '@/config/recording';
import { getAudioDuration } from '@/utils/audioDuration';
import { usePendingRecordings } from './usePendingRecordings';

// SDK 57 rejects prepareRecording when its foreground service lacks this permission.
async function recordingNotificationPermission() {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return 'granted';
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  if (await PermissionsAndroid.check(permission)) return 'granted';
  const choice = await PermissionsAndroid.request(permission, {
    title: 'Show the recording controls',
    message: 'Mirra needs a recording notification to keep the microphone on when you lock your screen. You can stop recording from the notification.',
    buttonPositive: 'Continue', buttonNegative: 'Not now',
  });
  return choice;
}

const RECORDING_OPTIONS = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: false,
  sampleRate: 24000, bitRate: 64000, numberOfChannels: 1,
  web: { mimeType: 'audio/webm', bitsPerSecond: 64000 },
};

function recordingName() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return Platform.OS === 'web' ? `mirra-recording-${stamp}.webm` : `mirra-recording-${stamp}.m4a`;
}

function recordingMimeType() {
  return Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
}

// Changing the category alone leaves the iOS audio session active. Expo
// reactivates it in prepareToRecordAsync on the next intentional capture.
async function releaseRecordingSession() {
  await setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {});
  if (Platform.OS === 'ios') await setIsAudioActiveAsync(false).catch(() => {});
}

// Tick only the elapsed-time labels, never the entire provider or stored history.
function createClock() {
  const listeners = new Set<() => void>();
  let seconds = 0;
  return {
    get: () => seconds,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(value: number) {
      const next = Math.floor(value);
      if (seconds === next) return;
      seconds = next;
      listeners.forEach(listener => listener());
    },
  };
}

const RECORDING_OFF = 'Recording is off. Turn it on in You → Voice & privacy.';

function useRecorderState() {
  const { user } = useAuth();
  const queue = usePendingRecordings();
  const currentOwner = useRef(user?.id);
  currentOwner.current = user?.id;
  const [needsNotificationSettings, setNeedsNotificationSettings] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [clock] = useState(createClock);
  const [interrupted, setInterrupted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [needsMicrophoneSettings, setNeedsMicrophoneSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Keep the original if device storage is full; another capture must not overwrite it.
  // A deep link or expired session can change the account even when a
  // low-storage failure prevented saving. Keep retry handles owner-specific.
  const unsaved = useRef(new Map<string, PendingRecording>());
  const activeRecording = useRef<PendingRecording | null>(null);
  const operationInProgress = useRef(false);
  const stoppingManually = useRef(false);
  const releasing = useRef<Promise<void> | null>(null);
  // Expo retains the listener for the recorder's lifetime; account/queue closures must stay current.
  const onRecordingStatus = useRef<(status: RecordingStatus) => void>(() => {});
  const recorder = useAudioRecorder(RECORDING_OPTIONS, status => onRecordingStatus.current(status));
  onRecordingStatus.current = (status) => {
    const active = activeRecording.current;
    if (!status.isFinished || !active || stoppingManually.current
      || (status.url && active.audio.uri && status.url !== active.audio.uri)) return;
    setRecording(false);
    const uri = status.url || active.audio.uri || recorder.uri;
    activeRecording.current = null;
    if (uri) {
      if (status.hasError || status.mediaServicesDidReset) {
        setNotice('Recording was interrupted. Check the saved conversation for missing audio.');
      }
      // A native finish resets duration. Do not present a pre-lock sample
      // as the file duration if the metadata probe is also unavailable.
      const seconds = recorder.getStatus().durationMillis / 1000 || 0;
      unsaved.current.set(active.userId, { ...active, seconds, audio: { ...active.audio, uri } });
      // A notification Stop saves through the same durable queue as the app Stop button.
      void stopRecording(active.userId);
    } else {
      setError('The microphone stopped without producing a file. Please try recording again.');
      releasing.current = releaseRecordingSession();
    }
  };
  useEffect(() => {
    if (!recording) return;
    let interval: ReturnType<typeof setInterval> | undefined;
    function sample() {
      const clip = activeRecording.current;
      if (!clip || stoppingManually.current) return;
      const status = recorder.getStatus();
      if (status.durationMillis > 0) {
        clip.seconds = status.durationMillis / 1000;
        clock.update(clip.seconds);
        setInterrupted(status.canRecord && !status.isRecording);
      }
    }
    function sleep() {
      if (interval !== undefined) clearInterval(interval);
      interval = undefined;
    }
    function visibility(state: string) {
      if (state !== 'active') return sleep();
      if (interval !== undefined) return;
      sample();
      interval = setInterval(sample, 1000);
    }
    // The native recorder owns the audio and duration limit. Leave its finish
    // listener attached while locked, with no JS clock to wake the phone.
    const subscription = AppState.addEventListener('change', visibility);
    visibility(AppState.currentState ?? 'active');
    return () => { sleep(); subscription.remove(); };
  }, [recording, recorder, clock]);

  async function startRecording() {
    if (operationInProgress.current || activeRecording.current || (user && unsaved.current.has(user.id))) return;
    setError(null);
    setNotice(null);
    setNeedsNotificationSettings(false);
    setNeedsMicrophoneSettings(false);
    if (!user) {
      setError('Please sign in before recording a conversation.');
      return;
    }

    operationInProgress.current = true;
    setStarting(true);
    const stillHere = () => currentOwner.current === user.id;
    let prepared = false;
    try {
      if (!await hasAIConsent(user.id, true)) {
        if (stillHere()) setNotice(RECORDING_OFF);
        return;
      }
      if (!stillHere()) return;
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!stillHere()) return;
      setNeedsMicrophoneSettings(!permission.granted && permission.canAskAgain === false);
      if (!permission.granted) {
        setError(permission.canAskAgain === false
          ? 'Allow microphone access in Settings, then tap Record again.'
          : 'Allow microphone access to record a conversation.');
        return;
      }
      const notifications = await recordingNotificationPermission();
      if (!stillHere()) return;
      if (notifications !== 'granted') {
        const settings = notifications === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN;
        setNeedsNotificationSettings(settings);
        setError(settings ? 'Allow notifications in Settings so Mirra can record with the screen locked. Then tap Record again.'
          : 'Tap Record and allow notifications to record with the screen locked.');
        return;
      }
      if (releasing.current) {
        await releasing.current;
        releasing.current = null;
        if (!stillHere()) return;
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        allowsBackgroundRecording: Platform.OS !== 'web',
        interruptionMode: 'doNotMix',
        shouldRouteThroughEarpiece: false,
      });
      // Explicit options create a fresh iOS file, so late finish events cannot match the next clip.
      await recorder.prepareToRecordAsync(RECORDING_OPTIONS);
      prepared = true;
      // Permission sheets, slow preparation and account changes can outlive the original tap.
      if (!await hasAIConsent(user.id, true) || !stillHere() || AppState?.currentState === 'background') {
        throw new Error('Recording did not start. Return to Mirra and tap Record again.');
      }
      clock.update(0);
      setInterrupted(false);
      activeRecording.current = {
        id: recordingId(), userId: user.id, startedAt: new Date().toISOString(), seconds: 0,
        audio: { uri: Platform.OS === 'web' ? '' : recorder.uri ?? '', name: recordingName(), type: recordingMimeType() },
      };
      recorder.record({ forDuration: MAX_RECORDING_SECONDS });
      // The iOS duration overload updates its state even if AVAudioRecorder
      // declines to start. The live property reads the underlying microphone.
      if (Platform.OS === 'ios' && activeRecording.current && recorder.isRecording === false) {
        throw new Error('The microphone did not start. Finish any active call and tap Record again.');
      }
      setRecording(!!activeRecording.current);
    } catch (err) {
      activeRecording.current = null;
      if (prepared) await recorder.stop().catch(() => {});
      await releaseRecordingSession();
      if (stillHere()) setError(friendlyErrorMessage(err, 'Could not start the microphone recording.'));
    } finally {
      operationInProgress.current = false;
      setStarting(false);
      if (unsaved.current.has(user.id)) void stopRecording(user.id);
    }
  }

  async function stopRecording(owner = activeRecording.current?.userId ?? currentOwner.current): Promise<boolean> {
    if (operationInProgress.current) return false;
    if (!owner || (!activeRecording.current && !unsaved.current.has(owner))) return true;
    operationInProgress.current = true;
    setSaving(true);
    setError(null);
    try {
      const active = activeRecording.current;
      if (active && active.userId === owner) {
        active.seconds = recorder.getStatus().durationMillis / 1000 || active.seconds;
        stoppingManually.current = true;
        try {
          await recorder.stop();
        } catch (err) {
          if (recorder.getStatus().isRecording) throw err;
        }
        const uri = active.audio.uri || recorder.uri;
        if (!uri) {
          activeRecording.current = null;
          setRecording(false);
          setError('No audio file was created. Please try recording again.');
          return false;
        }
        unsaved.current.set(owner, { ...active, audio: { ...active.audio, uri } });
        activeRecording.current = null;
        setRecording(false);
      }
      const clip = unsaved.current.get(owner);
      if (!clip) return true;
      // Native finish resets the timer. The file includes time captured while locked.
      if (Platform.OS !== 'web') clip.seconds = await getAudioDuration(clip.audio.uri, 1000).catch(() => clip.seconds);
      await queue.enqueue(clip);
      if (Platform.OS === 'web') URL.revokeObjectURL(clip.audio.uri);
      unsaved.current.delete(owner);
      return true;
    } catch (err) {
      if (currentOwner.current === owner) setError(unsaved.current.has(owner)
        ? 'Recording is not saved yet. Keep Mirra open, free some device storage, then save again.'
        : friendlyErrorMessage(err, 'Could not finish recording. Please try stopping it again.'));
      return false;
    } finally {
      if (!activeRecording.current) {
        await releaseRecordingSession();
      }
      stoppingManually.current = false;
      setSaving(false);
      operationInProgress.current = false;
    }
  }

  useEffect(() => {
    if (activeRecording.current && activeRecording.current.userId !== user?.id) void stopRecording();
  }, [user?.id, recording]);

  useEffect(() => {
    setError(null);
    setNotice(null);
  }, [user?.id]);

  useEffect(() => {
    if (notice !== RECORDING_OFF || !user) return;
    return onAIConsentChange((owner, allowed) => {
      if (owner === user.id && allowed) setNotice(current => current === RECORDING_OFF ? null : current);
    });
  }, [notice, user?.id]);

  const hasRetry = !!user && unsaved.current.has(user.id);
  const toggleRecording = () => activeRecording.current || hasRetry ? stopRecording() : startRecording();

  return {
    isRecording: recording,
    isRecordingPaused: recording && interrupted,
    needsMicrophoneSettings, needsNotificationSettings, recordingNotice: notice,
    ...queue,
    isSavingRecording: saving,
    isStartingRecording: starting,
    hasUnsavedRecording: hasRetry || (!!activeRecording.current && activeRecording.current.userId === user?.id && !recording),
    error,
    clock,
    startRecording,
    stopRecording,
    toggleRecording,
  };
}

const RecordingContext = createContext<ReturnType<typeof useRecorderState> | null>(null);

export function RecordingProvider({ children }: { children: ReactNode }) {
  return createElement(RecordingContext.Provider, { value: useRecorderState() }, children);
}

export function useRecordAudio() {
  const value = useContext(RecordingContext);
  if (!value) throw new Error('useRecordAudio must be used within RecordingProvider');
  return value;
}

export function RecordingTime() {
  const { clock } = useRecordAudio();
  const seconds = useSyncExternalStore(clock.subscribe, clock.get, clock.get);
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? hours + ':' + two(minutes) : String(minutes)) + ':' + two(seconds % 60);
}
