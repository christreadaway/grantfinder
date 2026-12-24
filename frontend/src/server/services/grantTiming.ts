/**
 * When a grant is due and how fresh its record is, worked out for one day (pass today). A yearly
 * date ("Annual: October 15") is an estimate: it is never reported as a firm deadline.
 */
import { addDaysIso, daysUntil, parseDeadline } from '../deadlines';
import { asString } from '../json';
import type { DeadlineKind, Freshness } from '../lifecycle/views';
import type { Grant, GrantBase } from '../types';

type Dated = Pick<GrantBase, 'deadline' | 'status'> & Partial<Pick<GrantBase, 'deadline_notes' | 'last_verified' | 'federal'>>;

export interface DeadlineInfo {
  /** YYYY-MM-DD, or null when there is none to show. For `estimated` it is the likely date, not a posted one. */
  next_deadline: string | null;
  deadline_kind: DeadlineKind;
  days_left: number | null;
}

const ROLLING = /\brolling\b|\bongoing\b|\byear[- ]round\b|\bany ?time\b|\bno (?:fixed |set )?deadlines?\b|\bcontinuous(?:ly)?\b|\bopen until filled\b/i;
const NOT_ROLLING = /\bnot (?:rolling|ongoing|open)\b|\bno longer\b|\bclosed\b/i;

export function deadlineInfo(grant: Dated, today: string): DeadlineInfo {
  const text = asString(grant.deadline).trim();
  const next = parseDeadline(text, today);
  if (next) {
    const days = daysUntil(next, today);
    if (/^annual/i.test(text)) return { next_deadline: next, deadline_kind: 'estimated', days_left: days };
    // A forecast's date is the agency's estimate until the opportunity is posted.
    return { next_deadline: next, deadline_kind: days < 0 ? 'passed' : grant.federal?.forecast ? 'estimated' : 'fixed', days_left: days };
  }
  const rolling = (ROLLING.test(text) && !NOT_ROLLING.test(text)) || grant.status === 'Rolling';
  return { next_deadline: null, deadline_kind: rolling ? 'rolling' : 'unknown', days_left: null };
}

/** Days a check on the funder's site stays good: short when money is on the table now. */
export function freshForDays(grant: Dated, today: string): number {
  const { days_left: days } = deadlineInfo(grant, today);
  const soon = days !== null && days >= 0 && days <= 60;
  return grant.status === 'OPEN' || soon ? 45 : 120;
}

/** fresh; due: past two thirds of its time, check it soon; stale: check before relying on it; never: no check on record. */
export function freshnessOf(grant: Dated, today: string): Freshness {
  const checked = asString(grant.last_verified);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checked)) return 'never';
  const age = -daysUntil(checked, today);
  if (!Number.isFinite(age) || age < -1) return 'never'; // a check dated in the future proves nothing
  const limit = freshForDays(grant, today);
  if (age > limit) return 'stale';
  return age > (limit * 2) / 3 ? 'due' : 'fresh';
}

// -----------------------------------------------------------------------------
// Is a yearly window open right now?
// -----------------------------------------------------------------------------

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = String.raw`(january|february|march|april|may|june|july|august|september|october|november|december)`;
const RANGE = new RegExp(String.raw`\b${MONTH} (\d{1,2})\s*(?:-|to|through|until)\s*(?:${MONTH} )?(\d{1,2})\b`, 'gi');
const OPENS = new RegExp(String.raw`\bopens?\b[^.;\d]{0,30}?\b${MONTH} (\d{1,2})(?!\d)(?:(?:,? and|,) ${MONTH} (\d{1,2})(?!\d))?`, 'gi');
const FIXED_OPENING = new RegExp(String.raw`\bopens?\b[^.;\d]{0,30}?\b${MONTH} (\d{1,2}),? (\d{4})\b`, 'gi');

const monthDay = (month: string, day: string) => `${String(MONTH_NAMES.indexOf(month.toLowerCase()) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;

/** The last time a month and day came around, on or before `iso`. */
function lastOccurrence(md: string, iso: string): string {
  const year = Number(iso.slice(0, 4));
  const thisYear = `${year}-${md}`;
  return thisYear <= iso ? thisYear : `${year - 1}-${md}`;
}

/** When a yearly program's window opens before `due`, from its notes; null when they don't say. */
export function yearlyOpening(grant: Dated, due: string): string | null {
  const notes = asString(grant.deadline_notes).replace(/[–—]/g, '-').slice(0, 2000);
  const starts: string[] = [];
  for (const match of notes.matchAll(RANGE)) {
    if (monthDay(match[3] ?? match[1], match[4]) === due.slice(5)) starts.push(monthDay(match[1], match[2]));
  }
  if (!starts.length) {
    for (const match of notes.matchAll(OPENS)) {
      starts.push(monthDay(match[1], match[2]));
      if (match[3]) starts.push(monthDay(match[3], match[4]));
    }
  }
  const openings = starts.map((md) => lastOccurrence(md, due)).filter((iso) => daysUntil(due, iso) <= 200).sort();
  return openings[openings.length - 1] ?? null;
}

/** "opens November 1, due December 15, 2026": the opening named in the same sentence as this due date. */
function openingBeside(notes: string, due: string): string | null {
  const [, month, day] = due.split('-').map(Number);
  const dueWords = new RegExp(`\\b${MONTH_NAMES[month - 1]} ${day}\\b`, 'i');
  for (const sentence of notes.split(/[.;](?:\s|$)/)) {
    if (!dueWords.test(sentence)) continue;
    const match = [...sentence.matchAll(OPENS)][0];
    if (!match) continue;
    const opens = lastOccurrence(monthDay(match[1], match[2]), due);
    if (opens !== due && daysUntil(due, opens) <= 200) return opens;
  }
  // "the next window is February 1 - 28, 2027": a range that ends on the due date.
  for (const match of notes.replace(/[–—]/g, '-').matchAll(RANGE)) {
    if (monthDay(match[3] ?? match[1], match[4]) !== due.slice(5)) continue;
    const opens = lastOccurrence(monthDay(match[1], match[2]), due);
    if (opens !== due && daysUntil(due, opens) <= 200) return opens;
  }
  return null;
}

export interface WindowRead {
  /** open: something says applications are being taken now; closed: something says not yet; unknown: nothing says. */
  state: 'open' | 'closed' | 'unknown';
  /** When it opens, when that is known and still ahead. */
  opens: string | null;
}

export function applicationWindow(grant: Dated, today: string): WindowRead {
  const info = deadlineInfo(grant, today);
  if (info.deadline_kind === 'passed') return { state: 'closed', opens: null };
  if (info.deadline_kind === 'rolling') return { state: 'open', opens: null };
  if (grant.federal?.forecast) return { state: 'unknown', opens: null };
  if (info.deadline_kind === 'estimated' && info.next_deadline) {
    const opens = yearlyOpening(grant, info.next_deadline);
    if (opens) return opens <= today ? { state: 'open', opens: null } : { state: 'closed', opens };
    if (grant.status !== 'OPEN') return { state: 'unknown', opens: null };
    // OPEN was true when someone last looked. If the yearly date has come around since, that round is over.
    const previous = lastOccurrence(info.next_deadline.slice(5), addDaysIso(today, -1));
    const checked = asString(grant.last_verified);
    return checked && checked <= previous ? { state: 'unknown', opens: null } : { state: 'open', opens: null };
  }
  if (grant.status === 'OPEN') return { state: 'open', opens: null };
  if (info.deadline_kind === 'fixed' && info.next_deadline) {
    const notes = asString(grant.deadline_notes).slice(0, 2000);
    const ahead = [...notes.matchAll(FIXED_OPENING)].map((match) => `${match[3]}-${monthDay(match[1], match[2])}`).filter((iso) => iso <= (info.next_deadline ?? '')).sort();
    const opens = ahead[ahead.length - 1] ?? openingBeside(notes, info.next_deadline);
    if (opens && opens > today) return { state: 'closed', opens };
    return { state: 'open', opens: null };
  }
  return { state: 'unknown', opens: null };
}

// -----------------------------------------------------------------------------
// What kind of help it is
// -----------------------------------------------------------------------------

/** institution: cash to the school or parish; individual: teachers or families; in_kind: goods or discounts; service: run by a district or diocese. */
export function awardTypeOf(grant: Pick<Grant, 'amount' | 'applicants' | 'grant_name'> & Partial<Pick<Grant, 'eligibility_notes' | 'deadline_notes'>>): 'institution' | 'individual' | 'in_kind' | 'service' {
  const applicants = Array.isArray(grant.applicants) ? grant.applicants : [];
  const name = asString(grant.grant_name);
  const amount = asString(grant.amount);
  const notes = asString(grant.eligibility_notes);
  if (/\bequitable services\b/i.test(name) || /\bservices, not cash\b/i.test(notes)) return 'service';
  if (applicants.length && applicants.every((kind) => kind === 'diocese')) return 'service';
  if (applicants.length && applicants.every((kind) => kind === 'teacher' || kind === 'family')) return 'individual';
  if (applicants.includes('family') && /\bscholarship|\btuition support\b/i.test(`${name} ${amount}`)) return 'individual';
  if (/^(?:free\b|discounts?\b|in-kind\b|donated\b)|\bplayspace built\b/i.test(amount)) return 'in_kind';
  return 'institution';
}
