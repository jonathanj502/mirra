import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { RecordingTime, useRecordAudio } from '@/hooks/useRecordAudio';
import { Body } from '@/components/Typography';
import { colors, fonts } from '@/theme/tokens';

// The provider survives navigation. Keep the active microphone visible and
// reachable without requiring a trip back to Home.
export function RecordingBar() {
  const { isRecording, isRecordingPaused, hasUnsavedRecording, isSavingRecording, stopRecording } = useRecordAudio();
  if (!isRecording && !hasUnsavedRecording && !isSavingRecording) return null;
  const status = isSavingRecording ? 'Saving on this device…' : hasUnsavedRecording ? 'Recording unsaved'
    : isRecordingPaused ? 'Microphone interrupted' : <>Recording · <RecordingTime /></>;
  return (
    <View style={styles.bar}>
      <Body style={styles.status}>{status}</Body>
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
  status: { flex: 1, color: '#fff', fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'] },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  label: { color: '#fff', fontFamily: fonts.bodySemibold, fontSize: 14, textDecorationLine: 'underline' },
});
