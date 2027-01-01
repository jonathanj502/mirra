import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Body, Eyebrow, Serif } from '@/components/Typography';
import { colors, fonts } from '@/theme/tokens';
import { isSupabaseConfigured } from '@/config/env';
import { iosRelease } from '@/config/distribution';
import { openInfo, PRIVACY_URL, TERMS_URL, SUPPORT_URL } from '@/config/legal';
import { useAuth } from '@/auth/AuthContext';
import { AuthStatus, fetchAuthStatus } from '@/api/status';
import { isEmail } from '@/api/auth';

type Mode = 'sign-in' | 'sign-up' | 'confirm' | 'forgot' | 'reset';
const titles: Record<Mode, string> = {
  'sign-in': 'Welcome back.',
  'sign-up': 'Create your account.',
  confirm: 'Check your inbox.',
  forgot: 'Reset your password.',
  reset: 'Choose a new password.',
};
const actions: Record<Mode, string> = {
  'sign-in': 'Sign in', 'sign-up': 'Send confirmation email', confirm: 'Resend confirmation',
  forgot: 'Send reset link', reset: 'Save new password',
};

function authMessage(error: unknown) {
  const code = (error as { code?: string })?.code;
  const status = (error as { status?: number })?.status;
  if (code === 'pkce_unavailable') return 'Use an updated app or a secure browser connection to continue.';
  if (code === 'signup_disabled') return 'Verified sign-up is unavailable right now. Please try again later.';
  if (status === 401 || code === 'invalid_credentials') return 'Check your email or username and password.';
  if (code === 'email_not_confirmed') return 'Confirm your email before signing in.';
  if (status === 429 || code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
    return 'Please wait a minute before trying again.';
  }
  if (code === 'weak_password') return 'Choose a stronger password with letters, numbers and symbols.';
  if (code === 'same_password') return 'Choose a password you haven’t used before.';
  if (code === 'user_already_exists' || code === 'email_exists') return 'Try signing in or resetting your password.';
  return 'Could not finish this step. Check your connection and try again.';
}

export function AuthScreen() {
  const auth = useAuth();
  const [mode, setMode] = useState<Mode>(auth.recovering ? 'reset' : 'sign-in');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const statusRequest = useRef<{ controller: AbortController; timeout: ReturnType<typeof setTimeout> } | null>(null);
  const lock = useRef(false);
  const passwordField = useRef<TextInput>(null);
  const signIn = mode === 'sign-in';
  const signUp = mode === 'sign-up';
  const reset = mode === 'reset';
  const address = identifier.trim();
  const email = isEmail(address);
  const validName = email || (signIn && /^[a-z0-9_]{3,24}$/i.test(address));
  const wantsPassword = signUp || signIn || reset;
  const ready = isSupabaseConfigured && (!signUp || (!checking && status?.emailSignupReady)) &&
    (reset || validName) && (!wantsPassword || password.length >= (signIn ? 6 : 8));

  function cancelStatus() {
    const current = statusRequest.current;
    if (!current) return;
    statusRequest.current = null;
    clearTimeout(current.timeout);
    current.controller.abort();
  }

  function refreshStatus() {
    if (!isSupabaseConfigured || statusRequest.current) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      if (statusRequest.current?.controller !== controller) return;
      cancelStatus();
      setStatus(null);
      setChecking(false);
    }, 12_000);
    const request = { controller, timeout };
    statusRequest.current = request;
    setChecking(true);
    void fetchAuthStatus(controller.signal).catch(() => null).then(result => {
      clearTimeout(timeout);
      if (statusRequest.current !== request) return;
      statusRequest.current = null;
      setStatus(result);
      setChecking(false);
    });
  }
  useEffect(() => {
    // The iPhone release offers email and legacy credentials only. No
    // provider discovery is needed until someone chooses Sign up.
    if (!iosRelease && !reset) refreshStatus();
    return cancelStatus;
  }, []);

  function change(next: Mode) {
    if (lock.current || next === mode) return;
    setShowPassword(false);
    setMode(next);
    setMessage('');
    setPassword('');
    if (!email && next !== 'sign-in') setIdentifier('');
    if (iosRelease && next !== 'sign-up') cancelStatus();
    if (next === 'sign-up' && !status?.emailSignupReady) refreshStatus();
  }

  async function submit(action: Mode | 'google' | 'cancel' = mode) {
    if (lock.current || (!ready && action !== 'google' && action !== 'cancel')) return;
    lock.current = true;
    setSending(true);
    setMessage('');
    try {
      switch (action) {
        case 'sign-in': await auth.signInWithPassword(address, password); break;
        case 'sign-up':
          await auth.signUpWithPassword(address, password);
          setPassword('');
          setMode('confirm');
          break;
        case 'confirm':
          await auth.resendConfirmation(address);
          setMessage('Check your inbox and spam folder for the latest link.');
          break;
        case 'forgot':
          await auth.requestPasswordReset(address);
          setMessage('If this email belongs to an account, open the latest reset link on this device.');
          break;
        case 'reset': await auth.updatePassword(password); break;
        case 'google': await auth.signInWithGoogle(); break;
        case 'cancel': await auth.signOut(); break;
      }
    } catch (error) {
      if ((error as { code?: string })?.code === 'email_not_confirmed' && email) {
        setPassword('');
        setMode('confirm');
      }
      setMessage(authMessage(error));
    } finally {
      lock.current = false;
      setSending(false);
    }
  }

  const copy = signIn ? (iosRelease
    ? 'Sign in with your email or original username. Used Google before? Use “Forgot your password?” with the same email. Don’t create a second account.'
    : 'Sign in with your email or original username.')
    : signUp ? 'Get one idea to try after each conversation. Verify your email to save your history and recover your account.'
    : mode === 'confirm' ? `Open the confirmation link sent to ${address} on this device. Already confirmed? Sign in with your password.`
    : reset ? `Set a new password for ${auth.session?.user.email ?? 'your account'}.`
    : 'Enter your account email. Username-only accounts can’t receive reset links. Use the original username and password to keep your history.';

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="automatic">
        <Eyebrow>Mirra</Eyebrow>
        <Serif accessibilityRole="header" style={styles.title}>{titles[mode]}</Serif>
        <Body style={styles.copy}>{copy}</Body>
        {!isSupabaseConfigured ? (
          <Body accessibilityRole="alert" style={styles.noticeText}>Sign-in isn’t configured for this build.</Body>
        ) : (
          <>
            {signIn || signUp ? (
              <View style={styles.modeSwitch}>
                {(['sign-in', 'sign-up'] as const).map(next => (
                  <Pressable key={next} accessibilityRole="button"
                    accessibilityLabel={next === 'sign-in' ? 'Sign in form' : 'Sign up form'}
                    accessibilityState={{ selected: mode === next }} aria-pressed={mode === next}
                    disabled={sending} onPress={() => change(next)} style={[styles.modeButton, mode === next && styles.modeButtonActive]}>
                    <Body style={[styles.modeText, mode === next && styles.modeTextActive]}>{next === 'sign-in' ? 'Sign in' : 'Sign up'}</Body>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {signUp && checking ? (
              <Body accessibilityLiveRegion="polite" style={styles.noticeText}>Checking email sign-up…</Body>
            ) : signUp && !status?.emailSignupReady ? (
              <Pressable accessibilityRole="button" style={styles.notice} onPress={refreshStatus}>
                <Body style={styles.noticeText}>Verified sign-up is unavailable right now. Tap to check again.</Body>
              </Pressable>
            ) : null}
            {!reset && mode !== 'confirm' ? (
              <TextInput value={identifier} onChangeText={setIdentifier} editable={!sending} autoCapitalize="none"
                keyboardType={signIn ? 'default' : 'email-address'} autoCorrect={false} autoComplete={signIn ? 'username' : 'email'}
                accessibilityLabel={signIn ? 'Email or username' : 'Email address'} placeholder={signIn ? 'Email or username' : 'Email address'}
                placeholderTextColor={colors.muted} style={styles.input} maxLength={254}
                returnKeyType={wantsPassword ? 'next' : 'send'}
                onSubmitEditing={() => wantsPassword ? passwordField.current?.focus() : void submit()} />
            ) : null}
            {address && !validName && !reset ? <Body style={styles.message}>
              {signIn ? 'Enter a complete email or your original username.' : 'Enter a valid email address.'}
            </Body> : null}
            {wantsPassword ? (
              <View style={styles.passwordRow}>
              <TextInput ref={passwordField} value={password} onChangeText={setPassword} editable={!sending}
                autoCapitalize="none" autoCorrect={false} secureTextEntry={!showPassword} maxLength={128}
                autoComplete={signIn ? 'password' : 'new-password'} accessibilityLabel={signIn ? 'Password' : 'New password'}
                placeholder={signIn ? 'Password' : '8+ character password'} placeholderTextColor={colors.muted}
                style={[styles.input, { flex: 1, minWidth: 0 }]} returnKeyType="done" onSubmitEditing={() => void submit()} />
              <Pressable accessibilityRole="button" accessibilityLabel={showPassword ? 'Hide password' : 'Show password'} style={styles.reveal}
                onPress={() => setShowPassword(!showPassword)}><Body style={styles.linkText}>{showPassword ? 'Hide' : 'Show'}</Body></Pressable>
              </View>
            ) : null}
            {message || auth.authError ? <Body accessibilityRole="alert" style={styles.message}>{message || auth.authError}</Body> : null}
            <Pressable accessibilityRole="button" onPress={() => void submit()} disabled={sending || !ready}
              style={[styles.button, (!ready || sending) && styles.buttonDisabled]}>
              {sending ? <ActivityIndicator accessibilityLabel="Please wait" color={colors.paper} /> : <Body style={styles.buttonText}>{actions[mode]}</Body>}
            </Pressable>
            {signIn ? (
              <Pressable accessibilityRole="button" style={styles.link} disabled={sending} onPress={() => change('forgot')}>
                <Body style={styles.linkText}>Forgot your password?</Body>
              </Pressable>
            ) : !signUp ? (
              <Pressable accessibilityRole="button" style={styles.link} disabled={sending}
                onPress={() => reset ? void submit('cancel') : change('sign-in')}>
                <Body style={styles.linkText}>{reset ? 'Cancel and sign out' : 'Back to sign in'}</Body>
              </Pressable>
            ) : null}
            {mode === 'confirm' ? (
              <Pressable accessibilityRole="button" style={styles.link} disabled={sending} onPress={() => change('sign-up')}>
                <Body style={styles.linkText}>Use a different email</Body>
              </Pressable>
            ) : null}
            {!iosRelease && (signIn || signUp) && status?.googleEnabled ? (
              <Pressable accessibilityRole="button" onPress={() => void submit('google')} disabled={sending} style={styles.googleButton}>
                <Body style={styles.googleText}>Continue with Google</Body>
              </Pressable>
            ) : null}
          </>
        )}
        {signUp ? <Body style={styles.message}>Mirra is for adults 18 and over. Review the terms and privacy policy before joining.</Body> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-evenly' }}>
          {[['Privacy', PRIVACY_URL], ['Terms', TERMS_URL], ['Support', SUPPORT_URL]].map(([label, url]) => (
            <Pressable key={label} accessibilityRole="link" onPress={() => void openInfo(url)}
              style={{ minHeight: 44, minWidth: 72, alignItems: 'center', justifyContent: 'center' }}>
              <Body style={styles.linkText}>{label}</Body>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  content: { gap: 14, padding: 24, paddingVertical: 56, flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 460, alignSelf: 'center' },
  link: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  linkText: { fontSize: 14, color: colors.terracotta, fontFamily: fonts.bodySemibold },
  title: { fontSize: 36, lineHeight: 44, color: colors.ink },
  copy: { fontSize: 14, lineHeight: 21, color: colors.ink2, maxWidth: 330 },
  modeSwitch: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 14,
    backgroundColor: 'rgba(42,37,32,0.06)',
    gap: 4,
  },
  modeButton: { flex: 1, minHeight: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  modeButtonActive: { backgroundColor: colors.card },
  modeText: { fontSize: 13, color: colors.muted, fontFamily: fonts.bodyMedium },
  modeTextActive: { color: colors.ink },
  passwordRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  reveal: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  input: {
    minHeight: 52, paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.card,
    paddingHorizontal: 16,
    color: colors.ink,
    fontFamily: fonts.body,
    fontSize: 16,
  },
  button: { minHeight: 52, paddingVertical: 11, borderRadius: 14, backgroundColor: colors.terracotta, alignItems: 'center', justifyContent: 'center' },
  buttonDisabled: { opacity: 0.55 },
  buttonText: { color: '#FBF6EA', fontFamily: fonts.bodySemibold, fontSize: 14 },
  googleButton: {
    minHeight: 52, paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleText: { color: colors.ink, fontFamily: fonts.bodySemibold, fontSize: 14 },
  message: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  notice: { borderRadius: 14, backgroundColor: 'rgba(208,136,102,0.12)', padding: 14 },
  noticeText: { color: colors.ink2, fontSize: 12.5, lineHeight: 18 },
});
