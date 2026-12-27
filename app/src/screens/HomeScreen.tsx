// Home / Record screen.
import React, { useEffect } from 'react';
import { View, Pressable, StyleSheet, ActivityIndicator, Alert, Linking, Platform, useWindowDimensions } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useIsFocused, useRouter } from 'expo-router';
import { Dawn, Wordmark, Mark } from '@/components/Dawn';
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

function RecentRow({ item, isLast, onPress }: { item: ConversationListItem; isLast: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={item.title + ', ' + item.when + ', ' + item.duration} onPress={onPress} style={[styles.recentRow, !isLast && styles.rowBorder]}>
      <Mark size={20} color={colors.sage} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Serif style={styles.recentTitle}>{item.title}</Serif>
        <Body style={styles.recentMeta}>
          {item.when} · {item.duration}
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
      <Body style={styles.importLabel}>Import</Body>
    </Pressable>
  );
}

export function HomeScreen() {
  const router = useRouter();
  const focused = useIsFocused();
  const { height, fontScale } = useWindowDimensions();
  const liveSpace = Math.max(0, Math.min(120, (height - 600) * .35 - Math.max(0, fontScale - 1) * 90));
  const { user, accessToken } = useAuth();
  const { settings, loading: settingsLoading, loadError: settingsError } = useUserSettings(accessToken);
  const { listItems, loading, error, setDebriefs, refresh, hasMore, loadMore, loadingMore, pageError } = useDebriefs();
  const { importAudio, importing, error: importError } = useImportAudio();
  const { isRecording, isRecordingPaused, needsMicrophoneSettings, needsNotificationSettings, recordingNotice, isSavingRecording, isStartingRecording, hasUnsavedRecording,
    pendingRecordings, uploadingId, uploadMessage, latestDebrief, queueError, needsAIConsent, resumeUploads, retryUpload, discard,
    toggleRecording, error: recordingError } = useRecordAudio();
  const busy = importing || isRecording || isSavingRecording || isStartingRecording || hasUnsavedRecording;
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
  const username = user?.user_metadata?.username;
  const name = typeof username === 'string' && username.trim().length <= 22 ? username.trim() : '';
  const latest = listItems[0];
  const older = listItems.slice(1);
  const active = isRecording || isSavingRecording || hasUnsavedRecording;
  const working = isSavingRecording || isStartingRecording;
  const action = isSavingRecording ? 'Saving on this device…' : isStartingRecording ? 'Starting microphone…'
    : hasUnsavedRecording ? 'Save again' : isRecording ? 'Stop and save' : 'Tap to record';
  const search = () => router.push('/search');

  async function handleImport() {
    await importAudio();
  }

  async function handleRecord() {
    await toggleRecording();
  }

  function confirmDiscard(recording: PendingRecording) {
    const message = 'This cancels processing and deletes the uploaded copy and the recording saved on this device. Discard it?';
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
    <Screen topOffset={56} dark={active} recordingControls={false} onRefresh={busy ? undefined : refresh} refreshing={loading}>
      <View style={styles.header}>
        <Wordmark dark={active} />
        {!active && <View style={styles.tools}>
          <Pressable accessibilityRole="button" accessibilityLabel="Search conversations" style={styles.search} onPress={search}>
            <Icon.search />
          </Pressable>
          <ImportButton onPress={handleImport} loading={importing} disabled={busy && !importing} />
        </View>}
      </View>
      {active ? (
        <View style={[styles.live, { marginTop: (height < 650 ? 12 : 34) + liveSpace }]}>
          <Body accessibilityLiveRegion="polite" style={styles.liveLabel}>{isSavingRecording ? 'Saving' : hasUnsavedRecording ? 'Not saved yet'
            : isRecordingPaused ? 'Microphone interrupted · tap to stop and save' : '●  Recording'}</Body>
          <Body style={styles.timer} adjustsFontSizeToFit numberOfLines={1}>{focused && <RecordingTime />}</Body>
        </View>
      ) : (
        <View style={styles.intro}>
          <Serif accessibilityRole="header" style={styles.greeting}>{name ? <>Hello, <SerifItalic>{name}.</SerifItalic></> : 'Ready to listen?'}</Serif>
        </View>
      )}
      <Dawn night={active} height={active && height >= 680 ? 216 : 175} />
      <View style={styles.hero}>
        <Pressable onPress={handleRecord} disabled={working || importing}
          accessibilityRole="button" accessibilityState={{ busy: working, disabled: !!(working || importing) }}
          accessibilityLabel={hasUnsavedRecording ? 'Save recording again' : isRecording ? 'Stop recording' : 'Start recording'}
          style={({ pressed }) => [styles.trigger, pressed && { opacity: .8, transform: [{ scale: .97 }] }]}>
          <View style={[styles.rim, active && { borderColor: colors.night }]}>
            <View style={[styles.button, active && { backgroundColor: colors.coral }, (working || importing) && { opacity: .7 }]}>
              {working ? <ActivityIndicator size="large" color="white" /> : hasUnsavedRecording ? <Body style={styles.save}>Save</Body>
                : isRecording ? <View style={styles.stop} /> : <Icon.mic color="#fff" size={46} />}
            </View>
          </View>
          <Body style={[styles.action, active && styles.bright]}>{action}</Body>
        </Pressable>
        <Body style={[styles.hint, active && { color: '#CFDBD6' }]}>
          {hasUnsavedRecording ? 'Keep Mirra open until your recording is saved.' : working ? 'Please keep Mirra open.'
            : isRecordingPaused ? 'Save the audio captured before the interruption.'
            : isRecording ? (Platform.OS === 'web' ? 'Keep this tab open while recording.' : 'It’s safe to lock your screen. Return here to stop.')
            : 'Works offline. Ask everyone before recording and sharing audio for AI analysis.'}
        </Body>
        <View style={[{ alignSelf: 'stretch' }, active && styles.darkAlerts]}>
        {recordingNotice ? <Body accessibilityRole="alert" style={[styles.audioError, active && styles.bright]}>{recordingNotice}</Body> : null}
        {recordingError ? <Body accessibilityRole="alert" style={[styles.audioError, active && styles.bright]}>{recordingError}</Body> : null}
        {(needsMicrophoneSettings || needsNotificationSettings) && Platform.OS !== 'web' ? (
          <Pressable accessibilityRole="button" style={styles.recoveryButton}
            onPress={() => { void Linking.openSettings().catch(() => {
              Alert.alert('Open Settings', needsNotificationSettings ? 'Open Settings and allow notifications for Mirra.' : 'Open your device Settings and allow microphone access for Mirra.');
            }); }}>
            <Body>{needsNotificationSettings ? 'Open notification settings' : 'Open microphone settings'}</Body>
          </Pressable>
        ) : null}
        {importError ? <Body accessibilityRole="alert" style={[styles.audioError, active && styles.bright]}>{importError}</Body> : null}
        {queueError ? <Body accessibilityRole="alert" style={[styles.audioError, active && styles.bright]}>{queueError}</Body> : null}
        {!active && pendingRecordings.length > 0 ? (
          <View style={styles.pending}>
            <Body style={styles.pendingHint} accessibilityLiveRegion="polite">
              {pendingRecordings.some(row => row.discardRequested) ? 'Recordings awaiting upload or deletion.' :
                `${pendingRecordings.length} ${pendingRecordings.length === 1 ? 'recording' : 'recordings'} saved on this device.`}
            </Body>
            <Body style={styles.meta}>{needsAIConsent ? 'AI analysis is paused until you allow sharing with OpenAI.'
                : pendingRecordings.every(r => r.rejected || r.discardRequested) ? '' : 'Keep Mirra open to upload when connected.'}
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
                  {!recording.discardRequested ? ' · ' + (recording.seconds > 0 ? formatDuration(recording.seconds) : 'Duration checked during analysis') : null}
                  {'\n'}{recording.discardRequested ? 'Waiting for deletion confirmation' :
                    uploadingId === recording.id ? uploadMessage : recording.error || 'Waiting to upload'}
                </Body>
                <View style={styles.actions}>
                {recording.error && !recording.rejected && !recording.discardRequested && !needsAIConsent && !uploadingId ? (
                  <Pressable accessibilityRole="button" onPress={() => retryUpload(recording.id)} style={styles.recoveryButton}>
                    <Body style={styles.link}>Retry upload</Body>
                  </Pressable>
                ) : null}
                {!recording.discardRequested ? <Pressable accessibilityRole="button" accessibilityLabel="Discard saved recording"
                  onPress={() => confirmDiscard(recording)} style={styles.recoveryButton}>
                  <Body style={{ color: colors.coral }}>Discard recording</Body>
                </Pressable> : null}
                </View>
              </View>
            ))}
          </View>
        ) : null}
        </View>
      </View>
      {!active && <>
        <View style={styles.section}>
          <View style={styles.sectionHead}>
            <Serif accessibilityRole="header" style={styles.heading}>Conversations</Serif>
            <Pressable accessibilityRole="button" onPress={() => router.navigate('/insights')} style={styles.find}>
              <Body style={styles.link}>By week</Body><Icon.chevron color={colors.terracotta} />
            </Pressable>
          </View>
          {latest && (
            <Pressable accessibilityRole="button" accessibilityLabel="Open latest debrief" accessibilityHint={latest.title}
              onPress={() => router.push({ pathname: '/conversation', params: { id: latest.id } })}
              style={({ pressed }) => [styles.latest, pressed && { opacity: .78 }]}>
              <View style={styles.latestHead}>
                <Mark color={colors.sage} size={20} /><Eyebrow style={{ color: colors.sage }}>Latest debrief</Eyebrow>
                <View style={{ flex: 1 }} /><Icon.chevron size={18} color={colors.sage} />
              </View>
              <Serif style={styles.recentTitle} numberOfLines={2}>{latest.title}</Serif>
              <Body style={styles.recentMeta}>{latest.when} · {latest.duration}</Body>
              {!!latest.note && <Body style={styles.note} numberOfLines={4}>{latest.note}</Body>}
            </Pressable>
          )}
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
          {!latest && !error && <View style={styles.empty}>
            <Body accessibilityLiveRegion="polite" style={styles.pendingHint}>{loading ? 'Loading conversations…' : 'Your first debrief will appear here.'}</Body>
            {!loading && <Body style={styles.meta}>Record or import audio to find a pattern and one thing to try next.</Body>}
          </View>}
          <Pressable accessibilityRole="button" accessibilityLabel="Change your conversation goal"
            onPress={() => router.push({ pathname: '/profile', params: { panel: 'goal' } })} style={styles.goal}>
            <View style={{ flex: 1, gap: 5 }}>
              <Eyebrow>Your focus</Eyebrow>
              <Body style={styles.pendingHint}>{settingsLoading ? 'Loading your goal…' : settingsError ? 'View your goal in settings' : coachingGoalLabel(settings.coachingGoal)}</Body>
            </View>
            <Icon.chevron color={colors.muted} />
          </Pressable>
          <Body style={styles.meta}>Up to 24 hours per conversation · 2 GiB per file</Body>
        </View>
      </>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', paddingHorizontal: 21 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  search: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  importBtn: { minHeight: 44, paddingHorizontal: 13, borderRadius: 24, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderColor: '#E7D5C3' },
  importLabel: { color: colors.terracotta, fontFamily: fonts.bodySemibold, fontSize: 14 },
  importBtnDisabled: { opacity: 0.55 },
  intro: { paddingHorizontal: 22, marginTop: 22 },
  greeting: { fontSize: 42, lineHeight: 50, letterSpacing: -.8 },
  live: { alignItems: 'center', paddingHorizontal: 18, gap: 6 },
  liveLabel: { color: colors.sun, fontFamily: fonts.bodySemibold, fontSize: 16, textAlign: 'center' },
  timer: { fontSize: 60, fontVariant: ['tabular-nums'], letterSpacing: -2, color: colors.paper, fontFamily: fonts.bodyMedium },
  bright: { color: colors.paper },
  darkAlerts: { paddingBottom: 32 },
  hero: { alignItems: 'center', marginTop: -58 },
  trigger: { alignItems: 'center', paddingHorizontal: 24 },
  rim: { borderRadius: 64, borderWidth: 6, borderColor: colors.paper },
  button: { width: 103, height: 103, borderRadius: 52, alignItems: 'center', justifyContent: 'center', backgroundColor: '#CA4924' },
  save: { color: '#fff', fontSize: 18, fontFamily: fonts.bodySemibold },
  stop: { width: 33, height: 33, backgroundColor: '#fff', borderRadius: 7 },
  action: { fontFamily: fonts.bodySemibold, fontSize: 19, marginTop: 9, textAlign: 'center', letterSpacing: -.5 },
  hint: { fontSize: 13, lineHeight: 19, color: colors.muted, paddingHorizontal: 22, textAlign: 'center', maxWidth: 370, marginTop: 6 },
  section: { paddingHorizontal: 21, marginTop: 17 },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', marginBottom: 7 },
  find: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 2 },
  link: { fontFamily: fonts.bodySemibold, fontSize: 14, color: colors.terracotta },
  heading: { fontSize: 30, lineHeight: 38 },
  latest: { backgroundColor: colors.mist, borderRadius: 21, padding: 18 },
  latestHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  recentTitle: { fontSize: 26, lineHeight: 32 },
  recentMeta: { fontSize: 13, color: colors.muted, lineHeight: 20, marginTop: 2, fontVariant: ['tabular-nums'] },
  note: { fontSize: 15, lineHeight: 22, color: colors.ink2, marginTop: 10 },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline },
  empty: { backgroundColor: colors.mist, padding: 18, borderRadius: 18 },
  goal: { marginVertical: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  audioError: { textAlign: 'center', paddingHorizontal: 24, color: colors.coral, fontSize: 15, lineHeight: 21, marginTop: 12 },
  pending: { marginHorizontal: 21, marginTop: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.hairline, padding: 16, borderRadius: 18, gap: 6 },
  pendingItem: { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 12, marginTop: 6 },
  pendingHint: { fontSize: 15, lineHeight: 22, fontFamily: fonts.bodyMedium },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 },
  meta: { fontSize: 13, lineHeight: 20, color: colors.muted, marginTop: 4 },
  recoveryButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
