import AsyncStorage from '@react-native-async-storage/async-storage';
import { withdrawAIConsent } from '@/privacy/aiConsent';
import { clearPendingRecordings } from '@/storage/pendingRecordings';

const prefix = '@mirra/deleted-owner/';
const removed = new Set<string>();
const ownerId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function deletedInThisSession(owner: string) {
  return removed.has(owner);
}

// Browser storage events reach other tabs. The short-lived cleanup marker
// distinguishes a confirmed deletion from an ordinary sign-out, which must
// preserve offline work. Never accept an incoming session from this event.
export function watchAccountRemoval(
  authKey: string, forget: (owner: string) => void, retainOnly: (owner: string | null) => void,
) {
  function recheckOwner() {
    // A frozen page can miss both deletion and logout events. Never sign
    // in from this path. Keep the current view only for the same owner.
    let allowed: string | null = null;
    try {
      const raw = window.localStorage.getItem(authKey);
      const owner = raw && JSON.parse(raw)?.user?.id;
      if (typeof owner === 'string' && ownerId.test(owner) && !removed.has(owner)) allowed = owner;
    } catch { /* Hide the previous account when storage is unreadable. */ }
    retainOnly(allowed);
  }
  function restored(event: PageTransitionEvent) {
    if (event.persisted) recheckOwner();
  }
  function changed(event: StorageEvent) {
    if (event.storageArea !== window.localStorage) return;
    if (event.key === null) return recheckOwner();
    if (event.key.startsWith(prefix) && event.newValue === '1') {
      const owner = event.key.slice(prefix.length);
      if (!ownerId.test(owner) || removed.has(owner)) return;
      removed.add(owner);
      forget(owner);
      // A concurrent IndexedDB write can finish after the deleting tab's
      // cleanup but before this event. Sweep once in this tab as well. The
      // in-memory guard prevents marker writes bouncing between open tabs.
      void cleanDeletedAccount(owner).catch(() => {});
    } else if (event.key === authKey && event.oldValue) {
      try {
        const owner = JSON.parse(event.oldValue)?.user?.id;
        if (typeof owner !== 'string' || !ownerId.test(owner)) return;
        const current = window.localStorage.getItem(authKey);
        if (current && JSON.parse(current)?.user?.id === owner) return;
        forget(owner);
      } catch { recheckOwner(); }
    }
  }
  window.addEventListener('storage', changed);
  window.addEventListener('pageshow', restored);
  return () => {
    window.removeEventListener('storage', changed);
    window.removeEventListener('pageshow', restored);
  };
}

// Only called after the server has confirmed deletion. Remember just the
// owner's ID while cleanup is incomplete. Never enumerate or erase other audio.
export async function cleanDeletedAccount(owner: string): Promise<boolean> {
  removed.add(owner);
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
    if (ownerId.test(owner)) await cleanDeletedAccount(owner);
  }
}
