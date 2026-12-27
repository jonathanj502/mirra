// Swipeable week paginator — horizontally scrollable pills that snap to center,
// with prev/next chevrons and edge fades. Ported from screen-progress.jsx.
import React, { useEffect, useRef, useState } from 'react';
import {
  View, ScrollView, Pressable, StyleSheet,
  NativeSyntheticEvent, NativeScrollEvent, LayoutChangeEvent,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import { Body } from './Typography';
import { colors, fonts, cardShadow } from '@/theme/tokens';

function Chevron({ dir, disabled }: { dir: 'left' | 'right'; disabled: boolean }) {
  const color = disabled ? 'rgba(42,37,32,0.2)' : colors.muted;
  return (
    <Svg viewBox="0 0 16 16" width={14} height={14}>
      <Path d={dir === 'left' ? 'M10 3l-5 5 5 5' : 'M6 3l5 5-5 5'} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

export function WeekPaginator({ weeks, idx, onChange }: { weeks: { label: string; upcoming?: boolean }[]; idx: number; onChange: (i: number) => void }) {
  const count = weeks.length;
  const [expanded, setExpanded] = useState(false);
  const choose = (index: number) => { setExpanded(false); onChange(index); };
  const scrollRef = useRef<ScrollView>(null);
  const layouts = useRef<{ x: number; w: number }[]>([]);
  const [containerW, setContainerW] = useState(0);

  const [fits, setFits] = useState(false);
  const measure = () => {
    const widths = layouts.current.slice(0, count).filter(Boolean);
    const span = widths.reduce((sum, item) => sum + item.w, 0) + 10 * Math.max(0, count - 1);
    setFits(widths.length === count && span <= containerW - 120);
  };

  const scrollToIdx = (i: number) => {
    if (fits) return;
    const l = layouts.current[i];
    if (!l || !containerW) return;
    const target = Math.max(0, l.x + l.w / 2 - containerW / 2);
    scrollRef.current?.scrollTo({ x: target, animated: false });
  };

  useEffect(() => { measure(); scrollToIdx(idx); }, [idx, containerW, count, fits]);

  const onMomentumEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (fits) return;
    const center = e.nativeEvent.contentOffset.x + containerW / 2;
    let best = idx, bestD = Infinity;
    layouts.current.forEach((l, i) => {
      if (!l || i >= count) return;
      const c = l.x + l.w / 2;
      const d = Math.abs(c - center);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best !== idx) choose(best);
  };

  return (
    <View>
      <View style={styles.wrap} onLayout={(e: LayoutChangeEvent) => setContainerW(e.nativeEvent.layout.width)}>
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={onMomentumEnd}
          scrollEnabled={!fits}
          contentContainerStyle={fits
            ? { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 10 }
            : { paddingHorizontal: containerW ? containerW / 2 - 8 : 50, alignItems: 'center', gap: 10 }}
        >
          {weeks.map((w, i) => {
            const isActive = i === idx;
            return (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityLabel={w.label}
                aria-selected={isActive}
                accessibilityState={{ selected: isActive, expanded: isActive && count > 1 ? expanded : undefined }}
                accessibilityHint={isActive && count > 1 ? 'Show or hide saved weeks' : undefined}
                onPress={() => isActive && count > 1 ? setExpanded(!expanded) : choose(i)}
                onLayout={(e) => {
                  layouts.current[i] = { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width };
                  measure();
                  if (i === idx) scrollToIdx(i);
                }}
                style={[styles.pill, containerW > 96 && { maxWidth: containerW - 96 }, isActive && styles.pillActive]}
              >
                <Body
                  style={[
                    styles.pillText,
                    { color: isActive ? colors.ink : colors.muted, fontFamily: isActive ? fonts.bodySemibold : fonts.bodyMedium },
                  ]}
                >
                  {isActive ? w.label : w.label.split(' - ')[0]}{w.upcoming && isActive ? ' · live' : ''}
                </Body>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* edge fades */}
        <LinearGradient colors={[colors.paper, 'rgba(246,239,224,0)'] as const} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[styles.fade, { left: 44 }]} pointerEvents="none" />
        <LinearGradient colors={['rgba(246,239,224,0)', colors.paper] as const} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[styles.fade, { right: 44 }]} pointerEvents="none" />

        {/* prev / next */}
        <Pressable accessibilityRole="button" accessibilityLabel="Previous week" disabled={idx === 0} onPress={() => choose(Math.max(0, idx - 1))} style={[styles.chev, { left: 0 }]}>
          <Chevron dir="left" disabled={idx === 0} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next week" disabled={idx === count - 1} onPress={() => choose(Math.min(count - 1, idx + 1))} style={[styles.chev, { right: 0 }]}>
          <Chevron dir="right" disabled={idx === count - 1} />
        </Pressable>
      </View>
      {expanded && count > 1 && <View style={styles.picker}>
        {weeks.map((week, i) => (
          <Pressable key={i} accessibilityRole="button" accessibilityState={{ selected: i === idx }}
            style={[styles.option, i === idx && styles.pillActive]} onPress={() => choose(i)}>
            <Body style={styles.pillText}>{week.label}</Body>
          </Pressable>
        )).reverse()}
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  picker: { paddingHorizontal: 22, paddingVertical: 8 },
  option: { minHeight: 44, borderRadius: 18, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  wrap: { position: 'relative', paddingVertical: 4, justifyContent: 'center' },
  pill: {
    minHeight: 44, justifyContent: 'center',
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 8,
    backgroundColor: 'transparent',
  },
  pillActive: { paddingHorizontal: 14, backgroundColor: colors.card, ...cardShadow },
  pillText: { textAlign: 'center', fontSize: 13, letterSpacing: 0.3 },
  fade: { position: 'absolute', top: 0, bottom: 0, width: 16, zIndex: 2 },
  chev: { backgroundColor: colors.paper, position: 'absolute', top: 0, bottom: 0, width: 44, alignItems: 'center', justifyContent: 'center', zIndex: 3 },
});
