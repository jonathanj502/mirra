import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

async function page(config, successfulDelete = true, verify, initial = '#access_token=test-only-token') {
  const elements = Object.fromEntries(['#result', '#sign-in', '#confirmed-account', '#availability', '#account-label', '#delete', '#earlier-request'].map(id => [id, {
    hidden: true, textContent: '', disabled: false, handlers: {},
    addEventListener(name, handler) { this.handlers[name] = handler; },
  }]));
  elements['#sign-in'].querySelector = () => ({ disabled: false });
  elements['#sign-in'].email = { value: 'test@example.invalid' };
  const requests = [];
  const handlers = {};
  const location = { hash: initial, search: '', pathname: '/delete-account.html', origin: 'https://website.invalid' };
  let cleaned = !initial;
  let confirmed = false;
  const prompts = [];
  runInNewContext(readFileSync(new URL('./delete-account.js', import.meta.url), 'utf8'), {
    URLSearchParams, console, setTimeout, clearTimeout, AbortController,
    location, window: { addEventListener(name, handler) { handlers[name] = handler; } },
    history: { replaceState: () => { cleaned = true; location.hash = location.search = ''; } },
    document: { querySelector: id => elements[id] }, confirm: text => { prompts.push(text); return confirmed; },
    fetch: async (url, options) => {
      assert.ok(cleaned, 'Callback credentials must leave the URL before requests start');
      requests.push({ url, options });
      if (url === './release.json') return new Response(JSON.stringify(config));
      if (url.endsWith('/auth/v1/user')) return verify ? verify(options) : new Response('{"email":"test@example.invalid"}');
      if (typeof successfulDelete === 'function') return successfulDelete(options);
      return successfulDelete ? new Response(null, { status: 204 }) : new Response('{"detail":"Unavailable"}', { status: 503 });
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { elements, requests, location, handlers, prompts, confirm: () => { confirmed = true; },
    link(hash) { location.hash = hash; cleaned = false; handlers.hashchange(); },
  };
}

test('unconfigured deletion page does not collect email or verify callback credentials', async () => {
  const { elements, requests } = await page({ iphoneAvailable: true });
  assert.equal(requests.length, 1);
  assert.equal(elements['#sign-in'].hidden, true);
  await elements['#sign-in'].handlers.submit({ preventDefault() {} });
  assert.equal(requests.length, 1, 'Unavailable forms must reject submission even if displayed');
  assert.match(readFileSync(new URL('./styles.css', import.meta.url), 'utf8'), /\[hidden\]\{display:none!important\}/);
  assert.match(elements['#availability'].textContent, /No email is collected/);
});

test('web deletion requires an authenticated callback and separate confirmation, retaining failed requests', async () => {
  const config = { backendUrl: 'https://api.invalid', supabaseUrl: 'https://project.supabase.co', supabasePublishableKey: 'public-test', operatorName: 'Test', supportEmail: 'test@example.invalid', privacyApproved: true };
  for (const success of [true, false]) {
    const ui = await page(config, success);
    const button = ui.elements['#delete'];
    assert.equal(ui.elements['#confirmed-account'].hidden, false);
    await button.handlers.click({ currentTarget: button });
    assert.equal(ui.requests.filter(item => item.options?.method === 'DELETE').length, 0);
    ui.confirm();
    await button.handlers.click({ currentTarget: button });
    assert.equal(ui.requests.at(-1).options.headers.Authorization, 'Bearer test-only-token');
    assert.equal(button.disabled, false);
    assert.equal(ui.elements['#confirmed-account'].hidden, success);
    assert.match(ui.elements['#result'].textContent, success ? /have been deleted/ : /Unavailable/);
  }
});


const enabled = { backendUrl: 'https://api.invalid', supabaseUrl: 'https://project.supabase.co',
  supabasePublishableKey: 'public-test', operatorName: 'Test', supportEmail: 'test@example.invalid', privacyApproved: true };
const settle = () => new Promise(resolve => setImmediate(resolve));

test('an email returning to the same tab clears its fragment before verification and requires confirmation', async () => {
  const ui = await page(enabled, true, undefined, '');
  assert.equal(ui.elements['#sign-in'].hidden, false);
  ui.link('#access_token=next&refresh_token=unused');
  assert.equal(ui.location.hash, '');
  assert.equal(ui.elements['#confirmed-account'].hidden, true);
  await settle();
  assert.equal(ui.elements['#confirmed-account'].hidden, false);
  assert.equal(ui.requests.at(-1).options.headers.Authorization, 'Bearer next');
  assert.equal(ui.requests.at(-1).options.cache, 'no-store');
  const button = ui.elements['#delete'];
  await button.handlers.click({ currentTarget: button });
  assert.equal(ui.requests.filter(r => r.options?.method === 'DELETE').length, 0);
  ui.handlers.pagehide();
  assert.equal(ui.elements['#account-label'].textContent, '');
  assert.equal(ui.elements['#confirmed-account'].hidden, true);
  ui.handlers.pageshow({ persisted: true });
  await settle();
  assert.equal(ui.elements['#sign-in'].hidden, false);
  ui.confirm();
  await button.handlers.click({ currentTarget: button });
  assert.equal(ui.requests.filter(r => r.options?.method === 'DELETE').length, 0);
});

test('a late verification cannot rebind a new account label to an earlier deletion token', async () => {
  let finish;
  const ui = await page(enabled, true, options => {
    if (options.headers.Authorization === 'Bearer first') return new Promise(resolve => { finish = resolve; });
    return Response.json({ email: 'second@example.invalid' });
  }, '');
  ui.link('#access_token=first');
  await settle();
  ui.link('#access_token=second');
  await settle();
  finish(Response.json({ email: 'first@example.invalid' }));
  await settle();
  assert.match(ui.elements['#account-label'].textContent, /second@/);
  ui.confirm();
  const button = ui.elements['#delete'];
  await button.handlers.click({ currentTarget: button });
  assert.equal(ui.requests.at(-1).options.headers.Authorization, 'Bearer second');
  assert.match(ui.prompts[0], /second@/);
  assert.doesNotMatch(ui.prompts[0], /first@/);
  assert.equal(ui.elements['#account-label'].textContent, '');
});

test('expired links and sessions offer a fresh sign-in without displaying the previous identity', async () => {
  const ui = await page(enabled, () => new Response(null, { status: 401 }));
  ui.confirm();
  const button = ui.elements['#delete'];
  await button.handlers.click({ currentTarget: button });
  assert.equal(ui.elements['#sign-in'].hidden, false);
  assert.equal(ui.elements['#account-label'].textContent, '');
  assert.match(ui.elements['#availability'].textContent, /expired/);
  ui.link('#error=access_denied&error_description=untrusted');
  await settle();
  assert.equal(ui.location.hash, '');
  assert.doesNotMatch(ui.elements['#result'].textContent, /untrusted/);
  assert.match(ui.elements['#result'].textContent, /new link/);
  assert.equal(ui.requests.filter(r => r.url.endsWith('/auth/v1/user')).length, 1);
});

test('refuse credentials in a query and prevent stale deletion responses from hiding a new account', async () => {
  let finish;
  const ui = await page(enabled, () => new Promise(resolve => { finish = resolve; }));
  ui.confirm();
  const button = ui.elements['#delete'];
  const old = button.handlers.click({ currentTarget: button });
  await button.handlers.click({ currentTarget: button });
  assert.equal(ui.requests.filter(r => r.options?.method === 'DELETE').length, 1);
  ui.link('#access_token=new-account');
  await settle();
  assert.equal(ui.elements['#confirmed-account'].hidden, true);
  assert.equal(button.disabled, true);
  finish(new Response(null, { status: 204 }));
  await old;
  await settle();
  assert.equal(ui.elements['#earlier-request'].hidden, false);
  assert.match(ui.elements['#earlier-request'].textContent, /earlier deletion request completed/);
  assert.equal(ui.elements['#confirmed-account'].hidden, false);
  assert.equal(button.disabled, false);
  ui.location.search = '?access_token=query';
  ui.link('#access_token=mixed');
  await settle();
  assert.equal(ui.location.search, '');
  assert.equal(ui.elements['#confirmed-account'].hidden, true);
  assert.equal(ui.elements['#sign-in'].hidden, false);
  assert.equal(ui.requests.filter(r => r.url.endsWith('/auth/v1/user')).length, 2);
});


test('a failed earlier delete is reported without identifying the old user on a restored page', async () => {
  let fail;
  const ui = await page(enabled, () => new Promise((_, reject) => { fail = reject; }));
  ui.confirm();
  const button = ui.elements['#delete'];
  const old = button.handlers.click({ currentTarget: button });
  ui.handlers.pagehide();
  ui.handlers.pageshow({ persisted: true });
  fail(new Error('private-account-details'));
  await old;
  await settle();
  assert.equal(ui.elements['#earlier-request'].hidden, false);
  assert.match(ui.elements['#earlier-request'].textContent, /Could not confirm/);
  assert.doesNotMatch(ui.elements['#earlier-request'].textContent, /@|private-account-details/);
  assert.equal(ui.elements['#confirmed-account'].hidden, true);
  assert.equal(ui.elements['#sign-in'].hidden, false);
});
