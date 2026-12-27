import AsyncStorage from '@react-native-async-storage/async-storage';
import { withdrawAIConsent } from '@/privacy/aiConsent';
import { clearPendingRecordings } from '@/storage/pendingRecordings';

const prefix = '@mirra/deleted-owner/';

// Only called after the server has confirmed deletion. Remember just the
// owner's ID while cleanup is incomplete. Never enumerate or erase other audio.
export async function cleanDeletedAccount(owner: string): Promise<boolean> {
  const key = prefix + owner;
  const marked = await AsyncStorage.setItem(key, '1').then(() => true, () => false);
  const results = await Promise.allSettled([clearPendingRecordings(owner), withdrawAIConsent(owner, true)]);
  if (results.some(result => result.status === 'rejected')) {
    // Removing files above may have freed enough storage for a retry marker.
    if (!marked) await AsyncStorage.setItem(key, '1').catch(() => {});
    return false;
  }
  await AsyncStorage.removeItem(key).catch(() => {});
  return true;
}

export async function resumeDeletedAccountCleanup() {
  const keys = await AsyncStorage.getAllKeys();
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const owner = key.slice(prefix.length);
    if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(owner)) await cleanDeletedAccount(owner);
  }
}