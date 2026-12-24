'use client';

import Link from 'next/link';
import { useState } from 'react';

import { linkClass } from '@/components/workspace/extras';
import { useFocusBack } from '@/components/workspace/hooks';
import { Button, ErrorNote, Select, useAction } from '@/components/workspace/ui';
import { workspace, type Applicant, type OpportunityRow, type ProjectView } from '@/lib/workspaceApi';

export interface Loaded<T> {
  data: T[] | null;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
}

/** One pursuit is one grant, one applicant and one project. Starting the same one twice opens the first. */
export function StartPursuit({ row, projects, applicants, project, onStarted, onCancel }: {
  row: OpportunityRow;
  projects: Loaded<ProjectView>;
  applicants: Loaded<Applicant>;
  project: string;
  onStarted: () => Promise<void>;
  onCancel: () => void;
}) {
  const active = (projects.data ?? []).filter((entry) => entry.status !== 'archived');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [applicantId, setApplicantId] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  useFocusBack();

  const taken = new Set(row.pursuits.map((pursuit) => pursuit.project_id));
  const suggested = [project, ...row.project_ids].find((id) => active.some((entry) => entry.id === id) && !taken.has(id)) ?? '';
  const chosenProject = projectId ?? suggested;
  const chosenApplicant = applicantId ?? (active.find((entry) => entry.id === chosenProject)?.applicant_id || row.decision.applicant_id);
  const lines = new Set(row.project_ids);
  const loadError = projects.error ?? applicants.error;

  if (loadError) return <ErrorNote message={loadError} onRetry={() => void Promise.all([projects.reload(), applicants.reload()])} />;
  if (!projects.data || !applicants.data) return <p role="status" className="mt-3 text-sm text-[var(--muted)]">Loading your projects...</p>;

  const people = applicants.data;
  return (
    <form
      className="mt-3 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] p-4 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void run('pursue', async () => {
          await workspace.pursuits.create({ grant_id: row.grant_id, project_id: chosenProject || null, applicant_id: chosenApplicant || null });
          await onStarted();
        });
      }}
    >
      <ErrorNote message={error} />
      <Select
        label="For which project?"
        value={chosenProject}
        onChange={(event) => setProjectId(event.target.value)}
        options={[{ value: '', label: 'No project yet' }, ...active.map((entry) => ({ value: entry.id, label: `${entry.name}${lines.has(entry.id) ? ' (lines up)' : ''}` }))]}
        hint={active.length === 0 ? <>You have no projects yet. <Link href="/projects" className={linkClass}>Add one</Link> so you can see what is still unfunded.</> : undefined}
      />
      <Select
        label="Who applies?"
        value={chosenApplicant}
        onChange={(event) => setApplicantId(event.target.value)}
        options={people.length ? people.map((entry) => ({ value: entry.id, label: entry.name })) : [{ value: '', label: 'Not set up yet' }]}
        hint={`Eligibility here was checked for ${row.decision.applicant_name}.`}
      />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={busy !== null}>Start the pursuit</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
