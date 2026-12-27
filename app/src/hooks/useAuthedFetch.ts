import { SetStateAction, useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '@/auth/AuthContext';
import { friendlyErrorMessage } from '@/api/http';

export function useAuthedFetch<T>(fetcher: (token: string) => Promise<T>, defaultValue: T, errorMessage: string) {
  const { accessToken, user } = useAuth();
  // Rotating a valid token does not invalidate visible account data.
  const token = useRef(accessToken);
  token.current = accessToken;
  const owner = accessToken ? user?.id : undefined;
  const activeOwner = useRef(owner);
  activeOwner.current = owner;
  const [stored, setStored] = useState({ owner, value: defaultValue });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const initialValue = useRef(defaultValue);
  const requestId = useRef(0);

  // The navigator remounts on account changes. Also isolate data here so
  // reused screens and late optimistic updates cannot cross that boundary.
  const data = owner && stored.owner === owner ? stored.value : initialValue.current;
  const setData = useCallback((action: SetStateAction<T>) => {
    if (activeOwner.current !== owner) return;
    setStored(current => {
      const previous = current.owner === owner ? current.value : initialValue.current;
      const value = typeof action === 'function' ? (action as (prev: T) => T)(previous) : action;
      return { owner, value };
    });
  }, [owner]);

  const refresh = useCallback(async () => {
    if (activeOwner.current !== owner) return;
    const id = ++requestId.current;
    if (!owner || !token.current) {
      setData(initialValue.current);
      setLoading(false);
      setError(null);
      return;
    }
    setStored(current => current.owner === owner ? current : { owner, value: initialValue.current });
    setLoading(true);
    setError(null);
    try {
      const next = await fetcher(token.current);
      if (id === requestId.current) setData(next);
    } catch (err) {
      if (id === requestId.current) setError(friendlyErrorMessage(err, errorMessage));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [owner, setData, fetcher, errorMessage]);

  useFocusEffect(useCallback(() => {
    void refresh();
    return () => { requestId.current++; };
  }, [refresh]));

  return { data, setData, loading, error, refresh };
}
