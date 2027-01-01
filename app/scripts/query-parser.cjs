// Expo Router 57 imports query-string 7's named CommonJS functions.
// Its patched decoder now ships a default ESM export. Adapt only that
// binding in the locked MIT package. Revisit when upgrading Expo Router.
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');

const original = 'caa3f2c8b45dfe1e91db22ae10743af68de8d96f26515132bb52485ec0f037fa';
const compatible = 'd4e3c8659e59af5d166b43d36f06e1d33543c781e6d166f76c7f3440fea0513a';
const hash = text => createHash('sha256').update(text).digest('hex');

function prepareQueryParser(verifyOnly = false) {
  const fromRouter = createRequire(require.resolve('expo-router/package.json'));
  const file = fromRouter.resolve('query-string');
  const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  if (hash(source) === compatible) return;
  if (verifyOnly || hash(source) !== original) {
    throw new Error('Review the Expo Router query-string adapter or reinstall from the lockfile.');
  }
  const updated = source.replace("const decodeComponent = require('decode-uri-component');",
    "const uri = require('decode-uri-component');\nconst decodeComponent = uri.default || uri;");
  if (hash(updated) !== compatible) throw new Error('Unexpected query-string adapter output.');
  writeFileSync(file, updated);
}

if (require.main === module) prepareQueryParser();
module.exports = { prepareQueryParser };
