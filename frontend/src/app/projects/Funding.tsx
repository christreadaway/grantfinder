'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import { DraftNotice } from '@/components/workspace/extras';
import { useDraft, useFocusBack, useUnsaved } from '@/components/workspace/hooks';
import { Button, Chip, MoneyInput, Select, TextInput, formatCents } from '@/components/workspace/ui';
import type { CommittedFunding, Project, ProjectView } from '@/lib/workspaceApi';

type Editing = { line: CommittedFunding; isNew: boolean };
const blank = (): CommittedFunding => ({ id: `fund_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, source: '', amount_cents: 0, status: 'committed', counts_as_match: false });

/** Other money for the project: promised, or only asked for. Awards are kept on the Awards screen. */
export function Funding({ project, save, latest }: { project: ProjectView; save: (changes: Partial<Project>) => Promise<unknown>; latest: () => Promise<ProjectView | null> }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    <>
      {project.committed.length > 0 && (
        <ul className="rounded-lg border border-[var(--card-border)] divide-y divide-[var(--card-border)] text-sm">
          {project.committed.map((line) => (
            <li key={line.id} className="px-4 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="min-w-0 flex-1 basis-40 break-words">{line.source}</span>
              <span className="flex flex-wrap gap-1">
                <Chip tone={line.status === 'committed' ? 'good' : 'caution'}>{line.status === 'committed' ? 'Committed' : 'Asked for'}</Chip>
                {line.counts_as_match && <Chip>Can be match</Chip>}
                {line.award_id && <Chip title="This is the same money as an award on the Awards screen, so it is counted once.">Counted as the award</Chip>}
              </span>
              <span className="tabular-nums font-medium">{formatCents(line.amount_cents)}</span>
              <Button className="!px-3 !py-1" aria-label={`Edit ${line.source}`} onClick={() => setEditing({ line, isNew: false })}>Edit</Button>
            </li>
          ))}
        </ul>
      )}
      {!project.committed.length && !editing && <p className="text-sm text-[var(--muted)] mb-3">None listed. Add money already promised, such as a parish budget line or a donor pledge.</p>}
      {editing ? (
        <LineForm key={editing.line.id} project={project} editing={editing} save={save} latest={latest} onDone={() => setEditing(null)} />
      ) : (
        <Button className="mt-3" id="add-funding" onClick={() => setEditing({ line: blank(), isNew: true })}><Plus className="w-4 h-4" aria-hidden="true" /> Add a funding source</Button>
      )}
    </>
  );
}

function LineForm({ project, editing, save, latest, onDone }: { project: ProjectView; editing: Editing; save: (changes: Partial<Project>) => Promise<unknown>; latest: () => Promise<ProjectView | null>; onDone: () => void }) {
  const [line, setLine] = useState(editing.line);
  const [amount, setAmount] = useState<number | null | undefined>(editing.isNew ? null : editing.line.amount_cents);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  useFocusBack('add-funding');
  useUnsaved(amount !== (editing.isNew ? null : editing.line.amount_cents) || JSON.stringify(line) !== JSON.stringify(editing.line));
  // Only this line is ours: whatever the other lines are when it saves is what they stay.
  const form = useDraft<Project>(project, async ({ version }) => {
    const current = project.committed;
    const mine = { ...line, source: line.source.trim(), amount_cents: amount ?? 0 };
    const exists = current.some((entry) => entry.id === line.id);
    await save({ version, committed: exists ? current.map((entry) => (entry.id === line.id ? mine : entry)) : [...current, mine] });
    onDone();
  }, latest);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const wrong = !line.source.trim() ? 'Say where the money comes from.' : amount === undefined || amount === null ? 'Enter the amount in dollars.' : null;
    setProblem(wrong);
    if (!wrong) void form.submit();
  };
  const remove = async () => {
    setRemoving(true);
    try {
      await save({ version: form.version, committed: project.committed.filter((entry) => entry.id !== line.id) });
      onDone();
    } catch (error) {
      console.error('[GrantFinder] Removing a funding source failed:', error);
      setProblem('It could not be removed. Reload the page and try again.');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-3 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] p-4 space-y-4">
      <DraftNotice form={problem ? { ...form, error: problem, conflict: false } : form} labels={{}} />
      <div className="grid sm:grid-cols-2 gap-4">
        <TextInput label="Where it comes from" hint="A kind of source, not a donor's name." placeholder="Parish capital campaign" maxLength={200} value={line.source} onChange={(event) => setLine({ ...line, source: event.target.value })} />
        <MoneyInput label="Amount" cents={editing.isNew ? null : editing.line.amount_cents} onCents={setAmount} />
        <Select label="Is it promised?" hint="Only promised money lowers what is still needed." value={line.status} onChange={(event) => setLine({ ...line, status: event.target.value as CommittedFunding['status'] })}
          options={[{ value: 'committed', label: 'Committed: promised or in hand' }, { value: 'requested', label: 'Asked for, no answer yet' }]} />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={line.counts_as_match} onChange={(event) => setLine({ ...line, counts_as_match: event.target.checked })} />
        <span>Can be used as matching funds <span className="block text-[var(--muted)]">Some grants require you to put in your own share.</span></span>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={form.busy} disabled={form.conflict}>Save</Button>
        <Button onClick={onDone}>Cancel</Button>
        {!editing.isNew && <Button variant="danger" busy={removing} onClick={remove} className="ml-auto">Remove</Button>}
      </div>
    </form>
  );
}
