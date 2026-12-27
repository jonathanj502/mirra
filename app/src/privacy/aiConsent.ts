import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, Platform } from 'react-native';

export const AI_DISCLAIMER = 'We don’t sell your data. Mirra shares audio, transcripts, metrics, and chats with OpenAI for coaching. You control transcript saving.';
export const RECORDING_NOTICE = 'You’re responsible for following local recording laws. Some places require everyone’s consent. Before each recording, tell everyone and get their permission to record and share the full conversation with Mirra and OpenAI for analysis.';
const BACKGROUND_NOTICE = 'Recording continues when your screen locks. Tap Stop to finish.';
// Older values approved AI use, but never acknowledged the recording disclosure.
const RECORDING_ACK = 'recording-ack-v1';
const AI_ALLOWED = new Set(['allowed', 'recording', RECORDING_ACK]);

// Consent is per account on this device. Bump the version if data use changes.
const consentKey = (userId: string) => `@mirra/ai-consent/v1/${userId}`;
const pending = new Map<string, Promise<boolean>>();
const listeners = new Set<(owner: string, allowed: boolean) => void>();

// The queue can sleep until a choice changes in Home, Profile, Import or Reflect.
export function onAIConsentChange(listener: (owner: string, allowed: boolean) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function hasAIConsent(userId: string, recording = false): Promise<boolean> {
  const saved = await AsyncStorage.getItem(consentKey(userId));
  return recording ? saved === RECORDING_ACK : AI_ALLOWED.has(saved ?? '');
}

async function confirmConsent(userId: string, recording: boolean): Promise<boolean> {
  const key = consentKey(userId);
  const saved = await AsyncStorage.getItem(key);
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
  await AsyncStorage.setItem(key, recording ? RECORDING_ACK : 'allowed');
  if (!allowed) listeners.forEach(notify => notify(userId, true));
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

export async function withdrawAIConsent(userId: string): Promise<void> {
  await pending.get(userId)?.catch(() => {});
  await AsyncStorage.removeItem(consentKey(userId));
  listeners.forEach(notify => notify(userId, false));
}
