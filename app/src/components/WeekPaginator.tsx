import React, { useState } from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { Body } from './Typography';
import { Icon } from './Icon';
import { colors, fonts } from '@/theme/tokens';

// Weeks are normalized oldest first in the API client. Some weeks are absent.
export function WeekPaginator({ weeks, idx, onChange }: { weeks: { label: string }[]; idx: number; onChange: (i: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  const active = Math.min(idx, weeks.length - 1);
  if (active < 0) return null;
  if (weeks.length === 1) return <Body style={styles.only}>{weeks[0].label}</Body>;
  function choose(index: number) { setExpanded(false); onChange(index); }
  return (
    <View style={styles.wrap}>
      <View style={styles.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous week" accessibilityState={{ disabled: active === 0 }}
          disabled={active === 0} onPress={() => choose(active - 1)} style={styles.arrow}>
          <Icon.back color={active === 0 ? '#B1BDB4' : colors.ink} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={styles.label}>
          <Body accessibilityLiveRegion="polite" style={styles.text}>{weeks[active].label}</Body>
          <View style={{ transform: [{ rotate: expanded ? '-90deg' : '90deg' }] }}><Icon.chevron /></View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next week" disabled={active === weeks.length - 1}
          accessibilityState={{ disabled: active === weeks.length - 1 }} onPress={() => choose(active + 1)} style={styles.arrow}>
          <Icon.chevron size={20} color={active === weeks.length - 1 ? '#B1BDB4' : colors.ink} />
        </Pressable>
      </View>
      {expanded && weeks.map((week, i) => <Pressable key={i} accessibilityRole="button" accessibilityState={{ selected: i === active }}
        style={[styles.option, i === active && { backgroundColor: colors.mist }]} onPress={() => choose(i)}>
        <Body style={styles.text}>{week.label}</Body>
      </Pressable>).reverse()}
    </View>
  );
}

const styles = StyleSheet.create({
  only: { marginHorizontal: 21, marginTop: 6, color: colors.sage, fontSize: 16, fontFamily: fonts.bodySemibold },
  wrap: { marginHorizontal: 18, marginTop: 8, borderWidth: 1, borderColor: colors.hairline, backgroundColor: colors.card, borderRadius: 18, overflow: 'hidden' },
  bar: { flexDirection: 'row', alignItems: 'center' },
  arrow: { minHeight: 46, width: 48, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  text: { fontSize: 15, fontFamily: fonts.bodyMedium, textAlign: 'center', flexShrink: 1 },
  option: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 12, borderTopWidth: 1, borderColor: colors.hairline },
});
