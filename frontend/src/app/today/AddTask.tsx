'use client';

import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button, ErrorNote, useAction } from '@/components/workspace/ui';
import { useUnsaved } from '@/components/workspace/hooks';
import { workspace, type Task } from '@/lib/workspaceApi';

const label = 'block text-xs font-medium text-[var(--muted)] mb-1';

/** Add a task without leaving the list. The cursor goes back to the first box, so several can be typed in a row. */
export function AddTask({ onAdded }: { onAdded: (task: Task) => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [owner, setOwner] = useState('');
  const box = useRef<HTMLInputElement>(null);
  const { busy, error, setError, run } = useAction();
  useUnsaved(title.trim() !== '');

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setError('Type what needs doing, then add it.');
      box.current?.focus();
      return;
    }
    const saved = await run('add', async () => {
      const task = await workspace.tasks.create({ title: title.trim(), due_date: due || null, owner_role: owner.trim() || null });
      setTitle('');
      setDue('');
      setOwner('');
      await onAdded(task);
    });
    if (saved) box.current?.focus();
  };

  return (
    <form onSubmit={add} aria-label="Add a task" className="rounded-lg border border-dashed border-[var(--card-border)] px-4 py-3">
      <ErrorNote message={error} />
      <div className="grid grid-cols-2 md:grid-cols-[1fr_10rem_12rem_auto] gap-3 items-end">
        <div className="col-span-2 md:col-span-1">
          <label htmlFor="task-title" className={label}>Add a task</label>
          <input ref={box} id="task-title" className="input !py-2" maxLength={300} value={title} placeholder="Call the diocese about the group ruling letter" onChange={(event) => setTitle(event.target.value)} />
        </div>
        <div>
          <label htmlFor="task-due" className={label}>Due (optional)</label>
          <input id="task-due" type="date" className="input !py-2 !px-3" value={due} onChange={(event) => setDue(event.target.value)} />
        </div>
        <div>
          <label htmlFor="task-owner" className={label}>Owner (optional)</label>
          <input id="task-owner" className="input !py-2 !px-3" maxLength={100} value={owner} placeholder="Principal" onChange={(event) => setOwner(event.target.value)} />
        </div>
        <Button type="submit" busy={busy === 'add'} className="col-span-2 md:col-span-1 !py-2"><Plus className="w-4 h-4" aria-hidden="true" /> Add task</Button>
      </div>
    </form>
  );
}
