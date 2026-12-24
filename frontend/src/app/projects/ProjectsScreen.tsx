'use client';

import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { linkClass, useUndo } from '@/components/workspace/extras';
import { useRefreshOnReturn, useUrlParams } from '@/components/workspace/hooks';
import { isClosedStage } from '@/components/workspace/labels';
import { PursuitItem } from '@/components/workspace/PursuitItem';
import { Button, Empty, ErrorNote, Modal, useLoad } from '@/components/workspace/ui';
import { workspace, type Applicant, type ProjectView, type Pursuit } from '@/lib/workspaceApi';
import { Applicants } from './Applicants';
import { Backup } from './Backup';
import { NewProject } from './NewProject';
import { ProjectList } from './ProjectList';
import { ProjectPanel } from './ProjectPanel';

const loadAll = async () => {
  const [projects, applicants, pursuits] = await Promise.all([workspace.projects.list(), workspace.applicants.list(), workspace.pursuits.list()]);
  return { projects, applicants, pursuits };
};

export function ProjectsScreen() {
  const url = useUrlParams();
  const { data, setData, error, loading, reload } = useLoad(loadAll);
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const undo = useUndo();
  const jumped = useRef(false);
  useRefreshOnReturn(reload);

  // A link to #applicants or #backup arrives before the sections exist: go there once they do.
  useEffect(() => {
    if (!data || jumped.current) return;
    jumped.current = true;
    if (window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [data]);

  if (!data) {
    if (error) return <ErrorNote message={error} onRetry={reload} />;
    return <p role="status" className="text-sm text-[var(--muted)]">Loading your projects...</p>;
  }

  const { projects, applicants, pursuits } = data;
  const active = projects.filter((project) => project.status !== 'archived');
  const known = new Set(projects.map((project) => project.id));
  const loose = pursuits.filter((pursuit) => !pursuit.project_id || !known.has(pursuit.project_id));
  const wantedPursuit = pursuits.find((pursuit) => pursuit.id === url.get('pursuit'));
  const wanted = url.get('project') || wantedPursuit?.project_id || '';
  const open = projects.find((project) => project.id === wanted);
  const close = () => url.close({ project: null, pursuit: null });
  const show = (id: string) => url.set({ project: id, pursuit: null }, true);
  const missing = url.get('project') && !open ? 'project' : url.get('pursuit') && !wantedPursuit ? 'pursuit' : null;

  const keep = {
    project: (saved: ProjectView) => setData((all) => all && { ...all, projects: replace(all.projects, saved) }),
    applicant: (saved: Applicant) => setData((all) => all && { ...all, applicants: replace(all.applicants, saved) }),
    // A pursuit can change what a project shows as requested or awarded, so read everything again.
    pursuit: (saved: Pursuit) => {
      setData((all) => all && { ...all, pursuits: replace(all.pursuits, saved) });
      void reload();
    },
  };

  const newButton = <Button variant="primary" onClick={() => setCreating(true)}><Plus className="w-4 h-4" aria-hidden="true" /> New project</Button>;
  return (
    <div aria-busy={loading} className="space-y-8">
      <ErrorNote message={error} onRetry={reload} />
      {missing && !loading && (
        <div role="alert" className="rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm flex flex-wrap items-center gap-3">
          <span className="flex-1">That {missing} is no longer in your list. It may have been deleted.</span>
          <Button onClick={close}>OK</Button>
        </div>
      )}
      <nav aria-label="On this page" className="text-sm flex flex-wrap gap-x-5 gap-y-1">
        <a href="#projects" className={linkClass}>Projects ({active.length})</a>
        <a href="#applicants" className={linkClass}>Who can apply ({applicants.length})</a>
        <a href="#backup" className={linkClass}>Backup and restore</a>
      </nav>

      <section id="projects" aria-labelledby="projects-title" className="scroll-mt-4">
        <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
          <div>
            <h2 id="projects-title" className="text-lg font-bold">What you need money for</h2>
            <p className="text-sm text-[var(--muted)] max-w-2xl">Still needed is the cost minus committed money and awards. Money you have only asked for is not counted.</p>
          </div>
          {active.length > 0 && newButton}
        </div>
        {active.length > 0 ? (
          <ProjectList projects={active} applicants={applicants} pursuits={pursuits} onOpen={show} />
        ) : (
          <Empty title="No projects yet" action={newButton}>
            Start with one thing you need money for. Grants are then lined up against it, and you can see what is still unfunded.
          </Empty>
        )}
        {projects.length > active.length && (
          <div className="mt-3">
            <button type="button" aria-expanded={archived} className={`text-sm ${linkClass}`} onClick={() => setArchived(!archived)}>{archived ? 'Hide' : 'Show'} archived projects ({projects.length - active.length})</button>
            {archived && <div className="mt-3"><ProjectList projects={projects.filter((project) => project.status === 'archived')} applicants={applicants} pursuits={pursuits} onOpen={show} /></div>}
          </div>
        )}
        {loose.length > 0 && (
          <div className="mt-6">
            <h3 className="text-sm font-semibold">Pursuits without a project <span className="font-normal text-[var(--muted)]">{loose.length}</span></h3>
            <p className="text-sm text-[var(--muted)] mb-2">Put each one under a project so its award counts toward the right one.</p>
            <ul className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] divide-y divide-[var(--card-border)]">
              {[...loose].sort(openFirst).map((pursuit) => (
                <PursuitItem key={pursuit.id} pursuit={pursuit} projects={projects} applicants={applicants} highlight={pursuit.id === url.get('pursuit')} onSaved={keep.pursuit} />
              ))}
            </ul>
          </div>
        )}
        {projects.length > 0 && pursuits.length === 0 && (
          <p className="mt-3 text-sm text-[var(--muted)]">No pursuits yet. <Link href="/opportunities" className={linkClass}>Pick a grant</Link> and start one for a project.</p>
        )}
      </section>

      <Applicants applicants={applicants} openId={url.get('applicant')} onSaved={keep.applicant} onChanged={reload} onCloseForm={() => url.set({ applicant: null })} />
      <Backup onRestored={reload} />

      {open && (
        <ProjectPanel
          project={open}
          applicants={applicants}
          projects={projects}
          pursuits={pursuits.filter((pursuit) => pursuit.project_id === open.id).sort(openFirst)}
          highlight={url.get('pursuit')}
          onClose={close}
          onProject={keep.project}
          onPursuit={keep.pursuit}
          onDeleted={() => {
            close();
            setData((all) => all && { ...all, projects: all.projects.filter((project) => project.id !== open.id) });
          }}
        />
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New project" wide>
        <NewProject
          applicants={applicants}
          onCancel={() => setCreating(false)}
          onCreated={(project) => {
            setCreating(false);
            keep.project(project);
            undo.show(`Added: ${project.name}`, async () => {
              await workspace.projects.remove(project.id);
              await reload();
            });
          }}
        />
      </Modal>
      {undo.bar}
    </div>
  );
}

const replace = <T extends { id: string }>(items: T[], saved: T): T[] =>
  items.some((item) => item.id === saved.id) ? items.map((item) => (item.id === saved.id ? saved : item)) : [...items, saved];
const openFirst = (a: Pursuit, b: Pursuit) =>
  Number(isClosedStage(a.stage)) - Number(isClosedStage(b.stage)) || (a.next_step_due ?? '9').localeCompare(b.next_step_due ?? '9') || a.grant_name.localeCompare(b.grant_name);
