import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import ignore from 'ignore';

test('shared text and action colors remain readable on all paper surfaces', () => {
  const source = readFileSync(new URL('../src/theme/tokens.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('exports', outputText)(exports);
  const { colors } = exports;
  const luminance = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  for (const text of ['ink', 'ink2', 'muted', 'inkSoft', 'terracotta', 'sage', 'lavender', 'coral']) {
    for (const surface of ['bg', 'paper', 'card', 'card2']) {
      assert.ok(contrast(colors[text], colors[surface]) >= 4.5, `${text} on ${surface}`);
    }
  }
  assert.ok(contrast('#FFFFFF', colors.terracotta) >= 4.5, 'primary action label');
});

test('EAS archive excludes credentials and native output while preserving monorepo release checks', () => {
  const rules = ignore().add(readFileSync(new URL('../../.easignore', import.meta.url), 'utf8'));
  for (const path of ['app/.env.local', 'backend/.env', '.recordings/job/audio', 'app/credentials.json', 'app/android/app/debug.keystore', 'app/ios/Mirra/Info.plist', '.mcp.json']) {
    assert.equal(rules.ignores(path), true, path);
  }
  for (const path of ['app/app.json', 'app/eas.json', 'app/plugins/withRecordingService.js', 'website/release.json', 'website/release-check.mjs']) {
    assert.equal(rules.ignores(path), false, path);
  }
});

test('production builds reject development endpoints and privileged keys', () => {
  const source = readFileSync(new URL('../app.config.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const valid = { EAS_BUILD_PROFILE: 'production', MIRRA_IOS_BUNDLE_IDENTIFIER: 'org.fixture.mirra', EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    EXPO_PUBLIC_MIRRA_BACKEND_URL: 'https://api.mirra.app', EXPO_PUBLIC_WEBSITE_URL: 'https://sheanrahman192.github.io/mirra',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_' + 'x'.repeat(31) };
  const run = env => {
    const exports = {};
    new Function('exports', 'process', 'require', outputText)(exports, { env }, createRequire(new URL('../app.config.ts', import.meta.url)));
    return exports.default({ config: { ios: { bundleIdentifier: 'com.mirra.app', supportsTablet: false }, android: { package: 'com.mirra.app' } } });
  };
  assert.equal(run(valid).name, 'Mirra');
  const iosRelease = { ...valid, EAS_BUILD_PLATFORM: 'ios', MIRRA_IOS_BUNDLE_IDENTIFIER: undefined };
  assert.throws(() => run(iosRelease), /registered iOS bundle ID/);
  assert.throws(() => run({ ...iosRelease, EAS_BUILD_PROFILE: undefined, EAS_BUILD_PLATFORM: undefined, MIRRA_RELEASE_BUILD: '1' }), /registered iOS bundle ID/);
  for (const bad of ['', 'COM.MIRRA.APP', 'com..test', 'org.invalid.*', 'org.app bad', 'org.example.mirra.validation']) {
    assert.throws(() => run({ ...iosRelease, MIRRA_IOS_BUNDLE_IDENTIFIER: bad }), /registered iOS bundle ID/);
  }
  const configured = run({ ...iosRelease, MIRRA_IOS_BUNDLE_IDENTIFIER: 'org.fixture.mirra' });
  assert.equal(configured.ios.bundleIdentifier, 'org.fixture.mirra');
  assert.equal(configured.ios.supportsTablet, false);
  assert.equal(configured.android.package, 'com.mirra.app');
  assert.equal(run({ ...iosRelease, EAS_BUILD_PLATFORM: 'android' }).android.package, 'com.mirra.app');
  for (const url of ['http://192.168.1.2:8000', 'https://localhost', 'https://[::1]', 'https://[2001:db8::1]', 'https://host', 'https://host.local.', 'https://api.example.com', 'https://api.mirra.app?', 'https://203.0.113.7', 'https://api.invalid', 'https://user:secret@api.mirra.app']) {
    assert.throws(() => run({ ...valid, EXPO_PUBLIC_MIRRA_BACKEND_URL: url }), /public HTTPS/);
  }
  for (const key of ['sb_secret_test', 'sb_publishable_test', 'sb_publishable_build_placeholder', 'sk-private', `header.${Buffer.from('{"role":"service_role"}').toString('base64url')}.signature`]) {
    assert.throws(() => run({ ...valid, EXPO_PUBLIC_SUPABASE_ANON_KEY: key }), /public Supabase key/);
  }
});

test('iOS release privacy and permissions reflect recording, user content, usage and search', () => {
  const { ios, icon, plugins } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url))).expo;
  const bytes = readFileSync(new URL('../' + icon, import.meta.url));
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[25]], [1024, 1024, 2]);
  assert.equal(ios.supportsTablet, false);
  assert.deepEqual(ios.infoPlist.UIBackgroundModes, ['audio']);
  const audio = plugins.find(entry => entry[0] === 'expo-audio')[1];
  assert.ok(audio.enableBackgroundRecording);
  assert.equal(audio.enableBackgroundPlayback, false);
  assert.equal(audio.microphonePermission, ios.infoPlist.NSMicrophoneUsageDescription);
  assert.match(audio.microphonePermission, /permission.*OpenAI/);
  assert.equal(ios.privacyManifests.NSPrivacyTracking, false);
  const types = ios.privacyManifests.NSPrivacyCollectedDataTypes;
  for (const name of ['EmailAddress', 'UserID', 'AudioData', 'OtherUserContent', 'ProductInteraction', 'SearchHistory']) {
    const item = types.find(row => row.NSPrivacyCollectedDataType === 'NSPrivacyCollectedDataType' + name);
    assert.equal(item.NSPrivacyCollectedDataTypeLinked, true);
    assert.equal(item.NSPrivacyCollectedDataTypeTracking, false);
  }
});

test('release checks require matching public configuration and inspect the finished iOS bundle', () => {
  const { productionErrors, verifyBundle } = createRequire(import.meta.url)('../scripts/production-config.cjs');
  const config = { backendUrl: 'https://api.mirra.app', siteUrl: 'https://mirra.app', supabaseUrl: 'https://project.supabase.co',
    supabasePublishableKey: 'sb_publishable_' + 'x'.repeat(31) };
  const env = { EXPO_PUBLIC_MIRRA_BACKEND_URL: config.backendUrl, EXPO_PUBLIC_WEBSITE_URL: config.siteUrl,
    EXPO_PUBLIC_SUPABASE_URL: config.supabaseUrl, EXPO_PUBLIC_SUPABASE_ANON_KEY: config.supabasePublishableKey };
  assert.deepEqual(productionErrors(env, config), []);
  assert.equal(productionErrors(env, { ...config, backendUrl: 'https://old.mirra.app' }).length, 1);
  const built = Buffer.from(Object.values(env).join('\0'));
  verifyBundle(built, env);
  for (const name of Object.keys(env)) {
    const changed = { ...env, [name]: 'changed-value' };
    assert.throws(() => verifyBundle(built, changed), error => error.message.includes(name) && !error.message.includes('changed-value'));
  }
});

test('English iPhone listing fits Apple character and UTF-8 byte limits', () => {
  const source = name => readFileSync(new URL('../../docs/app-store/' + name, import.meta.url), 'utf8');
  const listing = JSON.parse(source('listing.json'));
  for (const [field, maximum] of Object.entries({ name: 30, subtitle: 30, promotionalText: 170, description: 4000 })) {
    assert.ok(listing[field] && [...listing[field]].length <= maximum, field);
  }
  const words = listing.keywords.toLowerCase().split(',');
  assert.ok(words.every(word => word.trim() === word && word.length > 2 && !listing.name.toLowerCase().includes(word)));
  assert.equal(words.length, new Set(words).size);
  assert.ok(Buffer.byteLength(listing.keywords) <= 100);
  assert.ok(Buffer.byteLength(source('review-notes.txt')) <= 4000);
  assert.equal(listing.version, JSON.parse(readFileSync(new URL('../app.json', import.meta.url))).expo.version);
  assert.doesNotMatch(listing.description, /\$8|Mirra Pro|Sign in with Google/i);
});
