// You: identity, stats, plans and settings.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView, Switch, View, StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { Screen } from '@/components/Screen';
import { Card } from '@/components/ui';
import { Body, Serif, SerifItalic, Eyebrow } from '@/components/Typography';
import { Icon } from '@/components/Icon';
import { colors, fonts } from '@/theme/tokens';
import { deleteAccount, exportAccountData } from '@/api/client';
import { saveJsonDownload } from '@/utils/exportData';
import { confirmAction } from '@/utils/confirm';
import { cleanDeletedAccount } from '@/storage/deletedAccount';
import { iosRelease } from '@/config/distribution';
import { openInfo, PRIVACY_URL, TERMS_URL, SUPPORT_URL } from '@/config/legal';
import { AI_DISCLAIMER, RECORDING_NOTICE, readConsent, requestAIConsent, withdrawAIConsent } from '@/privacy/aiConsent';
import { useRecordAudio } from '@/hooks/useRecordAudio';
import { useAuth } from '@/auth/AuthContext';
import { useProfileSummary } from '@/hooks/useProfileSummary';
import { useUserSettings } from '@/hooks/useUserSettings';
import { CoachingDepth, CoachingTone, UserSettings } from '@/models/debrief';
import { COACHING_GOALS, coachingGoalLabel } from '@/data/coachingGoals';

type SettingsPanelId = 'privacy' | 'coaching' | 'goal' | 'help' | 'plan';
type AccountActionId = 'export' | 'signOut' | 'delete';
const PRO_BENEFITS = [
  'Unlimited conversation debriefs',
  'Full history and weekly patterns',
  'Energy and vocabulary insights',
  'Coaching tailored to your goals',
];
const TONE_OPTIONS: { value: CoachingTone; label: string; hint: string }[] = [
  { value: 'warm_reflective', label: 'Warm', hint: 'Soft, validating, spacious.' },
  { value: 'direct_practical', label: 'Direct', hint: 'Clear next steps.' },
  { value: 'curious_gentle', label: 'Curious', hint: 'Question-led reflection.' },
];

const DEPTH_OPTIONS: { value: CoachingDepth; label: string }[] = [
  { value: 'quick', label: 'Quick' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'deep', label: 'Deep' },
];

const toneLabel: Record<CoachingTone, string> = {
  warm_reflective: 'Warm reflective',
  direct_practical: 'Direct practical',
  curious_gentle: 'Curious gentle',
};

function Avatar({ initials = 'MC', size = 84 }: { initials?: string; size?: number }) {
  return (
    <LinearGradient
      colors={['#AC6248', colors.terracotta, '#7D412F'] as const}
      locations={[0, 0.7, 1] as const}
      start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}
    >
      <Serif numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: size * 0.46, color: '#FBF6EA', textAlign: 'center' }}>{initials}</Serif>
    </LinearGradient>
  );
}

function StatPill({ value, label, accent }: { value: string; label: string; accent: string }) {
  return (
    <View style={styles.statPill}>
      <Serif style={{ fontSize: 24, lineHeight: 26, color: accent, textAlign: 'center' }}>{value}</Serif>
      <Body style={styles.statLabel}>{label}</Body>
    </View>
  );
}

function SettingRow({ label, hint, isLast, onPress, disabled }: { label: string; hint?: string; isLast?: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [styles.settingRow, !isLast && styles.settingBorder, pressed && styles.settingPressed]}
    >
      <View style={{ flex: 1 }}>
        <Body style={styles.settingLabel}>{label}</Body>
        {hint ? <Body style={styles.settingHint}>{hint}</Body> : null}
      </View>
      <Icon.chevron color="rgba(42,37,32,0.35)" />
    </Pressable>
  );
}

function Check({ color }: { color: string }) {
  return (
    <Svg viewBox="0 0 16 16" width={14} height={14}>
      <Path d="M3 8.5L6.5 12 13 4.5" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

function Segment<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.segment}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            aria-checked={selected}
            style={[styles.segmentOption, selected && styles.segmentOptionSelected]}
          >
            <Body style={[styles.segmentText, selected && styles.segmentTextSelected]}>{option.label}</Body>
          </Pressable>
        );
      })}
    </View>
  );
}

function SwitchRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.switchRow}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body style={styles.optionLabel}>{label}</Body>
        {hint ? <Body style={styles.optionHint}>{hint}</Body> : null}
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: 'rgba(42,37,32,0.14)', true: 'rgba(208,136,102,0.45)' }}
        thumbColor={value ? colors.terracotta : '#F6EFE0'}
      />
    </View>
  );
}

function ChoiceRow({
  label,
  hint,
  selected,
  onPress,
}: {
  label: string;
  hint?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="radio" aria-checked={selected} accessibilityLabel={label} onPress={onPress} style={[styles.choiceRow, selected && styles.choiceRowSelected]}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body style={[styles.optionLabel, selected && styles.choiceLabelSelected]}>{label}</Body>
        {hint ? <Body style={styles.optionHint}>{hint}</Body> : null}
      </View>
      {selected ? <Check color={colors.terracotta} /> : null}
    </Pressable>
  );
}

function HelpAction({ label, hint, url }: { label: string; hint: string; url: string }) {
  return (
    <Pressable accessibilityRole="link" onPress={() => void openInfo(url)} style={styles.helpAction}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body style={styles.optionLabel}>{label}</Body>
        <Body style={styles.optionHint}>{hint}</Body>
      </View>
      <Icon.chevron color="rgba(42,37,32,0.35)" />
    </Pressable>
  );
}

const SETTINGS_TITLES: Record<SettingsPanelId, string> = {
  plan: 'Mirra plans',
  goal: 'Your conversation goal',
  privacy: 'Voice & Privacy',
  coaching: 'Coaching Tone',
  help: 'Help & Feedback',
};

function settingsTitle(panel: SettingsPanelId | null) {
  return panel ? SETTINGS_TITLES[panel] : '';
}

function privacyHint(settings: UserSettings) {
  if (!settings.saveTranscripts) return 'Transcript saving off';
  return settings.includeTranscriptInReflect ? 'Transcripts saved · Reflect can use excerpts' : 'Transcripts saved · Reflect uses summaries';
}

function SettingsSheet({
  panel,
  settings,
  loading,
  saving,
  error,
  onClose,
  onChange,
}: {
  panel: SettingsPanelId | null;
  settings: UserSettings;
  loading: boolean;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onChange: (patch: Partial<UserSettings>) => void;
}) {
  const visible = panel !== null;
  const { user } = useAuth();
  const [privacyNote, setPrivacyNote] = useState<string | null>(null);
  const [privacy, setPrivacy] = useState<Awaited<ReturnType<typeof readConsent>> | null>(null);
  const [privacyReadFailed, setPrivacyReadFailed] = useState(false);
  const [changingPrivacy, setChangingPrivacy] = useState(false);
  useEffect(() => {
    setPrivacyNote(null);
    setPrivacy(null);
    setPrivacyReadFailed(false);
    if (panel !== 'privacy' || !user) return;
    let active = true;
    readConsent(user.id).then(state => {
      if (active) setPrivacy(state);
    }).catch(() => {
      if (!active) return;
      setPrivacyReadFailed(true);
      setPrivacyNote('Couldn’t read your choice. You can still withdraw consent or reopen Voice & privacy to try again.');
    });
    return () => { active = false; };
  }, [panel, user?.id]);

  async function changePrivacy(enable: boolean) {
    if (!user || changingPrivacy) return;
    setChangingPrivacy(true);
    setPrivacyNote(null);
    try {
      if (enable) {
        if (!await requestAIConsent(user.id, true)) return;
        setPrivacyNote('Recording is enabled. Tap Record when you’re ready.');
      } else {
        const saved = await withdrawAIConsent(user.id);
        setPrivacyNote(saved
          ? 'Recording and new uploads are paused on this device. Audio already sent may still be processed.'
          : 'Approval removed. Storage is full, so setup may appear again when you reopen Mirra.');
      }
      setPrivacyReadFailed(false);
      setPrivacy({ completed: true, recording: enable, ai: enable });
    } catch {
      setPrivacyNote('Couldn’t update your choice. Please try again.');
    } finally {
      setChangingPrivacy(false);
    }
  }
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={() => { if (!saving && !changingPrivacy) onClose(); }}>
      <View style={styles.sheetScrim}>
        <ScrollView style={{ flexGrow: 0, maxHeight: '90%' }} contentContainerStyle={styles.sheet}>
          <View style={styles.sheetGrabber} />
          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleCluster}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Eyebrow>Settings</Eyebrow>
                <Serif style={styles.sheetTitle}>{settingsTitle(panel)}</Serif>
              </View>
            </View>
            <Pressable accessibilityRole="button" disabled={saving || changingPrivacy} onPress={onClose} hitSlop={10} style={styles.closeButton}>
              <Body style={styles.closeText}>Done</Body>
            </Pressable>
          </View>

          {loading && panel !== 'privacy' ? (
            <View style={styles.sheetLoading}>
              <ActivityIndicator color={colors.terracotta} />
            </View>
          ) : null}

          {!iosRelease && panel === 'plan' ? (
            <View style={styles.sheetBody}>
              <Card>
                <Serif style={styles.sheetTitle}>Mirra Free</Serif>
                <Body style={styles.optionLabel}>$0 · 5 debriefs per month</Body>
                <Body style={styles.factText}>Start with a few conversations and get to know your patterns.</Body>
              </Card>
              <Card>
                <Serif style={styles.sheetTitle}>Mirra Pro</Serif>
                <Body style={styles.optionLabel}>$8 per month</Body>
                <View style={{ gap: 10, marginTop: 14 }}>
                  {PRO_BENEFITS.map(benefit => (
                    <View key={benefit} style={styles.planFeature}>
                      <Check color={colors.terracotta} />
                      <Body style={[styles.factText, { flex: 1 }]}>{benefit}</Body>
                    </View>
                  ))}
                </View>
              </Card>
              <Body style={styles.factText}>Pro purchases are not available in this build. Your current debrief allowance still applies. Viewing these plans does not start a subscription or charge you.</Body>
            </View>
          ) : null}

          {panel === 'privacy' ? (
            <View style={styles.sheetBody}>
              {!loading && <>
                <SwitchRow
                  label="Save transcripts"
                  hint="Keep future transcripts with each debrief."
                  value={settings.saveTranscripts}
                  onChange={(value) => onChange({ saveTranscripts: value })}
                />
                <SwitchRow
                  label="Use transcript in Reflect"
                  hint="Send short excerpts to OpenAI for context."
                  value={settings.includeTranscriptInReflect}
                  onChange={(value) => onChange({ includeTranscriptInReflect: value })}
                />
              </>}
              <View style={styles.factBox}>
                <Body style={styles.factTitle}>Privacy & AI</Body>
                <Body style={styles.factText}>{AI_DISCLAIMER}</Body>
                {privacy?.recording && <>
                  <Body style={[styles.factTitle, { marginTop: 14 }]}>Before you record</Body>
                  <Body style={styles.factText}>{RECORDING_NOTICE}</Body>
                </>}
              </View>
              {privacy && !privacy.recording && (
                <Pressable accessibilityRole="button" disabled={changingPrivacy} style={styles.helpAction}
                  onPress={() => void changePrivacy(true)}>
                  <Body style={styles.optionLabel}>Enable recording and AI</Body>
                </Pressable>
              )}
              {(privacy?.ai || privacyReadFailed) && (
                <Pressable accessibilityRole="button" disabled={changingPrivacy} style={styles.helpAction}
                  onPress={() => void changePrivacy(false)}>
                  <Body style={styles.optionLabel}>Withdraw AI consent</Body>
                </Pressable>
              )}
              {privacyNote ? <Body accessibilityRole="alert" style={styles.factText}>{privacyNote}</Body> : null}
            </View>
          ) : null}

          {!loading && panel === 'goal' ? (
            <View style={styles.sheetBody}>
              <Body style={styles.factText}>Choose once. Mirra tailors new debriefs and Reflect to what matters to you. Change it anytime.</Body>
              <View accessibilityRole="radiogroup" accessibilityLabel="Conversation goal" style={{ gap: 8 }}>
                {COACHING_GOALS.map(option => (
                  <ChoiceRow key={option.value} label={option.label} hint={option.hint}
                    selected={settings.coachingGoal === option.value}
                    onPress={() => onChange({ coachingGoal: option.value })} />
                ))}
              </View>
              <Body style={styles.optionHint}>One practical suggestion to take into real life. No daily exercises. Saved debriefs keep their original focus.</Body>
            </View>
          ) : null}

          {!loading && panel === 'coaching' ? (
            <View style={styles.sheetBody}>
              <View style={styles.optionBlock}>
                <Body style={styles.optionCaption}>Tone</Body>
                <View style={{ gap: 8 }}>
                  {TONE_OPTIONS.map((option) => (
                    <ChoiceRow
                      key={option.value}
                      label={option.label}
                      hint={option.hint}
                      selected={settings.coachingTone === option.value}
                      onPress={() => onChange({ coachingTone: option.value })}
                    />
                  ))}
                </View>
              </View>
              <View style={styles.optionBlock}>
                <Body style={styles.optionCaption}>Depth</Body>
                <Segment options={DEPTH_OPTIONS} value={settings.coachingDepth} onChange={(value) => onChange({ coachingDepth: value })} />
              </View>
            </View>
          ) : null}

          {!loading && panel === 'help' ? (
            <View style={styles.sheetBody}>
              <HelpAction label="Help & contact" hint="Recording, sign-in and private support." url={SUPPORT_URL} />
              <HelpAction label="Privacy policy" hint="Audio, AI processing and deletion." url={PRIVACY_URL} />
              <HelpAction label="Terms of use" hint="Permission and responsible use." url={TERMS_URL} />
            </View>
          ) : null}

          <View style={styles.sheetFooter}>
            {saving ? <Body style={styles.saveState}>Saving…</Body> : null}
            {error ? <Body accessibilityRole="alert" style={styles.errorText}>{error}</Body> : null}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function AccountActionRow({
  label,
  hint,
  loading,
  disabled,
  destructive,
  isLast,
  onPress,
}: {
  label: string;
  hint: string;
  loading?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  isLast?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.accountAction, !isLast && styles.accountActionBorder, pressed && styles.settingPressed]}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body style={[styles.accountActionLabel, destructive && styles.accountActionDanger]}>{label}</Body>
        <Body style={styles.accountActionHint}>{hint}</Body>
      </View>
      {loading ? <ActivityIndicator size="small" color={colors.terracotta} /> : <Icon.chevron color="rgba(42,37,32,0.35)" />}
    </Pressable>
  );
}

function AccountMenu({
  visible,
  label,
  busy,
  note,
  error,
  onClose,
  onExport,
  onPlans,
  onHelp,
  onSignOut,
  onDelete,
}: {
  visible: boolean;
  label: string;
  busy: AccountActionId | null;
  note: string | null;
  error: string | null;
  onClose: () => void;
  onExport: () => void;
  onPlans: () => void;
  onHelp: () => void;
  onSignOut: () => void;
  onDelete: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => { if (!busy) onClose(); }}>
      <View style={styles.menuScrim}>
        <ScrollView style={{ flexGrow: 0, maxHeight: '90%' }} contentContainerStyle={styles.accountMenu}>
          <View style={styles.sheetGrabber} />
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Eyebrow>Account</Eyebrow>
              <Serif style={styles.sheetTitle}>Your account</Serif>
              <Body style={styles.accountMenuSubtext}>{label}</Body>
            </View>
            <Pressable accessibilityRole="button" onPress={onClose} disabled={!!busy} hitSlop={10} style={styles.closeButton}>
              <Body style={styles.closeText}>Done</Body>
            </Pressable>
          </View>

          <View style={styles.accountActionList}>
            {!iosRelease ? <AccountActionRow disabled={!!busy}
              label="Plans"
              hint="Mirra Free and Mirra Pro · $8/month."
              onPress={onPlans}
            /> : null}
            <AccountActionRow disabled={!!busy}
              label="Download my data"
              hint="Conversations and settings."
              loading={busy === 'export'}
              onPress={onExport}
            />
            <AccountActionRow disabled={!!busy}
              label="Help & feedback"
              hint="Contact, issue reports, and privacy questions."
              onPress={onHelp}
            />
            <AccountActionRow disabled={!!busy}
              label="Sign out"
              hint="Leave this device signed out."
              loading={busy === 'signOut'}
              destructive
              onPress={onSignOut}
            />
            <AccountActionRow disabled={!!busy} label="Delete account" hint="Permanently remove your account and all saved conversations." destructive isLast loading={busy === 'delete'} onPress={onDelete} />
          </View>

          <View style={styles.sheetFooter}>
            {note ? <Body style={styles.saveState}>{note}</Body> : null}
            {error ? <Body style={styles.errorText}>{error}</Body> : null}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

export function ProfileScreen() {
  const router = useRouter();
  const { panel } = useLocalSearchParams<{ panel?: string }>();
  const { user, accessToken, signOut } = useAuth();
  const { isRecording, hasUnsavedRecording, isSavingRecording, isStartingRecording, stopRecording, pauseUploads, unpauseUploads } = useRecordAudio();
  const { summary, loading: summaryLoading, error: summaryError, refresh: refreshSummary } = useProfileSummary();
  const { settings, loading: settingsLoading, saving: settingsSaving, error: settingsError, loadError: settingsLoadError,
    refresh: refreshSettings, updateSettings } = useUserSettings(accessToken);
  const [activePanel, setActivePanel] = useState<SettingsPanelId | null>(null);
  useEffect(() => {
    if (panel === 'goal' || (!iosRelease && panel === 'plan')) {
      setActivePanel(panel);
      router.setParams({ panel: undefined });
    }
  }, [panel, router]);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountBusy, setAccountBusy] = useState<AccountActionId | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountNote, setAccountNote] = useState<string | null>(null);
  const username = typeof user?.user_metadata?.username === 'string' ? user.user_metadata.username : null;
  const label = username ? `@${username}` : user?.email ?? 'signed in';
  const initials = (username ?? user?.email ?? 'MI').slice(0, 2).toUpperCase();
  const memberSince = user?.created_at
    ? new Date(user.created_at).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
    : 'Now';
  const summaryReady = summary !== null && !summaryError;
  const settingsReady = !settingsLoading && !settingsLoadError;
  const settingsHint = settingsLoading ? 'Loading settings…' : 'Settings unavailable';
  const used = summaryReady ? String(summary.usedThisMonth) : '—';
  const handleAccountExport = async () => {
    if (!accessToken) return;
    setAccountBusy('export');
    setAccountError(null);
    setAccountNote(null);
    try {
      const data = await exportAccountData(accessToken);
      const day = new Date().toISOString().slice(0, 10);
      await saveJsonDownload(`mirra-account-${day}.json`, data);
      setAccountNote('Data export ready');
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not export data');
    } finally {
      setAccountBusy(null);
    }
  };
  const handleAccountHelp = () => {
    setAccountMenuOpen(false);
    setActivePanel('help');
  };
  const handleAccountSignOut = async () => {
    setAccountBusy('signOut');
    setAccountError(null);
    try {
      if (isStartingRecording || isSavingRecording) throw new Error('Wait for your recording to finish saving before signing out.');
      if ((isRecording || hasUnsavedRecording) && !await stopRecording()) throw new Error('Your recording is not saved yet. Keep Mirra open and save it before signing out.');
      await signOut();
      setAccountMenuOpen(false);
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not sign out');
    } finally {
      setAccountBusy(null);
    }
  };

  async function handleDeleteAccount() {
    if (!user || !accessToken || accountBusy) return;
    if (isRecording || hasUnsavedRecording || isSavingRecording || isStartingRecording) {
      setAccountError('Stop and save your recording before deleting your account.'); return;
    }
    if (!await confirmAction('Delete your account?', 'This permanently deletes your account, conversations, transcripts, settings and recordings saved on this device. It cannot be undone.', 'Delete account', true)) return;
    setAccountBusy('delete'); setAccountError(null);
    let deleted = false;
    try {
      await pauseUploads();
      await deleteAccount(accessToken);
      deleted = true;
      const cleaned = await cleanDeletedAccount(user.id).catch(() => false);
      if (!cleaned) {
        const message = 'Account deleted. Some local data could not be erased. Free some space and reopen Mirra. If storage was full, cleanup may need manual attention. To erase all local data, remove the app and its data after saving any other accounts’ pending recordings.';
        if (Platform.OS === 'web') window.alert(message);
        else Alert.alert('Local cleanup incomplete', message);
      }
      try { await signOut(user.id); }
      catch { throw new Error('Account deleted. Sign out to finish removing this session from the device.'); }
      setAccountMenuOpen(false);
    } catch (err) { setAccountError(err instanceof Error ? err.message : 'Could not finish account deletion. Please try again.'); }
    finally { unpauseUploads(deleted); setAccountBusy(null); }
  }

  return (
    <Screen topOffset={50} error={summaryError || settingsLoadError}
      onRefresh={() => { void refreshSummary(); void refreshSettings(); }} refreshing={summaryLoading || settingsLoading}>
      {/* Header */}
      <View style={styles.header}>
        <Eyebrow accessibilityRole="header">You</Eyebrow>
        <Pressable
          onPress={() => {
            setAccountError(null);
            setAccountNote(null);
            setAccountMenuOpen(true);
          }}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Account actions"
          style={({ pressed }) => [styles.headerIconButton, pressed && styles.settingPressed]}
        >
          <Icon.dots color={colors.muted} />
        </Pressable>
      </View>

      {/* Identity */}
      <View style={styles.identity}>
        <Avatar initials={initials} size={84} />
        <View style={{ alignItems: 'center' }}>
          <Serif style={styles.name}>
            Mirra <SerifItalic style={styles.name}>Member</SerifItalic>
          </Serif>
          <Body style={styles.email}>{label}</Body>
        </View>
        <SerifItalic style={styles.tagline}>"Listening more, talking with care."</SerifItalic>
      </View>

      {/* Stats */}
      <View style={styles.stats}>
        <StatPill value={summaryReady ? String(summary.totalConversations) : '—'} label="Conversations" accent={colors.terracotta} />
        <StatPill value={used} label="Used this month" accent={colors.sage} />
        <StatPill value={memberSince} label="Member since" accent={colors.lavender} />
      </View>

      {/* Settings */}
      <View style={styles.settingsWrap}>
        <Eyebrow style={{ marginBottom: 6 }}>Settings</Eyebrow>
        <Card style={styles.settingsCard}>
          <SettingRow label="Your conversation goal" disabled={!settingsReady} hint={settingsReady ? coachingGoalLabel(settings.coachingGoal) : settingsHint} onPress={() => setActivePanel('goal')} />
          <SettingRow label="Voice & privacy" hint={settingsReady ? privacyHint(settings) : 'Recording and AI on this device'} onPress={() => setActivePanel('privacy')} />
          <SettingRow label="Coaching tone" disabled={!settingsReady} hint={settingsReady ? toneLabel[settings.coachingTone] : settingsHint} onPress={() => setActivePanel('coaching')} />
          <SettingRow label="Help & feedback" hint="Contact, issues, privacy" onPress={() => setActivePanel('help')} isLast />
        </Card>
      </View>

      {iosRelease ? (
        <View style={styles.planWrap}>
          <Body style={styles.optionLabel}>{summaryReady
            ? `${summary.remaining} debrief${summary.remaining === 1 ? '' : 's'} left this month`
            : 'Monthly allowance unavailable'}</Body>
          <Body style={styles.optionHint}>Your allowance resets on the first day of each month at 00:00 UTC. Saved conversations stay available.</Body>
        </View>
      ) : (
      <View style={styles.planWrap}>
        <LinearGradient colors={['#2E2A26', '#3D332B'] as const} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.planCard}>
          <View style={styles.planHeading}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Body style={styles.planEyebrow}>Paid plan</Body>
              <Serif style={styles.planTitle}>Mirra <SerifItalic style={styles.planTitle}>Pro</SerifItalic></Serif>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Serif style={styles.planPrice}>$8</Serif>
              <Body style={styles.planCopy}>per month</Body>
            </View>
          </View>
          <Body style={styles.planCopy}>Unlimited debriefs. More room to reflect on the conversations that matter.</Body>
          <Pressable accessibilityRole="button" accessibilityLabel="View Mirra plans"
            onPress={() => setActivePanel('plan')}
            style={({ pressed }) => [styles.planButton, pressed && styles.settingPressed]}>
            <Body style={styles.planButtonText}>View plans</Body>
          </Pressable>
          <Body style={styles.planNote}>Purchases are not available in this build.</Body>
        </LinearGradient>
      </View>
      )}

      <SettingsSheet
        panel={activePanel}
        settings={settings}
        loading={activePanel !== 'plan' && activePanel !== 'help' && (settingsLoading || !!settingsLoadError)}
        saving={activePanel !== 'plan' && settingsSaving}
        error={activePanel === 'plan' || activePanel === 'help' ? null : settingsError}
        onClose={() => setActivePanel(null)}
        onChange={(patch) => {
          void updateSettings(patch);
        }}
      />

      <View style={{ paddingHorizontal: 24, gap: 8 }}>
        <SettingRow label="Open-source notices" onPress={() => router.push('/licenses')} />
        {accountError && !accountMenuOpen ? <Body accessibilityRole="alert">{accountError}</Body> : null}
        {[['Privacy Policy', PRIVACY_URL], ['Terms of Use', TERMS_URL]].map(([label, url]) => <SettingRow key={label} label={label} onPress={() => { void openInfo(url); }} />)}
      </View>

      <AccountMenu
        visible={accountMenuOpen}
        label={label}
        busy={accountBusy}
        note={accountNote}
        error={accountError}
        onClose={() => setAccountMenuOpen(false)}
        onExport={() => {
          void handleAccountExport();
        }}
        onPlans={() => {
          setAccountMenuOpen(false);
          setActivePanel('plan');
        }}
        onHelp={handleAccountHelp}
        onSignOut={() => {
          void handleAccountSignOut();
        }}
        onDelete={() => { void handleDeleteAccount(); }}
      />

      <View style={styles.footer}>
        <Pressable accessibilityRole="button" accessibilityLabel="Sign out" disabled={!!accountBusy} onPress={handleAccountSignOut} hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }}>
          <Body style={styles.signOut}>Sign out</Body>
        </Pressable>
        <Body style={styles.version}>Mirra v1.0.0</Body>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  planWrap: { paddingHorizontal: 22, paddingTop: 20 },
  planCard: { padding: 20, borderRadius: 22, gap: 14 },
  planHeading: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 12 },
  planEyebrow: { fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase', color: colors.terracottaSoft },
  planTitle: { fontSize: 29, lineHeight: 34, color: colors.paper },
  planPrice: { fontSize: 34, lineHeight: 38, color: colors.paper },
  planCopy: { fontSize: 13, lineHeight: 20, color: colors.paper },
  planButton: { minHeight: 48, padding: 12, borderRadius: 14, backgroundColor: colors.paper, alignItems: 'center', justifyContent: 'center' },
  planButtonText: { fontSize: 14, fontFamily: fonts.bodySemibold, color: colors.ink },
  planNote: { fontSize: 12, lineHeight: 18, color: colors.paper, textAlign: 'center' },
  planFeature: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  header: { paddingHorizontal: 22, paddingTop: 4, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerIconButton: { width: 44, height: 44, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  identity: { paddingHorizontal: 22, paddingTop: 14, alignItems: 'center', gap: 12 },
  avatar: {
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#BA7253', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.3, shadowRadius: 22, elevation: 8,
  },
  name: { fontSize: 28, lineHeight: 31, color: colors.ink },
  email: { fontSize: 12.5, color: colors.muted, marginTop: 4 },
  tagline: { fontSize: 13.5, color: colors.ink2, lineHeight: 20, maxWidth: 280, marginTop: 2, textAlign: 'center' },
  stats: { paddingHorizontal: 20, paddingTop: 22, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  statPill: { flexGrow: 1, flexBasis: 92, paddingVertical: 14, paddingHorizontal: 5, backgroundColor: colors.card, borderRadius: 16, alignItems: 'center' },
  statLabel: { fontSize: 10.5, lineHeight: 16, letterSpacing: 0.6, textTransform: 'uppercase', color: colors.muted, textAlign: 'center', marginTop: 6 },

  settingsWrap: { paddingHorizontal: 22, paddingTop: 20 },
  settingsCard: { paddingVertical: 4, paddingHorizontal: 16 },
  settingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14 },
  settingPressed: { opacity: 0.7 },
  settingBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline2 },
  settingLabel: { fontSize: 16, color: colors.ink },
  settingHint: { fontSize: 13, lineHeight: 19, color: colors.muted, marginTop: 4 },
  sheetScrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(42,37,32,0.24)' },
  sheet: { paddingBottom: 44, backgroundColor: colors.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 10 },
  sheetGrabber: { alignSelf: 'center', width: 42, height: 4, borderRadius: 2, backgroundColor: 'rgba(42,37,32,0.16)', marginBottom: 14 },
  sheetHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14 },
  sheetTitleCluster: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  sheetBackButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(42,37,32,0.06)' },
  sheetTitle: { fontSize: 24, lineHeight: 28, color: colors.ink, marginTop: 4 },
  closeButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.card },
  closeText: { fontSize: 15, color: colors.ink2, fontFamily: fonts.bodyMedium },
  sheetLoading: { paddingVertical: 36, alignItems: 'center' },
  sheetBody: { paddingTop: 16, gap: 12 },
  sheetFooter: { minHeight: 22, paddingTop: 10 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 8 },
  optionBlock: { gap: 8, paddingTop: 4 },
  optionCaption: { fontSize: 11, color: colors.muted, letterSpacing: 1, textTransform: 'uppercase', fontFamily: fonts.bodyMedium },
  optionLabel: { fontSize: 16, color: colors.ink, lineHeight: 22 },
  optionHint: { fontSize: 13, color: colors.muted, marginTop: 3, lineHeight: 19 },
  scheduleSettingList: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.hairline2 },
  scheduleSettingRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 12 },
  scheduleSettingBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline2 },
  scheduleSettingValueRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, flexShrink: 0 },
  scheduleSettingValue: { maxWidth: 160, fontSize: 12.5, color: colors.terracotta, fontFamily: fonts.bodyMedium, lineHeight: 17, textAlign: 'right' },
  segment: { flexDirection: 'row', gap: 6, padding: 4, borderRadius: 16, backgroundColor: 'rgba(42,37,32,0.07)' },
  segmentOption: { flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  segmentOptionSelected: { backgroundColor: colors.card },
  segmentText: { fontSize: 12.5, color: colors.muted, fontFamily: fonts.bodyMedium },
  segmentTextSelected: { color: colors.ink },
  choiceList: { gap: 8 },
  choiceRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.hairline2, backgroundColor: 'rgba(255,255,255,0.22)' },
  choiceRowSelected: { borderColor: 'rgba(208,136,102,0.55)', backgroundColor: 'rgba(208,136,102,0.10)' },
  choiceLabelSelected: { color: colors.terracotta },
  factBox: { padding: 14, borderRadius: 14, backgroundColor: 'rgba(151,168,135,0.14)', marginTop: 4 },
  factTitle: { fontSize: 15, color: colors.ink, fontFamily: fonts.bodySemibold },
  factText: { fontSize: 14, color: colors.ink2, lineHeight: 21, marginTop: 5 },
  helpAction: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: colors.hairline2 },
  menuScrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(42,37,32,0.22)' },
  accountMenu: { backgroundColor: colors.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 44 },
  accountMenuSubtext: { fontSize: 12, color: colors.muted, marginTop: 4, lineHeight: 17 },
  accountActionList: { marginTop: 16, borderTopWidth: 1, borderTopColor: colors.hairline2 },
  accountAction: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  accountActionBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline2 },
  accountActionLabel: { fontSize: 14.5, color: colors.ink, fontFamily: fonts.bodyMedium, lineHeight: 19 },
  accountActionDanger: { color: colors.terracotta },
  accountActionHint: { fontSize: 13, color: colors.muted, marginTop: 3, lineHeight: 19 },
  saveState: { fontSize: 11.5, color: colors.muted },
  errorText: { fontSize: 11.5, color: colors.terracotta, lineHeight: 16 },
  footer: { paddingHorizontal: 22, paddingTop: 14, alignItems: 'center' },
  signOut: { fontSize: 12.5, color: colors.muted },
  version: { fontSize: 10.5, color: colors.muted, marginTop: 14, letterSpacing: 0.3 },
});
