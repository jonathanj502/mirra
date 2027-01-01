import React from 'react';
import { Redirect } from 'expo-router';

// AuthProvider handles the callback before the signed-in stack is mounted.
export default function AuthCallback() {
  return <Redirect href="/" />;
}
