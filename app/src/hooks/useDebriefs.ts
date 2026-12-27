import { useMemo, useRef, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { fetchDebriefs, HISTORY_PAGE_SIZE } from '@/api/client';
import { ConversationListItem } from '@/models/conversation';
import { DebriefCard } from '@/models/debrief';
import { formatConversationWhen, formatDuration } from '@/utils/timeFormat';
import { talkListenPercent } from '@/utils/talkListen';
import { useAuthedFetch } from './useAuthedFetch';

export function titleForDebrief(debrief: DebriefCard) {
  const metadataTitle = debrief.stats.metadata.title;
  if (typeof metadataTitle === 'string' && metadataTitle.trim() && metadataTitle !== 'Recorded conversation') {
    return metadataTitle.trim();
  }
  return debrief.observation.split(/[.!?]/)[0]?.trim() || 'Conversation debrief';
}

function toneForDebrief(debrief: DebriefCard) {
  if (talkListenPercent(debrief.stats.talkListenRatio) > 65) return 'coral';
  if (debrief.stats.questionCount >= 8) return 'sage';
  if (debrief.stats.interruptionCount > 2) return 'terracotta';
  return 'lavender';
}

export function toConversationListItem(debrief: DebriefCard): ConversationListItem {
  const started = debrief.stats.metadata.started_at;
  const recorded = typeof started === 'string' && Date.parse(started) <= Date.parse(debrief.createdAt)
    ? started : debrief.createdAt;
  return {
    id: debrief.id,
    title: titleForDebrief(debrief),
    when: formatConversationWhen(recorded),
    duration: formatDuration(Math.round(debrief.stats.sessionDurationMinutes * 60)),
    tone: toneForDebrief(debrief),
    note: debrief.thingToTryNext,
  };
}

export function useDebriefs() {
  const { data: debriefs, setData: setDebriefs, loading, error, refresh } = useAuthedFetch<DebriefCard[]>(
    fetchDebriefs,
    [],
    'Could not load debriefs'
  );
  const listItems = useMemo(() => debriefs.map(toConversationListItem), [debriefs]);

  const { accessToken } = useAuth();
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [endPage, setEndPage] = useState<DebriefCard[] | null>(null);
  const fetching = useRef(false);
  const hasMore = debriefs.length >= HISTORY_PAGE_SIZE && debriefs !== endPage;
  async function loadMore() {
    if (!accessToken || fetching.current || loading || !hasMore) return;
    fetching.current = true;
    setLoadingMore(true);
    setPageError(false);
    try {
      const page = await fetchDebriefs(accessToken, debriefs.length);
      const ids = new Set(debriefs.map(item => item.id));
      const next = [...debriefs, ...page.filter(item => !ids.has(item.id))];
      if (page.length < HISTORY_PAGE_SIZE || next.length === debriefs.length) setEndPage(next);
      // A focus refresh or incoming debrief supersedes this page.
      setDebriefs(current => current === debriefs ? next : current);
    } catch {
      setPageError(true);
    } finally {
      fetching.current = false;
      setLoadingMore(false);
    }
  }

  return { debriefs, listItems, loading, error, refresh, setDebriefs, loadMore, hasMore, loadingMore, pageError };
}
