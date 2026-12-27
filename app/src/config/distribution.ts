import { Platform } from 'react-native';

// No StoreKit products or privacy-equivalent social login ship in iOS v1.
export const iosRelease = Platform.OS === 'ios' && !__DEV__;
