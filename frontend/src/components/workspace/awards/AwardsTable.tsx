'use client';

/** Every award in one table, with the filters a grant manager reaches for. */
import Link from 'next/link';
import { useMemo, useState } from 'react';

import type { AwardView, Project } from '@/lib/workspaceApi';
import { Button, Chip, Empty, formatCents } from '../ui';
import { Due, daysUntil, linkClass } from '../correspondence/common';
import { DataTable } from './DataTable';
import { STATUSES, isOver, nextPayment, nextReport, owed } from './labels';

const REPORT_WINDOWS = [
  { value: '', label: 'Any time' },
  { value: 'overdue', label: 'Overdue' },
  { value: '30', label: 'In the next 30 days' },
  { value: '90', label: 'In the next 90 days' },
];
const NONE = '-';

function Filter({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }> }) {
  return (
    <label className="text-sm min-w-0 flex-1 basis-[9rem] sm:max-w-56">
      <span className="block font-medium mb-1">{label}</span>
      <select className="input !py-2 !px-3" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}

const inWindow = (award: AwardView, window: string) => {
  const days = daysUntil(nextReport(award)?.due_date);
  if (!window) return true;
  if (days === null) return false;
  return window === 'overdue' ? days < 0 : days <= Number(window);
};

export function AwardsTable({ awards, projects, actions }: { awards: AwardView[]; projects: Array<Pick<Project, 'id' | 'name'>>; actions: React.ReactNode }) {
  const [status, setStatus] = useState('');
  const [funder, setFunder] = useState('');
  const [project, setProject] = useState('');
  const [due, setDue] = useState('');
  const funders = useMemo(() => [...new Set(awards.map((award) => award.funder))].sort((a, b) => a.localeCompare(b)), [awards]);

  if (awards.length === 0) {
    return (
      <Empty title="No awards yet" action={<div className="flex flex-wrap justify-center gap-2">{actions}</div>}>
        Add the grants you already have, even old ones and ones GrantFinder didn&apos;t find. Type one in, paste its award letter, or bring them all in from a spreadsheet.
      </Empty>
    );
  }

  const shown = awards.filter((award) =>
    (!status || award.status === status) && (!funder || award.funder === funder) && inWindow(award, due) &&
    (!project || (project === NONE ? !award.project_id : award.project_id === project)));
  const when = (award: AwardView) => [nextReport(award)?.due_date, nextPayment(award)?.expected_on].filter((date): date is string => Boolean(date)).sort()[0] ?? '9999';
  shown.sort((a, b) => Number(isOver(a)) - Number(isOver(b)) || when(a).localeCompare(when(b)) || a.title.localeCompare(b.title));
  const filtering = Boolean(status || funder || project || due);
  const clear = () => {
    setStatus('');
    setFunder('');
    setProject('');
    setDue('');
  };

  return (
    <>
      <div className="flex flex-wrap items-end gap-3 mb-4" role="group" aria-label="Filters">
        <Filter label="Status" value={status} onChange={setStatus} options={[{ value: '', label: 'Every status' }, ...Object.entries(STATUSES).map(([value, { label }]) => ({ value, label }))]} />
        <Filter label="Funder" value={funder} onChange={setFunder} options={[{ value: '', label: 'Every funder' }, ...funders.map((name) => ({ value: name, label: name }))]} />
        <Filter label="Project" value={project} onChange={setProject} options={[{ value: '', label: 'Every project' }, { value: NONE, label: 'Not linked to a project' }, ...projects.map((item) => ({ value: item.id, label: item.name }))]} />
        <Filter label="Report due" value={due} onChange={setDue} options={REPORT_WINDOWS} />
        <p role="status" className="text-sm text-[var(--muted)] pb-2 basis-full lg:basis-auto">{filtering ? `${shown.length} of ${awards.length} awards` : ''}</p>
      </div>
      {shown.length === 0 ? (
        <Empty title="No awards match these filters" action={<Button onClick={clear}>Clear the filters</Button>} />
      ) : (
        <div className="card !p-0 overflow-hidden">
          <DataTable label="Awards" foldAt="lg"
            columns={[
              { label: 'Award', width: 'minmax(0,2.4fr)' },
              { label: 'Status', width: 'minmax(0,1.1fr)' },
              { label: 'Awarded', width: 'minmax(0,.9fr)', right: true },
              { label: 'Received', width: 'minmax(0,.9fr)', right: true },
              { label: 'Remaining', width: 'minmax(0,.9fr)', right: true },
              { label: 'Next report', width: 'minmax(0,1.1fr)' },
              { label: 'Next payment', width: 'minmax(0,1.1fr)' },
            ]}
            rows={shown.map((award) => {
              const report = nextReport(award);
              const payment = nextPayment(award);
              return {
                key: award.id,
                cells: [
                  <div key="award" className="min-w-0">
                    <Link href={`/awards?id=${encodeURIComponent(award.id)}`} className={`${linkClass} font-medium`}>{award.title}</Link>
                    <span className="block text-[var(--muted)]">{award.funder}</span>
                  </div>,
                  <Chip key="status" tone={STATUSES[award.status]?.tone}>{STATUSES[award.status]?.label ?? award.status}</Chip>,
                  formatCents(award.totals.awarded_cents),
                  award.payments.length ? formatCents(award.totals.received_cents) : <span key="received" className="text-[var(--muted)]">None yet</span>,
                  <span key="left" className={award.totals.remaining_cents !== null && award.totals.remaining_cents < 0 ? 'text-red-700 [html:not(.light)_&]:text-red-300' : ''}>{formatCents(award.totals.remaining_cents)}</span>,
                  report ? <Due key="report" date={report.due_date} none="No due date" /> : <span key="report" className="text-[var(--muted)]">None</span>,
                  payment ? <span key="payment"><span className="block">{formatCents(owed(payment))}</span><Due date={payment.expected_on} /></span> : <span key="payment" className="text-[var(--muted)]">None</span>,
                ],
              };
            })} />
        </div>
      )}
    </>
  );
}
