import { endpoint, parseResponse } from '@/api/http';

export interface BackendAuthSession {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  token_type?: string;
  user: Record<string, unknown>;
}

export async function usernameSignIn(username: string, password: string) {
  return fetch(endpoint('/auth/username/sign-in'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  }).then((r) => parseResponse<BackendAuthSession>(r));
}

// Verification of inbox ownership is performed by Supabase. Reject incomplete
// addresses and legacy/internal identifiers before starting any email flow.
export function isEmail(value: string) {
  const email = value.trim();
  return email.length <= 254 && /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(email)
    && !/\.(local|localhost|invalid|test)$/i.test(email);
}
