// Home / Record screen.
import React, { useEffect } from 'react';
import { View, Pressable, StyleSheet, ActivityIndicator, AccessibilityInfo, Alert, Linking, Platform } from 'react-native';
import Svg, { Defs, RadialGradient, Stop, Circle, Rect, Path } from 'react-native-svg';
import { useIsFocused, useRouter } from 'expo-router';
import { Screen } from '@/components/Screen';
import { Body, Serif, SerifItalic, Eyebrow } from '@/components/Typography';
import { Icon } from '@/components/Icon';
import { colors, fonts } from '@/theme/tokens';
import { ConversationListItem } from '@/models/conversation';
import { useAuth } from '@/auth/AuthContext';
import { useDebriefs } from '@/hooks/useDebriefs';
import { useImportAudio } from '@/hooks/useImportAudio';
import { RecordingTime, useRecordAudio } from '@/hooks/useRecordAudio';
import { PendingRecording } from '@/storage/pendingRecordings';
import { useUserSettings } from '@/hooks/useUserSettings';
import { coachingGoalLabel } from '@/data/coachingGoals';
import { formatDuration } from '@/utils/timeFormat';

function RecordRing({ inset }: { inset: number }) {
  return (
    <View
      style={{
        position: 'absolute', top: inset, left: inset, right: inset, bottom: inset,
        borderRadius: 999, borderWidth: 1,
        borderColor: inset < -20 ? 'rgba(208,136,102,0.22)' : 'rgba(208,136,102,0.35)',
      }}
    />
  );
}

function RecordButton({
  size = 172,
  recording,
  unsaved,
  loading,
  disabled,
  onPress,
}: {
  size?: number;
  recording: boolean;
  unsaved: boolean;
  loading: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={loading || disabled}
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
      accessibilityRole="button"
      accessibilityLabel={unsaved ? 'Save recording again' : recording ? 'Stop recording' : 'Start recording'}
      accessibilityState={{ busy: loading, disabled: !!disabled || loading }}
    >
      <RecordRing inset={-28} />
      <RecordRing inset={-14} />
      <View style={[styles.recordBtn, recording && styles.recordBtnActive, (loading || disabled) && styles.recordBtnDisabled, { width: size, height: size, borderRadius: size / 2 }]}>
        <Svg width={size} height={size} style={{ position: 'absolute' }}>
          <Defs>
            <RadialGradient id="rec" cx="35%" cy="30%" r="75%">
              <Stop offset="0" stopColor="#AC6248" />
              <Stop offset="0.55" stopColor={colors.terracotta} />
              <Stop offset="1" stopColor="#7D412F" />
            </RadialGradient>
          </Defs>
          <Circle cx={size / 2} cy={size / 2} r={size / 2} fill="url(#rec)" />
        </Svg>
        {loading ? (
          <ActivityIndicator size="large" color="#fff" style={styles.micIcon} />
        ) : unsaved ? (
          <Body style={styles.saveLabel}>Save again</Body>
        ) : recording ? (
          <View style={styles.stopIcon} />
        ) : (
          <Svg viewBox="0 0 24 24" width={48} height={48} style={styles.micIcon}>
            <Rect x={9} y={3} width={6} height={12} rx={3} fill="#fff" />
            <Path d="M5 11a7 7 0 0 0 14 0" fill="none" stroke="#fff" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
            <Path d="M12 18v3" fill="none" stroke="#fff" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        )}
      </View>
    </Pressable>
  );
}

function RecentRow({ item, isLast, onPress }: { item: ConversationListItem; isLast: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={item.title + ', ' + item.when + ', ' + item.duration} onPress={onPress} style={[styles.recentRow, !isLast && styles.rowBorder]}>
      <View style={[styles.dot, { backgroundColor: colors[item.tone as keyof typeof colors] ?? colors.sage }]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Serif style={styles.recentTitle}>{item.title}</Serif>
        <Body style={styles.recentMeta}>
          {item.when} · {item.duration} · <SerifItalic style={styles.recentNote}>{item.note}</SerifItalic>
        </Body>
      </View>
      <Icon.chevron color="rgba(42,37,32,0.35)" />
    </Pressable>
  );
}

function ImportButton({ onPress, loading, disabled }: { onPress: () => void; loading: boolean; disabled?: boolean }) {
  return (
    <Pressable
      style={[styles.importBtn, (loading || disabled) && styles.importBtnDisabled]}
      onPress={onPress}
      disabled={loading || disabled}
      accessibilityLabel="Import audio recording"
      accessibilityRole="button"
    >
      {loading ? (
        <ActivityIndicator size="small" color={colors.terracotta} />
      ) : (
        <Svg viewBox="0 0 18 18" width={17} height={17}>
          <Path d="M9 11.5V2.5" fill="none" stroke={colors.terracotta} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="M5.5 6L9 2.5L12.5 6" fill="none" stroke={colors.terracotta} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="M3 11v3a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5v-3" fill="none" stroke={colors.terracotta} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      )}
    </Pressable>
  );
}

export function HomeScreen() {
  const router = useRouter();
  const focused = useIsFocused();
  const { user, accessToken } = useAuth();
  const { settings, loading: settingsLoading, loadError: settingsError } = useUserSettings(accessToken);
  const { listItems, loading, error, setDebriefs, refresh, hasMore, loadMore, loadingMore, pageError } = useDebriefs();
  const { importAudio, importing, error: importError } = useImportAudio();
  const { isRecording, isRecordingPaused, needsMicrophoneSettings, needsNotificationSettings, recordingNotice, isSavingRecording, isStartingRecording, hasUnsavedRecording,
    pendingRecordings, uploadingId, uploadMessage, latestDebrief, queueError, needsAIConsent, resumeUploads, retryUpload, discard,
    recoverRecording, recoveringId, toggleRecording, error: recordingError } = useRecordAudio();
  const busy = importing || isRecording || isSavingRecording || isStartingRecording || hasUnsavedRecording || !!recoveringId;
  const alertMessage = isRecordingPaused ? 'Microphone interrupted. Stop to save your recording.'
    : recordingError || recordingNotice || importError || queueError;
  useEffect(() => {
    if (focused && Platform.OS === 'ios' && alertMessage) AccessibilityInfo.announceForAccessibility(alertMessage);
  }, [alertMessage, focused]);
  const lastCompletion = React.useRef(latestDebrief);
  useEffect(() => {
    if (lastCompletion.current === latestDebrief) return;
    lastCompletion.current = latestDebrief;
    // Returning to this route already refreshes history through useAuthedFetch.
    // A completed upload should only wake the currently visible Home screen.
    if (latestDebrief && focused) {
      setDebriefs(items => [latestDebrief, ...items.filter(item => item.id !== latestDebrief.id)]);
      void refresh();
    }
  }, [latestDebrief, focused, setDebriefs, refresh]);
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  const username = user?.user_metadata?.username;
  const name = typeof username === 'string' && username.trim() ? username.trim() : 'there';
  const heroHint = isSavingRecording
    ? 'Saving on this device…'
    : recoveringId ? 'Checking saved audio…'
    : isRecordingPaused ? 'Microphone interrupted · tap to stop and save'
    : isRecording
      ? <>{focused && <RecordingTime />} · tap to stop</>
      : isStartingRecording ? 'Starting microphone…' : hasUnsavedRecording ? 'Tap to save recording' : 'Tap to record · works offline';
  const recordingHint = hasUnsavedRecording ? 'Keep Mirra open until your recording is saved.'
    : isSavingRecording || isStartingRecording ? 'Please keep Mirra open.'
    : isRecordingPaused ? 'Save the audio captured before the interruption.'
    : isRecording ? (Platform.OS === 'web' ? 'Keep this tab open while recording.' : 'You can lock your screen. Return here to stop and save.')
    : null;
  const latest = listItems[0];
  const older = latest && !busy ? listItems.slice(1) : listItems;

  async function handleImport() {
    await importAudio();
  }

  async function handleRecord() {
    await toggleRecording();
  }

  function confirmDiscard(recording: PendingRecording) {
    const message = recording.needsRecovery ? 'This permanently removes the interrupted recording from this device. Discard it?'
      : 'This cancels processing and deletes the uploaded copy and the recording saved on this device. Discard it?';
    if (Platform.OS === 'web') {
      if (window.confirm(message)) void discard(recording);
    } else {
      Alert.alert('Discard recording?', message, [
        { text: 'Keep recording', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => { void discard(recording); } },
      ]);
    }
  }

  return (
    <Screen topOffset={56} recordingControls={false} onRefresh={busy ? undefined : refresh} refreshing={loading}>
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Eyebrow>{today}</Eyebrow>
          <Serif accessibilityRole="header" numberOfLines={2} style={styles.greetingTitle}>
            Hello,{'\n'}
            <SerifItalic style={styles.greetingTitle}>{name}.</SerifItalic>
          </Serif>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Search conversations"
          style={styles.importBtn} onPress={() => router.push('/search')}>
          <Icon.search color={colors.terracotta} size={19} />
        </Pressable>
        <ImportButton onPress={handleImport} loading={importing} disabled={busy && !importing} />
      </View>

      {/* Record hero */}
      <View style={styles.hero}>
        <RecordButton size={172} recording={isRecording} unsaved={hasUnsavedRecording} loading={isSavingRecording || isStartingRecording}
          disabled={importing || !!recoveringId} onPress={handleRecord} />
        <Body style={[styles.heroHint, isRecording && !isRecordingPaused && styles.recordingHint]}>{heroHint}</Body>
        {recordingHint ? <Body style={styles.detailHint}>{recordingHint}</Body> : null}
        <Body style={styles.detailHint}>Up to 24 hours per conversation · 2 GiB per file.</Body>
        {recordingNotice ? <Body accessibilityRole="alert" style={styles.audioError}>{recordingNotice}</Body> : null}
        {recordingError ? <Body accessibilityRole="alert" style={styles.audioError}>{recordingError}</Body> : null}
        {(needsMicrophoneSettings || needsNotificationSettings) && Platform.OS !== 'web' ? (
          <Pressable accessibilityRole="button" style={styles.recoveryButton}
            onPress={() => { void Linking.openSettings().catch(() => {
              Alert.alert('Open Settings', needsNotificationSettings ? 'Open Settings and allow notifications for Mirra.' : 'Open your device Settings and allow microphone access for Mirra.');
            }); }}>
            <Body>{needsNotificationSettings ? 'Open notification settings' : 'Open microphone settings'}</Body>
          </Pressable>
        ) : null}
        {importError ? <Body accessibilityRole="alert" style={styles.audioError}>{importError}</Body> : null}
        {queueError ? <Body accessibilityRole="alert" style={styles.audioError}>{queueError}</Body> : null}
        {pendingRecordings.length > 0 ? (
          <View style={styles.pending}>
            <Body style={styles.pendingHint} accessibilityLiveRegion="polite">
              {pendingRecordings.some(row => row.discardRequested) ? 'Recordings awaiting upload or deletion.' :
                pendingRecordings.some(row => row.needsRecovery) ? 'Review interrupted recordings on this device.' :
                `${pendingRecordings.length} ${pendingRecordings.length === 1 ? 'recording' : 'recordings'} saved on this device.`}
              {'\n'}{needsAIConsent ? 'AI analysis is paused until you allow sharing with OpenAI.'
                : pendingRecordings.every(r => r.needsRecovery || r.rejected || r.discardRequested) ? '' : 'Keep Mirra open to upload when connected.'}
            </Body>
            {needsAIConsent ? (
              <Pressable accessibilityRole="button" onPress={resumeUploads} style={styles.recoveryButton}>
                <Body>Review privacy choice</Body>
              </Pressable>
            ) : null}
            {pendingRecordings.map(recording => (
              <View key={recording.id} style={styles.pendingItem}>
                <Body style={styles.pendingHint}>
                  {recording.discardRequested ? 'Discard requested' : new Date(recording.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                  {!recording.discardRequested && !recording.needsRecovery ? ' · ' + (recording.seconds > 0 ? formatDuration(recording.seconds) : 'Duration checked during analysis') : null}
                  {'\n'}{recording.discardRequested ? 'Waiting for deletion confirmation' :
                    recording.missingAudio ? 'No audio was saved. You can discard this empty entry.' :
                    recording.needsRecovery ? (recording.error || 'The file may be incomplete. Recovery checks it before upload.') :
                    uploadingId === recording.id ? uploadMessage : recording.error || 'Waiting to upload'}
                </Body>
                {recording.needsRecovery && !recording.missingAudio && !recording.discardRequested ? (
                  <Pressable accessibilityRole="button" style={styles.recoveryButton} disabled={busy || !!recoveringId}
                    onPress={() => void recoverRecording(recording)}>
                    <Body>{recoveringId === recording.id ? 'Checking audio…' : 'Recover recording'}</Body>
                  </Pressable>
                ) : null}
                {recording.error && !recording.needsRecovery && !recording.rejected && !recording.discardRequested && !needsAIConsent && !uploadingId ? (
                  <Pressable accessibilityRole="button" onPress={() => retryUpload(recording.id)} style={styles.recoveryButton}>
                    <Body>Retry upload</Body>
                  </Pressable>
                ) : null}
                {!recording.discardRequested && recoveringId !== recording.id ? <Pressable accessibilityRole="button" accessibilityLabel="Discard saved recording"
                  onPress={() => confirmDiscard(recording)} style={styles.recoveryButton}>
                  <Body style={{ color: colors.coral }}>Discard recording</Body>
                </Pressable> : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {latest && !busy ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Open latest debrief" accessibilityHint={latest.title}
          onPress={() => router.push({ pathname: '/conversation', params: { id: latest.id } })}
          style={[styles.goalCard, styles.latestCard]}>
          <View style={{ flex: 1, gap: 6 }}>
            <Eyebrow>Latest debrief</Eyebrow>
            <Serif style={styles.recentTitle} numberOfLines={2}>{latest.title}</Serif>
            <Body style={styles.latestNote} numberOfLines={3}>{latest.note}</Body>
            <Body style={styles.recentMeta}>{latest.when} · {latest.duration}</Body>
          </View>
          <Icon.chevron color={colors.terracotta} />
        </Pressable>
      ) : null}

      <Pressable accessibilityRole="button" accessibilityLabel="Change your conversation goal"
        onPress={() => router.push({ pathname: '/profile', params: { panel: 'goal' } })}
        style={styles.goalCard}>
        <View style={{ flex: 1, gap: 5 }}>
          <Eyebrow>Your focus</Eyebrow>
          <Body>{settingsLoading ? 'Loading your goal…' : settingsError ? 'View your goal in settings' : coachingGoalLabel(settings.coachingGoal)}</Body>
          <Body style={{ color: colors.muted, fontSize: 12 }}>Choose once. Your suggestions follow.</Body>
        </View>
        <Icon.chevron color={colors.muted} />
      </Pressable>

      {/* Recent */}
      <View style={styles.recentSection}>
        <View style={styles.recentHead}>
          <View style={{ gap: 3, maxWidth: '100%' }}>
            <Eyebrow>Recent conversations</Eyebrow>
            <Body accessibilityLiveRegion="polite" style={styles.recentCount}>
              {loading ? 'Loading' : error ? 'Unavailable' : `${listItems.length}${hasMore ? "+" : ""} saved`}
            </Body>
          </View>
          <Pressable accessibilityRole="button" onPress={() => router.navigate('/insights')} style={styles.byWeek}>
            <Body style={{ color: colors.terracotta }}>By week</Body><Icon.chevron color={colors.terracotta} />
          </Pressable>
        </View>
        <View>
          {error ? (
            <View>
              <Body accessibilityRole="alert" style={styles.pendingHint}>{error} You can still record offline.</Body>
              <Pressable accessibilityRole="button" onPress={refresh} disabled={loading} style={styles.recoveryButton}>
                <Body>Retry history</Body>
              </Pressable>
            </View>
          ) : null}
          {older.map((r, i) => (
            <RecentRow
              key={String(r.id)}
              item={r}
              isLast={i === older.length - 1}
              onPress={() => router.push({ pathname: '/conversation', params: { id: String(r.id) } })}
            />
          ))}
          {hasMore ? (
            <Pressable accessibilityRole="button" disabled={loadingMore || loading} onPress={loadMore} style={styles.recoveryButton}>
              <Body style={{ color: colors.terracotta }}>{loadingMore ? 'Loading…' : pageError ? 'Retry older conversations' : 'Show older conversations'}</Body>
            </Pressable>
          ) : null}
          {!loading && !error && listItems.length === 0 && (
            <SerifItalic style={styles.emptyRecent}>Record or import audio to see your first debrief.</SerifItalic>
          )}
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  goalCard: { marginHorizontal: 22, marginBottom: 24, padding: 18, borderWidth: 1, borderColor: colors.hairline, borderRadius: 18, flexDirection: 'row', alignItems: 'center', gap: 12 },
  pendingItem: { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 12, width: '100%' },
  header: { paddingHorizontal: 24, flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  greetingTitle: { fontSize: 34, lineHeight: 36, marginTop: 8, color: colors.ink },
  latestCard: { backgroundColor: colors.card, marginBottom: 12 },
  latestNote: { fontSize: 14, lineHeight: 20, color: colors.ink2 },
  recordingHint: { fontVariant: ['tabular-nums'], color: colors.terracotta },
  importBtn: {
    marginTop: 2, width: 44, height: 44, borderRadius: 22,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.hairline,
  },
  importBtnDisabled: { opacity: 0.6 },
  hero: { marginTop: 28, marginBottom: 18, alignItems: 'center', gap: 16 },
  saveLabel: { textAlign: 'center', fontFamily: fonts.bodySemibold, color: '#fff', fontSize: 18 },
  recordBtn: {
    alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    shadowColor: '#BA7253', shadowOffset: { width: 0, height: 14 }, shadowOpacity: 0.3, shadowRadius: 32, elevation: 12,
  },
  recordBtnActive: { shadowOpacity: 0.42, transform: [{ scale: 0.98 }] },
  recordBtnDisabled: { opacity: 0.72 },
  micIcon: { zIndex: 2, elevation: 2 },
  stopIcon: { zIndex: 2, width: 42, height: 42, borderRadius: 12, backgroundColor: '#fff' },
  detailHint: { fontSize: 12, lineHeight: 18, color: colors.ink2, textAlign: 'center', maxWidth: 280 },
  heroHint: { marginTop: 18, textAlign: 'center', paddingHorizontal: 24, fontSize: 12.5, color: colors.muted, letterSpacing: 0.7, textTransform: 'uppercase', fontFamily: fonts.bodyMedium },
  recentSection: { paddingHorizontal: 24, paddingTop: 2 },
  byWeek: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  recentHead: { flexWrap: 'wrap', flexDirection: 'row', columnGap: 10, alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  recentCount: { fontSize: 11.5, color: colors.muted },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline2 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  recentTitle: { fontSize: 19, lineHeight: 21, color: colors.ink },
  recentMeta: { fontSize: 11.5, color: colors.muted, marginTop: 4, letterSpacing: 0.2 },
  recentNote: { fontSize: 13, color: colors.muted },
  emptyRecent: { textAlign: 'center', paddingVertical: 34, color: colors.muted, fontSize: 13, lineHeight: 20 },
  audioError: { textAlign: 'center', paddingHorizontal: 24, color: colors.coral, fontSize: 13, lineHeight: 19 },
  pending: { padding: 16, marginHorizontal: 24, borderRadius: 16, backgroundColor: colors.card, alignSelf: 'stretch' },
  pendingHint: { fontSize: 13, lineHeight: 19, textAlign: 'center', color: colors.muted },
  recoveryButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
