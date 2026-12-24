'use client';

import clsx from 'clsx';
import { Check, Loader2, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { formatDate, plainDates } from '@/components/workspace/ui';
import type { Task, TodayItem, TodayKind } from '@/lib/workspaceApi';
import { EditTask } from './EditTask';

const KINDS: Record<TodayKind, string> = {
  response: 'Reply',
  report: 'Report',
  payment: 'Payment',
  deadline: 'Deadline',
  task: 'Task',
  next_step: 'Next step',
  renewal: 'Renewal',
  term_end: 'Grant ends',
  condition: 'Condition',
  verify: 'Check',
};

/** The task behind a row ("task:tsk_ab12"), or null when the row isn't a task. */
export const taskId = (item: TodayItem): string | null => (item.kind === 'task' ? item.id.replace(/^task:/, '') : null);

function when(days: number | null): { text: string; tone: 'soon' | 'near' | 'later' } | null {
  if (days === null) return null;
  if (days < 0) return { text: days === -1 ? '1 day late' : `${-days} days late`, tone: 'soon' };
  if (days === 0) return { text: 'Today', tone: 'soon' };
  if (days === 1) return { text: 'Tomorrow', tone: 'near' };
  return { text: `In ${days} days`, tone: days <= 7 ? 'near' : 'later' };
}

/** What the button opens. The engine's `action` is a sentence, shown in the row. */
function opens(href: string): string {
  if (href.startsWith('/opportunities')) return 'Open grant';
  if (href.startsWith('/correspondence')) return 'Open message';
  if (href.startsWith('/writer')) return 'Open application';
  if (href.startsWith('/awards')) return 'Open award';
  if (href.startsWith('/projects?pursuit')) return 'Open pursuit';
  if (href.startsWith('/projects')) return 'Open project';
  return 'Open';
}

export function TodayRow({ item, busy, highlight, onComplete, onChanged }: { item: TodayItem; busy: boolean; highlight?: boolean; onComplete?: () => void; onChanged: (task: Task, what: string, before: Partial<Task>) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlight) row.current?.scrollIntoView({ block: 'center' });
  }, [highlight]);
  const due = when(item.days_left);
  // A task that isn't about a grant, message or award has nowhere else to go: finishing it is the action.
  const selfContained = Boolean(onComplete) && /^\/today(?:$|[?#])/.test(item.href || '/today');
  const id = taskId(item);
  return (
    <li ref={row} data-row={item.id} tabIndex={-1} className={clsx('px-4 py-3 focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--primary)]', highlight && 'bg-[var(--secondary)] shadow-[inset_3px_0_0_var(--primary)]')}>
      <div className="grid grid-cols-[1fr_auto] md:grid-cols-[6.5rem_1fr_7rem_10.5rem] xl:grid-cols-[6.5rem_1fr_9rem_13.5rem] items-start gap-x-4 gap-y-2">
        <div className="col-span-2 md:col-span-1 flex md:block items-baseline gap-2 text-sm">
          {due && <span className={`due-text ${due.tone} font-semibold`}>{due.text}</span>}
          <span className="block text-xs text-[var(--muted)]">{item.due_date ? formatDate(item.due_date) : 'No date'}</span>
        </div>
        <div className="col-span-2 md:col-span-1 min-w-0 text-sm">
          <p className="font-medium break-words"><span className="font-normal text-[var(--muted)]">{KINDS[item.kind] ?? 'To do'} · </span>{plainDates(item.title)}</p>
          <p className="text-[var(--muted)] break-words">{plainDates(item.reason)}</p>
          {item.action && !selfContained && <p className="break-words">{plainDates(item.action)}</p>}
        </div>
        <p className="text-sm text-[var(--muted)] min-w-0 break-words self-center md:self-start"><span className="sr-only">Owner: </span>{item.owner_role ?? 'No owner yet'}</p>
        <div className="flex flex-wrap items-center gap-2 justify-end">
          {id && (
            <button type="button" onClick={() => setEditing(!editing)} aria-expanded={editing} aria-label={`Change: ${item.title}`} title="Change the date, person or wording" className={iconButton}>
              <Pencil className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
          {onComplete && !selfContained && (
            <button type="button" onClick={onComplete} disabled={busy} aria-label={`Mark done: ${item.title}`} title="Mark done" className={iconButton}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}
            </button>
          )}
          {selfContained ? (
            <button type="button" onClick={onComplete} disabled={busy} aria-label={`Mark done: ${item.title}`} className={actionClass}>Mark done</button>
          ) : (
            <Link href={item.href} aria-label={`${opens(item.href)}: ${item.title}`} className={actionClass}>{opens(item.href)}</Link>
          )}
        </div>
      </div>
      {editing && id && (
        <EditTask
          id={id}
          item={item}
          onCancel={() => setEditing(false)}
          onSaved={async (task, what, before) => {
            setEditing(false);
            await onChanged(task, what, before);
          }}
        />
      )}
    </li>
  );
}

const iconButton = 'tap p-2 rounded-lg border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
const actionClass = 'btn btn-secondary text-sm !px-3 !py-1.5 text-center whitespace-nowrap';
