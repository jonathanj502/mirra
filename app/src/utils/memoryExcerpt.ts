import type { MemoryMatch } from '@/api/search';

export function memoryExcerpt(item: Pick<MemoryMatch, 'excerpt' | 'match_start' | 'match_length' | 'passage'>) {
  // Slice at the database's code point offsets before trimming any display
  // context. The original passage offset still opens the exact transcript.
  const chars = Array.from(item.excerpt);
  const start = Math.max(0, Math.min(item.match_start, chars.length));
  const end = Math.min(start + item.match_length, chars.length);
  let before = chars.slice(0, start).join('');
  let after = chars.slice(end).join('');
  if (item.passage != null) {
    const line = before.lastIndexOf('\n');
    const lead = before.slice(line + 1);
    const label = /^Speaker [^:\n]{1,64}:\s*/.exec(lead);
    if (label) {
      before = lead.slice(label[0].length);
    } else if (line >= 0 || /^Speaker [^:\n]{1,64}:/.test(lead + chars.slice(start).join(''))) {
      // The search itself can match part of the label. Keep it intact.
      before = lead;
    } else if (item.passage > start) {
      // An excerpt can begin halfway through a word or a speaker label.
      // Avoid abbreviating a complete speaker label to a dangling “B:”.
      before = '…' + lead.replace(/^(?:\S*\s+)?(?:part\d+_)?[A-Z]:\s*|^\S*\s+/, '');
    }
    after = after.split('\n', 1)[0];
  }
  return { before, match: chars.slice(start, end).join(''), after };
}
