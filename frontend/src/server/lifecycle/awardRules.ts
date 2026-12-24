/** What an award may become, what may change when, and the checks every saved award passes. */
import { HttpError } from '../errors';
import { LIMITS, tooMany } from './awardFields';
import { unmetConditions } from './awardTotals';
import type { Award, AwardAmendment, AwardStatus } from './types';

/** The moves a person can make from each status. Closing has its own step (closeAward). */
export const NEXT: Record<AwardStatus, AwardStatus[]> = {
  pending: ['conditional', 'active', 'declined'],
  conditional: ['active', 'pending', 'declined', 'terminated'],
  active: ['reporting', 'conditional', 'pending', 'terminated'],
  reporting: ['active', 'terminated'],
  terminated: ['active', 'reporting'],
  declined: ['pending'],
  closed: ['reporting'],
};

const WORD: Record<AwardStatus, string> = {
  pending: 'waiting for a decision', conditional: 'awarded with conditions', active: 'active', reporting: 'in reporting', closed: 'closed', declined: 'declined', terminated: 'ended early',
};

const list = (items: string[]) => items.map((item) => `"${item.slice(0, 160)}"`).join('; ');

/** Active means nothing is left to satisfy: names what still is. */
export function assertConditionsMet(award: Award): void {
  const unmet = unmetConditions(award);
  if (award.status === 'active' && unmet.length) {
    throw new HttpError(409, `${unmet.length === 1 ? 'A condition is' : `${unmet.length} conditions are`} not met yet: ${list(unmet.map((item) => item.text))}. Mark ${unmet.length === 1 ? 'it' : 'them'} met, or keep it at "Awarded with conditions".`, undefined, `${unmet.length} condition(s) not met`);
  }
}

export function assertMove(from: AwardStatus, to: AwardStatus): void {
  if (NEXT[from].includes(to)) return;
  if (to === 'closed') {
    throw new HttpError(409, from === 'pending' || from === 'conditional' || from === 'declined'
      ? `An award that is ${WORD[from]} can't be closed. Mark it active first, or declined if the funder said no.`
      : 'Use "Close award" to close this. It checks what is still open first.');
  }
  throw new HttpError(409, `An award that is ${WORD[from]} can't become ${WORD[to]}. It can become: ${NEXT[from].map((status) => WORD[status]).join(', ')}.`);
}

export function assertNotClosed(award: Award): void {
  if (award.status === 'closed') throw new HttpError(409, 'This award is closed, so its terms, money and reports are locked. Reopen it (set the status to "reporting") to make a change.');
}

/** Every saved award passes these, whichever call changed it. */
export function assertSound(award: Award): void {
  if (award.term_start && award.term_end && award.term_end < award.term_start) {
    throw new HttpError(422, `The grant term ends (${award.term_end}) before it starts (${award.term_start}). Fix one of the dates.`);
  }
  if (award.status === 'pending' || award.status === 'declined') {
    const received = award.payments.some((payment) => (payment.received_cents ?? 0) > 0);
    if (received || award.expenses.length) {
      throw new HttpError(409, `This award is ${WORD[award.status]}, so it can't have ${received ? 'money received' : 'expenses'}. Mark it active or conditional first.`);
    }
  }
  const lines = new Set(award.budget.map((line) => line.id));
  const orphan = award.expenses.find((expense) => expense.budget_line_id !== null && !lines.has(expense.budget_line_id));
  if (orphan) throw new HttpError(422, `The expense "${orphan.description}" isn't tied to a line in this budget. Move it to another budget line first.`, undefined, 'an expense has no budget line');
  for (const key of Object.keys(LIMITS) as Array<keyof typeof LIMITS>) if (award[key].length > LIMITS[key]) throw tooMany(key);
}

/** Approve or deny a requested amendment. Approval applies the new terms and keeps the old ones, in one save. */
export function decideAmendment(award: Award, amendment: AwardAmendment, status: 'approved' | 'denied', decidedOn: string): Award {
  const swap = (next: AwardAmendment) => award.amendments.map((item) => (item.id === amendment.id ? next : item));
  if (status === 'denied') return { ...award, amendments: swap({ ...amendment, status, decided_on: decidedOn }) };
  const previous = Object.fromEntries(Object.keys(amendment.changes).map((key) => [key, award[key as keyof AwardAmendment['changes']]])) as AwardAmendment['changes'];
  return { ...award, ...amendment.changes, amendments: swap({ ...amendment, status, decided_on: decidedOn, previous }) };
}
