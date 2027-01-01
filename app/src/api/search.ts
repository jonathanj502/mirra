import { endpoint, parseResponse } from './http';

export type MemorySource = 'all' | 'debrief' | 'transcript';
export type MemoryRange = null | 7 | 30 | 365;
export type SearchCursor = { at: string; id: string };
export type MemoryMatch = {
  id: string;
  created_at: string;
  title: string;
  source: 'title' | 'observation' | 'pattern' | 'next' | 'transcript';
  excerpt: string;
  match_start: number;
  match_length: number;
  passage: number | null;
};
export type MemoryPage = { items: MemoryMatch[]; next: SearchCursor | null };

export async function searchConversations(token: string, query: string, source: MemorySource, days: MemoryRange,
  before: SearchCursor | null, signal: AbortSignal): Promise<MemoryPage> {
  const response = await fetch(endpoint('/debriefs/search'), {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, source, days, before }), signal,
  });
  return parseResponse<MemoryPage>(response);
}
