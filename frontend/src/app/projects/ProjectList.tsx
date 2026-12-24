'use client';

import { TABLE_WIDTH, useMedia } from '@/components/workspace/hooks';
import { PROJECT_STATUS, READINESS_SHORT, isClosedStage } from '@/components/workspace/labels';
import { Chip, formatCents } from '@/components/workspace/ui';
import type { Applicant, ProjectView, Pursuit } from '@/lib/workspaceApi';

interface Props {
  projects: ProjectView[];
  applicants: Applicant[];
  pursuits: Pursuit[];
  onOpen: (id: string) => void;
}

const MONEY: Array<{ label: string; value: (project: ProjectView) => number | null; missing: string }> = [
  { label: 'Cost', value: (project) => project.total_cost_cents, missing: 'Not known' },
  { label: 'Committed', value: (project) => project.committed_cents, missing: '' },
  { label: 'Awarded', value: (project) => project.awarded_cents, missing: '' },
  { label: 'Requested', value: (project) => project.requested_cents, missing: '' },
  { label: 'Still needed', value: (project) => project.gap_cents, missing: 'Needs a cost' },
];

export function ProjectList({ projects, applicants, pursuits, onOpen }: Props) {
  const wide = useMedia(TABLE_WIDTH);
  const who = (project: ProjectView) => applicants.find((applicant) => applicant.id === project.applicant_id)?.name ?? 'Not chosen yet';
  const count = (project: ProjectView) => pursuits.filter((pursuit) => pursuit.project_id === project.id && !isClosedStage(pursuit.stage)).length;
  const money = (project: ProjectView, column: (typeof MONEY)[number]) => {
    const value = column.value(project);
    return <span className={value === null ? 'text-[var(--muted)]' : column.label === 'Still needed' ? 'font-semibold' : undefined}>{formatCents(value, column.missing)}</span>;
  };

  if (!wide) {
    return (
      <ul className="grid gap-3 md:grid-cols-2">
        {projects.map((project) => (
          <li key={project.id} onClick={() => onOpen(project.id)} className="min-w-0 cursor-pointer rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-4 text-sm hover:border-[var(--primary)]">
            <Name project={project} onOpen={onOpen} />
            <dl className="mt-3 space-y-1">
              {MONEY.map((column) => (
                <div key={column.label} className="flex justify-between gap-3 tabular-nums">
                  <dt className="text-[var(--muted)]">{column.label}</dt>
                  <dd className="min-w-0 break-words text-right">{money(project, column)}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 pt-2 border-t border-[var(--card-border)] text-[var(--muted)] break-words">{who(project)} · {pursuitsText(count(project))}</p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] overflow-hidden">
      <table className="w-full table-fixed text-sm">
        <thead className="border-b border-[var(--card-border)] text-left text-xs text-[var(--muted)]">
          <tr>
            <th scope="col" className="font-medium px-4 py-2 w-[23%]">Project</th>
            <th scope="col" className="font-medium px-3 py-2 w-[15%]">Who applies</th>
            {MONEY.map(({ label }) => <th key={label} scope="col" className="font-medium px-2 py-2 text-right">{label}</th>)}
            <th scope="col" className="font-medium px-4 py-2 w-[8%] text-right">Open pursuits</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--card-border)]">
          {projects.map((project) => (
            <tr key={project.id} onClick={() => onOpen(project.id)} className="align-top cursor-pointer hover:bg-[var(--secondary)]">
              <td className="px-4 py-2.5 break-words"><Name project={project} onOpen={onOpen} /></td>
              <td className="px-3 py-2.5 break-words">{who(project)}</td>
              {MONEY.map((column) => <td key={column.label} className="px-2 py-2.5 text-right text-[13px] tabular-nums wrap-anywhere">{money(project, column)}</td>)}
              <td className="px-4 py-2.5 text-right tabular-nums">{count(project)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const pursuitsText = (count: number) => (count === 0 ? 'no open pursuits' : count === 1 ? '1 open pursuit' : `${count} open pursuits`);

const Name = ({ project, onOpen }: { project: ProjectView; onOpen: (id: string) => void }) => (
  <>
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onOpen(project.id);
      }}
      className="text-left font-medium max-w-full wrap-anywhere hover:underline rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
    >
      {project.name}
    </button>
    <span className="mt-1 flex flex-wrap gap-1">
      <Chip tone={project.readiness === 'ready' || project.readiness === 'approved' ? 'good' : 'muted'}>{READINESS_SHORT[project.readiness]}</Chip>
      {project.status !== 'active' && <Chip>{PROJECT_STATUS[project.status]}</Chip>}
    </span>
  </>
);
