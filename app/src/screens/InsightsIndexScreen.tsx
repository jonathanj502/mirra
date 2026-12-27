// Insights · week index — list of conversations for the selected week.
import React, { useEffect, useMemo, useState } from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { Screen } from '@/components/Screen';
import { Body, Serif, Eyebrow } from '@/components/Typography';
import { Icon } from '@/components/Icon';
import { WeekPaginator } from '@/components/WeekPaginator';
import { colors, fonts } from '@/theme/tokens';
import { ConvListItem, groupConversations, toConvListItem } from '@/models/week';
import { useProgressSummary } from '@/hooks/useProgressSummary';

function ConvRow({ item, isLast, onPress }: { item: ConvListItem; isLast: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={[styles.row, !isLast && styles.rowBorder]}>
      <View style={[styles.dot, { backgroundColor: colors[item.tone as keyof typeof colors] ?? colors.sage }]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Serif style={styles.title}>{item.title}</Serif>
        <Body style={styles.meta}>
          {item.when} · {item.duration}
        </Body>
        {!!item.note && <Serif style={styles.note}>{item.note}</Serif>}
      </View>
      <Icon.chevron color="rgba(42,37,32,0.35)" />
    </Pressable>
  );
}

export function InsightsIndexScreen() {
  const router = useRouter();
  const [weekIdx, setWeekIdx] = useState(0);
  const { progress, loading, error, refresh } = useProgressSummary();
  const weeks = progress?.weeks ?? [];
  const weekTabs = weeks.length > 0 ? weeks.map((week) => ({ label: week.label, upcoming: week.label === 'This week' })) : [{ label: 'This week' }];
  const selectedWeek = weeks[weekIdx] ?? weeks[0] ?? null;
  const convs = useMemo(() => selectedWeek?.conversations.map(toConvListItem) ?? [], [selectedWeek]);

  useEffect(() => {
    if (progress?.weeks.length) setWeekIdx(progress.currentWeekIndex);
  }, [progress?.currentWeekIndex, progress?.weeks.length]);

  const grouped = useMemo(() => groupConversations(convs), [convs]);

  const totalDuration = Math.round(selectedWeek?.totalMinutes ?? 0);
  const hours = Math.floor(totalDuration / 60);
  const mins = totalDuration % 60;

  return (
    <Screen topOffset={50} error={error} onRefresh={refresh} refreshing={loading}>
      <View style={{ paddingTop: 4 }}>
        <WeekPaginator weeks={weekTabs} idx={Math.min(weekIdx, weekTabs.length - 1)} onChange={setWeekIdx} />
      </View>

      <View style={styles.titleBlock}>
        <View style={styles.heading}>
          <Eyebrow>Conversations</Eyebrow>
          <Pressable accessibilityRole="button" accessibilityLabel="Search all conversations" onPress={() => router.push('/search')} style={styles.search}>
            <Icon.search color={colors.terracotta} size={19} />
          </Pressable>
        </View>
        <Serif accessibilityRole="header" style={styles.bigTitle}>
          {error ? 'Conversations unavailable' : `${convs.length} ${convs.length === 1 ? 'conversation' : 'conversations'},`}{'\n'}
          {error ? 'Please try again.' : selectedWeek && selectedWeek.totalMinutes > 0 && selectedWeek.totalMinutes < 1
            ? 'Under a minute total.' : `${hours > 0 ? `${hours}h ` : ''}${mins} min total.`}
        </Serif>
        <Body accessibilityLiveRegion="polite" style={styles.intro}>
          {loading
            ? 'Loading conversations…'
            : error ? '' : selectedWeek?.conversationCount
              ? 'Tap a conversation to see its patterns.'
              : 'Record a conversation to get started.'}
        </Body>
      </View>

      <View style={styles.list}>
        {grouped.map((group, gi) => (
          <View key={group.day} style={{ marginBottom: gi === grouped.length - 1 ? 0 : 14 }}>
            <View style={styles.groupHead}>
              <Eyebrow style={{ fontSize: 10, letterSpacing: 1.4 }}>{group.label}</Eyebrow>
              <Body style={styles.groupCount}>
                {group.items.length} {group.items.length === 1 ? 'chat' : 'chats'}
              </Body>
            </View>
            {group.items.map((it, i) => (
              <ConvRow
                key={it.id}
                item={it}
                isLast={i === group.items.length - 1}
                onPress={() => router.push({ pathname: '/conversation', params: { id: it.id } })}
              />
            ))}
          </View>
        ))}

        {!loading && !error && convs.length === 0 && (
          <View style={styles.empty}>
            <Serif style={styles.title}>Start with one conversation.</Serif>
            <Body style={styles.note}>A saved debrief gives you one idea to practice next time.</Body>
            <Pressable accessibilityRole="button" onPress={() => router.navigate('/')} style={styles.emptyLink}>
              <Body style={styles.searchLabel}>Go to Record</Body>
            </Pressable>
          </View>
        )}
      </View>
      <View style={{ height: 12 }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' },
  search: { width: 44, height: 44, backgroundColor: colors.card, borderRadius: 22, borderColor: colors.hairline, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  searchLabel: { fontSize: 14, fontFamily: fonts.bodyMedium, color: colors.terracotta },
  titleBlock: { paddingHorizontal: 22, paddingTop: 8 },
  bigTitle: { fontSize: 30, lineHeight: 38, color: colors.ink, marginTop: 8 },
  intro: { fontSize: 13, color: colors.ink2, marginTop: 12, lineHeight: 20, maxWidth: 320 },
  list: { paddingHorizontal: 24, paddingTop: 18 },
  groupHead: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: colors.hairline2, paddingBottom: 4, marginBottom: 2 },
  groupCount: { fontSize: 10.5, color: colors.muted },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hairline2 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  title: { fontSize: 22, lineHeight: 30, color: colors.ink },
  meta: { fontSize: 11.5, color: colors.muted, marginTop: 4, letterSpacing: 0.2 },
  note: { fontSize: 18, lineHeight: 26, color: colors.ink2, marginTop: 6 },
  empty: { padding: 18, backgroundColor: colors.card, borderRadius: 20 },
  emptyLink: { minHeight: 46, justifyContent: 'center', marginTop: 10 },
});
