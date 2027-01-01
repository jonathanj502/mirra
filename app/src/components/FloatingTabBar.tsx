import React from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRecordAudio } from '@/hooks/useRecordAudio';
import { Body } from './Typography';
import { Icon } from './Icon';
import { colors, fonts, floatShadow } from '@/theme/tokens';

export type TabId = 'home' | 'insights' | 'progress' | 'profile';

const TABS: { id: TabId; label: string; Glyph: typeof Icon.mic }[] = [
  { id: 'home', label: 'Record', Glyph: Icon.mic },
  { id: 'insights', label: 'Insights', Glyph: Icon.spark },
  { id: 'progress', label: 'Progress', Glyph: Icon.trend },
  { id: 'profile', label: 'You', Glyph: Icon.person },
];

const INACTIVE = colors.muted;

export function FloatingTabBar({
  active,
  onPress,
}: {
  active: TabId;
  onPress: (id: TabId) => void;
}) {
  const insets = useSafeAreaInsets();
  const { isRecording, isRecordingPaused, hasUnsavedRecording } = useRecordAudio();
  const recordLabel = isRecordingPaused ? 'Paused' : isRecording ? 'Recording' : hasUnsavedRecording ? 'Save again' : 'Record';
  const bottom = Math.max(insets.bottom, 18);

  return (
    <View style={[styles.wrap, { paddingBottom: bottom }]}>
      <View accessibilityRole="tablist" style={styles.inner}>
        {TABS.map((t) => {
          const isActive = t.id === active;
          const label = t.id === 'home' ? recordLabel : t.label;
          const tint = t.id === 'home' && isRecording && !isRecordingPaused ? colors.coral : isActive ? colors.terracotta : INACTIVE;
          return (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityLabel={t.id === 'home' && label !== t.label ? 'Record, ' + label : label}
              accessibilityState={{ selected: isActive }} aria-selected={isActive}
              onPress={() => onPress(t.id)}
              style={({ pressed }) => [styles.tab, pressed && { opacity: 0.65 }]}
            >
              <t.Glyph color={tint} size={22} />
              <Body
                numberOfLines={1}
                adjustsFontSizeToFit
                maxFontSizeMultiplier={1.3}
                style={[
                  styles.label,
                  { color: tint, fontFamily: isActive ? fonts.bodySemibold : fonts.bodyMedium },
                ]}
              >
                {label}
              </Body>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 12, paddingTop: 4, backgroundColor: colors.paper },
  inner: {
    width: '100%', maxWidth: 636, alignSelf: 'center',
    backgroundColor: colors.card, borderRadius: 28,
    paddingVertical: 10, paddingHorizontal: 12,
    flexDirection: 'row', alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline2,
    ...floatShadow,
  },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', gap: 3, justifyContent: 'center' },
  label: { maxWidth: '100%', fontSize: 10, letterSpacing: 0.4, textAlign: 'center' },
});
