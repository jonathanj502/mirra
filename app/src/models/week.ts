import { ConversationSummary } from '@/models/debrief';
import { formatConversationWhen, formatDuration } from '@/utils/timeFormat';

export interface ConvListItem {
  id: string;
  title: string;
  when: string;
  localDay: number;
  duration: string;
  tone: string;
  note: string;
}

export function toConvListItem(conversation: ConversationSummary): ConvListItem {
  return {
    id: conversation.id,
    title: conversation.title,
    when: formatConversationWhen(conversation.createdAt),
    localDay: new Date(conversation.createdAt).setHours(0, 0, 0, 0),
    duration: formatDuration(Math.round(conversation.durationMinutes * 60)),
    tone: conversation.tone,
    note: conversation.note,
  };
}

export interface OffsetPoint {
  t: string;
  ms: number | null;
}

export interface LsmConv {
  name: string;
  score: number;
}

export interface FillerItem {
  phrase: string;
  count: number;
}

export interface OpenClosed {
  open: number;
  closed: number;
}

export interface Week {
  label: string;
  short: string;
  upcoming?: boolean;
  title: [string, string];
  convs: number;
  mins: string;
  daily: number[];
  talkListen: number;
  talkTrend: number[];
  questions: number;
  questionsTrend: number[];
  questionsDaily: { asked: number[]; received: number[] };
  questionsOpenClosed: { asked: OpenClosed; received: OpenClosed };
  interrupts: number;
  interruptsTrend: number[];
  turnOffsetAvg: number;
  turnOffsetTrend: OffsetPoint[];
  energy: number;
  energyAxes: number[];
  lsmAvg: number;
  ttrAvg: number;
  ttrCounts: { unique: number; total: number };
  topFillers: FillerItem[];
  lsmConvs: LsmConv[];
  convsList: ConvListItem[];
}

export function consecutiveWeeks(previous?: string, current?: string) {
  return !!previous && !!current && Date.parse(current) - Date.parse(previous) === 7 * 86_400_000;
}

export const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

// Never parse display text. Localized weekdays and date formats vary by device.
export function groupConversations(items: ConvListItem[]) {
  const days = new Map<number, ConvListItem[]>();
  for (const item of items) {
    const group = days.get(item.localDay) ?? [];
    group.push(item);
    days.set(item.localDay, group);
  }
  return [...days].sort(([a], [b]) => a - b).map(([day, rows]) => ({
    day, label: new Date(day).toLocaleDateString(undefined, { weekday: 'long' }), items: rows,
  }));
}
