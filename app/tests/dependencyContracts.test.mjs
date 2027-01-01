import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import { prepareQueryParser } from '../scripts/query-parser.cjs';

const require = createRequire(import.meta.url);

test('the Expo Router parser still round-trips punctuation, Unicode and arrays after install', () => {
  prepareQueryParser(true);
  const routerRequire = createRequire(require.resolve('expo-router/package.json'));
  const { stringify, parse } = routerRequire('query-string');
  const params = { label: 'C++ 100%_ 🌿', tags: ['two words', 'a+b'], id: 'a/b' };
  assert.deepEqual({ ...parse(stringify(params, { sort: false })) }, params);
});

test('the installed SVG styling adapter still resolves classes and nested selectors', () => {
  const svg = createRequire(require.resolve('react-native-svg/package.json'));
  const source = readFileSync(svg.resolve('./src/css/css.tsx'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }, fileName: 'css.tsx' });
  const module = { exports: {} };
  // Only the native renderer is absent. Exercise the installed stylesheet,
  // selector parser and DOM adapter against a simple in-memory SVG.
  const load = name => name === 'react-native-svg' ? { camelCase: key => key } : svg(name);
  new Function('require', 'module', 'exports', outputText)(load, module, module.exports);
  const root = { tag: 'svg', children: [], props: {}, parent: null };
  const style = { tag: 'style', props: {}, children: ['g > circle.dot { fill: #9b5139; }'], parent: root };
  const group = { tag: 'g', props: {}, children: [], parent: root };
  const dot = { tag: 'circle', props: { class: 'dot' }, children: [], parent: group };
  const other = { tag: 'circle', props: {}, children: [], parent: group };
  root.children.push(style, group);
  group.children.push(dot, other);
  module.exports.inlineStyles(root);
  assert.equal(dot.props.style.fill, '#9b5139');
  assert.equal(other.props.style?.fill, undefined);
});
