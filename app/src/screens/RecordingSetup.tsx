import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/auth/AuthContext';
import { Icon } from '@/components/Icon';
import { Body, Eyebrow, Serif, SerifItalic } from '@/components/Typography';
import { colors, fonts } from '@/theme/tokens';
import { openInfo, PRIVACY_URL, TERMS_URL } from '@/config/legal';
import { AI_DISCLAIMER, BACKGROUND_NOTICE, RECORDING_NOTICE, readConsent, saveSetupChoice } from '@/privacy/aiConsent';

// Mounted once per signed-in account, before any recording entry point.
// No microphone request or capture is triggered by completing setup.
export function RecordingSetup({ owner, children }: { owner: string; children: React.ReactNode }) {
  const { signOut } = useAuth();
  const [step, setStep] = useState<'checking' | 'welcome' | 'ready' | 'error' | 'temporary'>('checking');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);

  useEffect(() => {
    if (step !== 'checking') return;
    let active = true;
    readConsent(owner).then(({ completed }) => {
      if (active) setStep(completed ? 'ready' : 'welcome');
    }).catch(() => { if (active) setStep('error'); });
    return () => { active = false; };
  }, [owner, step]);

  async function choose(allow: boolean) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = await saveSetupChoice(owner, allow);
      setStep(saved ? 'ready' : 'temporary');
    } catch {
      setError('Couldn’t save your choice. Check device storage and try again.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const exit = (
    <Pressable accessibilityRole="button" style={styles.skip} disabled={saving}
      onPress={() => void signOut().catch(() => setError('Couldn’t sign out. Check your connection and try again.'))}>
      <Body style={styles.linkText}>Sign out</Body>
    </Pressable>
  );

  if (step === 'ready') return <>{children}</>;
  if (step === 'checking') return <View style={styles.screen} />;
  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.brand}>
          <View style={styles.mark}><Icon.mic color={colors.paper} size={24} /></View>
          <Eyebrow>Mirra</Eyebrow>
        </View>
        {step === 'temporary' ? (
          <>
            <Serif accessibilityRole="header" style={styles.title}>Recording is off.</Serif>
            <Body style={styles.copy}>There wasn’t enough space to remember your choice. You can continue without AI. Setup may appear again when you reopen Mirra.</Body>
            <Pressable accessibilityRole="button" style={styles.primary} onPress={() => setStep('ready')}>
              <Body style={styles.action}>Continue</Body>
            </Pressable>
          </>
        ) : step === 'error' ? (
          <>
            <Body accessibilityRole="alert" style={styles.copy}>Couldn’t read your saved choice on this device.</Body>
            <Pressable accessibilityRole="button" style={styles.primary} onPress={() => { setError(''); setStep('checking'); }}>
              <Body style={styles.action}>Try again</Body>
            </Pressable>
            {error ? <Body accessibilityRole="alert" style={styles.copy}>{error}</Body> : null}
            {exit}
          </>
        ) : (
          <>
            <Serif accessibilityRole="header" style={styles.title}>Welcome to <SerifItalic style={styles.title}>Mirra.</SerifItalic></Serif>
            <View style={styles.section}>
              <Body style={styles.label}>Before you record</Body>
              <Body style={styles.copy}>{RECORDING_NOTICE}</Body>
              {Platform.OS !== 'web' && <Body style={styles.copy}>{BACKGROUND_NOTICE}</Body>}
            </View>
            <View style={styles.section}>
              <Body style={styles.label}>Your conversations and AI</Body>
              <Body style={styles.copy}>{AI_DISCLAIMER}</Body>
              <Body style={styles.copy}>Without AI, recording is off. You can change this anytime in You → Voice & privacy.</Body>
            </View>
            <View style={styles.links}>
              {[['Terms of use', TERMS_URL], ['Privacy policy', PRIVACY_URL]].map(([label, url]) => (
                <Pressable key={label} accessibilityRole="link" onPress={() => void openInfo(url)} style={styles.link}>
                  <Body style={styles.linkText}>{label}</Body>
                </Pressable>
              ))}
            </View>
            {error ? <Body accessibilityRole="alert" style={styles.copy}>{error}</Body> : null}
            <View>
              <Pressable accessibilityRole="button" accessibilityLabel="I understand and allow AI" disabled={saving}
                style={({ pressed }) => [styles.primary, pressed && { opacity: 0.85 }]} onPress={() => void choose(true)}>
                {saving ? <ActivityIndicator color={colors.paper} /> : <Body style={styles.action}>I understand and allow AI</Body>}
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.skip} disabled={saving} onPress={() => void choose(false)}>
                <Body style={styles.linkText}>Continue without AI</Body>
              </Pressable>
              {error ? exit : null}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  page: { flexGrow: 1, justifyContent: 'center', gap: 18, paddingHorizontal: 24, paddingVertical: 26,
    maxWidth: 530, alignSelf: 'center', width: '100%' },
  brand: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  mark: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 23, backgroundColor: colors.terracotta },
  title: { fontSize: 40, lineHeight: 46 },
  section: { gap: 6 },
  label: { fontFamily: fonts.bodySemibold, fontSize: 15, lineHeight: 21 },
  copy: { color: colors.ink2, fontSize: 14, lineHeight: 21 },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24 },
  link: { minHeight: 44, justifyContent: 'center' },
  linkText: { color: colors.terracotta, fontFamily: fonts.bodySemibold, fontSize: 14, textAlign: 'center' },
  primary: { justifyContent: 'center', alignItems: 'center', padding: 15, minHeight: 54, borderRadius: 16, backgroundColor: colors.terracotta },
  action: { color: colors.paper, fontFamily: fonts.bodySemibold, textAlign: 'center', fontSize: 15 },
  skip: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
});