'use client';

import { X } from 'lucide-react';
import { useState } from 'react';

import { DraftNotice } from '@/components/workspace/extras';
import { useDraft, useFocusBack } from '@/components/workspace/hooks';
import { PROJECT_STATUS, PURPOSES, READINESS, TAGS, tagLabel } from '@/components/workspace/labels';
import { Button, Field, MoneyInput, Select, TextArea, TextInput } from '@/components/workspace/ui';
import type { Applicant, Project } from '@/lib/workspaceApi';

const LABELS: Record<string, string> = {
  name: 'Name', applicant_id: 'Who applies', description: 'What the money pays for', tags: 'Topics', purpose: 'Use of the money', beneficiaries: 'Who benefits', need: 'The need',
  outcomes: 'How you will measure results', total_cost_cents: 'Total cost', start_date: 'Start date', end_date: 'End date', readiness: 'Readiness', owner_role: 'Owner', status: 'Status', notes: 'Notes',
};
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

/** Create or edit a project. Saves only what changed. */
export function ProjectForm({ project, applicants, prompts, submitLabel, save, latest, onCancel }: {
  project: Project;
  applicants: Applicant[];
  /** Questions from the template, to answer in any of the boxes. */
  prompts?: string[];
  submitLabel: string;
  save: (changes: Partial<Project>) => Promise<unknown>;
  latest: () => Promise<Project | null>;
  onCancel: () => void;
}) {
  const form = useDraft<Project>(project, save, latest);
  useFocusBack();
  const { values, set } = form;
  const [problem, setProblem] = useState<string | null>(null);
  const text = (key: 'beneficiaries' | 'need' | 'outcomes' | 'owner_role' | 'notes') => ({
    label: LABELS[key],
    value: values[key] ?? '',
    onChange: (event: { target: { value: string } }) => set(key, event.target.value || null),
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const wrong = !values.name.trim() ? 'Give the project a name.'
      : form.invalid.has('total_cost_cents') ? 'The total cost is not a dollar amount. Fix it or clear it.'
      : values.start_date && values.end_date && values.end_date < values.start_date ? 'The end date is before the start date.'
      : null;
    setProblem(wrong);
    if (!wrong) void form.submit();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <DraftNotice form={problem ? { ...form, error: problem, conflict: false } : form} labels={LABELS} />
      {prompts && prompts.length > 0 && (
        <div className="rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm">
          <p className="font-medium">Questions a funder will ask</p>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">{prompts.map((prompt) => <li key={prompt}>{prompt}</li>)}</ul>
        </div>
      )}
      <TextInput label="Name" required maxLength={200} value={values.name} onChange={(event) => set('name', event.target.value)} />
      <TextArea label="What the money pays for" rows={3} maxLength={10000} value={values.description} onChange={(event) => set('description', event.target.value)} />
      <div className="grid sm:grid-cols-2 gap-4">
        <Select label="Who applies" hint="Funders check the applicant's tax status and location." value={values.applicant_id ?? ''} onChange={(event) => set('applicant_id', event.target.value || null)}
          options={[{ value: '', label: 'Not chosen yet' }, ...applicants.map((applicant) => ({ value: applicant.id, label: applicant.name }))]} />
        <Select label="Use of the money" hint="Some funders can't pay for worship or religious instruction." value={values.purpose} onChange={(event) => set('purpose', event.target.value as Project['purpose'])} options={options(PURPOSES)} />
        <MoneyInput key={form.version} label="Total cost" hint="Everything it takes, before any grants. Leave it empty if you don't know." cents={values.total_cost_cents} onCents={(cents) => set('total_cost_cents', cents)} />
        <Select label="Readiness" hint="Funders prefer projects that are approved and ready to start." value={values.readiness} onChange={(event) => set('readiness', event.target.value as Project['readiness'])} options={options(READINESS)} />
      </div>
      <Tags tags={values.tags} onChange={(tags) => set('tags', tags)} />
      <details className="rounded-lg border border-[var(--card-border)] px-4 py-3" open={project.id !== '' || undefined}>
        <summary className="cursor-pointer text-sm font-medium rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]">For the application: who benefits, the need, results, dates</summary>
        <div className="mt-4 space-y-4">
          <TextArea rows={2} hint="Totals and descriptions only. No student or donor names." maxLength={5000} {...text('beneficiaries')} />
          <TextArea rows={3} hint="What is the problem today, and how do you know?" maxLength={10000} {...text('need')} />
          <TextArea rows={3} hint="What will you count or compare to show it worked?" maxLength={10000} {...text('outcomes')} />
          <div className="grid sm:grid-cols-2 gap-4">
            <TextInput label="Start date" type="date" value={values.start_date ?? ''} onChange={(event) => set('start_date', event.target.value || null)} />
            <TextInput label="End date" type="date" value={values.end_date ?? ''} onChange={(event) => set('end_date', event.target.value || null)} />
            <TextInput hint="A role, like Principal. Not a name." maxLength={100} {...text('owner_role')} />
            {project.id !== '' && <Select label="Status" value={values.status} onChange={(event) => set('status', event.target.value as Project['status'])} options={options(PROJECT_STATUS)} />}
          </div>
          <TextArea rows={2} maxLength={10000} {...text('notes')} />
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={form.busy} disabled={form.conflict || (project.id !== '' && !form.dirty)}>{submitLabel}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function Tags({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  return (
    <div>
      <Field label="Topics" hint="Grants are lined up with the project through these. Pick the ones that really fit.">
        {(props) => (
          <select {...props} className="input" value="" onChange={(event) => event.target.value && onChange([...tags, event.target.value])}>
            <option value="">Add a topic...</option>
            {TAGS.filter((tag) => !tags.includes(tag)).map((tag) => <option key={tag} value={tag}>{tagLabel(tag)}</option>)}
          </select>
        )}
      </Field>
      {tags.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <li key={tag} className="info-chip muted !pr-1">
              {tagLabel(tag)}
              <button type="button" aria-label={`Remove ${tagLabel(tag)}`} onClick={() => onChange(tags.filter((entry) => entry !== tag))} className="tap p-1 rounded hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]">
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
