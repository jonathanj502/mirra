import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import validators from './production-config.cjs';
import { releaseProblems } from '../../website/release-check.mjs';

const local = process.argv.includes('--store');
if (local || process.env.EAS_BUILD_PROFILE === 'production') {
  // EAS runs this before dependencies are installed. Only local checks load dotenv.
  if (local) {
    process.env.NODE_ENV = 'production';
    createRequire(import.meta.url)('@expo/env').load(process.cwd(), { silent: true });
  }
  const config = JSON.parse(readFileSync(new URL('../../website/release.json', import.meta.url), 'utf8'));
  const problems = [...validators.productionErrors(process.env, config), ...await releaseProblems(config)];
  const { ios } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo;
  if (local || process.env.EAS_BUILD_PLATFORM !== 'android') {
    try { validators.iosIdentifier(process.env, ios?.bundleIdentifier); }
    catch (error) { problems.push(error.message); }
  }
  if (problems.length) {
    console.error('Store build blocked\n- ' + problems.join('\n- '));
    process.exitCode = 1;
  } else {
    console.log('Store configuration and public services passed. Complete signing, native and App Review checks separately.');
  }
}
