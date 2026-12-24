'use client';

import { useState } from 'react';

import { linkClass } from '@/components/workspace/extras';
import { useMayLeave } from '@/components/workspace/hooks';
import { workspace, type Applicant, type Project, type ProjectTemplate, type ProjectView } from '@/lib/workspaceApi';
import { ErrorNote, useLoad } from '@/components/workspace/ui';
import { ProjectForm } from './ProjectForm';

const BLANK = {
  id: '', schema: 1, version: 0, created_at: '', updated_at: '', history: [],
  name: '', applicant_id: null, description: '', tags: [], purpose: 'unknown', beneficiaries: null, need: null, outcomes: null, total_cost_cents: null,
  committed: [], start_date: null, end_date: null, readiness: 'idea', owner_role: null, status: 'active', notes: null,
} satisfies Project;

export function NewProject({ applicants, onCreated, onCancel }: { applicants: Applicant[]; onCreated: (project: ProjectView) => void; onCancel: () => void }) {
  const { data: templates, error, reload } = useLoad(workspace.projectTemplates);
  const [template, setTemplate] = useState<ProjectTemplate | 'blank' | null>(null);

  if (!template) {
    const tile = 'text-left rounded-lg border border-[var(--card-border)] px-4 py-3 text-sm hover:border-[var(--primary)] hover:bg-[var(--secondary)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
    return (
      <>
        <p className="text-sm text-[var(--muted)] mb-3">Pick a starting point. It fills in topics and lists the questions funders ask. You can change everything.</p>
        <ErrorNote message={error && `The starting points could not be loaded. You can still use a blank project. ${error}`} onRetry={reload} />
        <div className="grid sm:grid-cols-2 gap-2">
          {templates?.map((entry) => (
            <button key={entry.id} type="button" className={tile} onClick={() => setTemplate(entry)}>
              <span className="block font-medium">{entry.name}</span>
              <span className="block text-[var(--muted)]">{entry.description}</span>
            </button>
          ))}
          <button type="button" className={tile} onClick={() => setTemplate('blank')}>
            <span className="block font-medium">Blank project</span>
            <span className="block text-[var(--muted)]">Start from nothing</span>
          </button>
        </div>
      </>
    );
  }

  const chosen = template === 'blank' ? null : template;
  const only = applicants.length === 1 ? applicants[0].id : null;
  const start: Project = { ...BLANK, applicant_id: only, ...(chosen && { name: chosen.name, description: chosen.description, tags: chosen.tags, purpose: chosen.purpose }) };
  return (
    <>
      <PickAgain onPick={() => setTemplate(null)} />
      <ProjectForm
        project={start}
        applicants={applicants}
        prompts={chosen?.prompts}
        submitLabel="Create project"
        // Everything on screen is saved, not just what was changed: the template filled part of it in.
        save={async (changes) => {
          const { name, description, applicant_id, tags, purpose } = start;
          const rest = { ...changes };
          delete rest.version;
          onCreated(await workspace.projects.create({ name, description, applicant_id, tags, purpose, ...rest }));
        }}
        latest={async () => null}
        onCancel={onCancel}
      />
    </>
  );
}

function PickAgain({ onPick }: { onPick: () => void }) {
  const mayLeave = useMayLeave();
  return <button type="button" className={`mb-4 text-sm ${linkClass}`} onClick={() => mayLeave() && onPick()}>Pick a different starting point</button>;
}
