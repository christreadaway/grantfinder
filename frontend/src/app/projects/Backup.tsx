'use client';

import { Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button, ErrorNote, useAction, words } from '@/components/workspace/ui';
import { saveFile } from '@/lib/download';
import { workspace } from '@/lib/workspaceApi';

type Preview = Awaited<ReturnType<typeof workspace.restore>>;
const MAX_BYTES = 4 * 1024 * 1024;

/** Download everything as one file, or bring a file back in after seeing what it would add. */
export function Backup({ onRestored }: { onRestored: () => Promise<void> }) {
  const picker = useRef<HTMLInputElement>(null);
  const { busy, error, setError, run } = useAction();
  const [file, setFile] = useState<{ name: string; backup: unknown; preview: Preview } | null>(null);
  const [message, setMessage] = useState('');

  const download = () =>
    run('download', async () => {
      const backup = await workspace.backup();
      const name = `grantfinder-backup-${new Date().toLocaleDateString('en-CA')}.json`;
      saveFile(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }), name);
      setMessage(`Saved ${name} to your downloads. Keep it somewhere private: it has your funding details in it.`);
    });

  const choose = (chosen: File | undefined) => {
    if (picker.current) picker.current.value = ''; // so the same file can be picked again
    if (!chosen) return;
    setFile(null);
    setMessage('');
    if (chosen.size > MAX_BYTES) {
      setError(`${chosen.name} is over 4 MB, which is too big to restore here.`);
      return;
    }
    void run('preview', async () => {
      let backup: unknown;
      try {
        backup = JSON.parse(await chosen.text());
      } catch {
        throw new Error(`${chosen.name} is not a GrantFinder backup. Choose a file named like grantfinder-backup-2027-01-15.json.`);
      }
      setFile({ name: chosen.name, backup, preview: await workspace.restore(backup, true) });
    });
  };

  const restore = () =>
    file && run('restore', async () => {
      const result = await workspace.restore(file.backup, false);
      setFile(null);
      setMessage(`Restored. ${countText(result.added) || 'Nothing new'} added.`);
      await onRestored();
    });

  return (
    <section id="backup" aria-labelledby="backup-title" className="scroll-mt-4">
      <h2 id="backup-title" className="text-lg font-bold">Backup and restore</h2>
      <p className="text-sm text-[var(--muted)] max-w-2xl mb-3">One file with your projects, applicants, pursuits, tasks, messages and awards. Restoring adds what is missing and never overwrites what you have now.</p>
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-2">
        <Button busy={busy === 'download'} onClick={download}><Download className="w-4 h-4" aria-hidden="true" /> Download a backup</Button>
        <Button busy={busy === 'preview'} onClick={() => picker.current?.click()}><Upload className="w-4 h-4" aria-hidden="true" /> Restore from a file</Button>
        <input ref={picker} type="file" accept=".json,application/json" className="hidden" aria-label="Backup file" onChange={(event) => choose(event.target.files?.[0])} />
      </div>
      <p role="status" className="mt-3 text-sm">{message}</p>
      {file && (
        <div className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-4 text-sm max-w-2xl">
          <h3 className="font-semibold break-words">What {file.name} would do</h3>
          <p className="mt-2"><span className="text-[var(--muted)]">Add: </span>{countText(file.preview.added) || 'nothing'}</p>
          <p><span className="text-[var(--muted)]">Already here, left as they are: </span>{countText(file.preview.kept) || 'none'}</p>
          {file.preview.problems.length > 0 && (
            <>
              <p className="mt-3 font-medium">Could not be read and would be skipped</p>
              <ul className="mt-1 list-disc pl-5 max-h-48 overflow-y-auto space-y-1">{file.preview.problems.map((problem, index) => <li key={index} className="break-words">{problem}</li>)}</ul>
            </>
          )}
          <p className="mt-3 text-[var(--muted)]">Nothing has been changed yet.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="primary" busy={busy === 'restore'} disabled={!countText(file.preview.added)} onClick={restore}>Restore these</Button>
            <Button onClick={() => setFile(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** { projects: 2, tasks: 1, awards: 0 } -> "2 projects, 1 task" */
const countText = (counts: Record<string, number>): string =>
  Object.entries(counts).filter(([, count]) => count > 0).map(([kind, count]) => `${count} ${count === 1 ? words(kind).toLowerCase().replace(/s$/, '') : words(kind).toLowerCase()}`).join(', ');
