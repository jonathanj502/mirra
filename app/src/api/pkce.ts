import { Platform } from 'react-native';
import { CryptoDigestAlgorithm, digest, getRandomValues } from 'expo-crypto';

function define(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
}

async function nativeDigest(algorithm: string | { name: string }, bytes: Uint8Array<ArrayBuffer>) {
  const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
  if (name.toUpperCase() !== 'SHA-256') throw new Error('Unsupported digest');
  return digest(CryptoDigestAlgorithm.SHA256, bytes);
}

// auth-js silently uses Math.random or a plain challenge on incomplete runtimes.
// Only supply the native primitives needed by PKCE. This is not a full Web Crypto
// implementation for JWT verification. Mirra uses server-verified sessions.
export function requirePkce() {
  if (Platform.OS !== 'web') {
    try {
      if (!globalThis.crypto) define(globalThis, 'crypto', {});
      const runtime = globalThis.crypto;
      if (typeof runtime.getRandomValues !== 'function') define(runtime, 'getRandomValues', getRandomValues);
      if (!runtime.subtle) define(runtime, 'subtle', {});
      if (typeof runtime.subtle.digest !== 'function') define(runtime.subtle, 'digest', nativeDigest);
    } catch {
      // A read-only host can refuse installation. Keep password sign-in available.
    }
  }
  if (typeof globalThis.crypto?.getRandomValues !== 'function' ||
      typeof globalThis.crypto?.subtle?.digest !== 'function' ||
      typeof TextEncoder !== 'function' || typeof btoa !== 'function') {
    throw Object.assign(new Error('Secure sign-in is unavailable.'), { code: 'pkce_unavailable' });
  }
}
