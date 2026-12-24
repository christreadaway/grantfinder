/**
 * Small readings of a grant record the workspace screens show: which cycle a deadline belongs to and
 * program identity. When a grant is due, how fresh its record is and what kind of award it gives come
 * from services/grantTiming.ts.
 */
import { parseDate, parseDeadline } from '../deadlines';
import { dedupKey } from '../services/discovery';

export { awardTypeOf, deadlineInfo, freshnessOf, type DeadlineInfo } from '../services/grantTiming';

const isRolling = (text: string) => /\b(?:rolling|ongoing|open year[- ]round|any ?time|continuous)\b/i.test(text);

/** Which cycle a deadline belongs to: "2027-01-15", "2027" (yearly date), "rolling" or "unscheduled". */
export function cycleOf(deadline: string | null | undefined, today: string): string {
  const text = String(deadline ?? '').trim();
  const fixed = parseDate(text);
  if (fixed) return fixed;
  const next = parseDeadline(text, today);
  if (next) return next.slice(0, 4);
  return isRolling(text) ? 'rolling' : 'unscheduled';
}

/** Program identity: name and funder without case or punctuation (names with no a-z or 0-9 are compared as written). */
export function programKey(name: string, funder: string): string {
  const key = dedupKey(name ?? '', funder ?? '');
  return /^[^|]+\|/.test(key) && /^[\x20-\x7e]*$/.test(name ?? '') ? key : `${name}|${funder}`.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}
