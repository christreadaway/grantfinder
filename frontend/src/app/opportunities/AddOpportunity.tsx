'use client';

import { useState } from 'react';

import { Button, ErrorNote, Modal, TextArea, TextInput, useAction } from '@/components/workspace/ui';
import { useUnsaved } from '@/components/workspace/hooks';
import { workspace } from '@/lib/workspaceApi';

const BLANK = { grant_name: '', funder: '', url: '', deadline: '', amount: '', description: '' };

/** A grant someone heard about. Closing the form keeps what was typed until the page is left. */
export function AddOpportunity({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (grantId: string, existing: boolean, name: string) => Promise<void> }) {
  const [form, setForm] = useState(BLANK);
  const { busy, error, setError, run } = useAction();
  useUnsaved(open && Object.values(form).some((value) => value.trim() !== ''));
  const field = (key: keyof typeof BLANK) => ({ value: form[key], onChange: (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value }) });

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    const text = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim()])) as typeof BLANK;
    if (!text.grant_name || !text.funder) {
      setError('Enter the grant name and the funder. Everything else can wait.');
      return;
    }
    const url = text.url && !/^[a-z][a-z0-9+.-]*:/i.test(text.url) ? `https://${text.url}` : text.url;
    void run('add', async () => {
      const { grant_id, existing } = await workspace.addOpportunity({
        grant_name: text.grant_name,
        funder: text.funder,
        ...(url && { url }),
        ...(text.deadline && { deadline: text.deadline }),
        ...(text.amount && { amount: text.amount }),
        ...(text.description && { description: text.description }),
      });
      setForm(BLANK);
      await onAdded(grant_id, existing, text.grant_name);
    });
  };

  return (
    <Modal open={open} onClose={onClose} title="Add an opportunity by hand">
      <form onSubmit={add} className="space-y-4">
        <ErrorNote message={error} />
        <TextInput label="Grant name" required maxLength={300} {...field('grant_name')} />
        <TextInput label="Funder" required maxLength={300} {...field('funder')} />
        <TextInput label="Funder's page (optional)" inputMode="url" placeholder="example.org/grants" maxLength={1000} {...field('url')} />
        <div className="grid sm:grid-cols-2 gap-4">
          <TextInput label="Deadline (optional)" placeholder="March 1, 2027 or Rolling" maxLength={200} {...field('deadline')} />
          <TextInput label="Amount (optional)" placeholder="Up to $25,000" maxLength={200} {...field('amount')} />
        </div>
        <TextArea label="What it funds and who may apply (optional)" hint="The funder's own words are best. The eligibility rules read them." rows={4} maxLength={5000} {...field('description')} />
        <p className="text-sm text-[var(--muted)]">It starts under Verify first until its rules are known.</p>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={busy !== null}>Add it</Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
