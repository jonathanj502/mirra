import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { releaseProblems } from './release-check.mjs';

const site = {
  operatorName: 'Owner', supportEmail: 'support@mirra.app', policyDate: '2026-12-27',
  retentionDisclosure: 'Reviewed retention', regionalPrivacyDisclosure: 'Reviewed regions',
  termsDisclosure: 'Reviewed terms', privacyApproved: true, supabasePublishableKey: 'sb_publishable_' + 'x'.repeat(31),
  siteUrl: 'https://mirra.app', backendUrl: 'https://api.mirra.app', supabaseUrl: 'https://project.supabase.co',
};

function service(overrides = {}) {
  return async (url, options) => {
    assert.equal(options.redirect, 'error');
    const page = url.replace(/^https:\/\/[^/]+\//, '');
    const value = overrides[page] ?? {
      'release.json': site, ready: { status: 'ready', monthly_debrief_limit: 5,
        auth_project: createHash('sha256').update(site.supabaseUrl).digest('hex') },
      'auth/v1/settings': { external: { email: true }, disable_signup: false, mailer_autoconfirm: false },
      'auth/status': { email_signup_ready: true, email_enabled: true, username_password_ready: true },
      'support.html': 'Here when you need a hand mailto:support@mirra.app',
      'privacy.html': 'Privacy Policy Search words mailto:support@mirra.app',
      'terms.html': 'Terms of Use mailto:support@mirra.app',
      'delete-account.html': 'Delete your account',
    }[page];
    return typeof value === 'string' ? new Response(value) : Response.json(value);
  };
}

test('public checks accept current pages and auth only when each is complete', async () => {
  assert.deepEqual(await releaseProblems(site, service()), []);
  for (const [page, bad] of Object.entries({
    'release.json': { ...site, backendUrl: '' }, 'auth/status': { email_signup_ready: false },
    ready: { status: 'not_ready' }, 'privacy.html': 'Privacy Policy mailto:support@mirra.app',
    'support.html': 'Here when you need a hand', 'delete-account.html': 'Unavailable',
    'terms.html': 'Terms of Use draft terms mailto:support@mirra.app',
  })) {
    const problems = await releaseProblems(site, service({ [page]: bad }));
    assert.equal(problems.length, 1);
    assert.ok(problems[0].includes(page));
    assert.ok(!problems[0].includes(site.supabasePublishableKey));
  }
});

test('a healthy backend cannot conceal a disabled, auto-confirming or unreachable app auth project', async () => {
  const settings = { external: { email: true }, disable_signup: false, mailer_autoconfirm: false };
  for (const policy of [{}, { external: {} }, { disable_signup: true }, { mailer_autoconfirm: true }, null]) {
    const requests = [];
    const problems = await releaseProblems(site, async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/auth/v1/settings')) {
        if (policy === null) throw new Error('unavailable');
        return Response.json(Object.keys(policy).length ? { ...settings, ...policy } : {});
      }
      return service()(url, options);
    });
    const keyed = requests.filter(r => r.options.headers?.apikey);
    assert.equal(keyed.length, 1);
    assert.equal(keyed[0].url, site.supabaseUrl + '/auth/v1/settings');
    assert.equal(keyed[0].options.redirect, 'error');
    assert.equal(keyed[0].options.headers.apikey, site.supabasePublishableKey);
    assert.deepEqual(problems, ['auth/v1/settings is unreachable, incomplete or out of date']);
  }
  let sent = false;
  await releaseProblems({ ...site, supabasePublishableKey: 'sb_secret_do_not_send' }, async (url, options) => {
    sent ||= Boolean(options.headers?.apikey);
    return service()(url, options);
  });
  assert.equal(sent, false);
});

test('unapproved operator, contact, legal or retention details block a store release', async () => {
  for (const key of ['operatorName', 'supportEmail', 'policyDate', 'retentionDisclosure', 'termsDisclosure', 'regionalPrivacyDisclosure', 'privacyApproved']) {
    const result = await releaseProblems({ ...site, [key]: '' }, service());
    assert.ok(result.length > 0, key);
  }
  assert.equal((await releaseProblems(site, service(), true)).length, 1);
});

test('production requires the same client/API project and public plan, even when both services are up', async () => {
  const mismatch = await releaseProblems(site, service({ ready: {
    status: 'ready', monthly_debrief_limit: 3, auth_project: createHash('sha256').update('https://old.supabase.co').digest('hex'),
  } }));
  assert.ok(mismatch.some(s => s.includes('same Supabase project')));
  assert.ok(mismatch.some(s => s.includes('five monthly debriefs')));
  const slash = { ...site, supabaseUrl: site.supabaseUrl + '/' };
  assert.deepEqual(await releaseProblems(slash, service({ 'release.json': slash })), []);
});

test('unpublished platforms and the unrelated Apple listing cannot be advertised as available', async () => {
  for (const change of [{ iphoneAvailable: true }, { androidAvailable: true },
    { appStoreUrl: 'https://apps.apple.com/us/app/mirra-support/id6755451137?uo=4' }]) {
    const config = { ...site, ...change };
    const problems = await releaseProblems(config, service({ 'release.json': config }));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /availability|different app/);
  }
});
