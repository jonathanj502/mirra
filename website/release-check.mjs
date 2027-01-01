import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import validators from '../app/scripts/production-config.cjs';

export async function releaseProblems(config, get = fetch, published = false) {
  const problems = [];
  for (const field of ['operatorName', 'supportEmail', 'policyDate', 'retentionDisclosure', 'regionalPrivacyDisclosure', 'termsDisclosure']) {
    if (!config[field]?.trim() || /^(tbd|todo|pending|placeholder|draft)\b/i.test(config[field])) problems.push(field + ' needs approved text');
  }
  if (config.privacyApproved !== true) problems.push('Privacy/operator review is not complete');
  if (config.supportEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.supportEmail) ||
    !validators.publicEndpoint('https://' + config.supportEmail.split('@')[1]))) problems.push('Support email is invalid');
  const authConfigured = validators.publicEndpoint(config.supabaseUrl) && validators.publicKey(config.supabasePublishableKey);
  if (!authConfigured) {
    problems.push('Public authentication configuration is missing or invalid');
  }
  if (config.iphoneAvailable && !config.appStoreUrl) problems.push('iPhone availability requires a verified listing');
  if (config.androidAvailable && !config.playStoreUrl) problems.push('Android availability requires a verified listing');
  if (config.appStoreUrl && (!/^https:\/\/apps\.apple\.com\/(?:[^/?#]+\/)+id\d+(?:[/?#]|$)/.test(config.appStoreUrl) ||
    /\/id6755451137(?:[/?#]|$)/.test(config.appStoreUrl))) problems.push('The App Store URL is invalid or belongs to a different app');
  async function check(base, resource, verify, headers) {
    try {
      const response = await get(base.replace(/\/+$/, '') + '/' + resource, {
        signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store', headers,
      });
      if (response.ok && await verify(response)) return;
    } catch { /* Do not log private project values or network error bodies. */ }
    problems.push(resource + ' is unreachable, incomplete or out of date');
  }
  const tasks = [];
  // Exercise the exact project and public key used by the app. The API's
  // settings alone cannot show whether this client can reach that project.
  if (authConfigured) {
    tasks.push(check(config.supabaseUrl, 'auth/v1/settings', async r => {
      const policy = await r.json();
      return policy?.external?.email === true && policy.disable_signup === false &&
        policy.mailer_autoconfirm === false;
    }, { apikey: config.supabasePublishableKey }));
  }
  if (!validators.publicEndpoint(config.backendUrl)) problems.push('backendUrl requires a public HTTPS service');
  else {
    tasks.push(check(config.backendUrl, 'ready', async r => {
      const ready = await r.json();
      if (ready.status !== 'ready') return false;
      if (authConfigured) {
        const project = createHash('sha256').update(config.supabaseUrl.replace(/\/+$/, '')).digest('hex');
        if (ready.auth_project !== project) problems.push('The API must confirm it uses the same Supabase project as the app');
      }
      if (ready.monthly_debrief_limit !== 5) problems.push('The API must confirm the five monthly debriefs in the listing and terms');
      return true;
    }));
    tasks.push(check(config.backendUrl, 'auth/status', async r => {
      const auth = await r.json();
      return auth.email_signup_ready === true && auth.email_enabled === true && auth.username_password_ready === true;
    }));
  }
  if (!validators.publicEndpoint(config.siteUrl)) problems.push('siteUrl requires a public HTTPS website');
  else {
    tasks.push(check(config.siteUrl, 'release.json', async r => {
      const deployed = await r.json();
      return Object.keys(config).every(key => deployed[key] === config[key]) && deployed.privacyApproved === true;
    }));
    for (const [page, title] of Object.entries({
      'support.html': 'Here when you need a hand', 'privacy.html': 'Privacy Policy',
      'terms.html': 'Terms of Use', 'delete-account.html': 'Delete your account',
    })) {
      tasks.push(check(config.siteUrl, page, async r => {
        const html = await r.text();
        return html.includes(title) && !/policy details pending|draft terms|draft for review|not yet been documented/i.test(html)
          && (page === 'delete-account.html' || Boolean(config.supportEmail && html.includes('mailto:' + config.supportEmail)))
          && (page !== 'privacy.html' || html.includes('Search words'));
      }));
    }
  }
  await Promise.all(tasks);
  if (published && !config.appStoreUrl) problems.push('A verified App Store listing URL is required after approval');
  return problems.sort();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = JSON.parse(readFileSync(new URL('./release.json', import.meta.url), 'utf8'));
  const blockers = await releaseProblems(config, fetch, process.argv.includes('--published'));
  console.log(blockers.length ? 'Release blocked\n- ' + blockers.join('\n- ') :
    'Public release services passed. Store signing and device acceptance still require verification.');
  process.exitCode = blockers.length ? 1 : 0;
}
