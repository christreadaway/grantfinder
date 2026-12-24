'use client';

/** The correspondence inbox: every logged message, grouped by what has to happen next. */
import { Paperclip } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import type { Correspondence } from '@/lib/workspaceApi';
import { Button, Chip, Empty, formatDate } from '../ui';
import { Due, daysUntil } from './common';
import { CATEGORIES, FOLDERS, STATUSES, byDue, folderOf, openItems } from './labels';

const columns = 'md:grid-cols-[minmax(0,1fr)_8rem_7.5rem_6.5rem] lg:grid-cols-[minmax(0,1fr)_9rem_8.5rem_8.5rem]';

function Row({ message }: { message: Correspondence }) {
  const open = openItems(message).length;
  const done = folderOf(message) === 'done';
  const status = STATUSES[message.status];
  return (
    <li className="border-t border-[var(--card-border)] first:border-t-0">
      <Link href={`/correspondence?id=${encodeURIComponent(message.id)}`}
        className={`grid gap-x-4 gap-y-1.5 px-4 py-3 text-sm hover:bg-[var(--secondary)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--primary)] ${columns}`}>
        <span className="min-w-0">
          <span className="flex items-center gap-2 min-w-0">
            <span className={`truncate ${message.status === 'new' ? 'font-bold' : 'font-medium'}`}>{message.subject || 'No subject'}</span>
            {message.attachments.length > 0 && <Paperclip className="w-3.5 h-3.5 shrink-0 text-[var(--muted)]" role="img" aria-label="Has a file" />}
          </span>
          <span className="block text-[var(--muted)] truncate">
            {message.direction === 'outgoing' ? 'To ' : ''}{message.funder || 'Funder not named'} · {CATEGORIES[message.category] ?? 'Other'}
            {message.message_date ? ` · ${formatDate(message.message_date)}` : ''}
          </span>
        </span>
        <span className="md:self-center">
          <span className="sr-only">Status: </span>
          <Chip tone={status?.tone}>{status?.label ?? message.status}</Chip>
          {open > 0 && !done && <span className="ml-2 md:ml-0 md:mt-1 md:block text-xs text-[var(--muted)]">{open} open {open === 1 ? 'question' : 'questions'}</span>}
        </span>
        <span className={`md:self-center break-words min-w-0 ${done && !message.owner_role ? 'invisible hidden md:block' : ''}`}>
          <span className="md:sr-only text-[var(--muted)]">Owner: </span>{message.owner_role || <span className="text-[var(--muted)]">No owner yet</span>}
        </span>
        <span className="md:self-center">
          {done ? (
            message.sent_on && <><span className="md:sr-only text-[var(--muted)]">Sent: </span>{formatDate(message.sent_on)}</>
          ) : (
            <><span className="md:sr-only text-[var(--muted)]">Reply due: </span><Due date={message.response_due} /></>
          )}
        </span>
      </Link>
    </li>
  );
}

export function Inbox({ messages, onLog }: { messages: Correspondence[]; onLog: () => void }) {
  const [search, setSearch] = useState('');
  const [owner, setOwner] = useState('');
  const [showDone, setShowDone] = useState(false);
  const owners = useMemo(() => [...new Set(messages.map((message) => message.owner_role).filter((role): role is string => Boolean(role)))].sort(), [messages]);

  if (messages.length === 0) {
    return (
      <Empty title="No messages yet" action={<Button variant="primary" onClick={onLog}>Log a message</Button>}>
        When a funder writes to you, paste the email or upload the letter here. GrantFinder keeps the original, tracks when a reply is due, and helps you write it. It is not connected to your email.
      </Empty>
    );
  }

  const text = search.trim().toLowerCase();
  const shown = messages.filter((message) =>
    (!owner || (owner === '-' ? !message.owner_role : message.owner_role === owner)) &&
    (!text || [message.subject, message.funder, message.counterpart, message.body].some((value) => value?.toLowerCase().includes(text))));
  const filtering = Boolean(text || owner);
  const late = shown.filter((message) => folderOf(message) !== 'done' && (daysUntil(message.response_due) ?? 0) < 0).length;

  return (
    <>
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <label className="text-sm flex-1 min-w-[12rem] max-w-sm">
          <span className="block font-medium mb-1">Search</span>
          <input type="search" className="input !py-2" placeholder="Subject, funder or words in the message" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block font-medium mb-1">Owner</span>
          <select className="input !py-2" value={owner} onChange={(event) => setOwner(event.target.value)}>
            <option value="">Everyone</option>
            <option value="-">No owner yet</option>
            {owners.map((role) => <option key={role} value={role}>{role}</option>)}
          </select>
        </label>
        <p role="status" className="text-sm text-[var(--muted)] pb-2">
          {filtering ? `${shown.length} of ${messages.length} messages` : ''}{filtering && late ? ', ' : ''}{late ? `${late} overdue` : ''}
        </p>
      </div>
      {filtering && shown.length === 0 && (
        <Empty title="No messages match" action={<Button onClick={() => { setSearch(''); setOwner(''); }}>Clear the filters</Button>}>Try a different word or owner.</Empty>
      )}
      <div className="space-y-6">
        {FOLDERS.map((folder) => {
          const rows = shown.filter((message) => folderOf(message) === folder.id).sort(byDue);
          if (folder.id === 'done') rows.sort((a, b) => (b.sent_on ?? b.updated_at).localeCompare(a.sent_on ?? a.updated_at));
          if (filtering && rows.length === 0) return null;
          const folded = folder.id === 'done' && !showDone && !filtering;
          return (
            <section key={folder.id} aria-label={folder.title}>
              <div className="flex flex-wrap items-baseline gap-x-3 mb-2">
                <h2 className="font-semibold">{folder.title} <span className="font-normal text-[var(--muted)]">({rows.length})</span></h2>
                {rows.length > 0 && <p className="text-sm text-[var(--muted)]">{folder.intro}</p>}
              </div>
              {rows.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{folder.empty}</p>
              ) : folded ? (
                <Button onClick={() => setShowDone(true)} aria-expanded={false}>Show {rows.length === 1 ? 'it' : `all ${rows.length}`}</Button>
              ) : (
                <>
                  <div className="card !p-0 overflow-hidden">
                    <div aria-hidden="true" className={`hidden md:grid gap-x-4 px-4 py-2 text-xs text-[var(--muted)] border-b border-[var(--card-border)] ${columns}`}>
                      <span>Message</span><span>Status</span><span>Owner</span><span>{folder.id === 'done' ? 'Sent' : 'Reply due'}</span>
                    </div>
                    <ul>{rows.map((message) => <Row key={message.id} message={message} />)}</ul>
                  </div>
                  {folder.id === 'done' && !filtering && <Button className="mt-2" onClick={() => setShowDone(false)} aria-expanded>Hide</Button>}
                </>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
