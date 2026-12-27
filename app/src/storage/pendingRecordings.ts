import * as FileSystem from 'expo-file-system/legacy';

export type PendingRecording = {
  id: string;
  userId: string;
  startedAt: string;
  seconds: number;
  title?: string;
  discardRequested?: boolean;
  rejected?: boolean;
  audio: { uri: string; name: string; type: string };
};

export function recordingId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function directory(userId: string, id = '') {
  if (!FileSystem.documentDirectory) throw new Error('Recording storage is unavailable.');
  return `${FileSystem.documentDirectory}pending-recordings/${encodeURIComponent(userId)}/${id}`;
}

export async function savePendingRecording(recording: PendingRecording): Promise<PendingRecording> {
  const folder = directory(recording.userId, recording.id);
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  // Picker filenames are display metadata, not paths or our manifest filenames.
  const uri = `${folder}/audio`;
  // Copy before publishing the manifest; never move/delete the only original on a failed save.
  if (recording.audio.uri !== uri) await FileSystem.copyAsync({ from: recording.audio.uri, to: uri });
  const saved = { ...recording, audio: { ...recording.audio, uri } };
  await FileSystem.writeAsStringAsync(`${folder}/recording.tmp`, JSON.stringify(saved));
  await FileSystem.moveAsync({ from: `${folder}/recording.tmp`, to: `${folder}/recording.json` });
  if (FileSystem.cacheDirectory && recording.audio.uri.startsWith(FileSystem.cacheDirectory)) {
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
    if (id.endsWith('.discard') || discards.has(id)) continue;
    try {
      const manifest = `${root}${id}/recording.json`;
      const temporary = `${root}${id}/recording.tmp`;
      // A restart between the manifest write and rename can still recover the completed clip.
      const path = (await FileSystem.getInfoAsync(manifest)).exists ? manifest : temporary;
      if (!(await FileSystem.getInfoAsync(path)).exists) continue;
      const recording: PendingRecording = JSON.parse(await FileSystem.readAsStringAsync(path));
      if (recording.userId !== userId || recording.id !== id || typeof recording.startedAt !== 'string') {
        throw new Error('Invalid recording metadata.');
      }
      // Rebase the saved filename when iOS changes the application's container path.
      const filename = recording.audio.uri.split('/').pop();
      if (!filename || filename === '.' || filename === '..') throw new Error('Invalid audio path.');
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
  if (!(await FileSystem.getInfoAsync(recording.audio.uri)).exists) throw new Error('The saved audio file is missing.');
  return recording.audio;
}

export function releasePendingAudio(_audio: PendingRecording['audio']) {}

export async function removePendingRecording(recording: PendingRecording) {
  const folder = directory(recording.userId, recording.id);
  await FileSystem.deleteAsync(folder, { idempotent: true });
  if (recording.discardRequested) await FileSystem.deleteAsync(folder + '.discard', { idempotent: true });
}

export async function clearPendingRecordings(userId: string) {
  await FileSystem.deleteAsync(directory(userId), { idempotent: true });
}
