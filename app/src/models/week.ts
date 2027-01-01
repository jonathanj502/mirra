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

// A selected week expands to its full date range. When that changes the
// strip from centered to scrollable, previously measured x positions refer
// to the old padding. Derive the current scroll targets from widths alone.
export const WEEK_GAP = 10;
export function weekPositions(widths: number[], count: number, viewport: number) {
  const padding = viewport > 0 ? Math.max(0, viewport / 2 - 8) : 50;
  const offsets: number[] = [];
  let left = padding;
  for (let i = 0; i < count; i++) {
    const width = widths[i];
    if (!viewport || !width) return { padding, fits: false, offsets: [] };
    offsets.push(Math.max(0, left + width / 2 - viewport / 2));
    left += width + WEEK_GAP;
  }
  // Leave 44 points for each arrow and 16 for each fade.
  return { padding, fits: left - padding - WEEK_GAP <= viewport - 120, offsets };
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
