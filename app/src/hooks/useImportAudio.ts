import { useCallback, useEffect, useRef, useState } from 'react';
import * as DocumentPicker from 'expo-document-picker';
import { getAudioDuration } from '@/utils/audioDuration';
import { File, Paths } from 'expo-file-system';
import { friendlyErrorMessage } from '@/api/http';
import { useAuth } from '@/auth/AuthContext';
import { useRecordAudio } from '@/hooks/useRecordAudio';
import { recordingId } from '@/storage/pendingRecordings';
import { titleFromFilename } from '@/utils/timeFormat';
import { hasAIConsent, requestAIConsent } from '@/privacy/aiConsent';
import { MAX_AUDIO_BYTES, MAX_RECORDING_SECONDS } from '@/config/recording';

const AUDIO_TYPES = [
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/x-m4a',
  'audio/x-wav',
  'audio/ogg',
  'audio/aac',
  'audio/webm',
];

function mimeTypeFor(name: string, provided?: string | null): string {
  const type = provided?.split(';', 1)[0].trim().toLowerCase();
  if (type && AUDIO_TYPES.includes(type)) return type;
  const ext = name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'm4a' || ext === 'mp4') return 'audio/mp4';
  if (ext === 'ogg') return 'audio/ogg';
  if (ext === 'aac') return 'audio/aac';
  if (ext === 'webm') return 'audio/webm';
  return '';
}

export function useImportAudio() {
  const { user } = useAuth();
  const { enqueue } = useRecordAudio();
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentUserId = useRef(user?.id);
  currentUserId.current = user?.id;
  const activeImport = useRef<AbortController | null>(null);
  useEffect(() => () => { activeImport.current?.abort(); }, [user?.id]);

  const importAudio = useCallback(async (): Promise<void> => {
    if (activeImport.current) return;
    const controller = new AbortController();
    activeImport.current = controller;
    const userId = user?.id;
    const isCurrent = () => !controller.signal.aborted && currentUserId.current === userId;
    let picked: string | undefined;
    let saved = false;
    setImporting(true);
    setError(null);
    try {
      if (!userId) {
        setError('Please sign in before uploading a conversation.');
        return;
      }

      if (!await requestAIConsent(userId) || !isCurrent()) return;
      const result = await DocumentPicker.getDocumentAsync({
        type: ['audio/*', ...AUDIO_TYPES],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      picked = asset.uri;
      if (!isCurrent()) return;
      const type = mimeTypeFor(asset.name, asset.mimeType);
      if (!AUDIO_TYPES.includes(type)) {
        setError('Unsupported audio type. Choose M4A, MP3, WAV, WebM, AAC, or OGG.');
        return;
      }
      const size = asset.size ?? asset.file?.size ?? new File(asset.uri).size;
      if (!Number.isFinite(size) || size <= 0) {
        setError('Could not read the audio file size. Choose a nonempty audio file.');
        return;
      }
      if (size > MAX_AUDIO_BYTES) {
        setError('Please choose an audio file of 2 GiB or smaller.');
        return;
      }

      // Native players cannot read every supported format (for example WebM on Apple).
      // Zero means unknown locally; the server always validates actual decoded duration.
      const durationSeconds = await getAudioDuration(asset.uri).catch(() => 0);
      if (!isCurrent()) return;
      // Apple includes encoder padding in MP3 metadata; this does not extend the server limit.
      if (durationSeconds > MAX_RECORDING_SECONDS + 1) {
        setError('Please choose a conversation no longer than 24 hours.');
        return;
      }
      if (!await requestAIConsent(userId) || !isCurrent()) return;
      if (!await hasAIConsent(userId) || !isCurrent()) return;
      const id = recordingId();
      const extension = type.includes('webm') ? 'webm' : type.includes('wav') ? 'wav' : type.includes('mpeg') ? 'mp3' : type.includes('ogg') ? 'ogg' : type.includes('aac') ? 'aac' : 'm4a';
      await enqueue({
        id, userId, startedAt: new Date().toISOString(), seconds: durationSeconds,
        audio: { uri: asset.uri, name: `mirra-import-${id}.${extension}`, type }, title: titleFromFilename(asset.name).slice(0, 200),
      }).catch(() => {
        throw new Error('Could not save this import on your device. Your original file is unchanged. Please try again.');
      });
      saved = true;
    } catch (err) {
      if (!isCurrent()) return;
      const message = friendlyErrorMessage(
        err,
        'Could not import that audio file. Check available device storage and try again.'
      );
      setError(message);
    } finally {
      // The picker owns a cache copy on both native platforms. Never delete
      // a caller's original, an arbitrary cache file, or a provider URI.
      if (!saved && picked?.startsWith('file://')) {
        try {
          const directory = Paths.cache.uri.replace(/\/$/, '') + '/DocumentPicker/';
          if (picked.startsWith(directory) && /^[\w.-]+$/.test(picked.slice(directory.length)) &&
              !['.', '..'].includes(picked.slice(directory.length))) new File(picked).delete();
        } catch { /* OS cache cleanup remains available. */ }
      }
      activeImport.current = null;
      setImporting(false);
    }
  }, [enqueue, user?.id]);

  return { importAudio, importing, error };
}
