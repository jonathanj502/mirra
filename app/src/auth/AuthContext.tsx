import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { makeRedirectUri } from 'expo-auth-session';
import * as QueryParams from 'expo-auth-session/build/QueryParams';
import * as WebBrowser from 'expo-web-browser';
import { Session, User } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deletedInThisSession, resumeDeletedAccountCleanup, watchAccountRemoval } from '@/storage/deletedAccount';
import { iosRelease } from '@/config/distribution';
import { requirePkce } from '@/api/pkce';
import { clearWebCallback, takeWebCallback } from '@/auth/webCallback';
import { isEmail, usernameSignIn } from '@/api/auth';
import { authStorageKey, supabase } from '@/api/supabase';

WebBrowser.maybeCompleteAuthSession();

interface AuthContextValue {
  initializing: boolean;
  authError: string | null;
  session: Session | null;
  user: User | null;
  accessToken: string | null;
  signInWithPassword: (username: string, password: string) => Promise<void>;
  signUpWithPassword: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  resendConfirmation: (email: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  recovering: boolean;
  updatePassword: (password: string) => Promise<void>;
  signOut: (deletedOwner?: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function authRedirectUrl() {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return window.location.origin;
  }
  return makeRedirectUri({ scheme: 'mirra', path: 'auth' });
}

const recoveryKey = authStorageKey + '-password-recovery';
let pendingCode: string | undefined;
let lastExchangedCode: string | undefined;

export async function createSessionFromUrl(url: string | null) {
  if (!url) return;

  const target = new URL(url);
  const expected = new URL(authRedirectUrl());
  if (target.protocol !== expected.protocol || target.host !== expected.host ||
      target.pathname.replace(/\/$/, '') !== expected.pathname.replace(/\/$/, '')) return;
  const { params, errorCode } = QueryParams.getQueryParams(url);
  if (Platform.OS === 'web') clearWebCallback();
  if (params.error === 'access_denied') throw new Error('Sign-in was cancelled.');
  if (errorCode != null || 'error' in params || 'error_code' in params) throw new Error('This link expired or is invalid. Request a fresh email and try again.');
  if (!params.code && !params.access_token && !params.refresh_token) return;

  // Never adopt bearer credentials from a deep link. Only the originating
  // installation can exchange the PKCE code. Native callbacks may arrive twice.
  const code = params.code;
  if (!code) throw new Error('Request a new sign-in link on this device. If you confirmed your email, sign in with your password.');
  if (pendingCode || lastExchangedCode === code) return;
  pendingCode = code;
  try {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) throw error;
    lastExchangedCode = code;
  } catch {
    // The SDK removes the proof key even when the network fails.
    throw new Error('Check your connection and request a new link on this device. If your email is already verified, sign in with your password.');
  } finally {
    pendingCode = undefined;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [initializing, setInitializing] = useState(true);
  const [recoveryOwner, setRecoveryOwner] = useState<string | null | undefined>(undefined);
  const [authError, setAuthError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);

  const recovering = !!session && recoveryOwner === session.user.id;

  useEffect(() => {
    let mounted = true;
    const web = Platform.OS === 'web' && typeof window !== 'undefined';
    const unwatch = web ? watchAccountRemoval(authStorageKey, owner => {
      setRecoveryOwner(current => current === owner ? null : current);
      setSession(current => current?.user.id === owner ? null : current);
    }, owner => {
      setRecoveryOwner(current => current === owner ? current : null);
      setSession(current => current?.user.id === owner ? current : null);
    }) : undefined;
    const retired = (value: Session | null) => web && value?.user?.id && deletedInThisSession(value.user.id);
    void resumeDeletedAccountCleanup().catch(() => {});
    AsyncStorage.getItem(recoveryKey).catch(() => null).then(owner => {
      if (mounted) setRecoveryOwner(current => current === undefined ? owner : current);
    });
    let authChanged = false;
    // Let a previously signed-in user record offline even when their access token has expired.
    // Uploads still require a refreshed, server-verified session for this same account.
    AsyncStorage.getItem(authStorageKey).then(raw => {
      if (!mounted || authChanged || !raw) return;
      const cached = JSON.parse(raw) as Session;
      if (cached.user?.id && cached.access_token && cached.refresh_token && !retired(cached)) setSession(cached);
    }).catch(() => {}).finally(() => {
      if (mounted) setInitializing(false);
    });
    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;
      if (!error && !authChanged) {
        authChanged = true;
        setSession(retired(data.session) ? null : data.session);
      }
      setInitializing(false);
    }).catch(() => { if (mounted) setInitializing(false); });

    const { data } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted || retired(nextSession) || (event === 'INITIAL_SESSION' && !nextSession)) return;
      authChanged = true;
      if (nextSession) setAuthError(null);
      if (event === 'PASSWORD_RECOVERY' && nextSession) {
        setRecoveryOwner(nextSession.user.id);
        void AsyncStorage.setItem(recoveryKey, nextSession.user.id).catch(() => {});
      } else if (event === 'SIGNED_OUT') {
        setRecoveryOwner(null);
        void AsyncStorage.removeItem(recoveryKey).catch(() => {});
      }
      // Supabase also emits SIGNED_IN for a cached session on app startup or
      // tab focus. Keep the reset mask until password update or sign-out.
      setSession(nextSession);
      setInitializing(false);
    });

    return () => {
      mounted = false;
      unwatch?.();
      data.subscription.unsubscribe();
    };
  }, []);

  const expiresAt = session?.expires_at;
  const sessionOwner = session?.user.id;
  useEffect(() => {
    if (!expiresAt || !sessionOwner) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = !AppState.currentState || AppState.currentState === 'active';
    let disposed = false;
    let checking = false;
    let retryMs = 60_000;
    let removeMonitor: (() => void) | undefined;
    // getSession refreshes inside auth-js's 90 second expiry margin and
    // publishes TOKEN_REFRESHED. No periodic SDK timer is needed.
    const dueIn = () => expiresAt * 1000 - Date.now() - 60_000;
    function schedule(delay: number) {
      clearTimeout(timer);
      if (active && !disposed && !checking) {
        timer = setTimeout(check, Math.min(Math.max(delay, 0), 2_147_000_000));
      }
    }
    function stopWatching() {
      const remove = removeMonitor;
      removeMonitor = undefined;
      remove?.();
    }
    function browserOffline() {
      return Platform.OS === 'web' && typeof window !== 'undefined' && window.navigator?.onLine === false;
    }
    // No network observer on an idle signed-in screen. After a failed
    // renewal, keep the backoff for service errors but stop the timeout
    // completely when the OS confirms that there is no route.
    function watchAfterFailure() {
      if (disposed || !active || removeMonitor) return;
      let down = browserOffline();
      function resume() {
        if (!active || disposed || removeMonitor !== remove) return;
        stopWatching();
        if (down) schedule(0);
      }
      let remove: () => void;
      if (down) {
        clearTimeout(timer);
        remove = () => window.removeEventListener('online', resume);
        removeMonitor = remove;
        window.addEventListener('online', resume);
      } else if (Platform.OS === 'ios') {
        try {
          const { observeIPhoneNetwork } = require('@/utils/iphoneNetwork') as typeof import('@/utils/iphoneNetwork');
          const listener = observeIPhoneNetwork(state => {
            if (!active || disposed || removeMonitor !== remove) return;
            if (state.isConnected) resume();
            else {
              down = true;
              clearTimeout(timer);
            }
          });
          remove = () => listener.remove();
          removeMonitor = remove;
        } catch { /* Older builds keep the bounded backoff. */ }
      }
    }
    async function check() {
      if (!active || disposed || checking) return;
      stopWatching();
      // A long session or a clock adjustment can wake the timer too early.
      if (dueIn() > 0) return schedule(dueIn());
      if (browserOffline()) return watchAfterFailure();
      checking = true;
      let failed = false;
      try {
        const { data, error } = await supabase.auth.getSession();
        if (disposed) return;
        failed = !!error;
        if (!error && data.session?.expires_at && data.session.expires_at !== expiresAt &&
            data.session.user.id === sessionOwner) {
          // Another tab can refresh first. A storage hit does not always
          // emit TOKEN_REFRESHED. Never overwrite a newer login or sign-out.
          setSession(current => current?.user.id === sessionOwner && current.expires_at === expiresAt
            ? data.session : current);
          return;
        }
      } catch { failed = true; } // Keep the cached account available offline.
      finally { checking = false; }
      schedule(retryMs);
      if (failed) watchAfterFailure();
      retryMs = Math.min(300_000, retryMs * 2);
    }
    // Startup already called getSession, including for expired offline accounts.
    const delay = dueIn();
    schedule(delay > 0 ? delay : retryMs);
    const subscription = AppState.addEventListener('change', state => {
      const visible = state === 'active';
      if (visible === active) return;
      active = visible;
      stopWatching();
      schedule(dueIn());
    });
    return () => {
      disposed = true;
      stopWatching();
      clearTimeout(timer);
      subscription?.remove();
    };
  }, [expiresAt, sessionOwner]);

  useEffect(() => {
    const onError = (error: unknown) => setAuthError(error instanceof Error ? error.message : 'Could not complete sign-in. Please try again.');
    const webCallback = Platform.OS === 'web' ? takeWebCallback() : null;
    if (webCallback) void createSessionFromUrl(webCallback).catch(onError);
    else Linking.getInitialURL().then(createSessionFromUrl).catch(onError);
    const sub = Linking.addEventListener('url', ({ url }) => { void createSessionFromUrl(url).catch(onError); });
    return () => sub.remove();
  }, []);

  const signInWithPassword = useCallback(async (identifier: string, password: string) => {
    setAuthError(null);
    if (identifier.includes('@')) {
      const { error } = await supabase.auth.signInWithPassword({ email: identifier.trim(), password });
      if (error) throw error;
      return;
    }
    // Keep the same Supabase user ID, history and offline queue for old accounts.
    const session = await usernameSignIn(identifier, password);
    const { error } = await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    if (error) throw error;
  }, []);

  const signUpWithPassword = useCallback(async (email: string, password: string) => {
    setAuthError(null);
    if (!isEmail(email)) throw new Error('Enter an email address you can check.');
    requirePkce();
    const { error } = await supabase.auth.signUp({
      email: email.trim(), password, options: { emailRedirectTo: authRedirectUrl() },
    });
    if (error) throw error;
  }, []);

  const resendConfirmation = useCallback(async (email: string) => {
    setAuthError(null);
    if (!isEmail(email)) throw new Error('Enter your email address.');
    requirePkce();
    const { error } = await supabase.auth.resend({
      type: 'signup', email: email.trim(), options: { emailRedirectTo: authRedirectUrl() },
    });
    if (error) throw error;
  }, []);

  const requestPasswordReset = useCallback(async (email: string) => {
    setAuthError(null);
    if (!isEmail(email)) throw new Error('Enter your email address.');
    requirePkce();
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: authRedirectUrl() });
    if (error) throw error;
  }, []);

  const updatePassword = useCallback(async (password: string) => {
    if (!recovering) throw new Error('Request a new password reset email.');
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw error;
    setRecoveryOwner(null);
    await AsyncStorage.removeItem(recoveryKey).catch(() => {});
  }, [recovering]);

  const signInWithGoogle = useCallback(async () => {
    if (iosRelease) throw new Error('Sign in with your email and password.');
    requirePkce();
    const redirectTo = authRedirectUrl();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: Platform.OS !== 'web',
      },
    });
    if (error) throw error;
    if (Platform.OS !== 'web') {
      const result = await WebBrowser.openAuthSessionAsync(data.url ?? '', redirectTo);
      if (result.type === 'success') {
        await createSessionFromUrl(result.url);
      }
    }
  }, []);

  const signOut = useCallback(async (deletedOwner?: string) => {
    if (deletedOwner) {
      // The server already removed this user. A second network logout can
      // fail offline. Supabase persists sessions in this app's AsyncStorage.
      const raw = await AsyncStorage.getItem(authStorageKey);
      if (raw && JSON.parse(raw)?.user?.id !== deletedOwner) return;
      if (raw) await AsyncStorage.removeItem(authStorageKey);
      if (await AsyncStorage.getItem(recoveryKey) === deletedOwner) {
        await AsyncStorage.removeItem(recoveryKey).catch(() => {});
      }
      setRecoveryOwner(current => current === deletedOwner ? null : current);
      setSession(current => current?.user.id === deletedOwner ? null : current);
      return;
    }
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) throw error;
    setSession(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      initializing: initializing || recoveryOwner === undefined,
      authError,
      session,
      user: recovering || recoveryOwner === undefined ? null : session?.user ?? null,
      accessToken: recovering || recoveryOwner === undefined ? null : session?.access_token ?? null,
      signInWithPassword,
      signUpWithPassword,
      signInWithGoogle,
      resendConfirmation, requestPasswordReset, recovering, updatePassword,
      signOut,
    }),
    [initializing, recoveryOwner, authError, session, signInWithPassword, signUpWithPassword, signInWithGoogle, resendConfirmation, requestPasswordReset, recovering, updatePassword, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used within AuthProvider');
  return value;
}
