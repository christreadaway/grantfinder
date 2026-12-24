'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { DraftNotice, linkClass } from '@/components/workspace/extras';
import { useDraft, useFocusBack, useMayLeave } from '@/components/workspace/hooks';
import { NEXT_STAGES, STAGE_LABELS, stageTone } from '@/components/workspace/labels';
import { Button, Chip, MoneyInput, Select, TextArea, TextInput, formatCents, formatDate } from '@/components/workspace/ui';
import { workspace, type Applicant, type ProjectView, type Pursuit, type PursuitStage } from '@/lib/workspaceApi';

export function cycleText(cycle: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(cycle)) return `due ${formatDate(cycle)}`;
  if (cycle === 'rolling') return 'rolling, no deadline';
  return cycle === 'unscheduled' ? 'no date posted' : `${cycle} cycle`;
}

const LABELS: Record<string, string> = { stage: 'Stage', reason: 'Reason', submitted_on: 'Date submitted', submission_receipt: 'Confirmation', requested_cents: 'Amount requested', decision_on: 'Date of the decision', next_step: 'Next step', next_step_due: 'Due', owner_role: 'Owner', project_id: 'Project', applicant_id: 'Who applies', hours_estimate: 'Hours' };

export function PursuitItem({ pursuit, projects, applicants, highlight, underGrant, onSaved }: { pursuit: Pursuit; projects: ProjectView[]; applicants: Applicant[]; highlight: boolean; /** Shown inside its own grant's panel: name the project instead of the grant. */ underGrant?: boolean; onSaved: (pursuit: Pursuit) => void }) {
  const [form, setForm] = useState<'stage' | 'plan' | null>(null);
  const mayLeave = useMayLeave();
  const toggle = (next: 'stage' | 'plan') => (!form || mayLeave()) && setForm(form === next ? null : next);
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlight) item.current?.scrollIntoView({ block: 'center' });
  }, [highlight]);
  const done = (saved: Pursuit) => {
    onSaved(saved);
    setForm(null);
  };
  const project = projects.find((entry) => entry.id === pursuit.project_id);
  const applicant = applicants.find((entry) => entry.id === pursuit.applicant_id);
  return (
    <li ref={item} className={clsx('px-4 py-3 text-sm', highlight && 'bg-[var(--secondary)] shadow-[inset_3px_0_0_var(--primary)]')}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-medium break-words">{underGrant ? `For ${project?.name ?? 'no project yet'}` : pursuit.grant_name}</p>
          <p className="text-[var(--muted)] break-words">{underGrant ? cycleText(pursuit.cycle).replace(/^./, (letter) => letter.toUpperCase()) : `${pursuit.funder}, ${cycleText(pursuit.cycle)}`}{applicant ? `. ${applicant.name} applies` : ''}</p>
        </div>
        <Chip tone={stageTone(pursuit.stage)}>{STAGE_LABELS[pursuit.stage] ?? pursuit.stage}</Chip>
      </div>
      {pursuit.next_step && (
        <p className="mt-1 break-words"><span className="text-[var(--muted)]">Next: </span>{pursuit.next_step}{pursuit.next_step_due ? `, by ${formatDate(pursuit.next_step_due)}` : ''}{pursuit.owner_role ? ` (${pursuit.owner_role})` : ''}</p>
      )}
      {pursuit.submitted_on && <p className="mt-1"><span className="text-[var(--muted)]">Submitted </span>{formatDate(pursuit.submitted_on)}{pursuit.submission_receipt ? `, confirmation ${pursuit.submission_receipt}` : ''}{pursuit.requested_cents !== null ? `, asking ${formatCents(pursuit.requested_cents)}` : ''}</p>}
      {pursuit.reason && <p className="mt-1 break-words"><span className="text-[var(--muted)]">Why: </span>{pursuit.reason}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button className="!px-3 !py-1" aria-expanded={form === 'stage'} aria-label={`Change stage: ${pursuit.grant_name}`} onClick={() => toggle('stage')}>Change stage</Button>
        <Button className="!px-3 !py-1" aria-expanded={form === 'plan'} aria-label={`Plan next step: ${pursuit.grant_name}`} onClick={() => toggle('plan')}>Plan next step</Button>
        {pursuit.application_id
          ? <Link href={`/writer?id=${encodeURIComponent(pursuit.application_id)}`} className={linkClass}>Open the application</Link>
          : !underGrant && <Link href={`/opportunities?grant=${encodeURIComponent(pursuit.grant_id)}`} className={linkClass}>See the grant</Link>}
        {pursuit.stage === 'awarded' && <Link href={pursuit.award_id ? `/awards?id=${encodeURIComponent(pursuit.award_id)}` : `/awards?pursuit=${encodeURIComponent(pursuit.id)}`} className={linkClass}>{pursuit.award_id ? 'Open the award' : 'Record the award'}</Link>}
      </div>
      {form === 'stage' && <StageForm pursuit={pursuit} onSaved={done} onCancel={() => setForm(null)} />}
      {form === 'plan' && <PlanForm pursuit={pursuit} projects={projects} applicants={applicants} onSaved={done} onCancel={() => setForm(null)} />}
    </li>
  );
}

const formBox = 'mt-3 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-4 space-y-4';
const latestPursuit = (id: string) => async () => (await workspace.pursuits.list()).find((entry) => entry.id === id) ?? null;
/** Today on the person's own calendar, as YYYY-MM-DD. */
const today = () => new Date().toLocaleDateString('en-CA');

/** Moves a pursuit, asking for what the new stage has to know: a date once it was sent, a reason when it ends. */
function StageForm({ pursuit, onSaved, onCancel }: { pursuit: Pursuit; onSaved: (pursuit: Pursuit) => void; onCancel: () => void }) {
  const [stage, setStage] = useState<PursuitStage | ''>('');
  const [problem, setProblem] = useState<string | null>(null);
  const form = useDraft<Pursuit>(pursuit, async (changes) => onSaved(await workspace.pursuits.update(pursuit.id, changes)), latestPursuit(pursuit.id));
  const { values, set } = form;
  useFocusBack();
  const why = { passed: 'Why are you not applying?', declined: 'What did the funder say?', withdrawn: 'Why are you withdrawing it?', lapsed: 'What got in the way? (optional)' }[stage as string];
  const submitted = stage === 'submitted';
  const decided = stage === 'awarded' || stage === 'declined';

  const pick = (next: PursuitStage | '') => {
    setStage(next);
    setProblem(null);
    if (!next) return;
    set('stage', next);
    // An earlier reason belongs to an earlier stage: ending it again needs its own.
    set('reason', ['passed', 'declined', 'withdrawn', 'lapsed'].includes(next) ? null : pursuit.reason);
    if (next === 'submitted' && !values.submitted_on) set('submitted_on', today());
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const wrong = !stage ? 'Choose the new stage.'
      : why && stage !== 'lapsed' && !values.reason?.trim() ? 'Add a sentence about why. It helps next year.'
      : submitted && !values.submitted_on ? 'Enter the date it was submitted.'
      : form.invalid.has('requested_cents') ? 'The amount requested is not a dollar amount. Fix it or clear it.'
      : decided && !values.decision_on ? 'Enter the date you heard back.'
      : null;
    setProblem(wrong);
    if (!wrong) void form.submit();
  };

  return (
    <form onSubmit={submit} className={formBox}>
      <DraftNotice form={problem ? { ...form, error: problem, conflict: false } : form} labels={LABELS} />
      <Select label="Move it to" value={stage} onChange={(event) => pick(event.target.value as PursuitStage | '')}
        options={[{ value: '', label: 'Choose a stage' }, ...(NEXT_STAGES[pursuit.stage] ?? []).map((value) => ({ value, label: STAGE_LABELS[value] }))]} />
      {submitted && (
        <div className="grid sm:grid-cols-2 gap-4">
          <TextInput label="Date submitted" type="date" max={today()} value={values.submitted_on ?? ''} onChange={(event) => set('submitted_on', event.target.value || null)} />
          <MoneyInput key={form.version} label="Amount requested" cents={values.requested_cents} onCents={(cents) => set('requested_cents', cents)} />
          <TextInput label="Confirmation (optional)" hint="A portal confirmation number, or how you know it arrived." maxLength={500} value={values.submission_receipt ?? ''} onChange={(event) => set('submission_receipt', event.target.value || null)} />
        </div>
      )}
      {submitted && <p className="text-sm text-[var(--muted)]">This records that you sent it. GrantFinder never sends anything to a funder.</p>}
      {decided && <TextInput label="Date of the decision" type="date" max={today()} value={values.decision_on ?? ''} onChange={(event) => set('decision_on', event.target.value || null)} />}
      {why && <TextArea label={why} rows={2} maxLength={2000} value={values.reason ?? ''} onChange={(event) => set('reason', event.target.value || null)} />}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={form.busy} disabled={form.conflict}>Save the stage</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function PlanForm({ pursuit, projects, applicants, onSaved, onCancel }: { pursuit: Pursuit; projects: ProjectView[]; applicants: Applicant[]; onSaved: (pursuit: Pursuit) => void; onCancel: () => void }) {
  const form = useDraft<Pursuit>(pursuit, async (changes) => onSaved(await workspace.pursuits.update(pursuit.id, changes)), latestPursuit(pursuit.id));
  const { values, set } = form;
  const sent = Boolean(pursuit.submitted_on);
  useFocusBack();
  return (
    <form
      className={formBox}
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <DraftNotice form={form} labels={LABELS} />
      <TextInput label="Next step" placeholder="Ask the pastor to approve the budget" maxLength={500} value={values.next_step ?? ''} onChange={(event) => set('next_step', event.target.value || null)} />
      <div className="grid sm:grid-cols-2 gap-4">
        <TextInput label="Due" type="date" value={values.next_step_due ?? ''} onChange={(event) => set('next_step_due', event.target.value || null)} />
        <TextInput label="Owner" hint="A role, like Principal. Not a name." maxLength={100} value={values.owner_role ?? ''} onChange={(event) => set('owner_role', event.target.value || null)} />
        {!sent && (
          <>
            <Select label="Project" value={values.project_id ?? ''} onChange={(event) => set('project_id', event.target.value || null)}
              options={[{ value: '', label: 'No project yet' }, ...projects.filter((entry) => entry.status !== 'archived' || entry.id === values.project_id).map((entry) => ({ value: entry.id, label: entry.name }))]} />
            <Select label="Who applies" value={values.applicant_id ?? ''} onChange={(event) => set('applicant_id', event.target.value || null)}
              options={[{ value: '', label: 'Not chosen yet' }, ...applicants.map((entry) => ({ value: entry.id, label: entry.name }))]} />
          </>
        )}
      </div>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={form.busy} disabled={form.conflict || !form.dirty}>Save</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
