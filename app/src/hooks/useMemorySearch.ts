import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '@/auth/AuthContext';
import { ApiError } from '@/api/http';
import { MemoryPage, MemoryRange, MemorySource, searchConversations } from '@/api/search';

const empty: MemoryPage = { items: [], next: null };

export function useMemorySearch(raw: string, source: MemorySource, days: MemoryRange) {
  const { accessToken, user } = useAuth();
  const query = raw.trim().replace(/\s+/g, ' ');
  const valid = query.length > 0 && query.split(' ').length <= 12;
  const token = useRef(accessToken);
  token.current = accessToken;
  const signedIn = !!accessToken && !!user?.id;
  const key = JSON.stringify([user?.id, signedIn, query, source, days]);
  const [result, setResult] = useState({ key, page: empty });
  const [paused, setPaused] = useState(false);
  const [obscured, setObscured] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const run = useRef<(more?: boolean) => void>(() => {});

  // No history or excerpts on disk. Blur releases the page so returning from
  // a deleted conversation never revives the previous match.
  useFocusEffect(useCallback(() => {
    let active = !AppState.currentState || AppState.currentState === 'active';
    let delay: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let current = empty;
    function reset() {
      clearTimeout(delay);
      clearTimeout(watchdog);
      controller?.abort();
      controller = undefined;
      current = empty;
      setResult({ key, page: empty });
      setPaused(false);
      setLoading(false);
      setError('');
    }
    reset();
    setObscured(false);
    if (!valid || !signedIn) {
      if (valid) setError('Sign in again to search your conversations.');
      return;
    }
    async function request(more = false) {
      if (!active || !token.current || controller || (more && !current.next)) return;
      clearTimeout(delay);
      const local = new AbortController();
      controller = local;
      setError('');
      setPaused(false);
      setLoading(true);
      watchdog = setTimeout(() => {
        if (controller !== local) return;
        local.abort();
        controller = undefined;
        setLoading(false);
        setError('This search took too long. Try a smaller date range.');
      }, 15_000);
      try {
        const result = await searchConversations(token.current, query, source, days, more ? current.next : null, local.signal);
        if (controller !== local || local.signal.aborted) return;
        current = more ? { ...result, items: [...current.items, ...result.items] } : result;
        setResult({ key, page: current });
      } catch (err) {
        if (controller !== local) return;
        setError(err instanceof ApiError && err.status === 401 ? 'Sign in again to search.'
          : err instanceof ApiError && err.status === 429 ? 'Please wait a minute before searching again.'
          : err instanceof ApiError && [404, 405].includes(err.status) ? 'Search isn’t available on this server yet.'
          : 'Couldn’t reach your saved conversations. Check your connection and try again.');
      } finally {
        if (controller === local) {
          clearTimeout(watchdog);
          controller = undefined;
          setLoading(false);
        }
      }
    }
    run.current = request;
    setObscured(!active);
    if (active) {
      setLoading(true);
      delay = setTimeout(() => void request(), 400);
    } else setPaused(true);
    const visibility = AppState.addEventListener('change', state => {
      setObscured(state !== 'active');
      if (state === 'inactive') return;
      active = state === 'active';
      if (!active) {
        reset();
        setPaused(true);
      }
    });
    return () => {
      active = false;
      visibility.remove();
      run.current = () => {};
      reset();
    };
  }, [key, query, days, source, valid, signedIn]));

  const page = result.key === key ? result.page : empty;
  return { ...page, loading, error, valid, query, signedIn, paused, obscured,
    submit: () => run.current(), more: () => run.current(true) };
}
