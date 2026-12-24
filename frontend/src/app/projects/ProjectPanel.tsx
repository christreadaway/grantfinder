'use client';

import Link from 'next/link';
import { useState } from 'react';

import { Facts, SidePanel, linkClass } from '@/components/workspace/extras';
import { PROJECT_STATUS, PURPOSES, READINESS, READINESS_SHORT, tagLabel } from '@/components/workspace/labels';
import { Button, Chip, ErrorNote, formatCents, formatDate, useAction } from '@/components/workspace/ui';
import { workspace, type Applicant, type Project, type ProjectView, type Pursuit } from '@/lib/workspaceApi';
import { Funding } from './Funding';
import { ProjectForm } from './ProjectForm';
import { PursuitItem } from './PursuitItem';
import { TEMPLATES } from './templates';

export function ProjectPanel({ project, applicants, projects, pursuits, highlight, onClose, onProject, onPursuit, onDeleted }: {
  project: ProjectView;
  applicants: Applicant[];
  projects: ProjectView[];
  pursuits: Pursuit[];
  highlight: string;
  onClose: () => void;
  onProject: (project: ProjectView) => void;
  onPursuit: (pursuit: Pursuit) => void;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const applicant = applicants.find((entry) => entry.id === project.applicant_id);
  const latest = async (): Promise<ProjectView | null> => {
    const found = (await workspace.projects.list()).find((entry) => entry.id === project.id) ?? null;
    if (found) onProject(found);
    return found;
  };
  const save = async (changes: Partial<Project>) => onProject(await workspace.projects.update(project.id, changes));
  /** Double-counted money or a gap that can't be right yet, when the engine reports it. */
  const warnings = (project as ProjectView & { warnings?: string[] }).warnings ?? [];

  const remove = () => {
    if (!window.confirm(`Delete "${project.name}"? This can't be undone. To keep its history, set its status to Archived instead.`)) return;
    void run('delete', async () => {
      await workspace.projects.remove(project.id);
      onDeleted();
    });
  };

  return (
    <SidePanel open wide onClose={onClose} title={project.name} subtitle={applicant ? `${applicant.name} applies` : 'Nobody chosen to apply yet'} contentKey={project.id}>
      <div className="flex flex-wrap gap-2 mb-4">
        <Chip tone={project.readiness === 'ready' || project.readiness === 'approved' ? 'good' : 'muted'}>{READINESS_SHORT[project.readiness]}</Chip>
        <Chip>{PROJECT_STATUS[project.status]}</Chip>
      </div>
      <Money project={project} />
      {warnings.length > 0 && <ul className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm space-y-1">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}

      <Section title={`Pursuits (${pursuits.length})`} action={<Link href={`/opportunities?project=${encodeURIComponent(project.id)}`} className={`text-sm ${linkClass}`}>Find grants for this project</Link>}>
        {pursuits.length > 0 ? (
          <ul className="rounded-lg border border-[var(--card-border)] divide-y divide-[var(--card-border)]">
            {pursuits.map((pursuit) => <PursuitItem key={pursuit.id} pursuit={pursuit} projects={projects} applicants={applicants} highlight={pursuit.id === highlight} onSaved={onPursuit} />)}
          </ul>
        ) : (
          <p className="text-sm text-[var(--muted)]">None yet. Open a grant that lines up and choose Start a pursuit.</p>
        )}
      </Section>

      <Section title="Funding sources">
        <Funding project={project} save={save} latest={latest} />
      </Section>

      <Section title="Details" action={!editing && <Button className="!px-3 !py-1.5" onClick={() => setEditing(true)}>Edit details</Button>}>
        {editing ? (
          <>
            <ProjectForm
              project={project}
              applicants={applicants}
              prompts={TEMPLATES.find((template) => template.tags.length > 0 && template.tags.every((tag) => project.tags.includes(tag)))}
              submitLabel="Save details"
              save={async (changes) => {
                await save(changes);
                setEditing(false);
              }}
              latest={latest}
              onCancel={() => setEditing(false)}
            />
            <div className="mt-6 pt-4 border-t border-[var(--card-border)]">
              <ErrorNote message={error} />
              <Button variant="danger" busy={busy !== null} onClick={remove}>Delete this project</Button>
            </div>
          </>
        ) : (
          <Facts
            items={[
              ['Pays for', project.description || <Missing key="m" />],
              ['Use of the money', PURPOSES[project.purpose]],
              ['Topics', project.tags.length ? project.tags.map(tagLabel).join(', ') : 'None. Add some so grants can be lined up.'],
              ['Who benefits', project.beneficiaries || <Missing key="m" />],
              ['The need', project.need || <Missing key="m" />],
              ['Results', project.outcomes || <Missing key="m" />],
              ['Dates', project.start_date || project.end_date ? `${formatDate(project.start_date, 'No start')} to ${formatDate(project.end_date, 'no end date')}` : <Missing key="m" />],
              ['Readiness', READINESS[project.readiness]],
              ['Who leads it', project.owner_role || <Missing key="m" />],
              ...(project.notes ? [['Notes', project.notes] as [string, string]] : []),
            ]}
          />
        )}
      </Section>

      {project.history.length > 0 && (
        <details className="mt-6 pt-5 border-t border-[var(--card-border)] text-sm">
          <summary className="cursor-pointer font-semibold rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]">History</summary>
          <ul className="mt-3 space-y-1">
            {[...project.history].reverse().map((entry, index) => <li key={index} className="break-words"><span className="text-[var(--muted)]">{formatDate(entry.at)}</span> {entry.what}</li>)}
          </ul>
        </details>
      )}
    </SidePanel>
  );
}

const Missing = () => <span className="text-[var(--muted)]">Not filled in yet</span>;

const Section = ({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) => (
  <section className="mt-6 pt-5 border-t border-[var(--card-border)]">
    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
      <h3 className="font-semibold">{title}</h3>
      {action}
    </div>
    {children}
  </section>
);

/** Shown as the sum it is, so nobody has to guess what the gap leaves out. */
function Money({ project }: { project: ProjectView }) {
  const line = 'flex justify-between gap-4';
  return (
    <div className="rounded-lg border border-[var(--card-border)] px-4 py-3 text-sm">
      <dl className="tabular-nums space-y-1">
        <div className={line}><dt>Total cost</dt><dd>{formatCents(project.total_cost_cents, 'Not known')}</dd></div>
        <div className={line}><dt className="text-[var(--muted)]">Less committed funding</dt><dd>{formatCents(project.committed_cents)}</dd></div>
        <div className={line}><dt className="text-[var(--muted)]">Less awards for this project</dt><dd>{formatCents(project.awarded_cents)}</dd></div>
        <div className={`${line} border-t border-[var(--card-border)] pt-1 font-semibold`}><dt>Still needed</dt><dd>{formatCents(project.gap_cents, 'Add a cost to see it')}</dd></div>
      </dl>
      <p className="mt-2 text-[var(--muted)]">
        {project.requested_cents > 0 ? `${formatCents(project.requested_cents)} more has been asked for but not promised, so it is not counted. ` : ''}
        {formatCents(project.match_available_cents)} of the committed money can be used as matching funds.
      </p>
    </div>
  );
}
