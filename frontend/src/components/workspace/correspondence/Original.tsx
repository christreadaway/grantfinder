'use client';

/** The message exactly as it was logged, with a quoted passage marked when someone asks to see it in place. */
import { Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { correspondence, type Correspondence } from '@/lib/workspaceApi';
import { Button, formatDate } from '../ui';
import { SaveProblem, Section, useSave } from './common';
import { fileProblem } from './MessageForm';

/** Where the quote sits in the text: exact first, then ignoring differences in spacing. */
export function findQuote(text: string, quote: string): [start: number, end: number] | null {
  const wanted = quote.trim();
  if (!wanted) return null;
  const exact = text.indexOf(wanted);
  if (exact >= 0) return [exact, exact + wanted.length];
  if (wanted.length > 2000) return null;
  const pattern = wanted.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const match = new RegExp(pattern).exec(text);
  return match ? [match.index, match.index + match[0].length] : null;
}

function Text({ text, quote, label }: { text: string; quote: string | null; label: string }) {
  const mark = useRef<HTMLElement>(null);
  const found = quote ? findQuote(text, quote) : null;
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' });
  }, [quote]);
  return (
    <div tabIndex={0} role="region" aria-label={label}
      className="max-h-[60vh] overflow-y-auto rounded-lg border border-[var(--card-border)] bg-[var(--input-bg)] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words focus-visible:outline-2 focus-visible:outline-[var(--primary)]">
      {found ? (
        <>{text.slice(0, found[0])}<mark ref={mark} className="rounded bg-amber-300 text-black px-0.5">{text.slice(...found)}</mark>{text.slice(found[1])}</>
      ) : text}
    </div>
  );
}

export function Original({ message, quote, onChanged, className }: { message: Correspondence; quote: string | null; onChanged: (message: Correspondence) => void; className?: string }) {
  const save = useSave();
  const input = useRef<HTMLInputElement>(null);
  const [opened, setOpened] = useState<string[]>([]);
  const add = (file: File | undefined) => {
    if (!file) return;
    const bad = fileProblem(file, ['.pdf', '.docx', '.txt']);
    if (bad) return save.setError(bad);
    void save.run('attach', async () => onChanged(await correspondence.attach(message.id, file)));
  };
  const who = [message.counterpart && `${message.direction === 'incoming' ? 'From' : 'To'} ${message.counterpart}`, message.message_date && formatDate(message.message_date)].filter(Boolean).join(', ');
  return (
    <Section title="Original message" className={className}
      actions={
        <>
          <input ref={input} type="file" accept=".pdf,.docx,.txt" className="hidden" aria-hidden="true" tabIndex={-1} data-testid="attach-file"
            onChange={(event) => { add(event.target.files?.[0]); event.target.value = ''; }} />
          <Button className="!py-1.5 !px-3" busy={save.busy === 'attach'} onClick={() => input.current?.click()}>Add a file</Button>
        </>
      }
      intro={<span className="inline-flex items-center gap-1.5"><Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />Kept exactly as logged. It can&apos;t be changed.</span>}>
      <SaveProblem save={save} />
      {who && <p className="text-sm mb-2 break-words">{who}</p>}
      {message.body.trim()
        ? <Text text={message.body} quote={quote} label="Original message text" />
        : <p className="text-sm text-[var(--muted)]">No text was pasted. {message.attachments.length ? 'The message is in the file below.' : 'Add the file it came in.'}</p>}
      {message.attachments.length > 0 && (
        <ul className="mt-3 space-y-2" aria-label="Files">
          {message.attachments.map((file, index) => {
            const key = `${index}:${file.name}`;
            const holdsQuote = Boolean(quote && !findQuote(message.body, quote) && findQuote(file.text, quote));
            const open = holdsQuote || opened.includes(key) || (!message.body.trim() && index === 0 && !opened.includes(`closed:${key}`));
            return (
              <li key={key}>
                <button type="button" aria-expanded={open} className="text-sm text-left underline underline-offset-2 break-all rounded focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                  onClick={() => setOpened((current) => (open ? [...current.filter((item) => item !== key), `closed:${key}`] : [...current.filter((item) => item !== `closed:${key}`), key]))}>
                  {file.name}
                </button>
                <span className="text-xs text-[var(--muted)]"> {file.chars ? `${file.chars.toLocaleString('en-US')} characters read` : 'No text could be read'}</span>
                {open && file.text && <div className="mt-2"><Text text={file.text} quote={quote} label={`Text of ${file.name}`} /></div>}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
