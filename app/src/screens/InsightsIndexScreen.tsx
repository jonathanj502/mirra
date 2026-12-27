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
        {!!item.note && <Body style={styles.note}>{item.note}</Body>}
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
      <View style={styles.titleBlock}>
        <Serif accessibilityRole="header" style={styles.bigTitle}>Insights</Serif>
        <Pressable accessibilityRole="button" onPress={() => router.push('/search')} style={styles.search}>
          <Icon.search color={colors.sage} /><Body style={styles.searchLabel}>Search all conversations</Body>
        </Pressable>
      </View>
      {weeks.length > 0 && <WeekPaginator weeks={weekTabs} idx={weekIdx} onChange={setWeekIdx} />}
      <Body style={styles.intro} accessibilityLiveRegion="polite">
        {loading ? 'Loading conversations…' : error ? '' : !convs.length ? 'No conversations this week'
          : convs.length + (convs.length === 1 ? ' conversation' : ' conversations') + ' · ' +
            (selectedWeek && selectedWeek.totalMinutes < 1 ? 'Under a minute' : (hours ? hours + ' hr ' : '') + mins + ' min')}
      </Body>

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
  titleBlock: { paddingHorizontal: 20, paddingVertical: 14, gap: 16 },
  bigTitle: { fontSize: 39, lineHeight: 46 },
  search: { minHeight: 52, backgroundColor: colors.mist, alignItems: 'center', paddingHorizontal: 16, borderRadius: 16, gap: 12, flexDirection: 'row' },
  searchLabel: { fontSize: 15, fontFamily: fonts.bodyMedium, color: colors.grove, flexShrink: 1 },
  intro: { fontSize: 14, color: colors.muted, lineHeight: 21, marginHorizontal: 21, marginTop: 8 },
  list: { paddingHorizontal: 20, paddingTop: 20 },
  groupHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 },
  groupCount: { fontSize: 12, color: colors.muted },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 17, paddingHorizontal: 15, borderRadius: 18, backgroundColor: colors.card },
  rowBorder: { marginBottom: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  title: { fontSize: 27, lineHeight: 32 },
  meta: { fontSize: 13, lineHeight: 20, color: colors.muted, marginTop: 4 },
  note: { fontSize: 15, lineHeight: 22, color: colors.ink2, marginTop: 10 },
  empty: { padding: 18, backgroundColor: colors.card, borderRadius: 20 },
  emptyLink: { minHeight: 46, justifyContent: 'center', marginTop: 10 },
});
