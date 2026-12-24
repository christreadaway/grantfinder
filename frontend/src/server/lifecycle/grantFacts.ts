/**
 * Small readings of a grant record the workspace screens show.
 *
 * TO BE REPLACED AT MERGE: deadlineInfo, freshnessOf and awardTypeOf are stand-ins for the exports
 * of the same names in services/eligibility.ts. Everything else imports them from this file, so the
 * swap is one re-export here. The rest of the file (cycles, program keys) stays.
 */
import { daysUntil, parseDate, parseDeadline } from '../deadlines';
import { dedupKey } from '../services/discovery';
import type { Grant } from '../types';
import type { DeadlineKind, Freshness, OpportunityRow } from './views';

type Dated = Pick<Grant, 'deadline' | 'status'> & Partial<Pick<Grant, 'last_verified'>>;

export interface DeadlineInfo {
  next_deadline: string | null;
  deadline_kind: DeadlineKind;
  days_left: number | null;
}

/** When the grant is due next. A yearly date is an estimate until the funder posts the new cycle. */
export function deadlineInfo(grant: Dated, today: string): DeadlineInfo {
  const text = String(grant.deadline ?? '').trim();
  const next = parseDeadline(text, today);
  if (next) {
    const days = daysUntil(next, today);
    return { next_deadline: next, deadline_kind: days < 0 ? 'passed' : parseDate(text) ? 'fixed' : 'estimated', days_left: days };
  }
  return { next_deadline: null, deadline_kind: isRolling(text) ? 'rolling' : 'unknown', days_left: null };
}

/** fresh: checked within 60 days; due: within 90; stale: longer ago; never: no check on record. */
export function freshnessOf(grant: Dated, today: string): Freshness {
  const checked = parseDate(grant.last_verified);
  if (!checked) return 'never';
  const age = -daysUntil(checked, today);
  return age <= 60 ? 'fresh' : age <= 90 ? 'due' : 'stale';
}

const IN_KIND_RE = /\b(?:free|in[- ]kind|donated|discounts?|equipment only|playspace built)\b/i;

export function awardTypeOf(grant: Pick<Grant, 'applicants' | 'amount'>): OpportunityRow['award_type'] {
  const who = grant.applicants ?? [];
  if (who.length && who.every((kind) => kind === 'teacher' || kind === 'family')) return 'individual';
  if (who.length && who.every((kind) => kind === 'diocese')) return 'service';
  return IN_KIND_RE.test(grant.amount ?? '') && !/\$\s?\d/.test(grant.amount ?? '') ? 'in_kind' : 'institution';
}

// --- Stays after the merge ---------------------------------------------------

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
