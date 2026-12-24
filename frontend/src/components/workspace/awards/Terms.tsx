'use client';

/** What was agreed: conditions, results promised against results measured, and changes to the terms. */
import { useState } from 'react';

import { awards, type Award, type AwardAmendment, type AwardMetric, type AwardView } from '@/lib/workspaceApi';
import { Button, Chip, MoneyInput, TextArea, TextInput, formatCents, formatDate } from '../ui';
import { ConfirmDialog, FormModal, SaveProblem, Section, localToday, useSave } from '../correspondence/common';
import { DataTable } from './DataTable';
import { versioned, type PartProps } from './Money';

const small = '!py-1.5 !px-3';
type Condition = Award['conditions'][number];

function ConditionForm({ award, condition, onChanged, onReload, onClose }: PartProps & { condition: Condition | null; onClose: () => void }) {
  const [text, setText] = useState(condition?.text ?? '');
  const save = useSave();
  const put = (conditions: Condition[]) => save.run('condition', async () => onChanged(await awards.update(award.id, { conditions, version: award.version }))).then((ok) => ok && onClose());
  return (
    <FormModal title={condition ? 'Edit condition' : 'Add a condition'} submitLabel="Save" save={save} onReload={onReload} disabled={!text.trim()} dirty={text !== (condition?.text ?? '')} onClose={onClose}
      extra={condition && <Button variant="danger" disabled={save.busy !== null} onClick={() => void put(award.conditions.filter((item) => item.id !== condition.id))}>Delete</Button>}
      onSubmit={() => void put(condition ? award.conditions.map((item) => (item.id === condition.id ? { ...item, text: text.trim() } : item)) : [...award.conditions, { text: text.trim(), met: false } as Condition])}>
      <TextArea label="Condition" hint="Use the funder's own words where you can" rows={4} maxLength={3000} value={text} onChange={(event) => setText(event.target.value)} />
    </FormModal>
  );
}

export function Conditions(props: PartProps) {
  const { award, locked, onChanged, onReload } = props;
  const [editing, setEditing] = useState<Condition | 'new' | null>(null);
  const save = useSave();
  const toggle = (condition: Condition, met: boolean) => void save.run(condition.id, async () =>
    onChanged(await awards.update(award.id, { conditions: award.conditions.map((item) => (item.id === condition.id ? { ...item, met } : item)), version: award.version })));
  return (
    <Section id="conditions" title="Conditions" actions={!locked && <Button className={small} onClick={() => setEditing('new')}>Add a condition</Button>}>
      <SaveProblem save={save} onReload={onReload} />
      {award.conditions.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No conditions recorded. Add anything the funder requires before or while the money is used.</p>
      ) : (
        <ul className="text-sm">
          {award.conditions.map((condition) => (
            <li key={condition.id} className="flex flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-2 py-2.5 border-t border-[var(--card-border)] first:border-t-0 first:pt-0 last:pb-0">
              <label className="flex items-start gap-2 min-w-0 flex-1 basis-full sm:basis-auto">
                <input type="checkbox" className="mt-1 accent-[var(--primary)]" checked={save.busy === condition.id ? !condition.met : condition.met} disabled={locked || save.busy !== null} onChange={(event) => toggle(condition, event.target.checked)} />
                <span className="min-w-0 break-words"><span className="sr-only">Met: </span>{condition.text}</span>
              </label>
              <Chip tone={condition.met ? 'good' : 'caution'}>{condition.met ? 'Met' : 'Not met yet'}</Chip>
              {!locked && <Button className={small} aria-label={`Edit condition: ${condition.text.slice(0, 80)}`} onClick={() => setEditing(condition)}>Edit</Button>}
            </li>
          ))}
        </ul>
      )}
      {editing && <ConditionForm {...props} condition={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

function MetricForm({ award, metric, onChanged, onReload, onClose }: PartProps & { metric: AwardMetric | null; onClose: () => void }) {
  const [start] = useState(() => ({ name: metric?.name ?? '', target: metric?.target ?? '', actual: metric?.actual ?? '', source: metric?.source ?? '' }));
  const [values, setValues] = useState(start);
  const save = useSave();
  const set = (patch: Partial<typeof start>) => setValues((current) => ({ ...current, ...patch }));
  const put = (metrics: AwardMetric[]) => save.run('metric', async () => onChanged(await awards.update(award.id, { metrics, version: award.version }))).then((ok) => ok && onClose());
  const submit = () => {
    if (values.actual.trim() && !values.source.trim()) return save.setError('Say where the measured result came from. Reports only use results with a source.');
    const next = { ...(metric ?? {}), name: values.name.trim(), target: values.target.trim() || null, actual: values.actual.trim() || null, source: values.source.trim() || null } as AwardMetric;
    void put(metric ? award.metrics.map((item) => (item.id === metric.id ? next : item)) : [...award.metrics, next]);
  };
  return (
    <FormModal title={metric ? 'Edit result' : 'Add a result to track'} submitLabel="Save" save={save} onReload={onReload} disabled={!values.name.trim()} onClose={onClose} onSubmit={submit}
      dirty={(Object.keys(start) as Array<keyof typeof start>).some((key) => values[key] !== start[key])}
      extra={metric && <Button variant="danger" disabled={save.busy !== null} onClick={() => void put(award.metrics.filter((item) => item.id !== metric.id))}>Delete</Button>}>
      <TextInput label="What is measured" placeholder="Students reading at grade level" maxLength={300} value={values.name} onChange={(event) => set({ name: event.target.value })} />
      <TextInput label="Promised" hint="What the application said" placeholder="75 percent by May" maxLength={1000} value={values.target} onChange={(event) => set({ target: event.target.value })} />
      <TextInput label="Measured" hint="Leave empty until you have measured it" maxLength={2000} value={values.actual} onChange={(event) => set({ actual: event.target.value })} />
      <TextInput label="Where the measurement came from" placeholder="Spring reading assessment summary" maxLength={500} value={values.source} onChange={(event) => set({ source: event.target.value })} />
    </FormModal>
  );
}

export function Results(props: PartProps) {
  const { award, locked } = props;
  const [editing, setEditing] = useState<AwardMetric | 'new' | null>(null);
  const none = <span className="text-[var(--muted)]">Not recorded</span>;
  return (
    <Section id="results" title="Results: promised and measured" actions={!locked && <Button className={small} onClick={() => setEditing('new')}>Add a result</Button>}>
      {award.metrics.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No results to track yet. Add what the application promised, then fill in what you measured before each report.</p>
      ) : (
        <DataTable label="Results"
          columns={[{ label: 'Measure', width: 'minmax(0,1.4fr)' }, { label: 'Promised', width: 'minmax(0,1.3fr)' }, { label: 'Measured', width: 'minmax(0,1.6fr)' }, { label: 'Edit', width: '4.5rem', right: true, hideLabel: true }]}
          rows={award.metrics.map((metric) => ({
            key: metric.id,
            cells: [
              <span key="name" className="font-medium">{metric.name}</span>,
              metric.target ?? none,
              metric.actual ? <span key="actual">{metric.actual}<span className="block text-xs text-[var(--muted)]">{metric.source ? `Source: ${metric.source}` : 'No source given, so reports will not use it'}</span></span> : <span key="none" className="text-[var(--muted)]">Not measured yet</span>,
              locked ? null : <Button key="edit" className={small} aria-label={`Edit ${metric.name}`} onClick={() => setEditing(metric)}>Edit</Button>,
            ],
          }))} />
      )}
      {editing && <MetricForm {...props} metric={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Amendments
// ---------------------------------------------------------------------------

function changeLines(award: AwardView, amendment: AwardAmendment): string[] {
  const { changes } = amendment;
  const before = amendment.previous ?? award;
  const lines: string[] = [];
  if ('awarded_cents' in changes) lines.push(`Amount awarded: ${formatCents(before.awarded_cents)} to ${formatCents(changes.awarded_cents)}`);
  if ('term_start' in changes) lines.push(`Term starts: ${formatDate(before.term_start, 'Unknown')} to ${formatDate(changes.term_start, 'Unknown')}`);
  if ('term_end' in changes) lines.push(`Term ends: ${formatDate(before.term_end, 'Unknown')} to ${formatDate(changes.term_end, 'Unknown')}`);
  if ('purpose' in changes) lines.push(`Purpose: ${changes.purpose ?? 'cleared'}${before.purpose ? ` (was: ${before.purpose})` : ''}`);
  if (changes.budget) lines.push(`Budget: ${changes.budget.map((line) => `${line.category} ${formatCents(line.approved_cents)}`).join(', ')}`);
  return lines;
}

function AmendmentForm({ award, amendment, onChanged, onReload, onClose, onDelete }: PartProps & { amendment: AwardAmendment | null; onClose: () => void; onDelete: () => void }) {
  const [start] = useState(() => ({ description: amendment?.description ?? '', requested_on: amendment ? amendment.requested_on ?? '' : localToday(), term_end: amendment?.changes.term_end ?? '', purpose: amendment?.changes.purpose ?? '' }));
  const [values, setValues] = useState(start);
  const [cents, setCents] = useState<number | null | undefined>(amendment?.changes.awarded_cents ?? null);
  const save = useSave();
  const set = (patch: Partial<typeof start>) => setValues((current) => ({ ...current, ...patch }));
  const submit = () => {
    if (cents === undefined) return save.setError('The new amount is not a dollar amount. Fix it, or clear it if the amount stays the same.');
    // Terms this form doesn't show (a new start date, a new budget) stay as they were requested.
    const kept = Object.fromEntries(Object.entries(amendment?.changes ?? {}).filter(([key]) => !['awarded_cents', 'term_end', 'purpose'].includes(key)));
    const body: Partial<AwardAmendment> = {
      description: values.description.trim(), requested_on: values.requested_on || null,
      changes: { ...kept, ...(cents === null ? {} : { awarded_cents: cents }), ...(values.term_end ? { term_end: values.term_end } : {}), ...(values.purpose.trim() ? { purpose: values.purpose.trim() } : {}) },
    };
    void save.run('amendment', async () => onChanged(amendment ? await awards.amendments.update(award.id, amendment.id, versioned(award, body)) : await awards.amendments.add(award.id, body))).then((ok) => ok && onClose());
  };
  return (
    <FormModal title={amendment ? 'Edit requested change' : 'Add a change to the terms'} submitLabel="Save" save={save} onReload={onReload} disabled={!values.description.trim()} onClose={onClose} onSubmit={submit}
      dirty={cents !== (amendment?.changes.awarded_cents ?? null) || (Object.keys(start) as Array<keyof typeof start>).some((key) => values[key] !== start[key])}
      extra={amendment && <Button variant="danger" onClick={onDelete}>Delete</Button>}>
      <p className="text-sm text-[var(--muted)]">Record a change you asked the funder for. The award itself changes only once you mark it approved.</p>
      <TextArea label="What you are asking for, and why" rows={3} maxLength={5000} placeholder="Extend the term by three months because the furniture was delivered late" value={values.description} onChange={(event) => set({ description: event.target.value })} />
      <TextInput label="Asked on" type="date" max={localToday()} value={values.requested_on} onChange={(event) => set({ requested_on: event.target.value })} />
      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold">New terms (fill in only what changes)</legend>
        <div className="grid sm:grid-cols-2 gap-4">
          <MoneyInput label="New amount awarded" hint={`Now ${formatCents(award.awarded_cents)}`} cents={cents ?? null} onCents={setCents} />
          <TextInput label="New end of term" hint={`Now ${formatDate(award.term_end, 'Unknown')}`} type="date" value={values.term_end} onChange={(event) => set({ term_end: event.target.value })} />
        </div>
        <TextArea label="New purpose" rows={2} maxLength={5000} value={values.purpose} onChange={(event) => set({ purpose: event.target.value })} />
      </fieldset>
    </FormModal>
  );
}

function DecideForm({ award, amendment, approve, onChanged, onReload, onClose }: PartProps & { amendment: AwardAmendment; approve: boolean; onClose: () => void }) {
  const [on, setOn] = useState(localToday);
  const save = useSave();
  const lines = changeLines(award, amendment);
  return (
    <FormModal title={approve ? 'Record the funder\'s approval' : 'Record the funder\'s refusal'} submitLabel={approve ? 'Approved, apply the change' : 'Save'} save={save} onReload={onReload} dirty={false} disabled={!on} onClose={onClose}
      onSubmit={() => {
        const body: Partial<AwardAmendment> = { status: approve ? 'approved' : 'denied', decided_on: on };
        void save.run('decide', async () => onChanged(await awards.amendments.update(award.id, amendment.id, versioned(award, body)))).then((ok) => ok && onClose());
      }}>
      <p className="text-sm">{amendment.description}</p>
      {approve && (lines.length
        ? <div className="text-sm"><p className="font-medium">The award will change to match:</p><ul className="list-disc pl-5">{lines.map((line) => <li key={line} className="break-words">{line}</li>)}</ul><p className="mt-1 text-[var(--muted)]">The earlier terms stay on record.</p></div>
        : <p className="text-sm text-[var(--muted)]">No new terms were entered, so only the decision is recorded.</p>)}
      <TextInput label="Decided on" type="date" required max={localToday()} value={on} onChange={(event) => setOn(event.target.value)} />
    </FormModal>
  );
}

export function Amendments(props: PartProps) {
  const { award, locked, onChanged } = props;
  const [editing, setEditing] = useState<AwardAmendment | 'new' | null>(null);
  const [deciding, setDeciding] = useState<{ amendment: AwardAmendment; approve: boolean } | null>(null);
  const [deleting, setDeleting] = useState<AwardAmendment | null>(null);
  const newest = [...award.amendments].reverse();
  return (
    <Section id="amendments" title="Changes to the terms" actions={!locked && <Button className={small} onClick={() => setEditing('new')}>Add a change</Button>}>
      {newest.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No changes. If you ask the funder for more time, more money or a different use, record it here.</p>
      ) : (
        <ul className="text-sm">
          {newest.map((amendment) => (
            <li key={amendment.id} className="py-3 border-t border-[var(--card-border)] first:border-t-0 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <Chip tone={amendment.status === 'approved' ? 'good' : amendment.status === 'denied' ? 'bad' : 'caution'}>{amendment.status === 'approved' ? 'Approved' : amendment.status === 'denied' ? 'Denied' : 'Waiting for the funder'}</Chip>
                <span className="text-xs text-[var(--muted)]">
                  {[amendment.requested_on && `Asked ${formatDate(amendment.requested_on)}`, amendment.decided_on && `Decided ${formatDate(amendment.decided_on)}`].filter(Boolean).join(', ')}
                </span>
              </div>
              <p className="break-words whitespace-pre-wrap">{amendment.description}</p>
              {changeLines(award, amendment).map((line) => <p key={line} className="text-[var(--muted)] break-words">{line}</p>)}
              {amendment.status === 'requested' && !locked && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button className={small} onClick={() => setDeciding({ amendment, approve: true })}>Funder approved it</Button>
                  <Button className={small} onClick={() => setDeciding({ amendment, approve: false })}>Funder said no</Button>
                  <Button className={small} aria-label="Edit this change" onClick={() => setEditing(amendment)}>Edit</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <AmendmentForm {...props} amendment={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDelete={() => { setDeleting(editing === 'new' ? null : editing); setEditing(null); }} />}
      {deciding && <DecideForm {...props} {...deciding} onClose={() => setDeciding(null)} />}
      {deleting && (
        <ConfirmDialog title="Delete this change?" confirmLabel="Delete the change" onClose={() => setDeleting(null)} onConfirm={async () => onChanged(await awards.amendments.remove(award.id, deleting.id))}>
          <p>{deleting.description}</p><p>The award&apos;s terms stay as they are now.</p>
        </ConfirmDialog>
      )}
    </Section>
  );
}
