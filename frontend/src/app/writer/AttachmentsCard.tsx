'use client';

/** The documents to send with the application: status, where each is kept, and when it expires. No files are uploaded here. */
import { useEffect, useState } from 'react';
import { Paperclip } from 'lucide-react';

import { Button, Chip, Field, Select, TextInput, type Tone } from '@/components/workspace/ui';
import type { AttachmentItem, AttachmentStatus } from '@/server/types';
import type { StepRunner, UnsavedNote } from './steps';

const STATUS: Record<AttachmentStatus, { label: string; tone: Tone }> = {
  needed: { label: 'Still needed', tone: 'caution' },
  ready: { label: 'Ready', tone: 'good' },
  not_applicable: { label: 'Does not apply', tone: 'muted' },
};
const OPTIONS = (Object.keys(STATUS) as AttachmentStatus[]).map((value) => ({ value, label: STATUS[value].label }));

function Item({ item, path, disabled, step, onUnsaved }: { item: AttachmentItem; path: string; disabled: boolean; step: StepRunner; onUnsaved: UnsavedNote }) {
  const [status, setStatus] = useState(item.status);
  const [location, setLocation] = useState(item.location ?? '');
  const [expires, setExpires] = useState(item.expires_on ?? '');
  /** The saved document these fields started from. */
  const [start, setStart] = useState(item);
  const changed = status !== start.status || location.trim() !== (start.location ?? '') || expires !== (start.expires_on ?? '');
  const sync = (from: AttachmentItem) => {
    setStart(from);
    setStatus(from.status);
    setLocation(from.location ?? '');
    setExpires(from.expires_on ?? '');
  };
  const [saved, setSaved] = useState(false);
  // A newer save fills the fields, but never on top of what is being typed.
  if (start.version !== item.version && (!changed || saved)) {
    sync(item);
    setSaved(false);
  }
  const moved = changed && start.version !== item.version && !disabled;
  useEffect(() => {
    onUnsaved(`attachment:${item.id}`, changed ? 'the attachments' : null);
    return () => onUnsaved(`attachment:${item.id}`, null);
  }, [changed, item.id, onUnsaved]);
  const save = async () => {
    if (await step('attachment', 'PUT', `${path}/${item.id}`, { version: item.version, status, location: location.trim() || null, expires_on: expires || null })) setSaved(true);
  };
  const removable = item.source === 'added' || item.no_longer_required;
  return (
    <li className="rounded border border-gray-800 p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words font-medium">{item.name}</span>
        <Chip tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Chip>
        {item.no_longer_required && <Chip>No longer in the requirements</Chip>}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select label="Status" options={OPTIONS} value={status} disabled={disabled} onChange={(event) => setStatus(event.target.value as AttachmentStatus)} />
        <TextInput label="Where it is kept" value={location} maxLength={500} disabled={disabled} placeholder="Office drive, Grants folder" onChange={(event) => setLocation(event.target.value)} />
        <TextInput label="Expires on (if it does)" type="date" value={expires} disabled={disabled} onChange={(event) => setExpires(event.target.value)} />
      </div>
      {moved && (
        <p role="alert" className="mt-2 text-sm text-amber-300">
          This document was changed somewhere else, so yours was not saved yet. Save to replace it, or{' '}
          <button type="button" className="underline" onClick={() => sync(item)}>use the saved one</button>.
        </p>
      )}
      {(changed || removable) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {changed && (
            <Button variant="primary" disabled={disabled}
              onClick={() => void save()}>
              Save
            </Button>
          )}
          {removable && <Button disabled={disabled} onClick={() => step('attachment', 'DELETE', `${path}/${item.id}`)}>Remove</Button>}
        </div>
      )}
    </li>
  );
}

export default function AttachmentsCard({ appId, items, disabled, step, onUnsaved }: { appId: string; items: AttachmentItem[]; disabled: boolean; step: StepRunner; onUnsaved: UnsavedNote }) {
  const [name, setName] = useState('');
  const path = `/api/writer/applications/${appId}/attachments`;
  const add = async () => {
    if (await step('attachment', 'POST', path, { name })) setName('');
  };
  return (
    <>
      <h2 className="mb-1 flex items-center gap-2 text-xl font-bold"><Paperclip className="h-5 w-5" aria-hidden="true" /> Attachments</h2>
      <p className="mb-3 text-sm text-gray-400">Everything the funder asks you to send, plus anything you add. GrantFinder keeps the list, not the files.</p>
      {items.length === 0 && <p className="mb-3 text-sm text-gray-500">The requirements list no attachments. Check the funder&apos;s guidelines and add any it asks for.</p>}
      <ul className="space-y-3">
        {items.map((item) => <Item key={item.id} item={item} path={path} disabled={disabled} step={step} onUnsaved={onUnsaved} />)}
      </ul>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <div className="min-w-0 flex-1 basis-56">
          <Field label="Add a document">
            {(props) => <input {...props} className="input" value={name} maxLength={300} disabled={disabled} placeholder="Letter of support" onChange={(event) => setName(event.target.value)} />}
          </Field>
        </div>
        <Button type="submit" disabled={disabled || !name.trim()}>Add</Button>
      </form>
    </>
  );
}
