import { test } from 'node:test';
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
      'release.json': site, ready: { status: 'ready' },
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

test('unapproved operator, contact, legal or retention details block a store release', async () => {
  for (const key of ['operatorName', 'supportEmail', 'policyDate', 'retentionDisclosure', 'termsDisclosure', 'regionalPrivacyDisclosure', 'privacyApproved']) {
    const result = await releaseProblems({ ...site, [key]: '' }, service());
    assert.ok(result.length > 0, key);
  }
  assert.equal((await releaseProblems(site, service(), true)).length, 1);
});
