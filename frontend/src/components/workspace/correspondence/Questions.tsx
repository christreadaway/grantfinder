'use client';

/** What the funder is asking for: each question with the words it came from, an answer, an owner and a due date. */
import { useState } from 'react';

import { correspondence, type Correspondence, type MessageItem } from '@/lib/workspaceApi';
import { Button, Chip, Select, TextArea, TextInput } from '../ui';
import { useUnsaved } from '../hooks';
import { Due, FormModal, NoKeyNote, SaveProblem, Section, StepProgress, linkClass, useKeptText, useSave } from './common';
import type { useAiStep } from './aiSteps';

const KINDS: Record<MessageItem['kind'], string> = { question: 'Question', request: 'Request', obligation: 'Obligation', deadline: 'Deadline' };

function Item({ message, item, onChanged, onQuote }: { message: Correspondence; item: MessageItem; onChanged: (message: Correspondence) => void; onQuote: (quote: string) => void }) {
  const [typed, setTyped] = useKeptText(`item:${message.id}:${item.id}`);
  const [owner, setOwner] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const save = useSave();
  const answer = typed ?? item.answer ?? '';
  const dirty = (typed !== null && typed !== (item.answer ?? '')) || (owner !== null && owner !== (item.owner_role ?? '')) || (due !== null && due !== (item.due_date ?? ''));
  useUnsaved(dirty);

  const send = (name: string, body: Parameters<typeof correspondence.answer>[2]) =>
    save.run(name, async () => {
      onChanged(await correspondence.answer(message.id, item.id, body));
      setEditing(false);
    });
  const saveAnswer = async () => {
    const text = answer.trim();
    const ok = await send('save', { answer: text || null, status: text ? 'answered' : 'open', owner_role: (owner ?? item.owner_role ?? '').trim() || null, due_date: (due ?? item.due_date) || null });
    if (ok) {
      setTyped(null);
      setOwner(null);
      setDue(null);
    }
  };

  const closed = item.status !== 'open' && !editing && !dirty;
  return (
    <li className="py-4 border-t border-[var(--card-border)] first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <Chip>{KINDS[item.kind] ?? 'Item'}</Chip>
        {item.status === 'answered' && <Chip tone="good">Answered</Chip>}
        {item.status === 'not_applicable' && <Chip>Not needed</Chip>}
        {item.status === 'open' && item.due_date && <span className="text-xs">Due <Due date={item.due_date} /></span>}
      </div>
      <p className="font-medium text-sm break-words">{item.text}</p>
      {item.quote && <blockquote className="mt-1 border-l-2 border-[var(--card-border)] pl-3 text-sm text-[var(--muted)] break-words">
        &ldquo;{item.quote}&rdquo;{' '}
        <button type="button" className={linkClass} onClick={() => onQuote(item.quote)}>Show in the message</button>
      </blockquote>}
      {closed ? (
        <div className="mt-2 text-sm">
          {item.answer && <p className="whitespace-pre-wrap break-words">{item.answer}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {item.owner_role && <span className="text-xs text-[var(--muted)]">Owner: {item.owner_role}</span>}
            <Button className="!py-1.5 !px-3" busy={save.busy !== null} onClick={() => (item.status === 'answered' ? setEditing(true) : void send('reopen', { status: 'open' }))}>
              {item.status === 'answered' ? 'Change the answer' : 'This does need an answer'}
            </Button>
          </div>
          <SaveProblem save={save} />
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <TextArea label="Our answer" rows={3} value={answer} onChange={(event) => setTyped(event.target.value)} placeholder="Type the facts for the reply, or give this to an owner below" />
          <div className="grid sm:grid-cols-2 gap-3">
            <TextInput label="Owner" placeholder="Business manager" maxLength={120} value={owner ?? item.owner_role ?? ''} onChange={(event) => setOwner(event.target.value)} />
            <TextInput label="Due" type="date" value={due ?? item.due_date ?? ''} onChange={(event) => setDue(event.target.value)} />
          </div>
          <SaveProblem save={save} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" className="!py-2" busy={save.busy === 'save'} disabled={!dirty || save.busy !== null} onClick={saveAnswer}>Save</Button>
            {item.status !== 'not_applicable' && <Button className="!py-2" busy={save.busy === 'skip'} disabled={save.busy !== null || dirty} onClick={() => void send('skip', { status: 'not_applicable' })}>Not needed</Button>}
            {editing && !dirty && <Button className="!py-2" onClick={() => setEditing(false)}>Cancel</Button>}
            {dirty && <Button className="!py-2" disabled={save.busy !== null} onClick={() => { setTyped(null); setOwner(null); setDue(null); setEditing(false); }}>Undo</Button>}
          </div>
        </div>
      )}
    </li>
  );
}

function AddItem({ message, onChanged, onClose }: { message: Correspondence; onChanged: (message: Correspondence) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<MessageItem['kind']>('question');
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState('');
  const save = useSave();
  return (
    <FormModal title="Add a question or request" dirty={Boolean(text || owner || due)} submitLabel="Add" save={save} disabled={!text.trim()} onClose={onClose}
      onSubmit={() => void save.run('add', async () => {
        onChanged(await correspondence.addItem(message.id, { kind, text: text.trim(), owner_role: owner.trim() || null, due_date: due || null }));
        onClose();
      })}>
      <TextArea label="What do they need?" rows={3} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} />
      <div className="grid sm:grid-cols-3 gap-3">
        <Select label="Type" value={kind} options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} onChange={(event) => setKind(event.target.value as MessageItem['kind'])} />
        <TextInput label="Owner" placeholder="Principal" maxLength={120} value={owner} onChange={(event) => setOwner(event.target.value)} />
        <TextInput label="Due" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
      </div>
    </FormModal>
  );
}

export function Questions({ message, ai, hasKey, onChanged, onQuote }: { message: Correspondence; ai: ReturnType<typeof useAiStep>; hasKey: boolean | null; onChanged: (message: Correspondence) => void; onQuote: (quote: string) => void }) {
  const finding = ai.step?.name === 'extract' ? ai.step : null;
  const none = message.items.length === 0;
  const over = message.status === 'closed' || message.status === 'sent';
  const [adding, setAdding] = useState(false);
  return (
    <Section title="What they are asking for" intro={none ? undefined : 'Answers saved here are what the reply is written from.'}
      actions={!over && (
        <>
          {hasKey !== false && (
            <Button className="!py-1.5 !px-3" variant={none ? 'primary' : 'secondary'} busy={finding?.status === 'running'} disabled={ai.running} onClick={() => ai.run('extract', () => correspondence.extract(message.id))}>
              {none ? 'Find the questions' : 'Check again'}
            </Button>
          )}
          <Button className="!py-1.5 !px-3" onClick={() => setAdding(true)}>Add one</Button>
        </>
      )}>
      {adding && <AddItem message={message} onChanged={onChanged} onClose={() => setAdding(false)} />}
      <StepProgress step={finding} label="Reading the message." onDismiss={ai.dismiss} />
      {none ? (
        <div className="space-y-2">
          <p className="text-sm text-[var(--muted)]">
            No questions are listed yet. Claude can read the message and list each question, request and deadline with the exact words it came from. Or add them yourself.
          </p>
          {hasKey === false && <NoKeyNote what="Finding the questions for you" />}
        </div>
      ) : (
        <ul>{message.items.map((item) => <Item key={item.id} message={message} item={item} onChanged={onChanged} onQuote={onQuote} />)}</ul>
      )}
    </Section>
  );
}
