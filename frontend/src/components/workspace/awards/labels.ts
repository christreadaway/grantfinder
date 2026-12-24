/** Plain names and small rules for awards. The status moves mirror server/lifecycle/awardRules.ts, which has the last word. */
import type { Award, AwardPayment, AwardReport, AwardStatus } from '@/lib/workspaceApi';
import type { Tone } from '../ui';

export const STATUSES: Record<AwardStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting for a decision', tone: 'muted' },
  conditional: { label: 'Awarded with conditions', tone: 'caution' },
  active: { label: 'Active', tone: 'good' },
  reporting: { label: 'Reporting', tone: 'good' },
  closed: { label: 'Closed', tone: 'muted' },
  declined: { label: 'Declined', tone: 'muted' },
  terminated: { label: 'Ended early', tone: 'muted' },
};

export const NEXT_STATUSES: Record<AwardStatus, AwardStatus[]> = {
  pending: ['conditional', 'active', 'declined'],
  conditional: ['active', 'pending', 'declined', 'terminated'],
  active: ['reporting', 'conditional', 'pending', 'terminated'],
  reporting: ['active', 'terminated'],
  terminated: ['active', 'reporting'],
  declined: ['pending'],
  closed: ['reporting'],
};

export const REPORT_KINDS: Record<AwardReport['kind'], string> = { progress: 'Progress report', financial: 'Financial report', final: 'Final report', other: 'Other report' };
export const REPORT_STATUSES: Record<AwardReport['status'], { label: string; tone: Tone }> = {
  not_started: { label: 'Not started', tone: 'muted' },
  drafting: { label: 'Drafting', tone: 'caution' },
  approved: { label: 'Approved, not submitted', tone: 'good' },
  submitted: { label: 'Submitted', tone: 'good' },
};

export const isOver = (award: Award) => award.status === 'closed' || award.status === 'declined' || award.status === 'terminated';
export const owed = (payment: AwardPayment) => Math.max(0, payment.expected_cents - (payment.received_cents ?? 0));

/** Soonest first; undated ones last. */
export const byDate = <T,>(date: (item: T) => string | null) => (a: T, b: T) => (date(a) ?? '9999').localeCompare(date(b) ?? '9999');

export const nextReport = (award: Award): AwardReport | null =>
  award.status === 'closed' || award.status === 'declined' ? null : award.reports.filter((report) => report.status !== 'submitted').sort(byDate((report) => report.due_date))[0] ?? null;
export const nextPayment = (award: Award): AwardPayment | null =>
  award.status === 'closed' || award.status === 'declined' ? null : award.payments.filter((payment) => owed(payment) > 0).sort(byDate((payment) => payment.expected_on))[0] ?? null;
