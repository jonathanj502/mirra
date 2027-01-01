import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useIsFocused, useRouter, useSegments } from 'expo-router';
import { RecordingTime, useRecordAudio } from '@/hooks/useRecordAudio';
import { Body } from '@/components/Typography';
import { colors, fonts } from '@/theme/tokens';

// The provider survives navigation. Keep the active microphone visible and
// reachable without requiring a trip back to Home.
export function RecordingBar() {
  const { isRecording, isRecordingPaused, hasUnsavedRecording, isSavingRecording, stopRecording } = useRecordAudio();
  const router = useRouter();
  const focused = useIsFocused();
  const segments = useSegments();
  if (!focused || (!isRecording && !hasUnsavedRecording && !isSavingRecording)) return null;
  const notice = isSavingRecording ? 'Saving on this device…' : hasUnsavedRecording ? 'Recording unsaved'
    : isRecordingPaused ? 'Microphone interrupted' : null;
  return (
    <View style={styles.bar}>
      <Pressable accessibilityRole="button" accessibilityLabel={(notice ?? 'Recording') + '. Return to recorder'} accessibilityHint="Opens the full recording controls"
        style={styles.returnButton} onPress={() => segments[0] === '(tabs)' ? router.navigate('/') : router.dismissTo('/')}>
        <Body style={styles.status}>{notice ?? <>Recording · <RecordingTime /></>}</Body>
        <Body style={styles.open}>Open recorder</Body>
      </Pressable>
      {!isSavingRecording ? (
        <Pressable accessibilityRole="button" style={styles.action} onPress={() => void stopRecording()}>
          <Body style={styles.label}>{hasUnsavedRecording ? 'Save again' : 'Stop and save'}</Body>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { backgroundColor: colors.terracotta, paddingHorizontal: 18, flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 48 },
  returnButton: { flex: 1, minHeight: 56, paddingVertical: 7, justifyContent: 'center', gap: 2 },
  open: { fontSize: 12, color: colors.paper },
  status: { color: '#fff', fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'] },
  action: { minHeight: 44, maxWidth: '50%', justifyContent: 'center', paddingHorizontal: 6 },
  label: { color: '#fff', fontFamily: fonts.bodySemibold, fontSize: 14, textDecorationLine: 'underline' },
});
