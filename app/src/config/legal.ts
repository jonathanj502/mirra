import { Alert, Linking, Platform } from 'react-native';

export const WEBSITE_URL = (process.env.EXPO_PUBLIC_WEBSITE_URL ?? 'https://sheanrahman192.github.io/mirra').replace(/\/+$/, '');
export const PRIVACY_URL = `${WEBSITE_URL}/privacy.html`;
export const TERMS_URL = `${WEBSITE_URL}/terms.html`;
export const SUPPORT_URL = `${WEBSITE_URL}/support.html`;

export async function openInfo(url: string) {
  try { await Linking.openURL(url); }
  catch {
    const message = 'Try again when connected, or visit ' + url;
    if (Platform.OS === 'web') window.alert(message);
    else Alert.alert('Could not open this page', message);
  }
}
