// A mail app can return to this page in a new tab or just change the
// fragment on an already-open page. Never store callback credentials.
const status = document.querySelector('#result');
const form = document.querySelector('#sign-in');
const panel = document.querySelector('#confirmed-account');
const label = document.querySelector('#account-label');
const availability = document.querySelector('#availability');
const earlier = document.querySelector('#earlier-request');
let config;
let identity = null;
let revision = 0;
let available = false;
let deleting = null;

async function responseBody(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = Error(body.detail || body.msg || body.message || 'Request failed. Please try again.');
    error.status = response.status;
    throw error;
  }
  return body;
}

async function request(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return await responseBody(response);
  } finally { clearTimeout(timer); }
}

function hideAccount() {
  identity = null;
  label.textContent = '';
  panel.hidden = true;
}

async function verify(candidate, invalid) {
  const current = ++revision;
  hideAccount();
  available = false;
  form.hidden = true;
  status.textContent = '';
  if (deleting) {
    availability.textContent = 'Waiting for the previous deletion request to finish…';
    await deleting;
    if (current !== revision) return;
  }
  availability.textContent = 'Checking availability…';
  try {
    const settings = await request('./release.json', { cache: 'no-store' });
    if (current !== revision) return;
    if (!settings.backendUrl || !settings.privacyApproved || !settings.supportEmail || !settings.operatorName) {
      availability.textContent = 'Web deletion is being configured. Use You → Account actions → Delete account in the app. No email is collected on this page while it is unavailable.';
      return;
    }
    if (!settings.backendUrl.startsWith('https://') || !settings.supabaseUrl?.startsWith('https://') ||
        !settings.supabasePublishableKey) throw Error('Deletion service is unavailable.');
    config = settings;
    available = true;
    availability.textContent = 'Verify your existing account, then confirm deletion.';
    if (!candidate || invalid) {
      form.hidden = false;
      if (invalid) status.textContent = 'This sign-in link is invalid or has expired. Request a new link.';
      return;
    }
    availability.textContent = 'Verifying your sign-in link…';
    const user = await request(`${settings.supabaseUrl}/auth/v1/user`, {
      cache: 'no-store', headers: { apikey: settings.supabasePublishableKey, Authorization: `Bearer ${candidate}` },
    });
    if (current !== revision) return;
    if (typeof user.email !== 'string' || !user.email.trim()) throw Error('No email was returned.');
    identity = { token: candidate, email: user.email };
    label.textContent = `Signed in as ${user.email}.`;
    form.email.value = '';
    panel.hidden = false;
    availability.textContent = 'Check that the email below is yours before deleting anything.';
  } catch {
    if (current !== revision) return;
    hideAccount();
    form.hidden = !available;
    availability.textContent = available ? 'Could not verify your sign-in link. Request a new link.'
      : 'The deletion service is unavailable. Reload to try again or use Account actions in Mirra.';
  }
}

function readCallback(initial = false) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const query = new URLSearchParams(location.search);
  const fields = ['access_token', 'refresh_token', 'id_token', 'token_hash', 'code', 'error', 'error_code', 'error_description'];
  const callback = fields.some(key => fragment.has(key) || query.has(key));
  if (!callback && !initial) return;
  if (callback) history.replaceState(null, '', location.pathname);
  // The web deletion flow expects a fragment token. Never adopt a query
  // credential or display an unverified email before the user lookup.
  const candidate = fragment.get('access_token');
  const invalid = callback && (!candidate || fragment.has('error') || fragment.has('error_code') ||
    fields.some(key => query.has(key)));
  void verify(candidate, invalid);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  if (!available || form.hidden || button.disabled) return;
  const current = revision;
  button.disabled = true;
  try {
    await request(`${config.supabaseUrl}/auth/v1/otp?redirect_to=${encodeURIComponent(location.origin + location.pathname)}`, {
      method: 'POST', headers: { apikey: config.supabasePublishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: form.email.value.trim(), create_user: false }),
    });
    if (current === revision) status.textContent = 'If this email belongs to a Mirra account, check your inbox for the sign-in link. Nothing has been deleted.';
  } catch {
    if (current === revision) status.textContent = 'Could not request a sign-in link. Check your email address and try again later.';
  } finally { button.disabled = false; }
});

document.querySelector('#delete').addEventListener('click', async event => {
  if (!available || !identity || deleting || panel.hidden ||
      !confirm(`Permanently delete this account (${identity.email}) and all saved conversations? This cannot be undone.`)) return;
  const current = revision;
  const button = event.currentTarget;
  let settled;
  deleting = new Promise(resolve => { settled = resolve; });
  button.disabled = true;
  earlier.hidden = true;
  earlier.textContent = '';
  status.textContent = 'Deleting your account…';
  try {
    await request(`${config.backendUrl}/account`, { method: 'DELETE', headers: { Authorization: `Bearer ${identity.token}` } });
    if (current !== revision) {
      earlier.textContent = 'The earlier deletion request completed. That account and its saved data were deleted.';
      earlier.hidden = false;
      return;
    }
    hideAccount();
    availability.textContent = 'Deletion complete.';
    status.textContent = 'Your account and associated saved data have been deleted. Clear Mirra data on other devices to remove any offline recordings there.';
  } catch (error) {
    if (current !== revision) {
      earlier.textContent = 'Could not confirm the earlier deletion. Check that account before trying again.';
      earlier.hidden = false;
      return;
    }
    if (error.status === 401 || error.status === 403) {
      hideAccount();
      form.hidden = false;
      availability.textContent = 'Your sign-in expired. Request a fresh link to continue.';
      status.textContent = '';
    } else status.textContent = error.status ? error.message : 'Could not confirm deletion. Check your connection and try again.';
  } finally {
    deleting = null;
    button.disabled = false;
    settled();
  }
});

window.addEventListener('hashchange', () => readCallback());
window.addEventListener('pagehide', () => {
  revision++;
  hideAccount();
  form.email.value = '';
  form.hidden = true;
  available = false;
});
window.addEventListener('pageshow', event => { if (event.persisted) readCallback(true); });
readCallback(true);
