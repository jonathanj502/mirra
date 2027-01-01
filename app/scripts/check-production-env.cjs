const { productionErrors, iosIdentifier, verifyBundle } = require('./production-config.cjs');

// Match Expo's .env loading for local checks. EAS supplies production variables.
process.env.NODE_ENV = 'production';
require('@expo/env').load(process.cwd());

const errors = productionErrors(process.env);
if (errors.length) throw new Error(errors.join('\n'));
require('./query-parser.cjs').prepareQueryParser(true);
if (process.platform === 'darwin' && process.env.PLATFORM_NAME?.startsWith('iphone')) {
  require('./ios-audio.cjs').prepareIOSAudio(undefined, true);
}
if (process.env.PLATFORM_NAME === 'iphoneos' && process.env.ACTION === 'install') {
  const expected = iosIdentifier(process.env, require('../app.json').expo.ios?.bundleIdentifier);
  if (process.env.PRODUCT_BUNDLE_IDENTIFIER !== expected) {
    throw new Error('The iPhone archive has a different bundle identifier. Regenerate the native project with the registered ID.');
  }
}

if (process.argv[2]) {
  const { readFileSync, readdirSync, statSync } = require('node:fs');
  const { join } = require('node:path');
  let file = process.argv[2];
  if (statSync(file).isDirectory()) {
    const entries = readdirSync(file).filter(name => /^entry-[\w-]+\.(hbc|js)$/.test(name));
    if (entries.length !== 1) throw new Error('Expected a single clean iOS export.');
    file = join(file, entries[0]);
  }
  verifyBundle(readFileSync(file), process.env);
  console.log('The iOS bundle matches all four public settings.');
}

console.log('Production endpoint and public-key configuration passed. Live connectivity still needs verification.');
