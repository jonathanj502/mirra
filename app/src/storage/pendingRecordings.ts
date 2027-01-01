import * as FileSystem from 'expo-file-system/legacy';

export type PendingRecording = {
  id: string;
  userId: string;
  startedAt: string;
  seconds: number;
  title?: string;
  discardRequested?: boolean;
  rejected?: boolean;
  needsRecovery?: boolean;
  missingAudio?: boolean;
  audio: { uri: string; name: string; type: string };
};

export function recordingId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function directory(userId: string, id = '') {
  if (!FileSystem.documentDirectory) throw new Error('Recording storage is unavailable.');
  return `${FileSystem.documentDirectory}pending-recordings/${encodeURIComponent(userId)}/${id}`;
}

// Never offer a live or still-saving capture to the upload queue. On a cold
// restart this set is empty and a lone capture.json becomes a local draft.
const activeCaptures = new Set<string>();

export async function reserveIPhoneCapture(clip: PendingRecording) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(clip.userId) ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(clip.id)) throw new Error('Invalid recording identity.');
  const folder = directory(clip.userId, clip.id);
  if (activeCaptures.has(folder)) throw new Error('This recording folder is already in use.');
  activeCaptures.add(folder);
  const uri = folder + '/recording.m4a';
  let created = false;
  try {
    if ((await FileSystem.getInfoAsync(folder)).exists) throw new Error('This recording folder is already in use.');
    await FileSystem.makeDirectoryAsync(directory(clip.userId), { intermediates: true });
    await FileSystem.makeDirectoryAsync(folder);
    created = true;
    await FileSystem.writeAsStringAsync(folder + '/capture.json', JSON.stringify({
      ...clip, audio: { ...clip.audio, uri },
    }));
  } catch (error) {
    if (created) await FileSystem.deleteAsync(folder, { idempotent: true }).catch(() => {});
    activeCaptures.delete(folder);
    throw error;
  }
  return {
    uri,
    async abandon(attempted: boolean) {
      try {
        // Only remove an unused reservation. If native capture might have
        // produced bytes, preserve them for recovery after a restart.
        if (!attempted && activeCaptures.has(folder)) await FileSystem.deleteAsync(folder, { idempotent: true });
      } finally {
        activeCaptures.delete(folder);
      }
    },
  };
}

export async function savePendingRecording(recording: PendingRecording): Promise<PendingRecording> {
  const folder = directory(recording.userId, recording.id);
  // A late terminal event can outlive the in-memory reservation. A file at
  // the exact destination must still use its journal, never a second copy.
  const direct = activeCaptures.has(folder) || recording.needsRecovery ||
    recording.audio.uri.endsWith('/pending-recordings/' + encodeURIComponent(recording.userId) + '/' + recording.id + '/recording.m4a');
  if (!direct) await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  // Picker filenames are display metadata, not paths or our manifest filenames.
  const uri = folder + (direct ? '/recording.m4a' : '/audio');
  if (direct) {
    if (!activeCaptures.has(folder) && (!(await FileSystem.getInfoAsync(folder + '/capture.json')).exists ||
        (await FileSystem.getInfoAsync(folder + '/recording.json')).exists)) {
      throw new Error('This recording is no longer awaiting recovery.');
    }
    const info = await FileSystem.getInfoAsync(uri);
    const missingAudio = !info.exists || info.isDirectory || !info.size;
    if (missingAudio || (activeCaptures.has(folder) && recording.needsRecovery)) {
      activeCaptures.delete(folder);
      return { ...recording, audio: { ...recording.audio, uri }, needsRecovery: true, missingAudio };
    }
  }
  // Copy before publishing the manifest; never move/delete the only original on a failed save.
  if (!direct && recording.audio.uri !== uri) await FileSystem.copyAsync({ from: recording.audio.uri, to: uri });
  const saved = { ...recording, needsRecovery: undefined, audio: { ...recording.audio, uri } };
  await FileSystem.writeAsStringAsync(`${folder}/recording.tmp`, JSON.stringify(saved));
  await FileSystem.moveAsync({ from: `${folder}/recording.tmp`, to: `${folder}/recording.json` });
  if (direct) {
    activeCaptures.delete(folder);
    await FileSystem.deleteAsync(folder + '/capture.json', { idempotent: true }).catch(() => {});
  } else if (FileSystem.cacheDirectory && recording.audio.uri.startsWith(FileSystem.cacheDirectory)) {
    await FileSystem.deleteAsync(recording.audio.uri, { idempotent: true }).catch(() => {});
  }
  return saved;
}

export async function listPendingRecordings(userId: string, onUnreadable?: () => void): Promise<PendingRecording[]> {
  const root = directory(userId);
  if (!(await FileSystem.getInfoAsync(root)).exists) return [];
  const recordings: PendingRecording[] = [];
  const entries = await FileSystem.readDirectoryAsync(root);
  const discards = new Set(entries.filter(name => name.endsWith('.discard')).map(name => name.slice(0, -8)));
  for (const id of discards) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) continue;
    recordings.push({ id, userId, startedAt: '', seconds: 0, discardRequested: true,
      audio: { uri: '', name: '', type: '' } });
  }
  for (const id of entries) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || discards.has(id) || activeCaptures.has(root + id)) continue;
    try {
      const manifest = `${root}${id}/recording.json`;
      const temporary = `${root}${id}/recording.tmp`;
      const capture = `${root}${id}/capture.json`;
      // A restart between the manifest write and rename can still recover the completed clip.
      const path = (await FileSystem.getInfoAsync(manifest)).exists ? manifest
        : (await FileSystem.getInfoAsync(capture)).exists ? capture : temporary;
      if (!(await FileSystem.getInfoAsync(path)).exists) continue;
      const recording: PendingRecording = JSON.parse(await FileSystem.readAsStringAsync(path));
      if (recording.userId !== userId || recording.id !== id || typeof recording.startedAt !== 'string') {
        throw new Error('Invalid recording metadata.');
      }
      // Rebase the saved filename when iOS changes the application's container path.
      const filename = recording.audio.uri.split('/').pop();
      if (!filename || filename === '.' || filename === '..') throw new Error('Invalid audio path.');
      if (path === capture) {
        if (filename !== 'recording.m4a') throw new Error('Invalid capture file.');
        recording.needsRecovery = true;
        const audio = await FileSystem.getInfoAsync(root + id + '/recording.m4a');
        recording.missingAudio = !audio.exists || audio.isDirectory || !audio.size;
      }
      recording.audio.uri = `${root}${id}/${filename}`;
      recording.rejected = (await FileSystem.getInfoAsync(`${root}${id}/rejected`)).exists;
      recordings.push(recording);
    } catch {
      // Keep the damaged folder intact and let other recordings recover.
      if (!onUnreadable) throw new Error('Could not read saved recordings.');
      onUnreadable();
    }
  }
  return recordings.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

// Separate flags leave the only audio file and its manifest untouched. Existence
// alone is enough, even if a write is interrupted after opening the marker.
export async function markRecording(recording: PendingRecording, action: 'discard' | 'rejected') {
  const folder = directory(recording.userId, recording.id);
  // A successful upload may concurrently remove the audio directory.
  await FileSystem.writeAsStringAsync(action === 'discard' ? folder + '.discard' : folder + '/rejected', '1');
}

export async function readPendingAudio(recording: PendingRecording) {
  if (recording.needsRecovery) throw new Error('Recover this recording before uploading.');
  if (!(await FileSystem.getInfoAsync(recording.audio.uri)).exists) throw new Error('The saved audio file is missing.');
  return recording.audio;
}

export function releasePendingAudio(_audio: PendingRecording['audio']) {}

export async function removePendingRecording(recording: PendingRecording) {
  const folder = directory(recording.userId, recording.id);
  if (recording.needsRecovery && (await FileSystem.getInfoAsync(folder + '/recording.json')).exists) {
    throw new Error('This recording was already recovered. Refresh before discarding.');
  }
  await FileSystem.deleteAsync(folder, { idempotent: true });
  if (recording.discardRequested) await FileSystem.deleteAsync(folder + '.discard', { idempotent: true });
}

export async function clearPendingRecordings(userId: string) {
  await FileSystem.deleteAsync(directory(userId), { idempotent: true });
}
