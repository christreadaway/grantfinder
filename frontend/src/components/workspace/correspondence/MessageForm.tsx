'use client';

/** Log a message (paste it or upload the file), and edit the details around one. The original text is never editable. */
import { useRef, useState } from 'react';

import { correspondence, type Correspondence, type CorrespondenceCategory, type CorrespondenceStatus } from '@/lib/workspaceApi';
import { Select, TextArea, TextInput } from '../ui';
import { FormModal, localToday, useSave } from './common';
import { CATEGORIES, NEXT_STATUSES, STATUSES } from './labels';
import { LinkFields, useLinkOptions } from './links';

const categoryOptions = Object.entries(CATEGORIES).map(([value, label]) => ({ value, label }));
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** Why this file can't be uploaded, or null. */
export function fileProblem(file: File, types: string[]): string | null {
  if (!types.some((type) => file.name.toLowerCase().endsWith(type))) return `Choose a ${types.join(', ')} file.`;
  if (file.size > MAX_FILE_BYTES) return 'This file is over 4 MB. Save a smaller copy, or just the pages that matter, and try again.';
  if (file.size === 0) return 'This file is empty. Choose another one.';
  return null;
}

const blank = {
  direction: 'incoming' as Correspondence['direction'],
  funder: '',
  subject: '',
  counterpart: '',
  message_date: '',
  body: '',
  category: 'other' as CorrespondenceCategory,
  status: 'new' as CorrespondenceStatus,
  response_due: '',
  owner_role: '',
  grant_id: null as string | null,
  pursuit_id: null as string | null,
  application_id: null as string | null,
  award_id: null as string | null,
  reply_to_id: null as string | null,
};
type Values = typeof blank;

const fromRecord = (message: Correspondence): Values => ({
  direction: message.direction,
  funder: message.funder,
  subject: message.subject,
  counterpart: message.counterpart ?? '',
  message_date: message.message_date ?? '',
  body: '',
  category: message.category,
  status: message.status,
  response_due: message.response_due ?? '',
  owner_role: message.owner_role ?? '',
  grant_id: message.grant_id,
  pursuit_id: message.pursuit_id,
  application_id: message.application_id,
  award_id: message.award_id,
  reply_to_id: message.reply_to_id,
});

/** Text fields go out trimmed, and an emptied optional field goes out as null. */
function toBody(values: Partial<Values>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    if (typeof value !== 'string') return [key, value];
    const text = key === 'body' ? value : value.trim();
    return [key, text === '' && ['counterpart', 'message_date', 'response_due', 'owner_role'].includes(key) ? null : text];
  }));
}

export function LogMessage({ initial, onSaved, onClose }: { initial?: Partial<Values>; onSaved: (message: Correspondence, note: string | null) => void; onClose: () => void }) {
  const [start] = useState<Values>(() => ({ ...blank, message_date: localToday(), ...initial }));
  const [values, setValues] = useState(start);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const links = useLinkOptions();
  const save = useSave();
  // The record made by a first try whose upload failed: trying again adds the file to it, never a second message.
  const created = useRef<Correspondence | null>(null);
  const set = (patch: Partial<Values>) => setValues((current) => ({ ...current, ...patch }));
  const incoming = values.direction === 'incoming';

  const submit = () => {
    // A linked record already says who the funder is.
    if (!values.funder.trim() && !values.award_id && !values.application_id && !values.pursuit_id && !values.grant_id) return setProblem('Enter the funder this message is from or to.');
    if (!values.subject.trim()) return setProblem('Enter a subject, like "Question about your budget".');
    if (!values.body.trim() && !file) return setProblem('Paste the message, or choose the file it is in.');
    if (!incoming && !values.message_date) return setProblem('Enter the date you sent it.');
    setProblem(null);
    void save.run('log', async () => {
      if (!created.current) {
        created.current = await correspondence.create({ ...toBody(values), status: undefined, ...(incoming ? {} : { response_due: null, sent_on: values.message_date }) });
      }
      let message = created.current;
      if (file) message = await correspondence.attach(message.id, file);
      onSaved(message, null);
    });
  };
  const close = () => {
    // The message itself was saved even though its file was not: show it instead of dropping it.
    if (created.current) onSaved(created.current, 'The message was saved without its file. Add the file under the original message.');
    else onClose();
  };

  return (
    <FormModal wide title="Log a message" dirty={file !== null || (Object.keys(start) as Array<keyof Values>).some((key) => values[key] !== start[key])} onClose={close} onSubmit={submit} submitLabel="Save the message" save={save}>
      <p className="text-sm text-[var(--muted)]">Paste the email or letter exactly as it was written. Once saved, the original can&apos;t be changed.</p>
      <div className="grid sm:grid-cols-2 gap-4">
        <Select label="Direction" value={values.direction} onChange={(event) => set({ direction: event.target.value as Values['direction'] })}
          options={[{ value: 'incoming', label: 'The funder wrote to us' }, { value: 'outgoing', label: 'We wrote to the funder' }]} />
        <TextInput label="Funder" value={values.funder} maxLength={300} onChange={(event) => set({ funder: event.target.value })} />
        <TextInput label="Subject" value={values.subject} maxLength={300} onChange={(event) => set({ subject: event.target.value })} />
        <TextInput label={incoming ? 'From' : 'To'} hint="Optional, for example Program officer" value={values.counterpart} maxLength={300} onChange={(event) => set({ counterpart: event.target.value })} />
      </div>
      <TextArea label="Message" rows={8} value={values.body} onChange={(event) => set({ body: event.target.value })} placeholder="Paste the full message here" />
      <div>
        <label htmlFor="log-file" className="block text-sm font-medium mb-1">Or upload the file</label>
        <input id="log-file" type="file" accept=".pdf,.docx,.txt" className="block w-full text-sm file:btn file:mr-3 file:!py-2 file:bg-[var(--secondary)] file:text-[var(--foreground)] file:border file:border-solid file:border-[var(--card-border)]"
          aria-describedby="log-file-hint"
          onChange={(event) => {
            const next = event.target.files?.[0] ?? null;
            const bad = next && fileProblem(next, ['.pdf', '.docx', '.txt']);
            setProblem(bad || null);
            setFile(bad ? null : next);
            if (bad) event.target.value = '';
          }} />
        <p id="log-file-hint" className="mt-1 text-xs text-[var(--muted)]">PDF, Word (.docx) or text, up to 4 MB.</p>
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <TextInput label={incoming ? 'Date received' : 'Date sent'} type="date" max={localToday()} value={values.message_date} onChange={(event) => set({ message_date: event.target.value })} />
        <Select label="What it is about" value={values.category} options={categoryOptions} onChange={(event) => set({ category: event.target.value as CorrespondenceCategory })} />
        {incoming && <TextInput label="Reply due" type="date" hint="Leave empty if the message gives no date" value={values.response_due} onChange={(event) => set({ response_due: event.target.value })} />}
        <TextInput label="Owner" hint="A role, like Principal or Business manager" value={values.owner_role} maxLength={120} onChange={(event) => set({ owner_role: event.target.value })} />
      </div>
      <fieldset>
        <legend className="text-sm font-semibold mb-2">Link it to (optional)</legend>
        <LinkFields options={links.data} value={values} onChange={(patch, funder) => set({ ...patch, ...(funder && !values.funder.trim() ? { funder } : {}) })} />
      </fieldset>
      {problem && <p role="alert" className="text-sm rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3">{problem}</p>}
    </FormModal>
  );
}

/** Everything around a message except its text. Sends only the fields that were changed. */
export function EditMessage({ message, onSaved, onReload, onClose }: { message: Correspondence; onSaved: (message: Correspondence) => void; onReload: () => Promise<unknown>; onClose: () => void }) {
  const [edits, setEdits] = useState<Partial<Values>>({});
  const saved = fromRecord(message);
  const values = { ...saved, ...edits };
  const links = useLinkOptions();
  const save = useSave();
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<Values>) => setEdits((current) => ({ ...current, ...patch }));
  const changed = Object.fromEntries(Object.entries(edits).filter(([key, value]) => value !== saved[key as keyof Values])) as Partial<Values>;
  const dirty = Object.keys(changed).length > 0;
  const statuses = [message.status, ...NEXT_STATUSES[message.status].filter((status) =>
    (status !== 'draft' || message.drafts.length > 0) && (message.status !== 'closed' || (status === 'sent') === Boolean(message.sent_on)))];

  const submit = () => {
    if (!values.funder.trim() || !values.subject.trim()) return setProblem('A message needs a funder and a subject.');
    setProblem(null);
    if (!dirty) return onClose();
    void save.run('details', async () => onSaved(await correspondence.update(message.id, { ...toBody(changed), version: message.version }))).then((ok) => ok && onClose());
  };

  return (
    <FormModal wide title="Edit details" dirty={dirty} onClose={onClose} onSubmit={submit} submitLabel="Save" save={save} onReload={onReload}>
      <p className="text-sm text-[var(--muted)]">The original message itself can&apos;t be changed.</p>
      <div className="grid sm:grid-cols-2 gap-4">
        <TextInput label="Funder" value={values.funder} maxLength={300} onChange={(event) => set({ funder: event.target.value })} />
        <TextInput label="Subject" value={values.subject} maxLength={300} onChange={(event) => set({ subject: event.target.value })} />
        <TextInput label={values.direction === 'incoming' ? 'From' : 'To'} value={values.counterpart} maxLength={300} onChange={(event) => set({ counterpart: event.target.value })} />
        <TextInput label={values.direction === 'incoming' ? 'Date received' : 'Date sent'} type="date" value={values.message_date} onChange={(event) => set({ message_date: event.target.value })} />
        <Select label="What it is about" value={values.category} options={categoryOptions} onChange={(event) => set({ category: event.target.value as CorrespondenceCategory })} />
        <TextInput label="Reply due" type="date" value={values.response_due} onChange={(event) => set({ response_due: event.target.value })} />
        <TextInput label="Owner" hint="A role, like Principal or Business manager" value={values.owner_role} maxLength={120} onChange={(event) => set({ owner_role: event.target.value })} />
        <Select label="Status" hint="Approving and recording a sent reply are done from the reply itself" value={values.status}
          options={statuses.map((value) => ({ value, label: STATUSES[value].label }))}
          onChange={(event) => set({ status: event.target.value as CorrespondenceStatus })} />
      </div>
      <fieldset>
        <legend className="text-sm font-semibold mb-2">Linked to</legend>
        <LinkFields options={links.data} value={values} onChange={(patch) => set(patch)} />
      </fieldset>
      {problem && <p role="alert" className="text-sm rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3">{problem}</p>}
    </FormModal>
  );
}
