'use client';

import { useState } from 'react';

import { linkClass } from '@/components/workspace/extras';
import { workspace, type Applicant, type Project, type ProjectView } from '@/lib/workspaceApi';
import { ProjectForm } from './ProjectForm';
import { TEMPLATES, type Template } from './templates';

const BLANK = {
  id: '', schema: 1, version: 0, created_at: '', updated_at: '', history: [],
  name: '', applicant_id: null, description: '', tags: [], purpose: 'unknown', beneficiaries: null, need: null, outcomes: null, total_cost_cents: null,
  committed: [], start_date: null, end_date: null, readiness: 'idea', owner_role: null, status: 'active', notes: null,
} satisfies Project;

export function NewProject({ applicants, onCreated, onCancel }: { applicants: Applicant[]; onCreated: (project: ProjectView) => void; onCancel: () => void }) {
  const [template, setTemplate] = useState<Template | 'blank' | null>(null);

  if (!template) {
    const tile = 'text-left rounded-lg border border-[var(--card-border)] px-4 py-3 text-sm hover:border-[var(--primary)] hover:bg-[var(--secondary)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
    return (
      <>
        <p className="text-sm text-[var(--muted)] mb-3">Pick a starting point. It fills in topics and shows the questions funders ask. You can change everything.</p>
        <div className="grid sm:grid-cols-2 gap-2">
          {TEMPLATES.map((entry) => (
            <button key={entry.id} type="button" className={tile} onClick={() => setTemplate(entry)}>
              <span className="block font-medium">{entry.name}</span>
              <span className="block text-[var(--muted)]">{entry.about}</span>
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
  const start: Project = { ...BLANK, applicant_id: only, ...(chosen && { name: chosen.name, tags: chosen.tags, purpose: chosen.purpose }) };
  return (
    <>
      <button type="button" className={`mb-4 text-sm ${linkClass}`} onClick={() => setTemplate(null)}>Pick a different starting point</button>
      <ProjectForm
        project={start}
        applicants={applicants}
        prompts={chosen}
        submitLabel="Create project"
        // Everything on screen is saved, not just what was changed: the template filled part of it in.
        save={async (changes) => {
          const { name, applicant_id, tags, purpose } = start;
          const rest = { ...changes };
          delete rest.version;
          onCreated(await workspace.projects.create({ name, applicant_id, tags, purpose, ...rest }));
        }}
        latest={async () => null}
        onCancel={onCancel}
      />
    </>
  );
}
