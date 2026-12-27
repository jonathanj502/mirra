import React from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRecordAudio } from '@/hooks/useRecordAudio';
import { Body } from './Typography';
import { Icon } from './Icon';
import { colors, fonts } from '@/theme/tokens';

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
  const bottom = Math.max(insets.bottom, 8);

  return (
    <View style={[styles.wrap, { paddingBottom: bottom }]}>
        <View style={styles.inner}>
          {TABS.map((t) => {
            const isActive = t.id === active;
            const label = t.id === 'home' ? recordLabel : t.label;
            const tint = t.id === 'home' && isRecording ? colors.coral : isActive ? colors.grove : INACTIVE;
            return (
              <Pressable
                key={t.id}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: isActive }} aria-selected={isActive}
                onPress={() => onPress(t.id)}
                style={({ pressed }) => [styles.tab, pressed && { opacity: 0.65 }]}
              >
                <View style={[styles.badge, isActive && { backgroundColor: colors.mist }]}><t.Glyph color={tint} size={23} /></View>
                <Body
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
  wrap: { backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline, paddingTop: 7 },
  inner: { flexDirection: 'row', width: '100%', maxWidth: 600, alignSelf: 'center', paddingHorizontal: 6 },
  badge: { alignItems: 'center', justifyContent: 'center', borderRadius: 16, width: 50, height: 30 },
  tab: { flex: 1, minHeight: 48, alignItems: 'center', gap: 2, justifyContent: 'center' },
  label: { fontSize: 11.5, textAlign: 'center' },
});
