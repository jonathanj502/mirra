const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);

// Metro inlines public configuration. Do not reuse a transformation from
// another environment (including an offline browser fixture) for a release.
const { createHash } = require('node:crypto');
const inputs = Object.keys(process.env).filter(key => key.startsWith('EXPO_PUBLIC_')).sort()
  .map(key => [key, process.env[key]]);
config.cacheVersion = [config.cacheVersion, createHash('sha256').update(JSON.stringify(inputs)).digest('hex')].join(':');

config.watchFolders = [monorepoRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

module.exports = config;
