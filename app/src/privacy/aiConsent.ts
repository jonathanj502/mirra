import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, Platform } from 'react-native';

export const AI_DISCLAIMER = 'We don’t sell your data. Mirra shares audio, transcripts, metrics, and chats with OpenAI for coaching. You control transcript saving.';
export const RECORDING_NOTICE = 'You’re responsible for following local recording laws. Some places require everyone’s consent. Before each recording, tell everyone and get their permission to record and share the full conversation with Mirra and OpenAI for analysis.';
export const BACKGROUND_NOTICE = 'Recording continues when your screen locks. Tap Stop to finish.';
// Older values approved AI use, but never acknowledged the recording disclosure.
const RECORDING_ACK = 'recording-ack-v1';
const PAUSED = 'off';
const AI_ONLY = 'setup-ai-only-v1';
const AI_ALLOWED = new Set(['allowed', 'recording', RECORDING_ACK, AI_ONLY]);

// Consent is per account on this device. Bump the version if data use changes.
const consentKey = (userId: string) => `@mirra/ai-consent/v1/${userId}`;
// A full device may allow removing an approval but fail to save even a short
// opt-out. Remember only the refusal in memory, never a grant.
const sessionPauses = new Set<string>();
async function readChoice(userId: string) {
  return sessionPauses.has(userId) ? PAUSED : AsyncStorage.getItem(consentKey(userId));
}

const pending = new Map<string, Promise<boolean>>();
const listeners = new Set<(owner: string, allowed: boolean) => void>();

// The queue can sleep until a choice changes in Home, Profile, Import or Reflect.
export function onAIConsentChange(listener: (owner: string, allowed: boolean) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Older AI-only choices never covered recording. Existing recording approvals
// and a deliberate decision to skip setup both survive cold starts.
export async function readConsent(userId: string) {
  const saved = await readChoice(userId);
  return {
    completed: saved === RECORDING_ACK || saved === PAUSED || saved === AI_ONLY,
    recording: saved === RECORDING_ACK,
    ai: AI_ALLOWED.has(saved ?? ''),
  };
}

export async function saveSetupChoice(userId: string, allow: boolean) {
  const key = consentKey(userId);
  try {
    await AsyncStorage.setItem(key, allow ? RECORDING_ACK : PAUSED);
    sessionPauses.delete(userId);
  } catch (error) {
    if (allow) throw error;
    // Do not report success if an old approval could survive a restart.
    await AsyncStorage.removeItem(key);
    sessionPauses.add(userId);
  }
  listeners.forEach(notify => notify(userId, allow));
  return !sessionPauses.has(userId);
}

export async function hasAIConsent(userId: string, recording = false): Promise<boolean> {
  const state = await readConsent(userId);
  return recording ? state.recording : state.ai;
}

async function confirmConsent(userId: string, recording: boolean): Promise<boolean> {
  const key = consentKey(userId);
  const saved = await readChoice(userId);
  const allowed = AI_ALLOWED.has(saved ?? '');
  if (allowed && (!recording || saved === RECORDING_ACK)) return true;

  const title = recording ? 'Before you record' : 'Privacy & AI';
  const message = [
    recording && RECORDING_NOTICE,
    !allowed && AI_DISCLAIMER,
    recording && Platform.OS !== 'web' && BACKGROUND_NOTICE,
  ].filter(Boolean).join('\n\n');
  const accepted = Platform.OS === 'web'
    ? window.confirm(`${title}\n\n${message}`)
    : await new Promise<boolean>((resolve) => {
      Alert.alert(title, message, [
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: recording ? (allowed ? 'I understand' : 'I understand and allow AI') : 'Allow', onPress: () => resolve(true) },
      ], { cancelable: true, onDismiss: () => resolve(false) });
    });
  if (!accepted) return false;
  await AsyncStorage.setItem(key, recording ? RECORDING_ACK : saved === PAUSED ? AI_ONLY : 'allowed');
  sessionPauses.delete(userId);
  listeners.forEach(notify => notify(userId, true));
  return true;
}

export function requestAIConsent(userId?: string, recording = false): Promise<boolean> {
  if (!userId) return Promise.resolve(false);
  const existing = pending.get(userId);
  if (existing) return existing.then((allowed) => allowed ? requestAIConsent(userId, recording) : false);
  const request = confirmConsent(userId, recording)
    .catch(() => { throw new Error('Could not save your privacy choice. Please try again.'); })
    .finally(() => pending.delete(userId));
  pending.set(userId, request);
  return request;
}

export async function withdrawAIConsent(userId: string, forgetSetup = false) {
  await pending.get(userId)?.catch(() => {});
  if (!forgetSetup) return saveSetupChoice(userId, false);
  await AsyncStorage.removeItem(consentKey(userId));
  sessionPauses.delete(userId);
  listeners.forEach(notify => notify(userId, false));
  return true;
}
