import { ApiError, endpoint, parseResponse } from '@/api/http';
import { openAudioSource } from '@/storage/audioSource';
import {
  AccountExport,
  ConversationSummary,
  DebriefCard,
  FillerCount,
  ProfileSummary,
  ProgressSummary,
  ProgressWeekSummary,
  ReflectMessage,
  SessionResponse,
  UserSettings,
  UsageSummary,
} from '@/models/debrief';

type RawStats = {
  talk_listen_ratio: number;
  question_count: number;
  open_question_count?: number;
  closed_question_count?: number;
  interruption_count: number;
  average_turn_offset_ms?: number;
  turn_offset_series?: { t: string; ms: number }[];
  session_duration_minutes: number;
  user_speech_duration_minutes: number;
  other_speech_duration_minutes?: number | null;
  estimated_wpm: number;
  other_estimated_wpm?: number | null;
  user_volume_dbfs?: number | null;
  other_volume_dbfs?: number | null;
  user_pitch_hz?: number | null;
  other_pitch_hz?: number | null;
  energy_score?: number;
  energy_axes?: number[];
  energy_series_user?: number[];
  energy_series_other?: number[];
  lsm_score?: number;
  lsm_dimensions_user?: Record<string, number>;
  lsm_dimensions_reference?: Record<string, number>;
  total_word_count?: number;
  unique_word_count?: number;
  repeated_words?: RawFillerCount[] | null;
  vocabulary_richness?: number;
  filler_counts?: RawFillerCount[];
  metadata?: Record<string, unknown>;
};

type RawDebrief = {
  id: string;
  session_id: string;
  user_id: string;
  created_at: string;
  observation: string;
  pattern_to_reduce: string;
  thing_to_try_next: string;
  stats: RawStats;
  transcript?: string | null;
};

type RawUsage = {
  used_this_month: number;
  remaining: number;
  resets_at: string;
};

type RawConversationSummary = {
  id: string;
  title: string;
  created_at: string;
  duration_minutes: number;
  talk_listen_percent: number;
  question_count: number;
  interruption_count: number;
  energy_score?: number;
  lsm_score?: number;
  vocabulary_richness?: number;
  tone: string;
  note: string;
};

type RawFillerCount = {
  phrase: string;
  count: number;
};

type RawProgressWeek = {
  week_key: string;
  label: string;
  starts_at: string;
  ends_at: string;
  conversation_count: number;
  total_minutes: number;
  daily_minutes: number[];
  daily_questions: number[];
  daily_open_questions?: number[];
  daily_closed_questions?: number[];
  daily_interruptions: number[];
  average_session_minutes: number;
  talk_listen_percent: number;
  average_questions: number;
  total_questions: number;
  total_open_questions?: number;
  total_closed_questions?: number;
  interruption_count: number;
  average_turn_offset_ms?: number;
  daily_turn_offsets?: (number | null)[];
  average_wpm: number;
  energy_score?: number;
  energy_axes?: number[];
  lsm_average?: number;
  vocabulary_unique_words?: number;
  vocabulary_total_words?: number;
  vocabulary_richness?: number;
  top_fillers: RawFillerCount[];
  wins: string[];
  nudges: string[];
  conversations: RawConversationSummary[];
};

type RawProgressSummary = {
  generated_at: string;
  current_week_index: number;
  weeks: RawProgressWeek[];
};

type RawProfileSummary = {
  total_conversations: number;
  total_minutes: number;
  average_questions: number;
  talk_listen_percent: number;
  used_this_month: number;
  remaining: number;
  resets_at: string;
};

type RawUserSettings = {
  notifications_enabled: boolean;
  weekly_summary_day: UserSettings['weeklySummaryDay'];
  weekly_summary_time: UserSettings['weeklySummaryTime'];
  reflection_reminders: boolean;
  product_updates: boolean;
  save_transcripts: boolean;
  include_transcript_in_reflect: boolean;
  coaching_tone: UserSettings['coachingTone'];
  coaching_goal?: UserSettings['coachingGoal'];
  coaching_depth: UserSettings['coachingDepth'];
};

type RawAccountExport = {
  pending_recordings?: Record<string, unknown>[];
  completed_upload_receipts?: Record<string, unknown>[];
  deleted_conversation_ids?: string[];
  exported_at: string;
  user_id: string;
  profile: RawProfileSummary;
  settings: RawUserSettings;
  debriefs: RawDebrief[];
};

function camelizeKeys<T>(raw: Record<string, unknown>): T {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    result[key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())] = value;
  }
  return result as T;
}

function toStats(raw: RawStats) {
  return {
    talkListenRatio: raw.talk_listen_ratio,
    questionCount: raw.question_count,
    openQuestionCount: raw.open_question_count ?? 0,
    closedQuestionCount: raw.closed_question_count ?? 0,
    interruptionCount: raw.interruption_count,
    averageTurnOffsetMs: raw.average_turn_offset_ms ?? 0,
    turnOffsetSeries: raw.turn_offset_series ?? [],
    sessionDurationMinutes: raw.session_duration_minutes,
    userSpeechDurationMinutes: raw.user_speech_duration_minutes,
    otherSpeechDurationMinutes: raw.other_speech_duration_minutes ?? null,
    estimatedWpm: raw.estimated_wpm,
    otherEstimatedWpm: raw.other_estimated_wpm ?? null,
    userVolumeDbfs: raw.user_volume_dbfs ?? null,
    otherVolumeDbfs: raw.other_volume_dbfs ?? null,
    userPitchHz: raw.user_pitch_hz ?? null,
    otherPitchHz: raw.other_pitch_hz ?? null,
    energyScore: raw.energy_score ?? 0,
    energyAxes: raw.energy_axes ?? [0, 0, 0],
    energySeriesUser: raw.energy_series_user ?? [],
    energySeriesOther: raw.energy_series_other ?? [],
    lsmScore: raw.lsm_score ?? 0,
    lsmDimensionsUser: raw.lsm_dimensions_user ?? {},
    lsmDimensionsReference: raw.lsm_dimensions_reference ?? {},
    totalWordCount: raw.total_word_count ?? 0,
    uniqueWordCount: raw.unique_word_count ?? 0,
    repeatedWords: raw.repeated_words?.map(toFillerCount) ?? null,
    vocabularyRichness: raw.vocabulary_richness ?? 0,
    fillerCounts: raw.filler_counts?.map(toFillerCount) ?? [],
    metadata: raw.metadata ?? {},
  };
}

export function toDebrief(raw: RawDebrief): DebriefCard {
  return {
    id: raw.id,
    sessionId: raw.session_id,
    userId: raw.user_id,
    createdAt: raw.created_at,
    observation: raw.observation,
    patternToReduce: raw.pattern_to_reduce,
    thingToTryNext: raw.thing_to_try_next,
    stats: toStats(raw.stats),
    transcript: raw.transcript,
  };
}

function toUsage(raw: RawUsage): UsageSummary {
  return camelizeKeys<UsageSummary>(raw);
}

function toConversationSummary(raw: RawConversationSummary): ConversationSummary {
  return {
    id: raw.id,
    title: raw.title,
    createdAt: raw.created_at,
    durationMinutes: raw.duration_minutes,
    talkListenPercent: raw.talk_listen_percent,
    questionCount: raw.question_count,
    interruptionCount: raw.interruption_count,
    energyScore: raw.energy_score ?? 0,
    lsmScore: raw.lsm_score ?? 0,
    vocabularyRichness: raw.vocabulary_richness ?? 0,
    tone: raw.tone,
    note: raw.note,
  };
}

function toFillerCount(raw: RawFillerCount): FillerCount {
  return camelizeKeys<FillerCount>(raw);
}

function toProgressWeek(raw: RawProgressWeek): ProgressWeekSummary {
  return {
    weekKey: raw.week_key,
    label: raw.label,
    startsAt: raw.starts_at,
    endsAt: raw.ends_at,
    conversationCount: raw.conversation_count,
    totalMinutes: raw.total_minutes,
    dailyMinutes: raw.daily_minutes,
    dailyQuestions: raw.daily_questions,
    dailyOpenQuestions: raw.daily_open_questions ?? raw.daily_questions.map(() => 0),
    dailyClosedQuestions: raw.daily_closed_questions ?? raw.daily_questions.map(() => 0),
    dailyInterruptions: raw.daily_interruptions,
    averageSessionMinutes: raw.average_session_minutes,
    talkListenPercent: raw.talk_listen_percent,
    averageQuestions: raw.average_questions,
    totalQuestions: raw.total_questions,
    totalOpenQuestions: raw.total_open_questions ?? 0,
    totalClosedQuestions: raw.total_closed_questions ?? 0,
    interruptionCount: raw.interruption_count,
    averageTurnOffsetMs: raw.average_turn_offset_ms ?? 0,
    dailyTurnOffsets: raw.daily_turn_offsets ?? [null, null, null, null, null, null, null],
    averageWpm: raw.average_wpm,
    energyScore: raw.energy_score ?? 0,
    energyAxes: raw.energy_axes ?? [0, 0, 0],
    lsmAverage: raw.lsm_average ?? 0,
    vocabularyUniqueWords: raw.vocabulary_unique_words ?? 0,
    vocabularyTotalWords: raw.vocabulary_total_words ?? 0,
    vocabularyRichness: raw.vocabulary_richness ?? 0,
    topFillers: raw.top_fillers.map(toFillerCount),
    wins: raw.wins,
    nudges: raw.nudges,
    conversations: raw.conversations.map(toConversationSummary),
  };
}

function toProgressSummary(raw: RawProgressSummary): ProgressSummary {
  // The API returns newest first. The pager places older weeks to the left.
  const current = raw.weeks[raw.current_week_index]?.week_key;
  const weeks = raw.weeks.map(toProgressWeek).sort((a, b) => a.weekKey.localeCompare(b.weekKey));
  return {
    generatedAt: raw.generated_at,
    currentWeekIndex: current ? weeks.findIndex(week => week.weekKey === current) : Math.max(0, weeks.length - 1),
    weeks,
  };
}

function toProfileSummary(raw: RawProfileSummary): ProfileSummary {
  return camelizeKeys<ProfileSummary>(raw);
}

function toUserSettings(raw: RawUserSettings): UserSettings {
  return { ...camelizeKeys<UserSettings>(raw), coachingGoal: raw.coaching_goal ?? 'general' };
}

function toAccountExport(raw: RawAccountExport): AccountExport {
  // Older servers included short-lived completion receipts in the queue.
  const uploads = raw.pending_recordings ?? [];
  return {
    deletedConversationIds: raw.deleted_conversation_ids ?? [],
    pendingRecordings: uploads.filter(item => item.status !== 'completed'),
    completedUploadReceipts: raw.completed_upload_receipts ?? uploads.filter(item => item.status === 'completed'),
    exportedAt: raw.exported_at,
    userId: raw.user_id,
    profile: toProfileSummary(raw.profile),
    settings: toUserSettings(raw.settings),
    debriefs: raw.debriefs.map(toDebrief),
  };
}

function toRawUserSettingsPatch(patch: Partial<UserSettings>): Partial<RawUserSettings> {
  const raw: Partial<RawUserSettings> = {};
  if (patch.notificationsEnabled !== undefined) raw.notifications_enabled = patch.notificationsEnabled;
  if (patch.weeklySummaryDay !== undefined) raw.weekly_summary_day = patch.weeklySummaryDay;
  if (patch.weeklySummaryTime !== undefined) raw.weekly_summary_time = patch.weeklySummaryTime;
  if (patch.reflectionReminders !== undefined) raw.reflection_reminders = patch.reflectionReminders;
  if (patch.productUpdates !== undefined) raw.product_updates = patch.productUpdates;
  if (patch.saveTranscripts !== undefined) raw.save_transcripts = patch.saveTranscripts;
  if (patch.includeTranscriptInReflect !== undefined) raw.include_transcript_in_reflect = patch.includeTranscriptInReflect;
  if (patch.coachingTone !== undefined) raw.coaching_tone = patch.coachingTone;
  if (patch.coachingGoal !== undefined) raw.coaching_goal = patch.coachingGoal;
  if (patch.coachingDepth !== undefined) raw.coaching_depth = patch.coachingDepth;
  return raw;
}

export async function fetchUsage(token: string): Promise<UsageSummary> {
  const raw = await fetch(endpoint('/usage'), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawUsage>(r));
  return toUsage(raw);
}

export const HISTORY_PAGE_SIZE = 25;

export async function fetchDebriefs(token: string, offset = 0): Promise<DebriefCard[]> {
  const raw = await fetch(endpoint(`/debriefs?limit=${HISTORY_PAGE_SIZE}&offset=${offset}&include_transcript=false`), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawDebrief[]>(r));
  return raw.map(toDebrief);
}

export async function fetchDebrief(token: string, id: string, includeTranscript = true): Promise<DebriefCard> {
  const raw = await fetch(endpoint('/debriefs/' + encodeURIComponent(id) + (includeTranscript ? '' : '?include_transcript=false')), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawDebrief>(r));
  return toDebrief(raw);
}

export async function deleteDebrief(token: string, id: string): Promise<void> {
  await fetch(endpoint(`/debriefs/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<void>(r));
}

export async function fetchProgressSummary(token: string): Promise<ProgressSummary> {
  const raw = await fetch(endpoint('/analytics/progress'), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawProgressSummary>(r));
  return toProgressSummary(raw);
}

export async function fetchProfileSummary(token: string): Promise<ProfileSummary> {
  const raw = await fetch(endpoint('/profile/summary'), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawProfileSummary>(r));
  return toProfileSummary(raw);
}

export async function exportAccountData(token: string): Promise<AccountExport> {
  const raw = await fetch(endpoint('/account/export'), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawAccountExport>(r));
  return toAccountExport(raw);
}

export async function deleteAccount(token: string): Promise<void> {
  await fetch(endpoint('/account'), {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
  }).then(r => parseResponse<void>(r));
}

export async function fetchUserSettings(token: string): Promise<UserSettings> {
  const raw = await fetch(endpoint('/settings'), {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => parseResponse<RawUserSettings>(r));
  return toUserSettings(raw);
}

export async function updateUserSettings(token: string, patch: Partial<UserSettings>): Promise<UserSettings> {
  const raw = await fetch(endpoint('/settings'), {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(toRawUserSettingsPatch(patch)),
  }).then((r) => parseResponse<RawUserSettings>(r));
  return toUserSettings(raw);
}

export async function sendReflection(
  token: string,
  payload: { conversationId?: string; weekKey?: string; prompt: string; messages: ReflectMessage[] }
): Promise<{ reply: string; usedModel: boolean }> {
  const path = payload.weekKey ? '/reflect/week/' + encodeURIComponent(payload.weekKey) : '/reflect';
  const raw = await fetch(endpoint(path), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      conversation_id: payload.conversationId,
      prompt: payload.prompt,
      messages: payload.messages,
    }),
  }).then((r) => {
    if (payload.weekKey && (r.status === 404 || r.status === 405)) {
      throw new ApiError('Weekly coaching is unavailable for that week. Refresh Progress or try again after the server is updated.', r.status);
    }
    return parseResponse<{ reply: string; used_model: boolean }>(r);
  });
  return { reply: raw.reply, usedModel: raw.used_model };
}

export async function uploadSession(
  token: string,
  audio: { uri: string; name: string; type: string },
  metadata: { title?: string; clientDurationSeconds?: number; recordingId?: string; startedAt?: string },
  signal?: AbortSignal,
  options?: { retryFailed?: boolean; onAdmitted?: () => void; accessToken?: () => Promise<string>; onProgress?: (message: string) => void }
): Promise<SessionResponse> {
  if (!metadata.recordingId) throw new Error('A saved recording ID is required.');
  const source = await openAudioSource(audio.uri);
  const path = `/recordings/${encodeURIComponent(metadata.recordingId)}`;
  type UploadState = { status: string; uploaded_bytes: number; chunk_bytes: number; progress: number;
    error?: string; error_status?: number; debrief?: RawDebrief; used_this_month: number; remaining: number };
  async function request(url: string, init: RequestInit = {}): Promise<UploadState> {
    if (signal?.aborted) throw new Error('Upload paused.');
    const currentToken = options?.accessToken ? await options.accessToken() : token;
    if (signal?.aborted) throw new Error('Upload paused.');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    // Bound each small request, not the lifetime of a multi-hour recording job.
    const timer = setTimeout(abort, 120_000);
    try {
      return await fetch(endpoint(url), { ...init,
        headers: { ...init.headers, Authorization: `Bearer ${currentToken}` }, signal: controller.signal,
      }).then(r => parseResponse<UploadState>(r));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  try {
    let state = await request('/recordings', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recording_id: metadata.recordingId, total_bytes: source.size, retry_failed: options?.retryFailed === true,
        content_type: audio.type, filename: audio.name, title: metadata.title,
        started_at: metadata.startedAt, client_duration_seconds: metadata.clientDurationSeconds }),
    });
    options?.onAdmitted?.();
    while (state.status === 'uploading' && state.uploaded_bytes < source.size) {
      const offset = state.uploaded_bytes;
      const length = Math.min(state.chunk_bytes, 4 * 1024 * 1024);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0) {
        throw new Error('Invalid upload position from server.');
      }
      options?.onProgress?.(`Uploading · ${Math.floor(100 * offset / source.size)}%`);
      const body = await source.read(offset, Math.min(source.size, offset + length));
      state = await request(`${path}/audio?offset=${offset}`, { method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' }, body });
      if (state.uploaded_bytes <= offset) throw new Error('The upload did not advance. Your saved audio will resume.');
    }
    if (state.status === 'uploading') state = await request(`${path}/complete`, { method: 'POST' });
    let lastProgress = '';
    let lastProgressAt = Date.now();
    let pollMs = 5000;
    while (state.status !== 'completed') {
      if (state.status === 'failed') {
        const status = state.error_status || 503;
        throw new ApiError(state.error || 'Could not finish processing.', status, status >= 500, status >= 500);
      }
      if (state.status === 'cancelled') throw new ApiError('This recording was discarded.', 410);
      if (!['queued', 'processing'].includes(state.status)) throw new Error('Invalid recording status from server.');
      // A stalled remote job must not monopolize the local queue indefinitely.
      const progress = `${state.status}:${state.progress}`;
      if (progress !== lastProgress) {
        lastProgress = progress;
        lastProgressAt = Date.now();
        pollMs = 5000;
      } else if (Date.now() - lastProgressAt >= 10 * 60_000) {
        throw new ApiError('Still processing. Mirra will check again automatically.', 503, true);
      } else {
        pollMs = Math.min(30_000, pollMs * 2);
      }
      options?.onProgress?.(state.status === 'queued' ? 'Waiting for processing' : `Processing · ${state.progress}%`);
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new Error('Upload paused.')); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, pollMs);
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      });
      state = await request(path);
    }
    if (!state.debrief) throw new Error('The saved debrief is not available yet.');
    return { debrief: toDebrief(state.debrief), usedThisMonth: state.used_this_month, remaining: state.remaining };
  } finally {
    source.close();
  }
}

export async function discardRecording(token: string, recordingId: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    await fetch(endpoint(`/recordings/${encodeURIComponent(recordingId)}`), {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
    }).then(r => parseResponse<void>(r));
  } finally {
    clearTimeout(timer);
  }
}
