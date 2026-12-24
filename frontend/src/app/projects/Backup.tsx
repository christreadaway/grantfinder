'use client';

import { Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button, ErrorNote, useAction, words } from '@/components/workspace/ui';
import { saveFile } from '@/lib/download';
import { workspace } from '@/lib/workspaceApi';

type Preview = Awaited<ReturnType<typeof workspace.restore>>;
const MAX_BYTES = 4_200_000;
const PARTS = ['setup', 'workspace', 'correspondence', 'writer'] as const;

/** Download everything as one file, or bring a file back in after seeing what it would add. */
export function Backup({ onRestored }: { onRestored: () => Promise<void> }) {
  const picker = useRef<HTMLInputElement>(null);
  const { busy, error, setError, run } = useAction();
  const [file, setFile] = useState<{ name: string; backup: unknown; preview: Preview } | null>(null);
  const [message, setMessage] = useState('');

  const save = (backup: Record<string, unknown>, part?: string): string => {
    const name = `grantfinder-backup-${new Date().toLocaleDateString('en-CA')}${part ? `-${part}` : ''}.json`;
    // Compact on purpose: a restore can take about 4 MB.
    saveFile(new Blob([JSON.stringify(backup)], { type: 'application/json' }), name);
    return name;
  };
  const download = () =>
    run('download', async () => {
      setMessage('');
      const privately = 'Keep it somewhere private, because it has your funding details in it.';
      try {
        const backup = await workspace.backup();
        const notes = Array.isArray(backup.notes) ? backup.notes.filter((note) => typeof note === 'string').join(' ') : '';
        setMessage(`Saved ${save(backup)} to your downloads. ${privately}${notes ? ` ${notes}` : ''}`);
        return;
      } catch (problem) {
        if ((problem as { response?: { status?: number } }).response?.status !== 413) throw problem;
      }
      // Too large for one file: get every part before saving any, so a failure can't leave a set that looks complete.
      const parts: Array<[string, Record<string, unknown>]> = [];
      for (const [index, part] of PARTS.entries()) {
        setMessage(`Your backup is large, so it comes in ${PARTS.length} files. Getting ${index + 1} of ${PARTS.length}...`);
        parts.push([part, await workspace.backup(part)]);
      }
      for (const [part, backup] of parts) {
        save(backup, part);
        await new Promise((resolve) => setTimeout(resolve, 400)); // browsers drop downloads started all at once
      }
      setMessage(`Saved ${PARTS.length} files to your downloads (${PARTS.join(', ')}). You need all of them to restore, one at a time and in any order. If your browser asks, allow several downloads. Keep them somewhere private.`);
    });

  const choose = (chosen: File | undefined) => {
    if (picker.current) picker.current.value = ''; // so the same file can be picked again
    if (!chosen) return;
    setFile(null);
    setMessage('');
    if (chosen.size > MAX_BYTES) {
      setError(`${chosen.name} is over 4 MB, which is too big to restore in one go. Download the backup again and restore its parts one at a time.`);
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
      setMessage(`Restored. ${countText(result.added) || 'Nothing new'} added.${result.problems.length ? ` ${result.problems.length} could not be read and were skipped.` : ''}`);
      await onRestored();
    });

  return (
    <section id="backup" aria-labelledby="backup-title" className="scroll-mt-4">
      <h2 id="backup-title" className="text-lg font-bold">Backup and restore</h2>
      <p className="text-sm text-[var(--muted)] max-w-2xl mb-3">Everything you have here except your Claude key: profile, grants, projects, pursuits, tasks, messages, awards and applications. Restoring adds what is missing and never overwrites what you have now.</p>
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
