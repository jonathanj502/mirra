import { endpoint, parseResponse } from '@/api/http';

export interface AuthStatus {
  emailSignupReady: boolean;
  usernamePasswordReady: boolean;
  googleEnabled: boolean;
  emailEnabled: boolean;
  signupDisabled: boolean;
}

type RawAuthStatus = {
  email_signup_ready?: boolean;
  username_password_ready: boolean;
  google_enabled: boolean;
  email_enabled: boolean;
  signup_disabled: boolean;
};

export async function fetchAuthStatus(signal?: AbortSignal): Promise<AuthStatus> {
  const body = await fetch(endpoint('/auth/status'), { signal }).then((r) => parseResponse<RawAuthStatus>(r));
  return {
    emailSignupReady: body.email_signup_ready === true,
    usernamePasswordReady: Boolean(body.username_password_ready),
    googleEnabled: Boolean(body.google_enabled),
    emailEnabled: Boolean(body.email_enabled),
    signupDisabled: Boolean(body.signup_disabled),
  };
}
