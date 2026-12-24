'use client';

/** One message: what it says, what it asks for, the reply, and what has happened so far. */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState, type ReactNode } from 'react';

import { correspondence, type Correspondence } from '@/lib/workspaceApi';
import { Button, Chip, ErrorNote, formatDate, useLoad } from '../ui';
import { useAiStep } from './aiSteps';
import { BackLink, ConfirmDialog, Due, Facts, SaveProblem, Section, Timeline, linkClass, useHasApiKey, useSave } from './common';
import { CATEGORIES, STATUSES, nextStep } from './labels';
import { useLinkOptions } from './links';
import { EditMessage, LogMessage } from './MessageForm';
import { Original } from './Original';
import { Questions } from './Questions';
import { Reply } from './Reply';

function LinkedTo({ message }: { message: Correspondence }) {
  const { data } = useLinkOptions();
  const links: Array<{ key: string; node: ReactNode }> = [];
  const title = (found: string | undefined, fallback: string) => found ?? fallback;
  if (message.award_id) links.push({ key: 'award', node: <Link className={linkClass} href={`/awards?id=${encodeURIComponent(message.award_id)}`}>{title(data?.awards.find((item) => item.id === message.award_id)?.title, 'Award')}</Link> });
  if (message.application_id) links.push({ key: 'application', node: <><Link className={linkClass} href={`/writer?id=${encodeURIComponent(message.application_id)}`}>{title(data?.applications.find((item) => item.id === message.application_id)?.grant_name, 'Application')}</Link> (application)</> });
  if (message.grant_id && !message.application_id) links.push({ key: 'grant', node: <>{title(data?.grants.find((item) => item.id === message.grant_id)?.grant_name, 'A grant in your list')} (grant)</> });
  if (message.pursuit_id && !message.application_id && !message.grant_id) links.push({ key: 'pursuit', node: <>{title(data?.pursuits.find((item) => item.id === message.pursuit_id)?.grant_name, 'An opportunity you are working on')}</> });
  if (links.length === 0) return <span className="text-[var(--muted)]">Nothing yet</span>;
  return <>{links.map(({ key, node }) => <span key={key} className="block break-words">{node}</span>)}</>;
}

export function MessageDetail({ id, notice, onListChanged }: { id: string; notice?: string | null; onListChanged: () => void }) {
  const router = useRouter();
  const { data: message, setData, error, loading, reload } = useLoad(useCallback(() => correspondence.get(id), [id]));
  const hasKey = useHasApiKey();
  const [quote, setQuote] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'replied' | null>(null);
  const [note, setNote] = useState(notice ?? null);
  const save = useSave();
  const changed = useCallback((next: Correspondence) => {
    setData(next);
    onListChanged();
  }, [setData, onListChanged]);
  const ai = useAiStep(`message:${id}`, () => {
    void reload();
    onListChanged();
  });

  const back = <BackLink href="/correspondence">All messages</BackLink>;
  if (!message) {
    return <>{back}{error ? <ErrorNote message={error} onRetry={reload} /> : loading && <p role="status" className="text-sm text-[var(--muted)]">Loading the message...</p>}</>;
  }
  const status = STATUSES[message.status];
  const setStatus = (next: Correspondence['status']) => void save.run('status', async () => changed(await correspondence.update(message.id, { status: next, version: message.version })));
  const finished = message.status === 'closed' || message.status === 'sent';

  return (
    <>
      {back}
      {note && <p role="status" className="mb-3 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm">{note}</p>}
      <ErrorNote message={error} onRetry={reload} />
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold break-words min-w-0">{message.subject || 'No subject'}</h2>
            <Chip tone={status?.tone}>{status?.label ?? message.status}</Chip>
          </div>
          <p className="mt-1 text-sm"><span className="font-medium">Next:</span> {message.direction === 'outgoing' && message.drafts.length === 0 ? 'You sent this message. Nothing left to do.' : nextStep(message)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button className="!py-2" onClick={() => setDialog('edit')}>Edit details</Button>
          {message.status !== 'closed'
            ? <Button className="!py-2" busy={save.busy === 'status'} onClick={() => setStatus('closed')}>{finished ? 'Close' : 'Close without a reply'}</Button>
            : <Button className="!py-2" busy={save.busy === 'status'} onClick={() => setStatus(message.sent_on ? 'sent' : 'triaged')}>Reopen</Button>}
          <Button className="!py-2" variant="danger" onClick={() => setDialog('delete')}>Delete</Button>
        </div>
      </div>
      <SaveProblem save={save} onReload={reload} />
      <div className="card !p-4 mb-4">
        <Facts className="grid-cols-2 md:grid-cols-3 xl:grid-cols-5" items={[
          ['Funder', message.funder || null],
          ['About', CATEGORIES[message.category] ?? 'Other'],
          message.sent_on ? ['Sent', formatDate(message.sent_on)] : ['Reply due', <Due key="due" date={message.response_due} quiet={finished} />],
          ['Owner', message.owner_role ?? <span className="text-[var(--muted)]">Nobody yet</span>],
          ['Linked to', <LinkedTo key="links" message={message} />],
        ]} />
      </div>
      <div className="space-y-4">
        <div className={message.direction === 'outgoing' ? '' : 'grid lg:grid-cols-2 gap-4 items-start'}>
          <Original message={message} quote={quote} onChanged={changed} className={message.direction === 'outgoing' ? '' : 'lg:sticky lg:top-4'} />
          {message.direction === 'incoming' && (
            <Questions message={message} ai={ai} hasKey={hasKey} onChanged={changed}
              onQuote={(next) => { setQuote(null); requestAnimationFrame(() => setQuote(next)); }} />
          )}
        </div>
        <Reply message={message} ai={ai} hasKey={hasKey} onChanged={changed} onReload={reload} onReplied={() => setDialog('replied')} />
        <Section title="What has happened"><Timeline history={message.history} /></Section>
      </div>
      {dialog === 'edit' && <EditMessage message={message} onSaved={changed} onReload={reload} onClose={() => setDialog(null)} />}
      {dialog === 'replied' && (
        <LogMessage onClose={() => setDialog(null)}
          initial={{
            direction: 'outgoing', funder: message.funder, subject: /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`, counterpart: message.counterpart ?? '', category: message.category,
            grant_id: message.grant_id, pursuit_id: message.pursuit_id, application_id: message.application_id, award_id: message.award_id, reply_to_id: message.id,
          }}
          onSaved={() => {
            setDialog(null);
            setNote('Your reply is saved as its own message. This one is now closed.');
            setStatus('closed');
          }} />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog title="Delete this message?" confirmLabel="Delete the message" onClose={() => setDialog(null)}
          onConfirm={async () => {
            await correspondence.remove(message.id);
            onListChanged();
            router.push('/correspondence');
          }}>
          <p>This removes the original message, its files, its answers and every draft reply. It can&apos;t be undone.</p>
          <p>To keep it for the record, close it instead.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
