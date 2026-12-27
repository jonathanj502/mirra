const { productionErrors, verifyBundle } = require('./production-config.cjs');

// Match Expo's .env loading for local checks. EAS supplies production variables.
process.env.NODE_ENV = 'production';
require('@expo/env').load(process.cwd());

const errors = productionErrors(process.env);
if (errors.length) throw new Error(errors.join('\n'));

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
