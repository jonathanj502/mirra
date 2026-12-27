import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  if (process.env.EAS_BUILD_PROFILE === 'production' || process.env.MIRRA_RELEASE_BUILD === '1') {
    const { productionErrors } = require('./scripts/production-config.cjs');
    const errors = productionErrors(process.env);
    if (errors.length) throw new Error(errors.join('\n'));
  }
  return { ...config, name: 'Mirra', slug: 'mirra' };
};
