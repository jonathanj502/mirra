import React, { useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { MemoryMatch, MemoryRange, MemorySource } from '@/api/search';
import { useMemorySearch } from '@/hooks/useMemorySearch';
import { Icon } from '@/components/Icon';
import { Body, Eyebrow, Serif } from '@/components/Typography';
import { RecordingBar } from '@/components/RecordingBar';
import { Dawn } from '@/components/Dawn';
import { colors, fonts } from '@/theme/tokens';

const labels = { title: 'Title', observation: 'Observation', pattern: 'Pattern', next: 'Next step', transcript: 'Transcript' };
const sources = [['all', 'All'], ['debrief', 'Debriefs'], ['transcript', 'Transcripts']] as const;
const dates = [[null, 'Any time'], [7, '7 days'], [30, '30 days'], [365, '1 year']] as const;

function Result({ item, onOpen }: { item: MemoryMatch; onOpen: () => void }) {
  // Postgres returns code point positions. Slice only the short excerpt.
  const chars = Array.from(item.excerpt);
  const start = Math.max(0, Math.min(item.match_start, chars.length));
  const end = Math.min(start + item.match_length, chars.length);
  const lead = chars.slice(0, start).join('');
  const line = lead.lastIndexOf('\n');
  const before = line >= 0 && lead.length - line > 10 ? lead.slice(line + 1)
    : item.passage != null && item.passage > start ? '…' + lead.replace(/^\S*\s+/, '') : lead;
  const Highlight = item.source === 'title' ? Serif : Body;
  const highlighted = <>{before}<Highlight style={[styles.highlight, item.source === 'title' && { fontFamily: fonts.serif }]}>
    {chars.slice(start, end).join('')}</Highlight>{chars.slice(end).join('')}</>;
  return (
    <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [styles.result, pressed && styles.down]}>
      <View style={styles.row}>
        <Eyebrow style={styles.field}>{labels[item.source]}</Eyebrow>
        <Body style={styles.date}>{new Date(item.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</Body>
      </View>
      {item.source === 'title' ? <Serif style={styles.title}>{highlighted}</Serif> : <>
        <Serif style={styles.title}>{item.title}</Serif>
        <Body style={styles.excerpt}>{highlighted}</Body>
      </>}
      <View style={styles.open}>
        <Body style={styles.link}>{item.passage != null ? 'Go to passage' : 'Open debrief'}</Body>
        <Icon.chevron color={colors.terracotta} />
      </View>
    </Pressable>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} aria-pressed={selected} onPress={onPress}
      style={({ pressed }) => [styles.chip, selected && styles.selected, pressed && styles.down]}>
      <Body style={[styles.chipText, selected && { color: '#fff' }]}>{label}</Body>
    </Pressable>
  );
}

export function MemoryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const input = useRef<TextInput>(null);
  const list = useRef<FlatList<MemoryMatch>>(null);
  const [focused, setFocused] = useState(false);
  const [raw, setRaw] = useState('');
  const [source, setSource] = useState<MemorySource>('all');
  const [days, setDays] = useState<MemoryRange>(null);
  const [filters, setFilters] = useState(false);
  const { items, next, query, valid, signedIn, loading, error, more, submit, paused, obscured } = useMemorySearch(raw, source, days);
  const update = (value: string) => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
    setRaw(value);
  };
  const reset = () => { setSource('all'); setDays(null); setFilters(false); };
  const filterLabel = dates.find(([value]) => value === days)![1];

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.page, { paddingTop: insets.top }]}>
      <RecordingBar />
      <View style={[styles.frame, obscured && { opacity: 0 }]} accessibilityElementsHidden={obscured} importantForAccessibility={obscured ? 'no-hide-descendants' : 'auto'}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to conversations" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} style={styles.back}>
            <Icon.back size={25} />
          </Pressable>
          <Serif accessibilityRole="header" style={styles.heading}>Search conversations</Serif>
        </View>
        <View style={[styles.inputBox, focused && { borderColor: colors.grove }]}>
          <Icon.search color={colors.sage} />
          <TextInput ref={input} style={[styles.input, Platform.OS === 'web' && { outlineWidth: 0, outlineStyle: 'solid', outlineColor: 'transparent' }]}
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} placeholder="A name, topic or phrase" placeholderTextColor={colors.muted}
            accessibilityLabel="Search saved conversations" value={raw} autoFocus autoCorrect={false} autoCapitalize="none"
            autoComplete="off" spellCheck={false} returnKeyType="search" maxLength={120} onChangeText={update}
            onSubmitEditing={() => { Keyboard.dismiss(); if (valid && !items.length) submit(); }} />
          {!!raw && <Pressable accessibilityLabel="Clear search" accessibilityRole="button" style={styles.clear}
            onPress={() => { update(''); input.current?.focus(); }}><Body style={styles.link}>Clear</Body></Pressable>}
        </View>
        <FlatList ref={list} data={valid ? items : []} keyExtractor={item => item.id} keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          ListHeaderComponent={<>
            <View style={styles.filters}>
              {sources.map(([value, label]) => <Choice key={value} label={label} selected={source === value} onPress={() => {
                Keyboard.dismiss(); setSource(value);
              }} />)}
            </View>
            <View style={styles.row}>
              <Body style={styles.summary} accessibilityLiveRegion="polite">
                {!query ? 'Saved conversations' : !valid ? 'Shorten your search' : loading ? 'Searching…' : paused || error ? 'Search paused'
                  : items.length + (next ? '+' : '') + (items.length === 1 ? ' match' : ' matches')}
              </Body>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: filters }} accessibilityLabel={'Filter by date saved, ' + filterLabel}
                onPress={() => { Keyboard.dismiss(); setFilters(!filters); }} style={styles.dateToggle}>
                <Body style={styles.link}>{filterLabel}</Body>
                <View style={{ transform: [{ rotate: filters ? '-90deg' : '90deg' }] }}><Icon.chevron color={colors.terracotta} /></View>
              </Pressable>
            </View>
            {filters && <><Body style={styles.summary}>Date saved</Body><View style={styles.filters}>
              {dates.map(([value, label]) => <Choice key={label} label={label} selected={days === value} onPress={() => { setDays(value); setFilters(false); }} />)}
            </View></>}
          </>}
          ListEmptyComponent={!error && !loading && !paused ? <View style={styles.empty}>
            {!query && <Dawn height={110} />}
            <Serif style={styles.emptyTitle}>{!query ? 'What do you remember?' : valid ? 'No matching conversations' : 'Try fewer words'}</Serif>
            <Body style={styles.hint}>{!query ? 'Look through titles, observations, coaching tips and saved transcripts. Searches stay out of AI coaching.'
              : valid ? 'Try a shorter phrase or a different spelling. Only saved transcripts can be searched.' : 'Search with up to 12 words.'}</Body>
            {(days || source !== 'all') && <Pressable style={styles.action} onPress={reset} accessibilityRole="button"><Body style={styles.link}>Reset filters</Body></Pressable>}
          </View> : null}
          ListFooterComponent={<View>
            {loading && <ActivityIndicator style={styles.action} color={colors.grove} />}
            {!!error && <Body accessibilityRole="alert" style={styles.hint}>{error}</Body>}
            {!loading && signedIn && (paused || !!error || !!next) && <Pressable accessibilityRole="button" style={styles.action} onPress={items.length ? more : submit}>
              <Body style={styles.link}>{paused ? 'Resume search' : error ? 'Retry search' : 'Show older matches'}</Body>
            </Pressable>}
          </View>}
          renderItem={({ item }) => <Result item={item} onOpen={() => {
            Keyboard.dismiss();
            router.push({ pathname: '/conversation', params: { id: item.id, ...(item.passage == null ? {} :
              { passage: String(item.passage), length: String(item.match_length) }) } });
          }} />} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.paper },
  frame: { flex: 1, width: '100%', maxWidth: 660, alignSelf: 'center', paddingHorizontal: 18 },
  header: { flexDirection: 'row', alignItems: 'center', marginTop: 10, marginBottom: 16 },
  back: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center', marginLeft: -10 },
  heading: { fontSize: 33, lineHeight: 40, flex: 1 },
  inputBox: { flexDirection: 'row', gap: 10, alignItems: 'center', borderWidth: 2, borderColor: '#849990', paddingLeft: 16, paddingRight: 10, borderRadius: 18, backgroundColor: colors.card },
  input: { flex: 1, minWidth: 0, minHeight: 54, fontFamily: fonts.body, color: colors.ink, fontSize: 16 },
  clear: { justifyContent: 'center', alignItems: 'center', minHeight: 44, minWidth: 44 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 12, paddingBottom: 8 },
  chip: { paddingHorizontal: 13, minWidth: 46, minHeight: 44, backgroundColor: colors.card2, borderRadius: 24, justifyContent: 'center', alignItems: 'center' },
  chipText: { fontSize: 14, fontFamily: fonts.bodyMedium },
  selected: { backgroundColor: colors.grove },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  summary: { fontSize: 14, color: colors.muted },
  dateToggle: { flexDirection: 'row', gap: 4, alignItems: 'center', minHeight: 44 },
  link: { fontSize: 14, color: colors.terracotta, fontFamily: fonts.bodySemibold },
  action: { minHeight: 52, justifyContent: 'center', alignItems: 'center', marginVertical: 8 },
  result: { padding: 18, backgroundColor: colors.card, borderRadius: 20, marginBottom: 12, borderWidth: 1, borderColor: colors.hairline },
  field: { color: colors.sage, letterSpacing: 1.3 },
  date: { color: colors.muted, fontSize: 13 },
  title: { fontSize: 27, lineHeight: 32, marginTop: 9 },
  excerpt: { fontSize: 15, lineHeight: 23, marginTop: 7, color: colors.ink2 },
  highlight: { color: colors.ink, backgroundColor: '#FFDEAF', fontFamily: fonts.bodySemibold },
  open: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 14 },
  empty: { alignItems: 'stretch', marginTop: 14 },
  emptyTitle: { textAlign: 'center', fontSize: 29, lineHeight: 36, marginTop: 20 },
  hint: { fontSize: 15, lineHeight: 22, color: colors.muted, textAlign: 'center', marginTop: 10, marginHorizontal: 14 },
  down: { opacity: .72 },
});
