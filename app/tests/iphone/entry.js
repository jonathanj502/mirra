// Only the simulator copy built by capture.sh points at this entry. Register
// the root synchronously, then load the real routes once storage is ready.
import '@expo/metro-runtime';
import 'react-native-url-polyfill/auto';
import React, { useEffect, useState } from 'react';
import { Platform, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { renderRootComponent } from 'expo-router/build/renderRootComponent';
import { API, AUTH, MARKER, fixtures } from './fixtures.cjs';

if (Platform.OS !== 'ios' || process.env.EXPO_PUBLIC_WEBSITE_URL !== 'https://mirra-screen-web.invalid' ||
  process.env.EXPO_PUBLIC_MIRRA_BACKEND_URL !== API ||
  process.env.EXPO_PUBLIC_SUPABASE_URL !== AUTH || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY !== MARKER) {
  throw new Error('This entry is restricted to the isolated screenshot build.');
}
// Align the examples with the displayed 9:41 status bar. Keep the
// disposable session's true expiry separate from the sample clock.
const now = Date.now();
const clock = new Date(now);
clock.setUTCHours(9, 41, 0, 0);
const { session, respond } = fixtures(now, clock.getTime());
globalThis.fetch = respond;

function FixtureRoot() {
  const [state, setState] = useState('waiting');
  useEffect(() => {
    const key = 'sb-' + new URL(AUTH).hostname.split('.')[0] + '-auth-token';
    AsyncStorage.setItem(key, JSON.stringify(session))
      .then(() => setState('ready'), () => setState('failed'));
  }, []);
  if (state === 'failed') return <Text>Could not start the simulator test.</Text>;
  if (state !== 'ready') return null;
  const { App } = require('expo-router/build/qualified-entry');
  return <App />;
}

renderRootComponent(FixtureRoot);
