import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { env, isSupabaseConfigured } from '@/config/env';

const fallbackUrl = 'https://example.supabase.co';
const fallbackKey = 'missing-anon-key';
export const authStorageKey = `sb-${new URL(isSupabaseConfigured ? env.supabaseUrl : fallbackUrl).hostname.split('.')[0]}-auth-token`;

// Check the exact project used by this build. Keep an unexpected auto-confirmed
// session out of Supabase's session storage and SIGNED_IN listeners.
function unavailable() {
  return new Response(JSON.stringify({ error_code: 'signup_disabled', msg: 'Verified sign-up unavailable' }), {
    status: 422, headers: { 'Content-Type': 'application/json' },
  });
}

export async function authFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
  if (!url.split('?')[0].endsWith('/auth/v1/signup')) return fetch(input, init);
  const authBase = url.split('?')[0].slice(0, -'/signup'.length);
  if (new URL(authBase).origin !== new URL(env.supabaseUrl).origin) return unavailable();
  const settings = await fetch(authBase + '/settings', { headers: { apikey: env.supabaseAnonKey } });
  const policy = settings.ok ? await settings.json() : null;
  if (policy?.external?.email !== true || policy.disable_signup !== false || policy.mailer_autoconfirm !== false) {
    return unavailable();
  }
  const response = await fetch(input, init);
  if (response.ok) {
    const body = await response.clone().json();
    if (body?.access_token || body?.refresh_token || body?.email_confirmed_at) {
      return unavailable();
    }
  }
  return response;
}

export const supabase = createClient(
  isSupabaseConfigured ? env.supabaseUrl : fallbackUrl,
  isSupabaseConfigured ? env.supabaseAnonKey : fallbackKey,
  {
    global: { fetch: authFetch },
    auth: {
      storage: AsyncStorage,
      storageKey: authStorageKey,
      // AuthProvider schedules one renewal near expiry while visible. Avoid
      // the SDK's 30-second interval on native devices and in mobile Safari.
      autoRefreshToken: false,
      persistSession: true,
      flowType: 'pkce',
      detectSessionInUrl: false,
    },
  }
);
