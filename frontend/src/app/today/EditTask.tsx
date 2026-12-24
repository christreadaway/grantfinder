'use client';

import { useState } from 'react';

import { Button, ErrorNote, TextInput, useAction } from '@/components/workspace/ui';
import { useFocusBack, useUnsaved } from '@/components/workspace/hooks';
import { workspace, type Task, type TodayItem } from '@/lib/workspaceApi';

/** Change a task in place, or take it off the list. Only what changed is sent. */
export function EditTask({ id, item, onSaved, onCancel }: { id: string; item: TodayItem; onSaved: (task: Task, what: string, before: Partial<Task>) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState(item.due_date ?? '');
  const [owner, setOwner] = useState(item.owner_role ?? '');
  const { busy, error, setError, run } = useAction();
  const before = { title: item.title, due_date: item.due_date, owner_role: item.owner_role };
  useUnsaved(title !== item.title || due !== (item.due_date ?? '') || owner !== (item.owner_role ?? ''));
  useFocusBack();

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return setError('Say what needs doing, or remove the task.');
    void run('save', async () => onSaved(await workspace.tasks.update(id, { title: title.trim(), due_date: due || null, owner_role: owner.trim() || null }), 'Changed', before));
  };
  return (
    <form onSubmit={save} aria-label={`Change: ${item.title}`} className="mt-3 rounded-lg border border-[var(--card-border)] bg-[var(--background)] p-4 space-y-3">
      <ErrorNote message={error} />
      <div className="grid grid-cols-2 md:grid-cols-[1fr_10rem_12rem] gap-3">
        <div className="col-span-2 md:col-span-1"><TextInput label="What needs doing" maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} /></div>
        <TextInput label="Due" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
        <TextInput label="Owner" maxLength={100} value={owner} onChange={(event) => setOwner(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy === 'save'}>Save</Button>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="danger" className="ml-auto" busy={busy === 'drop'} onClick={() => run('drop', async () => onSaved(await workspace.tasks.update(id, { status: 'dropped' }), 'Removed', { status: 'open' }))}>Remove task</Button>
      </div>
    </form>
  );
}
