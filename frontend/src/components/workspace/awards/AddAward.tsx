'use client';

/** Add an award by hand or from its letter. Reading a letter only proposes: nothing is saved until the person saves it. */
import { useState } from 'react';

import { awards, type Award, type AwardView } from '@/lib/workspaceApi';
import { Button, Chip, Modal, TextArea, formatCents, formatDate, useLoad } from '../ui';
import { useUnsaved } from '../hooks';
import type { useAiStep } from '../correspondence/aiSteps';
import { FormModal, NoKeyNote, StepProgress, fileInputClass, linkVars, useKeptText, useSave } from '../correspondence/common';
import { fileProblem } from '../correspondence/MessageForm';
import { AwardFields, changedFields, loadChoices, problemWith, valuesOf } from './AwardFields';
import { REPORT_KINDS } from './labels';

export interface LetterReading {
  proposed: Partial<Award>;
  quotes: Record<string, string>;
  unclear: string[];
}

type ListKey = 'conditions' | 'budget' | 'payments' | 'reports' | 'metrics';
const LISTS: Array<{ key: ListKey; title: string }> = [
  { key: 'conditions', title: 'Conditions' },
  { key: 'budget', title: 'Budget lines' },
  { key: 'payments', title: 'Payments' },
  { key: 'reports', title: 'Reports' },
  { key: 'metrics', title: 'Results promised' },
];

function describe(key: ListKey, item: unknown): string {
  if (key === 'conditions') return (item as Award['conditions'][number]).text;
  if (key === 'budget') {
    const line = item as Award['budget'][number];
    return `${line.category}: ${formatCents(line.approved_cents)}`;
  }
  if (key === 'payments') {
    const payment = item as Award['payments'][number];
    return `${payment.label}: ${formatCents(payment.expected_cents)}, ${payment.expected_on ? `expected ${formatDate(payment.expected_on)}` : 'no date given'}`;
  }
  if (key === 'reports') {
    const report = item as Award['reports'][number];
    return `${report.title || REPORT_KINDS[report.kind]}, ${report.due_date ? `due ${formatDate(report.due_date)}` : 'no due date given'}`;
  }
  const metric = item as Award['metrics'][number];
  return metric.target ? `${metric.name}: ${metric.target}` : metric.name;
}

export function AddAward({ reading, prefill, onSaved, onClose }: { reading?: LetterReading; prefill?: Partial<Award>; onSaved: (award: AwardView) => void; onClose: () => void }) {
  const [start] = useState(() => valuesOf({ status: 'active', ...prefill, ...reading?.proposed }));
  const [values, setValues] = useState(start);
  const [left, setLeft] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const { data: choices } = useLoad(loadChoices);
  const save = useSave();
  const found = LISTS.filter(({ key }) => (reading?.proposed[key]?.length ?? 0) > 0);
  const kept = (key: ListKey) => ((reading?.proposed[key] ?? []) as unknown[]).filter((_, index) => !left.includes(`${key}.${index}`));

  const submit = () => {
    const bad = problemWith(values);
    setProblem(bad);
    if (bad) return;
    void save.run('save', async () => {
      const lists = Object.fromEntries(found.map(({ key }) => [key, kept(key)]));
      const { status, title, funder, ...rest } = changedFields(values, valuesOf({ status: 'pending' }));
      onSaved(await awards.create({ status: status ?? values.status, title: title ?? values.title, funder: funder ?? values.funder, ...rest, ...lists, ...(prefill?.pursuit_id ? { pursuit_id: prefill.pursuit_id, application_id: prefill.application_id } : {}), source_note: reading ? reading.proposed.source_note ?? 'award letter' : 'typed in' }));
    });
  };

  return (
    <FormModal wide title={reading ? 'Check what the letter says' : 'Add an award'} dirty={Boolean(reading) || Object.keys(changedFields(values, start)).length > 0} submitLabel="Save the award" save={save} onClose={onClose} onSubmit={submit}>
      {reading ? (
        <>
          <p className="text-sm text-[var(--muted)]">Nothing is saved yet. Each value shows the words it was read from. Fix anything that is wrong, then save.</p>
          {reading.unclear.length > 0 && (
            <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm">
              <p className="font-medium">Check these yourself</p>
              <ul className="mt-1 list-disc pl-5 space-y-1">{reading.unclear.map((line, index) => <li key={index} className="break-words">{line}</li>)}</ul>
            </div>
          )}
        </>
      ) : <p className="text-sm text-[var(--muted)]">Only the name and the funder are needed. Leave anything you don&apos;t know empty and add it later.</p>}
      <AwardFields values={values} onChange={(patch) => setValues((current) => ({ ...current, ...patch }))} choices={choices} quotes={reading?.quotes} />
      {found.map(({ key, title }) => (
        <fieldset key={key} className="text-sm">
          <legend className="font-semibold mb-1">{title} in the letter</legend>
          <ul className="space-y-2">
            {(reading!.proposed[key] as unknown[]).map((item, index) => {
              const name = `${key}.${index}`;
              const quote = reading!.quotes[name];
              const text = describe(key, item);
              return (
                <li key={name}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1 accent-[var(--primary)]" checked={!left.includes(name)} onChange={(event) => setLeft((current) => (event.target.checked ? current.filter((entry) => entry !== name) : [...current, name]))} />
                    <span className="min-w-0 break-words">{text}
                      {quote && quote !== text && <span className="block text-xs text-[var(--muted)] border-l-2 border-[var(--card-border)] pl-2 mt-1">In the letter: &ldquo;{quote}&rdquo;</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ))}
      {problem && <p role="alert" className="text-sm rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3">{problem}</p>}
    </FormModal>
  );
}

/** Paste or upload the letter. The reading runs as a step the awards page follows, so closing this doesn't stop it. */
export function LetterDialog({ ai, hasKey, onTypeIt, onClose }: { ai: ReturnType<typeof useAiStep>; hasKey: boolean | null; onTypeIt: () => void; onClose: () => void }) {
  const [text, setText] = useKeptText('award-letter');
  useUnsaved(Boolean(text?.trim())); // closing keeps the text; a reload would not
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const start = () => {
    ai.dismiss();
    ai.run('letter', () => (file ? awards.readLetterFile(file) : awards.readLetter(text ?? '')));
  };
  return (
    <Modal open wide title="Add from an award letter" onClose={onClose}>
      <div className={`${linkVars} space-y-4`}>
        {hasKey === false ? (
          <>
            <NoKeyNote what="Reading a letter for you" />
            <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={onTypeIt}>Type it in instead</Button></div>
          </>
        ) : (
          <>
            <p className="text-sm text-[var(--muted)]">Claude finds the amounts, dates, conditions and reports in the letter and shows the words each came from. You check them before anything is saved.</p>
            <TextArea label="Letter or agreement" rows={9} placeholder="Paste the full text here" value={text ?? ''} disabled={ai.running || file !== null} onChange={(event) => setText(event.target.value || null)} hint={file ? 'Reading the file below instead. Clear it to paste text.' : undefined} />
            <div>
              <label htmlFor="letter-file" className="block text-sm font-medium mb-1">Or upload the file</label>
              <input id="letter-file" type="file" accept=".pdf,.docx,.txt" disabled={ai.running} className={fileInputClass} aria-describedby="letter-file-hint"
                onChange={(event) => {
                  const next = event.target.files?.[0] ?? null;
                  const bad = next && fileProblem(next, ['.pdf', '.docx', '.txt']);
                  setProblem(bad || null);
                  setFile(bad ? null : next);
                  if (bad) event.target.value = '';
                }} />
              <p id="letter-file-hint" className="mt-1 text-xs text-[var(--muted)]">PDF, Word (.docx) or text, up to 4 MB.</p>
            </div>
            {problem && <p role="alert" className="text-sm rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3">{problem}</p>}
            <StepProgress step={ai.step} label="Reading the letter." onDismiss={ai.dismiss} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={onClose}>{ai.running ? 'Close and keep reading' : 'Cancel'}</Button>
              <Button variant="primary" busy={ai.running} disabled={!file && !text?.trim()} onClick={start}>Read the letter</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Shown on the awards page while a letter is being read, or once reading it failed. */
export function LetterBanner({ ai, onOpen }: { ai: ReturnType<typeof useAiStep>; onOpen: () => void }) {
  if (!ai.step) return null;
  return (
    <div>
      <StepProgress step={ai.step} label="Reading the award letter." onDismiss={ai.dismiss} />
      {ai.step.status === 'failed' && <Button className="mb-4" onClick={onOpen}>Open the letter again</Button>}
    </div>
  );
}

export const MetChip = ({ met }: { met: boolean }) => <Chip tone={met ? 'good' : 'caution'}>{met ? 'Met' : 'Not met yet'}</Chip>;
