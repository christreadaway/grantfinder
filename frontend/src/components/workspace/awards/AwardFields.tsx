'use client';

/** The award form: used to type one in, to edit one, and to review what was read from a letter. */
import { useState, type ReactNode } from 'react';

import { workspace, type Applicant, type Award, type AwardStatus, type ProjectView } from '@/lib/workspaceApi';
import { MoneyInput, Select, TextArea, TextInput } from '../ui';
import { NEXT_STATUSES, STATUSES } from './labels';

const TEXT = ['title', 'funder', 'external_id', 'purpose', 'owner_role', 'notes', 'decision_on', 'term_start', 'term_end', 'renewal_on'] as const;
const MONEY = ['requested_cents', 'awarded_cents', 'match_required_cents'] as const;

type TextKey = (typeof TEXT)[number];
type MoneyKey = (typeof MONEY)[number];
/** An amount is undefined while what is typed isn't an amount, so it can never be saved as a blank. */
export type AwardValues = Record<TextKey, string> & Record<MoneyKey, number | null | undefined> & { status: AwardStatus; project_id: string; applicant_id: string };

export function valuesOf(award: Partial<Award>): AwardValues {
  return {
    ...(Object.fromEntries(TEXT.map((key) => [key, award[key] ?? ''])) as Record<TextKey, string>),
    ...(Object.fromEntries(MONEY.map((key) => [key, award[key] ?? null])) as Record<MoneyKey, number | null>),
    status: award.status ?? 'active',
    project_id: award.project_id ?? '',
    applicant_id: award.applicant_id ?? '',
  };
}

/** Only what differs from `saved`, ready to send: emptied text goes out as null. */
export function changedFields(values: AwardValues, saved: AwardValues): Partial<Award> {
  return Object.fromEntries(
    (Object.keys(values) as Array<keyof AwardValues>)
      .filter((key) => values[key] !== saved[key])
      .map((key) => {
        const value = values[key];
        return [key, typeof value === 'string' ? value.trim() || null : value];
      }),
  );
}

export function problemWith(values: AwardValues): string | null {
  if (!values.title.trim()) return 'Give the award a name, like "Reading Program Grant".';
  if (!values.funder.trim()) return 'Enter the funder.';
  if (MONEY.some((key) => values[key] === undefined)) return 'One of the amounts is not a dollar amount. Fix it, or clear it if you do not know it.';
  if (values.term_start && values.term_end && values.term_end < values.term_start) return 'The grant term ends before it starts. Check the two dates.';
  return null;
}

export interface FormChoices {
  projects: Array<Pick<ProjectView, 'id' | 'name'>>;
  applicants: Array<Pick<Applicant, 'id' | 'name'>>;
}

export async function loadChoices(): Promise<FormChoices> {
  const [projects, applicants] = await Promise.all([
    workspace.projects.list().catch(() => [] as ProjectView[]),
    workspace.applicants.list().catch(() => [] as Applicant[]),
  ]);
  return { projects, applicants };
}

/** The words a proposed value was read from, shown under its field. */
function Quote({ text }: { text?: string }) {
  if (!text) return null;
  return <span className="block border-l-2 border-[var(--card-border)] pl-2 mt-1">In the letter: &ldquo;{text}&rdquo;</span>;
}

const withCurrent = (options: Array<{ value: string; label: string }>, current: string, none: string) => [
  { value: '', label: none },
  ...(current && !options.some((option) => option.value === current) ? [{ value: current, label: 'Linked record (not in the list right now)' }] : []),
  ...options,
];

export function AwardFields({ values, onChange, saved, choices, quotes = {} }: {
  values: AwardValues; onChange: (patch: Partial<AwardValues>) => void; /** The stored values, when editing. */ saved?: AwardValues; choices: FormChoices | null; quotes?: Record<string, string>;
}) {
  const [more, setMore] = useState(Boolean(saved) || Object.keys(quotes).some((key) => ['requested_cents', 'match_required_cents', 'decision_on', 'renewal_on'].includes(key)));
  const hint = (key: string, text?: string): ReactNode => (text || quotes[key] ? <>{text}<Quote text={quotes[key]} /></> : undefined);
  const text = (key: TextKey, label: string, options: { hint?: string; type?: string; max?: number; placeholder?: string } = {}) => (
    <TextInput label={label} type={options.type} maxLength={options.type ? undefined : options.max ?? 300} placeholder={options.placeholder} hint={hint(key, options.hint)} value={values[key]} onChange={(event) => onChange({ [key]: event.target.value })} />
  );
  // Keyed by the stored amount: loading a newer version refreshes the box, typing never does.
  const money = (key: MoneyKey, label: string, help?: string) => (
    <MoneyInput key={`${key}:${saved?.[key]}`} label={label} hint={hint(key, help)} cents={values[key] ?? null} onCents={(cents) => onChange({ [key]: cents })} />
  );
  const links = (
    <div className="grid sm:grid-cols-2 gap-4">
      <Select label="Project" value={values.project_id} options={withCurrent((choices?.projects ?? []).map((item) => ({ value: item.id, label: item.name })), values.project_id, 'Not linked')} onChange={(event) => onChange({ project_id: event.target.value })} />
      <Select label="Who holds the grant" value={values.applicant_id} options={withCurrent((choices?.applicants ?? []).map((item) => ({ value: item.id, label: item.name })), values.applicant_id, 'Not recorded')} onChange={(event) => onChange({ applicant_id: event.target.value })} />
    </div>
  );
  const notes = <TextArea label="Notes" rows={2} maxLength={20000} hint="Leave out names of students, donors and staff" value={values.notes} onChange={(event) => onChange({ notes: event.target.value })} />;
  if (saved?.status === 'closed') {
    return (
      <>
        <p className="text-sm text-[var(--muted)]">This award is closed, so its terms, money and reports are locked. Reopen it to change them.</p>
        <div className="grid sm:grid-cols-2 gap-4">{text('owner_role', 'Owner', { hint: 'A role, like Business manager', max: 200 })}{text('renewal_on', 'Renewal date', { type: 'date', hint: 'When to ask again' })}</div>
        {links}
        {notes}
      </>
    );
  }
  const statuses = saved ? [saved.status, ...NEXT_STATUSES[saved.status]] : (Object.keys(STATUSES) as AwardStatus[]).filter((status) => status !== 'terminated' && status !== 'closed');
  return (
    <>
      <div className="grid sm:grid-cols-2 gap-4">
        {text('title', 'Award name')}
        {text('funder', 'Funder')}
        <Select label="Status" hint={hint('status')} value={values.status} options={statuses.map((value) => ({ value, label: STATUSES[value].label }))} onChange={(event) => onChange({ status: event.target.value as AwardStatus })} />
        {text('external_id', 'Award or agreement number', { hint: 'If the funder gave one', max: 200 })}
      </div>
      <div className="grid sm:grid-cols-3 gap-4">
        {money('awarded_cents', 'Amount awarded', 'Leave empty if unknown')}
        {text('term_start', 'Term starts', { type: 'date' })}
        {text('term_end', 'Term ends', { type: 'date' })}
      </div>
      <TextArea label="What the money is for" rows={3} maxLength={5000} hint={hint('purpose', 'Use the funder\'s own words where you can')} value={values.purpose} onChange={(event) => onChange({ purpose: event.target.value })} />
      {more ? (
        <>
          <div className="grid sm:grid-cols-3 gap-4">
            {money('requested_cents', 'Amount requested')}
            {money('match_required_cents', 'Matching funds required')}
            {text('decision_on', 'Decision date', { type: 'date' })}
            {text('renewal_on', 'Renewal date', { type: 'date', hint: 'When to ask again' })}
            {text('owner_role', 'Owner', { hint: 'A role, like Business manager', max: 200 })}
          </div>
          {links}
          {notes}
        </>
      ) : (
        <button type="button" className="text-sm underline underline-offset-2 rounded focus-visible:outline-2 focus-visible:outline-[var(--primary)]" aria-expanded={false} onClick={() => setMore(true)}>More: amount requested, match, project, owner, notes</button>
      )}
    </>
  );
}
