'use client';

/** Bring awards in from a spreadsheet: look at every row first, then add only the ones that are ready. */
import { useState } from 'react';

import { awards, type ImportPreview } from '@/lib/workspaceApi';
import { saveFile } from '@/lib/download';
import { Button, Chip, Modal, formatCents, words } from '../ui';
import { SaveProblem, useSave } from '../correspondence/common';
import { fileProblem } from '../correspondence/MessageForm';
import { DataTable } from './DataTable';
import { STATUSES } from './labels';

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

export function ImportAwards({ onImported, onClose }: { onImported: () => void; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const save = useSave();

  const choose = (next: File | null) => {
    setPreview(null);
    setFile(next);
    save.clear();
    if (!next) return;
    const bad = fileProblem(next, ['.xlsx', '.csv']);
    if (bad) return save.setError(bad);
    void save.run('preview', async () => setPreview(await awards.importPreview(next)));
  };
  const commit = () => file && void save.run('import', async () => {
    const result = await awards.importCommit(file);
    setAdded(result.added);
    onImported();
  });

  if (added !== null) {
    return (
      <Modal open title="Import finished" onClose={onClose}>
        <p className="text-sm" role="status">{added === 0 ? 'No awards were added.' : `${plural(added, 'award')} added. Open each one to add its payments, reports and conditions.`}</p>
        <div className="mt-5 flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
      </Modal>
    );
  }
  return (
    <Modal open wide title="Import from a spreadsheet" onClose={() => !save.busy && onClose()}>
      <p className="text-sm text-[var(--muted)]">Use one row per award, with a header row. Award name and Funder are needed; Awarded, Status, Term start, Term end and Award number are read when they are there. Nothing is added until you have seen every row.</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0">
          <label htmlFor="import-file" className="block text-sm font-medium mb-1">Spreadsheet</label>
          <input id="import-file" type="file" accept=".xlsx,.csv" disabled={save.busy !== null} aria-describedby="import-hint" className="block w-full text-sm file:mr-3 file:rounded-lg file:px-4 file:py-2 file:bg-[var(--secondary)] file:text-[var(--foreground)] file:border file:border-solid file:border-[var(--card-border)]"
            onChange={(event) => choose(event.target.files?.[0] ?? null)} />
        </div>
        <Button onClick={() => saveFile('Award name,Funder,Award number,Status,Requested,Awarded,Term start,Term end\n', 'awards-template.csv', 'text/csv')}>Download a blank one</Button>
      </div>
      <p id="import-hint" className="mt-1 text-xs text-[var(--muted)]">Excel (.xlsx) or .csv, up to 4 MB.</p>
      {save.busy === 'preview' && <p role="status" className="mt-4 text-sm text-[var(--muted)]">Reading the spreadsheet...</p>}
      <SaveProblem save={save} />
      {preview && (
        <div className="mt-4">
          <p role="status" className="text-sm font-medium mb-2">
            {[`${plural(preview.ready, 'award')} ready to add`, preview.duplicates ? `${preview.duplicates} already here` : '', preview.problems ? `${preview.problems} with problems` : ''].filter(Boolean).join(', ')}.
            {(preview.duplicates > 0 || preview.problems > 0) && ' Only the ready rows are added.'}
          </p>
          {preview.rows.length > 0 && (
            <div className="rounded-lg border border-[var(--card-border)] max-h-[45vh] overflow-y-auto" tabIndex={0} role="region" aria-label="Rows found">
              <DataTable label="Rows in the spreadsheet"
                columns={[{ label: 'Award', width: 'minmax(0,2fr)' }, { label: 'Row', width: '3rem' }, { label: 'Awarded', width: '7rem', right: true }, { label: 'Status', width: 'minmax(0,1fr)' }, { label: 'Result', width: 'minmax(0,1.6fr)' }]}
                rows={preview.rows.map((row) => ({
                  key: String(row.row),
                  cells: [
                    <div key="award"><span className="font-medium">{row.title || 'No name'}</span><span className="block text-[var(--muted)]">{row.funder || 'No funder'}</span></div>,
                    row.row,
                    formatCents(row.awarded_cents),
                    STATUSES[row.status as keyof typeof STATUSES]?.label ?? words(row.status || 'unknown'),
                    <div key="result">
                      {row.duplicate_of ? <Chip>Already here, skipped</Chip> : row.problems.length ? <Chip tone="bad">Fix this row</Chip> : <Chip tone="good">Ready</Chip>}
                      {row.problems.map((line, index) => <span key={index} className="block mt-1 text-xs">{line}</span>)}
                    </div>,
                  ],
                }))} />
            </div>
          )}
        </div>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose} disabled={save.busy !== null}>Cancel</Button>
        <Button variant="primary" busy={save.busy === 'import'} disabled={!preview || preview.ready === 0 || save.busy !== null} onClick={commit}>{preview?.ready ? `Add ${plural(preview.ready, 'award')}` : 'Add awards'}</Button>
      </div>
    </Modal>
  );
}
