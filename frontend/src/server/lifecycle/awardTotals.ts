/**
 * The arithmetic of an award, in whole cents. Pure: same award and same day, same answer.
 *
 * Awarded, received, spent and remaining never stand in for one another: a promise isn't cash, a
 * partial payment counts only what arrived, and matching funds never use up the award.
 */
import { todayIso } from '../deadlines';
import { formatCents, readableDay } from './money';
import type { Award, AwardExpense, AwardPayment, AwardReport, AwardTotals, AwardView } from './types';

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** What is still to come on a payment. */
export const paymentShort = (payment: AwardPayment) => Math.max(0, payment.expected_cents - (payment.received_cents ?? 0));
/** No more money is due on an award that is closed, declined or ended early. */
const unpaid = (award: Award) => settled(award) || award.status === 'terminated';
/** Closed and declined awards expect nothing more. */
const settled = (award: Award) => award.status === 'closed' || award.status === 'declined';
export const unmetConditions = (award: Award) => award.conditions.filter((condition) => !condition.met);

export function overduePayments(award: Award, today = todayIso()): AwardPayment[] {
  if (unpaid(award)) return [];
  return award.payments.filter((payment) => payment.expected_on !== null && payment.expected_on <= today && paymentShort(payment) > 0);
}

export function overdueReports(award: Award, today = todayIso()): AwardReport[] {
  if (settled(award)) return [];
  return award.reports.filter((report) => report.status !== 'submitted' && report.due_date !== null && report.due_date < today);
}

export function expensesOutsideTerm(award: Award): AwardExpense[] {
  return award.expenses.filter(
    (expense) => (award.term_start !== null && expense.spent_on < award.term_start) || (award.term_end !== null && expense.spent_on > award.term_end),
  );
}

export function awardTotals(award: Award, today = todayIso()): AwardTotals {
  const grantFund = award.expenses.filter((expense) => expense.fund === 'grant');
  const received = sum(award.payments.map((payment) => payment.received_cents ?? 0));
  const spent = sum(grantFund.map((expense) => expense.amount_cents));
  const matched = sum(award.expenses.filter((expense) => expense.fund === 'match').map((expense) => expense.amount_cents));
  const late = overduePayments(award, today);
  const awarded = award.awarded_cents;

  const known = new Set(award.budget.map((line) => line.id));
  const by_line: AwardTotals['by_line'] = award.budget.map((line) => {
    const used = sum(grantFund.filter((expense) => expense.budget_line_id === line.id).map((expense) => expense.amount_cents));
    return { budget_line_id: line.id, category: line.category, approved_cents: line.approved_cents, spent_cents: used, variance_cents: line.approved_cents - used };
  });
  const loose = grantFund.filter((expense) => expense.budget_line_id === null || !known.has(expense.budget_line_id));
  if (loose.length) {
    by_line.push({ budget_line_id: null, category: 'Not tied to a budget line', approved_cents: null, spent_cents: sum(loose.map((expense) => expense.amount_cents)), variance_cents: null });
  }

  const warnings: string[] = [];
  for (const line of by_line) {
    if (line.variance_cents !== null && line.variance_cents < 0) {
      warnings.push(`${line.category} is overspent by ${formatCents(-line.variance_cents)}: ${formatCents(line.spent_cents)} spent of ${formatCents(line.approved_cents)} approved.`);
    }
  }
  if (loose.length && award.budget.length) warnings.push(`${plural(loose.length, 'expense')} (${formatCents(by_line[by_line.length - 1].spent_cents)}) not tied to a budget line.`);
  if (awarded === null) {
    if (spent > 0) warnings.push("The award amount isn't recorded, so what is left can't be worked out. Add it from the award letter.");
  } else {
    if (spent > awarded) warnings.push(`Spending is ${formatCents(spent - awarded)} over the award: ${formatCents(spent)} spent of ${formatCents(awarded)} awarded.`);
    if (received > awarded) warnings.push(`${formatCents(received)} received is more than the ${formatCents(awarded)} awarded. Check the payments and the award amount.`);
    const planned = sum(award.budget.map((line) => line.approved_cents));
    if (award.budget.length && planned !== awarded) {
      warnings.push(`The budget lines add up to ${formatCents(planned)}, not the ${formatCents(awarded)} awarded.`);
    }
  }
  if (spent > received) warnings.push(`Spending is ${formatCents(spent - received)} ahead of the cash received.`);

  const outside = expensesOutsideTerm(award);
  if (outside.length) {
    warnings.push(`${plural(outside.length, 'expense')} (${formatCents(sum(outside.map((expense) => expense.amount_cents)))}) dated outside the grant term. The funder may not allow ${outside.length === 1 ? 'it' : 'them'}.`);
  }
  const open = award.expenses.filter((expense) => !expense.reconciled);
  if (open.length) {
    warnings.push(`${plural(open.length, 'expense')} (${formatCents(sum(open.map((expense) => expense.amount_cents)))}) not yet checked against your accounting records.`);
  }
  if (!settled(award)) {
    if (award.match_required_cents !== null && matched < award.match_required_cents) {
      warnings.push(`Matching funds are ${formatCents(award.match_required_cents - matched)} short: ${formatCents(matched)} recorded of ${formatCents(award.match_required_cents)} required.`);
    }
    for (const payment of late) warnings.push(`Payment "${payment.label}" was expected by ${readableDay(payment.expected_on)} and ${formatCents(paymentShort(payment))} hasn't arrived.`);
    for (const report of overdueReports(award, today)) warnings.push(`Report "${report.title}" was due ${readableDay(report.due_date)} and isn't marked submitted.`);
    for (const condition of unmetConditions(award)) warnings.push(`Condition not met yet: ${condition.text}`);
  }

  return {
    awarded_cents: awarded,
    received_cents: received,
    overdue_cents: sum(late.map(paymentShort)),
    spent_cents: spent,
    remaining_cents: awarded === null ? null : awarded - spent,
    cash_on_hand_cents: received - spent,
    match_required_cents: award.match_required_cents,
    match_recorded_cents: matched,
    by_line,
    warnings,
  };
}

export const awardView = (award: Award, today = todayIso()): AwardView => ({ ...award, totals: awardTotals(award, today) });

/** What still stands in the way of closing, in plain words. Empty when nothing does. */
export function openItems(award: Award): string[] {
  const totals = awardTotals(award);
  const items: string[] = [];
  for (const report of award.reports) if (report.status !== 'submitted') items.push(`report "${report.title}" isn't submitted`);
  for (const payment of award.payments) if (paymentShort(payment) > 0) items.push(`${formatCents(paymentShort(payment))} of payment "${payment.label}" hasn't arrived`);
  for (const condition of unmetConditions(award)) items.push(`condition not met: ${condition.text.slice(0, 160)}`);
  for (const amendment of award.amendments) if (amendment.status === 'requested') items.push(`amendment waiting for a decision: ${amendment.description.slice(0, 160)}`);
  const open = award.expenses.filter((expense) => !expense.reconciled).length;
  if (open) items.push(`${plural(open, 'expense')} not checked against your accounting records`);
  if (totals.match_required_cents !== null && totals.match_recorded_cents < totals.match_required_cents) {
    items.push(`${formatCents(totals.match_required_cents - totals.match_recorded_cents)} of required matching funds isn't recorded`);
  }
  if (totals.cash_on_hand_cents > 0) items.push(`${formatCents(totals.cash_on_hand_cents)} received hasn't been spent`);
  if (totals.cash_on_hand_cents < 0) items.push(`${formatCents(-totals.cash_on_hand_cents)} spent hasn't been paid by the funder`);
  return items;
}
