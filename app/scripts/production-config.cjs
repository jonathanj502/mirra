const { isIP } = require('node:net');

function publicEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname;
  return url.protocol === 'https:' && !url.username && !url.password && !/[?#\\\s]/.test(value)
    && !isIP(host) && host.includes('.') && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && !/(^|\.)(localhost|local|internal|test|invalid|example|lan|home|onion)$/.test(host)
    && !/(^|\.)example\.(com|net|org)$/.test(host);
}

function publicKey(value) {
  if (typeof value !== 'string') return false;
  if (/^sb_publishable_[A-Za-z0-9_-]{24,}$/.test(value) && !/placeholder|change.?me/i.test(value)) return true;
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return false;
  try { return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString()).role === 'anon'; }
  catch { return false; }
}

// This checks format and a known collision. Only Apple can confirm ownership.
// An explicit override also selects the same ID for local native prebuilds.
function iosIdentifier(env, fallback, storeCheck = false) {
  const value = env.MIRRA_IOS_BUNDLE_IDENTIFIER ?? fallback;
  if ((storeCheck || env.EAS_BUILD_PROFILE === 'production' || env.ACTION === 'install') &&
      /^org\.example\.mirra\./i.test(value)) {
    throw new Error('Use a registered iOS bundle ID for distribution. The test identifier cannot ship.');
  }
  if (typeof value !== 'string' || value.toLowerCase() === 'com.mirra.app' ||
      !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(value)) {
    throw new Error('Use the Apple team’s registered iOS bundle ID in MIRRA_IOS_BUNDLE_IDENTIFIER or app.json. com.mirra.app belongs to a different app.');
  }
  return value;
}

function productionErrors(env, site) {
  const problems = [];
  const inputs = {
    EXPO_PUBLIC_MIRRA_BACKEND_URL: 'backendUrl',
    EXPO_PUBLIC_SUPABASE_URL: 'supabaseUrl',
    EXPO_PUBLIC_WEBSITE_URL: 'siteUrl',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'supabasePublishableKey',
  };
  for (const [name, field] of Object.entries(inputs)) {
    const value = env[name];
    const key = field === 'supabasePublishableKey';
    if (key ? !publicKey(value) : !publicEndpoint(value)) {
      problems.push(name + ' must be a ' + (key ? 'public Supabase key.' : 'public HTTPS URL.'));
    } else if (site && (key ? value !== site[field] : value.replace(/\/+$/, '') !== site[field]?.replace(/\/+$/, ''))) {
      problems.push(name + ' must match website/release.json for a store build.');
    }
  }
  return problems;
}
function verifyBundle(bytes, env) {
  if (bytes.includes(Buffer.from('mirra-simulator-fixture-only'))) {
    throw new Error('Simulator fixtures were bundled. Rebuild using the regular Expo Router entry.');
  }
  for (const name of ['EXPO_PUBLIC_MIRRA_BACKEND_URL', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_WEBSITE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY']) {
    if (!env[name] || !bytes.includes(Buffer.from(env[name]))) {
      throw new Error('Missing or stale ' + name + ' in the iOS bundle. Clear the bundler cache and rebuild.');
    }
  }
}

module.exports = { productionErrors, iosIdentifier, publicEndpoint, publicKey, verifyBundle };
