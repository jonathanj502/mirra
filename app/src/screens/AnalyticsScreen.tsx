// Insights · single conversation deep-dive.
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Platform, View, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Screen } from '@/components/Screen';
import { Card, Pip } from '@/components/ui';
import { Body, Serif, SerifItalic, Eyebrow } from '@/components/Typography';
import { Icon } from '@/components/Icon';
import { FloatingTabBar, TabId } from '@/components/FloatingTabBar';
import { ExpandableMetric } from '@/components/ExpandableMetric';
import { ReflectCTA } from '@/components/ReflectCTA';
import { Donut, RadarChart, TurnOffsetChart, EnergyWave } from '@/components/charts';
import { FillerBars, OffsetZoneLegend } from '@/components/meters';
import { colors, fonts } from '@/theme/tokens';
import { useAuthedFetch } from '@/hooks/useAuthedFetch';
import { toConversationListItem } from '@/hooks/useDebriefs';
import { useAuth } from '@/auth/AuthContext';
import { deleteDebrief, fetchDebrief, fetchDebriefs } from '@/api/client';
import { friendlyErrorMessage } from '@/api/http';
import { DebriefCard } from '@/models/debrief';
import { talkListenPercent } from '@/utils/talkListen';
import { coachingGoalLabel } from '@/data/coachingGoals';

const TAB_HREF: Record<TabId, '/' | '/insights' | '/progress' | '/profile'> = {
  home: '/', insights: '/insights', progress: '/progress', profile: '/profile',
};

const LSM_AXES = [
  { key: 'pronouns', label: 'Pronouns' },
  { key: 'articles', label: 'Articles' },
  { key: 'prepositions', label: 'Prepositions' },
  { key: 'conjunctions', label: 'Conjunctions' },
  { key: 'quantifiers', label: 'Quantifiers' },
  { key: 'aux_verbs', label: 'Aux. verbs' },
];

// Questions card — vertical bar with count baked inside.
function QBar({ label, value, color, sub, max }: { label: string; value: number; color: string; sub: string; max: number }) {
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={styles.qBarTrack}>
        <View style={[styles.qBarFill, { height: `${(value / max) * 100}%`, backgroundColor: color }]}>
        </View>
        <Serif style={[styles.qBarVal, { position: 'absolute', bottom: 8, alignSelf: 'center', color: value ? '#FBF6EA' : colors.ink }]}>{value}</Serif>
      </View>
      <Body style={styles.qBarLabel}>
        {label}{'\n'}<Body style={styles.qBarSub}>{sub}</Body>
      </Body>
    </View>
  );
}

// Limit the amount of text mounted at once for all-day recordings. Prefer
// complete speaker turns and keep long turns readable without losing text.
export function transcriptPages(text: string) {
  const pages: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 2400, text.length);
    if (end < text.length) {
      const line = text.lastIndexOf('\n', end - 1);
      const space = text.lastIndexOf(' ', end - 1);
      if (line > start + 1200) end = line + 1;
      else if (space > start + 1200) end = space + 1;
      else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    pages.push(text.slice(start, end));
    start = end;
  }
  return pages;
}

// Convert Postgres character offsets to JS indices without copying the entire
// transcript into an array of Unicode code points.
export function locatePassage(text: string, offset: number, length: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= text.length ||
      !Number.isSafeInteger(length) || length < 1 || length > 120) return null;
  let start = 0;
  let i = 0;
  let index = 0;
  for (const char of text) {
    if (i === offset) start = index;
    index += char.length;
    if (++i === offset + length) {
      let from = Math.max(0, start - 85);
      let to = Math.min(text.length, index + 135);
      // Prefer whole turns, never a spare speaker label. For one long
      // turn, stop at a complete word if one fits in the bounded window.
      if (from < 32) from = 0;
      else if (text[from - 1] !== '\n') {
        const lead = text.slice(from, start);
        const line = lead.indexOf('\n');
        const word = lead.search(/\s/);
        if (line >= 0) from += line + 1;
        else {
          // The left edge itself may fall inside "Speaker part2_B: ".
          // Look back at most one label, even on a full-day transcript.
          const edge = Math.max(0, from - 80);
          const turn = edge + text.slice(edge, from).lastIndexOf('\n') + 1;
          const label = /^Speaker [^:\n]{1,64}: ?/.exec(text.slice(turn, start));
          if (label && turn + label[0].length > from) from = turn;
          else if (!/\s/.test(text[from - 1]) && word >= 0 && word < 24) from += word + 1;
        }
      }
      if (to < text.length && text[to] !== '\n') {
        const tail = text.slice(index, to);
        const line = tail.lastIndexOf('\n');
        const word = tail.lastIndexOf(' ');
        if (line >= 0) to = index + line;
        else if (!/\s/.test(text[to]) && word > 90) to = index + word;
      }
      if (from && /[\uDC00-\uDFFF]/.test(text[from])) from--;
      if (to < text.length && /[\uDC00-\uDFFF]/.test(text[to])) to++;
      const prefix = from && text[from - 1] !== '\n' ? '…' : '';
      const suffix = to < text.length && text[to] !== '\n' ? '…' : '';
      return { start, before: prefix + text.slice(from, start), match: text.slice(start, index),
        after: text.slice(index, to).trimEnd() + suffix };
    }
  }
  return null;
}

function Transcript({ debrief, passage, length }: { debrief: DebriefCard; passage?: string; length?: string }) {
  const [open, setOpen] = useState(false);
  const [selectedPage, setPage] = useState<number | null>(null);
  const hit = useMemo(() => locatePassage(debrief.transcript ?? '', Number(passage), Number(length)), [debrief.transcript, passage, length]);
  const pages = useMemo(() => open ? transcriptPages(debrief.transcript ?? '') : [], [open, debrief.transcript]);
  const matchPage = useMemo(() => {
    if (!hit) return 0;
    let end = 0;
    return Math.max(0, pages.findIndex(chunk => (end += chunk.length) > hit.start));
  }, [hit, pages]);
  const page = Math.min(selectedPage ?? matchPage, Math.max(0, pages.length - 1));
  if (!debrief.transcript?.trim()) return null;
  const speaker = (debrief.stats.metadata.diarization as { user_speaker?: unknown } | undefined)?.user_speaker;
  return (
    <View style={styles.transcript}>
      {hit && <View style={styles.match}>
        <Eyebrow style={{ color: colors.sage }}>Matching passage</Eyebrow>
        <Body selectable style={styles.transcriptText}>{hit.before}<Body style={styles.marked}>{hit.match}</Body>{hit.after}</Body>
      </View>}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
        style={styles.transcriptButton}>
        <Body style={{ color: colors.terracotta }}>{open ? 'Hide transcript' : hit ? 'Read in context' : 'Read saved transcript'}</Body>
      </Pressable>
      {open ? (
        <>
          <Body style={styles.meta}>Speaker labels are estimates and may change during a long recording.
            {typeof speaker === 'string' ? ` Mirra used Speaker ${speaker} for your stats.` : ''}</Body>
          {pages.length > 1 ? (
            <View style={styles.transcriptNav}>
              <Pressable accessibilityRole="button" style={styles.transcriptButton} disabled={!page} onPress={() => setPage(page - 1)}>
                <Body style={{ color: page ? colors.terracotta : colors.muted }}>Previous</Body>
              </Pressable>
              <Body accessibilityLiveRegion="polite">{page + 1} / {pages.length}</Body>
              <Pressable accessibilityRole="button" style={styles.transcriptButton} disabled={page >= pages.length - 1} onPress={() => setPage(page + 1)}>
                <Body style={{ color: page < pages.length - 1 ? colors.terracotta : colors.muted }}>Next</Body>
              </Pressable>
            </View>
          ) : null}
          <Body selectable style={styles.transcriptText}>{pages[page]}</Body>
        </>
      ) : null}
    </View>
  );
}

export function AnalyticsScreen() {
  const { width } = useWindowDimensions();
  const chartWidth = Math.min(300, Math.max(120, width - 96));
  const router = useRouter();
  const { id, passage, length } = useLocalSearchParams<{ id?: string; passage?: string; length?: string }>();
  const { accessToken } = useAuth();
  const fetchSelected = useCallback(async (token: string) => {
    const target = id ?? (await fetchDebriefs(token))[0]?.id;
    return target ? fetchDebrief(token, target) : null;
  }, [id]);
  const { data, loading, error, refresh } = useAuthedFetch<DebriefCard | null>(
    fetchSelected, null, 'Could not load this conversation.'
  );
  const selected = data && (!id || data.id === id) ? data : null;
  const goBack = () => router.canGoBack() ? router.back() : router.replace('/');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteInFlight = useRef(false);
  async function removeConversation(conversationId: string) {
    if (deleteInFlight.current || !accessToken) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDebrief(accessToken, conversationId);
      router.replace('/insights');
    } catch (err) {
      setDeleteError(friendlyErrorMessage(err, 'Could not delete conversation. Please try again.'));
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  }

  function confirmDelete() {
    if (!selected || deleting) return;
    const conversationId = selected.id;
    const message = 'Permanently delete this conversation, including its debrief and saved transcript? This cannot be undone.';
    if (Platform.OS === 'web') {
      if (window.confirm(message)) void removeConversation(conversationId);
    } else {
      Alert.alert('Delete conversation?', message, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => { void removeConversation(conversationId); } },
      ]);
    }
  }

  if (!selected) {
    return (
      <Screen topOffset={50} error={error} onRefresh={refresh} refreshing={loading}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={goBack} style={{ width: 44, height: 44, justifyContent: 'center' }}><Icon.back color={colors.muted} /></Pressable>
          <Eyebrow>Conversation</Eyebrow>
          <View style={{ width: 44 }} />
        </View>
        <View style={styles.emptyState}>
          <SerifItalic style={styles.emptyTitle}>{loading ? 'Loading conversation.' : error ? 'Conversation unavailable.' : 'No conversation selected.'}</SerifItalic>
          <Body style={styles.emptyBody}>
            {loading ? 'Mirra is checking your saved debriefs.' : error ? 'Try again or go back to your saved conversations.' : 'Record or import a conversation, then open it from Insights.'}
          </Body>
        </View>
      </Screen>
    );
  }

  const selectedListItem = toConversationListItem(selected);
  const title = selectedListItem.title;
  const meta = `${selectedListItem.when} · ${selectedListItem.duration}`;
  const observation = selected.observation;
  const pattern = selected.patternToReduce;
  const next = selected.thingToTryNext;
  const goalLabel = coachingGoalLabel(selected.stats.metadata.coaching_goal);
  const talkPct = talkListenPercent(selected.stats.talkListenRatio);
  const listenPct = 100 - talkPct;
  const questions = selected.stats.questionCount;
  const interruptions = selected.stats.interruptionCount;
  const durationMin = selected.stats.sessionDurationMinutes;
  const userSpeechMin = selected.stats.userSpeechDurationMinutes;
  const otherSpeechMin = selected.stats.otherSpeechDurationMinutes;
  const openQuestions = selected.stats.openQuestionCount;
  const closedQuestions = selected.stats.closedQuestionCount;
  const questionMax = Math.max(openQuestions, closedQuestions, 1) * 1.15;
  const uniqueWords = selected.stats.uniqueWordCount;
  const totalWords = selected.stats.totalWordCount;
  const repeatedWords = selected.stats.repeatedWords;
  const uniquePct = totalWords > 0 ? Math.round((uniqueWords / totalWords) * 100) : 0;
  const fillers = selected.stats.fillerCounts;
  const fillerTotal = fillers.reduce((sum, item) => sum + item.count, 0);
  const turnOffset = selected.stats.averageTurnOffsetMs;
  const turnOffsetData = selected.stats.turnOffsetSeries;
  const hasTurnOffset = turnOffsetData.length > 0;
  const hasEnergySignals = selected.stats.energySeriesUser.some(value => value > 0) && selected.stats.energySeriesUser.length > 1 && selected.stats.energySeriesOther.length > 1;
  const hasLsmSignals = selected.stats.lsmScore > 0;
  const lsmScore = selected.stats.lsmScore;
  const lsmUserValues = LSM_AXES.map((axis) => selected.stats.lsmDimensionsUser[axis.key] ?? 0);
  const lsmReferenceValues = LSM_AXES.map((axis) => selected.stats.lsmDimensionsReference[axis.key] ?? 0);
  const goTab = (id: TabId) => router.dismissTo(TAB_HREF[id]);

  return (
    <Screen topOffset={50} error={deleteError || error} onRefresh={refresh} refreshing={loading} tabBar={<FloatingTabBar active="insights" onPress={goTab} />}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={goBack} style={{ width: 44, height: 44, justifyContent: 'center' }}><Icon.back color={colors.muted} /></Pressable>
        <Eyebrow>Conversation</Eyebrow>
        <Pressable
          onPress={confirmDelete}
          disabled={deleting || !accessToken}
          accessibilityRole="button"
          accessibilityLabel="Delete conversation"
          aria-disabled={deleting || !accessToken} aria-busy={deleting}
          style={{ minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' }}
        >
          <Body style={{ color: colors.coral, fontSize: 13 }}>{deleting ? 'Deleting…' : 'Delete'}</Body>
        </Pressable>
      </View>

      <View style={styles.titleBlock}>
        <Serif accessibilityRole="header" style={styles.bigTitle}>
          {title}
        </Serif>
        <Body style={styles.meta}>{meta}</Body>
        <Body style={{ color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 10 }}>Mirra estimates which voice is yours from recording volume. Check the speaker labels before relying on these stats.</Body>
      </View>

      {passage != null && <Transcript key={`${selected.id}:${passage}:${length}`} debrief={selected} passage={passage} length={length} />}

      {/* Warm reflection */}
      <View style={styles.reflectWrap}>
        <Card tone="card-2" style={{ padding: 18 }}>
          {goalLabel ? <Body style={{ color: colors.terracotta, fontSize: 12, marginBottom: 12 }}>For your goal: {goalLabel}</Body> : null}
          <Eyebrow style={{ marginBottom: 8 }}>A few things I noticed</Eyebrow>
          <Serif style={styles.reflectText}>
            {observation}
          </Serif>
          <Body style={{ color: colors.muted, marginTop: 12 }}>{pattern}</Body>
          <Eyebrow style={{ marginTop: 18, marginBottom: 6 }}>One thing to try</Eyebrow>
          <SerifItalic style={[styles.reflectText, { color: colors.terracotta }]}>{next}</SerifItalic>
          <ReflectCTA subject={title} onPress={() => router.push({ pathname: '/reflect', params: { id: selected.id } })} />
        </Card>
      </View>

      {passage == null && <Transcript key={selected.id} debrief={selected} />}

      {/* Patterns */}
      <View style={styles.patterns}>
        <View style={styles.patternsHead}>
          <Eyebrow>Patterns</Eyebrow>
          <Body style={styles.tapHint}>Tap to expand</Body>
        </View>

        {/* 1. Talk / Listen */}
        <ExpandableMetric
          eyebrow="Speaking share" value={userSpeechMin + (otherSpeechMin ?? 0) > 0 ? `${talkPct} / ${listenPct}` : 'Unavailable'} unit="you / others"
          summary="Estimated speaking time. No single ratio fits every conversation." accent={colors.terracotta} chartKind="donut" defaultOpen
        >
          {userSpeechMin + (otherSpeechMin ?? 0) > 0 ? <View style={styles.rowCenter}>
            <Donut size={130} stroke={20} segments={[{ value: talkPct, color: colors.terracotta }, { value: listenPct, color: colors.sage }]} centerLabel={`${talkPct}%`} centerSub="you" />
            <View style={{ gap: 10, flex: 1 }}>
              <View>
                <Pip color={colors.terracotta}>You · {Math.round(userSpeechMin)} min</Pip>
                <Body style={styles.pipNote}>Estimated from detected speech segments</Body>
              </View>
              <View>
                <Pip color={colors.sage}>Others · {otherSpeechMin == null ? 'Time unavailable' : `${Math.round(otherSpeechMin)} min`}</Pip>
                <Body style={styles.pipNote}>Speaking time does not measure listening.</Body>
              </View>
            </View>
          </View> : <Body style={styles.pipNote}>No speaking time available for this conversation.</Body>}
        </ExpandableMetric>

        {/* 2. Questions */}
        <ExpandableMetric
          eyebrow="Questions" value={String(questions)} unit="asked"
          summary={questions > 0 ? `${questions} questions detected.` : 'No questions detected.'} accent={colors.sage} chartKind="bar"
        >
          <View style={styles.qRow}>
            <View style={styles.qBars}>
              <QBar label="Open" value={openQuestions} color={colors.sage} sub="questions" max={questionMax} />
              <QBar label="Closed" value={closedQuestions} color={colors.lavender} sub="questions" max={questionMax} />
            </View>
            <View style={styles.qAnalysis}>
              <View style={[styles.miniCard, { backgroundColor: 'rgba(151,168,135,0.10)' }]}>
                <Body style={styles.miniLabel}>Total asked</Body>
                <View style={styles.miniRow}>
                  <Serif style={[styles.miniNum, { color: colors.sage }]}>{questions}</Serif>
                  <Body style={styles.miniUnit}>questions</Body>
                </View>
                <View style={styles.miniBar}>
                  <View style={{ width: `${questions ? (openQuestions / questions) * 100 : 0}%`, backgroundColor: colors.sage }} />
                  <View style={{ flex: 1, backgroundColor: 'rgba(151,168,135,0.25)' }} />
                </View>
              </View>
              <View style={[styles.miniCard, { backgroundColor: 'rgba(208,136,102,0.08)' }]}>
                <Body style={styles.miniLabel}>Conversation rate</Body>
                <View style={styles.miniRow}>
                  <Serif style={[styles.miniNum, { color: colors.sage }]}>{(questions / Math.max(durationMin, 1)).toFixed(1)}</Serif>
                  <Body style={styles.miniUnit}>questions / min</Body>
                </View>
                <SerifItalic style={styles.miniItalic}>Based on this debrief's transcript.</SerifItalic>
              </View>
            </View>
          </View>
        </ExpandableMetric>

        {/* 3. Turn-floor offset */}
        <ExpandableMetric
          eyebrow="Turn-taking" value={hasTurnOffset ? `${turnOffset > 0 ? '+' : ''}${turnOffset}` : 'Unavailable'} unit={hasTurnOffset ? 'ms avg' : ''}
          summary={hasTurnOffset ? `${interruptions} overlapping starts by you estimated across ${Math.round(durationMin)} minutes.` : 'Not enough saved speaker changes to estimate timing.'} accent={colors.terracotta} chartKind="line"
          blurb={hasTurnOffset ? 'Approximate turn timing based on detected speaker changes in this saved debrief.' : 'New recordings save turn timing from detected speaker changes.'}
        >
          {hasTurnOffset ? (
            <>
              <TurnOffsetChart data={turnOffsetData} width={chartWidth} height={170} />
              <OffsetZoneLegend />
            </>
          ) : (
            <Body style={styles.unavailableText}>Record or import a new conversation to see turn timing here.</Body>
          )}
        </ExpandableMetric>

        {/* Vocal measurements are descriptive, not a score of social success. */}
        <ExpandableMetric
          eyebrow="Vocal energy" value={selected.stats.estimatedWpm > 0 ? Math.round(selected.stats.estimatedWpm) : 'Unavailable'} unit={selected.stats.estimatedWpm > 0 ? 'your words / min' : ''}
          summary="Your recorded volume, pitch, and speaking pace." accent={colors.lavender} chartKind="line"
          blurb="Others combines the other detected speakers. Volume is the recorded signal level in dBFS, not room loudness. Microphone distance affects it. Pitch uses sampled speech; pace uses detected speaking time. These are not targets."
        >
          {hasEnergySignals ? (
            <>
              <EnergyWave you={selected.stats.energySeriesUser} them={selected.stats.energySeriesOther} width={chartWidth} height={80} />
              <View style={styles.energyXAxis}>
                <Body style={styles.energyXLabel}>Start</Body>
                <Body style={styles.energyXLabel}>Relative variation</Body>
                <Body style={styles.energyXLabel}>End</Body>
              </View>
              <View style={styles.energyPips}>
                <Pip color={colors.terracotta}>You</Pip>
                <Pip color={colors.lavender}>Others</Pip>
              </View>
              <Body style={styles.pipNote}>Each line is scaled separately to show changes over the recording.</Body>
            </>
          ) : <Body style={styles.unavailableText}>No vocal energy timeline saved for this conversation.</Body>}
          <View style={styles.syncSection}>
            {[
              { label: 'Pace', unit: 'words/min', you: selected.stats.estimatedWpm || null, others: selected.stats.otherEstimatedWpm },
              { label: 'Recorded volume', unit: 'dBFS', you: selected.stats.userVolumeDbfs, others: selected.stats.otherVolumeDbfs },
              { label: 'Pitch', unit: 'Hz', you: selected.stats.userPitchHz, others: selected.stats.otherPitchHz },
            ].map(metric => (
              <View key={metric.label} style={{ marginBottom: 14 }}>
                <Body style={styles.syncHead}>{metric.label}</Body>
                <Body style={styles.pipNote}>You: {metric.you == null ? 'Unavailable' : `${metric.you} ${metric.unit}`}</Body>
                <Body style={styles.pipNote}>Others: {metric.others == null ? 'Unavailable' : `${metric.others} ${metric.unit}`}</Body>
              </View>
            ))}
          </View>
        </ExpandableMetric>

        {/* 5. Linguistic style match */}
        <ExpandableMetric
          eyebrow="Language reference" value={hasLsmSignals ? lsmScore.toFixed(2) : 'Unavailable'} unit={hasLsmSignals ? 'estimate' : ''}
          summary="Function-word use compared with a fixed reference." accent={colors.lavender} chartKind="radar"
          blurb="This experimental index uses a fixed reference and acoustic similarity. It does not compare your words with the other speakers or measure connection."
        >
          {hasLsmSignals ? (
            <>
              <View style={{ alignItems: 'center', marginBottom: 4 }}>
                <RadarChart
                  size={Math.min(240, chartWidth)} rings={4}
                  axes={LSM_AXES.map((axis) => ({ label: axis.label }))}
                  series={[
                    { values: lsmUserValues, color: colors.terracotta, fill: 0.32, strokeWidth: 1.8 },
                    { values: lsmReferenceValues, color: colors.lavender, fill: 0.32, strokeWidth: 1.8 },
                  ]}
                />
              </View>
              <View style={styles.lsmLegend}>
                <View style={styles.lsmLegendItem}>
                  <View style={[styles.lsmSwatch, { backgroundColor: colors.terracotta, borderColor: colors.terracotta }]} />
                  <Body style={styles.lsmLegendText}>you</Body>
                </View>
                <View style={styles.lsmLegendItem}>
                  <View style={[styles.lsmSwatch, { backgroundColor: colors.lavender, borderColor: colors.lavender }]} />
                  <Body style={styles.lsmLegendText}>reference</Body>
                </View>
                <Body style={styles.lsmLegendText}>Function-word patterns</Body>
              </View>
              <View style={styles.lsmScore}>
                <View style={styles.lsmScoreHead}>
                  <Body style={{ fontSize: 11, color: colors.ink }}>Reference index</Body>
                  <Serif style={{ fontSize: 16, color: colors.lavender }}>{lsmScore.toFixed(2)}</Serif>
                </View>
                <View style={styles.lsmTrack}>
                  <View style={[styles.lsmDot, { left: `${Math.round(lsmScore * 100)}%` }]} />
                </View>
                <View style={styles.lsmScaleRow}>
                  <Body style={styles.lsmScaleText}>0.0</Body>
                  <Body style={styles.lsmScaleText}>Not a target</Body>
                  <Body style={styles.lsmScaleText}>1.0</Body>
                </View>
              </View>
            </>
          ) : (
            <Body style={styles.unavailableText}>Record or import a new conversation to see style matching here.</Body>
          )}
        </ExpandableMetric>

        {/* 6. Vocabulary */}
        <ExpandableMetric
          eyebrow="Vocabulary" value={totalWords > 0 ? `${uniquePct}%` : 'Unavailable'} unit="unique / spoken"
          summary={totalWords > 0 ? `${uniqueWords.toLocaleString('en-US')} unique across ${totalWords.toLocaleString('en-US')} words.` : 'No word detail available for this conversation.'} accent={colors.sand} chartKind="bar"
        >
          <SerifItalic style={styles.vocabLine}>{totalWords > 0 ? `${uniqueWords.toLocaleString('en-US')} unique words across ${totalWords.toLocaleString('en-US')} spoken.` : 'No words available from your estimated speech.'}</SerifItalic>
          <View>
            <View style={styles.vocabHead}>
              <Eyebrow>Most repeated words</Eyebrow>
            </View>
            {repeatedWords?.length ? <FillerBars items={repeatedWords} /> : (
              <Body style={styles.pipNote}>{repeatedWords == null ? 'Word frequencies were not saved for this conversation.' : 'No repeated words detected.'}</Body>
            )}
            <Body style={styles.pipNote}>Up to ten words from your estimated speech. Repetition can be useful; this is not a vocabulary score.</Body>
          </View>
        </ExpandableMetric>

        <ExpandableMetric
          eyebrow="Filler words" value={fillerTotal} unit="possible uses"
          summary="Words and phrases worth considering in context." accent={colors.sand} chartKind="bar"
          blurb="These are phrase matches, not a judgment. Words such as like and right often carry meaning."
        >
          {fillers.length ? <FillerBars items={fillers} /> : <Body style={styles.pipNote}>No possible filler phrases detected.</Body>}
        </ExpandableMetric>

        <View style={{ height: 8 }} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  match: { padding: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.hairline, borderRadius: 18 },
  marked: { backgroundColor: colors.sand, fontFamily: fonts.bodySemibold },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingTop: 4 },
  emptyState: { paddingHorizontal: 26, paddingTop: 80, alignItems: 'center' },
  emptyTitle: { color: colors.ink, fontSize: 24, lineHeight: 28, textAlign: 'center' },
  emptyBody: { color: colors.muted, fontSize: 13.5, lineHeight: 20, textAlign: 'center', marginTop: 10, maxWidth: 280 },
  transcript: { marginHorizontal: 22, marginTop: 10 },
  transcriptText: { color: colors.ink2, fontSize: 15, lineHeight: 24, marginTop: 10 },
  transcriptButton: { minHeight: 44, justifyContent: 'center' },
  transcriptNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleBlock: { paddingHorizontal: 22, paddingTop: 16, paddingBottom: 6 },
  bigTitle: { fontSize: 30, lineHeight: 32, color: colors.ink },
  meta: { fontSize: 12, color: colors.muted, marginTop: 6, letterSpacing: 0.4 },
  reflectWrap: { paddingHorizontal: 18, paddingTop: 14 },
  reflectText: { fontSize: 17, lineHeight: 23, color: colors.ink },
  patterns: { paddingHorizontal: 18, paddingTop: 18 },
  patternsHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 },
  tapHint: { fontSize: 10.5, color: colors.muted, letterSpacing: 0.6 },
  rowCenter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 18 },
  pipNote: { fontSize: 11.5, color: colors.muted, marginTop: 2 },

  // Questions
  qRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' },
  qBars: { flexDirection: 'row', gap: 8, minWidth: 128, flex: 1 },
  qBarTrack: { height: 130, backgroundColor: 'rgba(42,37,32,0.04)', borderRadius: 10, overflow: 'hidden', justifyContent: 'flex-end' },
  qBarFill: { width: '100%', borderRadius: 10, alignItems: 'center', paddingTop: 8 },
  qBarVal: { fontSize: 22, color: '#FBF6EA', lineHeight: 24 },
  qBarLabel: { fontSize: 10, color: colors.muted, letterSpacing: 0.8, textTransform: 'uppercase', textAlign: 'center', lineHeight: 14 },
  qBarSub: { fontSize: 9, color: colors.muted },
  qAnalysis: { flex: 1, minWidth: 112, gap: 8, minHeight: 130 },
  miniCard: { borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10, flex: 1, justifyContent: 'center' },
  miniLabel: { fontSize: 9.5, color: colors.muted, letterSpacing: 1, textTransform: 'uppercase' },
  miniRow: { flexDirection: 'row', alignItems: 'baseline', gap: 5, marginTop: 3 },
  miniNum: { fontSize: 17, lineHeight: 18 },
  miniUnit: { fontSize: 10, color: colors.muted },
  miniBar: { height: 4, marginTop: 6, borderRadius: 999, backgroundColor: 'rgba(42,37,32,0.08)', overflow: 'hidden', flexDirection: 'row' },
  miniItalic: { fontSize: 11, color: colors.ink2, marginTop: 4, lineHeight: 14 },

  // Energy
  energyXAxis: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
  energyXLabel: { fontSize: 9, color: colors.muted, letterSpacing: 0.4 },
  energyPips: { flexDirection: 'row', gap: 12, marginTop: 8 },
  syncSection: { paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.hairline, borderStyle: 'dashed' },
  syncHead: { fontSize: 10.5, color: colors.muted, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 10 },

  // LSM
  lsmLegend: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 18, marginTop: 4, alignItems: 'center' },
  lsmLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  lsmSwatch: { width: 14, height: 10, borderRadius: 2, opacity: 0.55, borderWidth: 1.5 },
  lsmLegendText: { fontSize: 10.5, color: colors.muted, letterSpacing: 0.4 },
  lsmScore: { marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.hairline, borderStyle: 'dashed' },
  lsmScoreHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 },
  lsmTrack: { height: 10, backgroundColor: 'rgba(42,37,32,0.06)', borderRadius: 999, justifyContent: 'center' },
  lsmDot: { position: 'absolute', left: '83%', width: 14, height: 14, borderRadius: 7, marginLeft: -7, backgroundColor: colors.lavender },
  lsmScaleRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  lsmScaleText: { fontSize: 10, color: colors.muted, letterSpacing: 0.3 },

  // Vocabulary
  vocabLine: { fontSize: 13.5, color: colors.ink2, lineHeight: 20, marginBottom: 16 },
  unavailableText: { fontSize: 13, color: colors.muted, lineHeight: 20 },
  vocabHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 },
});
