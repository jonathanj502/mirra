import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const { productionErrors, iosIdentifier } = require('./scripts/production-config.cjs');
  const release = process.env.EAS_BUILD_PROFILE === 'production' || process.env.MIRRA_RELEASE_BUILD === '1';
  if (release) {
    const errors = productionErrors(process.env);
    if (errors.length) throw new Error(errors.join('\n'));
  }
  const useStoreId = process.env.EAS_BUILD_PLATFORM !== 'android' &&
    (process.env.MIRRA_IOS_BUNDLE_IDENTIFIER !== undefined || release);
  const ios = useStoreId
    ? { ...config.ios, bundleIdentifier: iosIdentifier(process.env, config.ios?.bundleIdentifier) }
    : config.ios;
  return { ...config, ios, name: 'Mirra', slug: 'mirra' };
};
