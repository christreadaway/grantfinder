'use client';

import clsx from 'clsx';
import { Check, Loader2 } from 'lucide-react';
import Link from 'next/link';

import { formatDate } from '@/components/workspace/ui';
import type { TodayItem, TodayKind } from '@/lib/workspaceApi';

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

/** The task behind a row ("tsk_ab12", "task:tsk_ab12"), or null when the row isn't a task. */
export function taskId(item: TodayItem): string | null {
  if (item.kind !== 'task') return null;
  return /tsk_[0-9a-z]+/i.exec(item.id)?.[0] ?? item.id.replace(/^task:/, '');
}

function when(days: number | null): { text: string; tone: 'soon' | 'near' | 'later' } | null {
  if (days === null) return null;
  if (days < 0) return { text: days === -1 ? '1 day late' : `${-days} days late`, tone: 'soon' };
  if (days === 0) return { text: 'Today', tone: 'soon' };
  if (days === 1) return { text: 'Tomorrow', tone: 'near' };
  return { text: `In ${days} days`, tone: days <= 7 ? 'near' : 'later' };
}

export function TodayRow({ item, busy, onComplete }: { item: TodayItem; busy: boolean; onComplete?: () => void }) {
  const due = when(item.days_left);
  // A task that isn't about a grant, message or award has nowhere else to go: finishing it is the action.
  const selfContained = Boolean(onComplete) && /^\/today(?:$|[?#])/.test(item.href || '/today');
  return (
    <li className="grid grid-cols-[1fr_auto] md:grid-cols-[6.5rem_1fr_8rem_11.5rem] items-start md:items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="col-span-2 md:col-span-1 flex md:block items-baseline gap-2 text-sm">
        {due && <span className={`due-text ${due.tone} font-semibold`}>{due.text}</span>}
        <span className="block text-xs text-[var(--muted)]">{item.due_date ? formatDate(item.due_date) : 'No date'}</span>
      </div>
      <div className="col-span-2 md:col-span-1 min-w-0">
        <p className="font-medium text-sm break-words"><span className="font-normal text-[var(--muted)]">{KINDS[item.kind] ?? 'To do'} · </span>{item.title}</p>
        <p className="text-sm text-[var(--muted)] break-words">{item.reason}</p>
      </div>
      <p className="text-sm text-[var(--muted)] min-w-0 break-words self-center"><span className="sr-only">Who: </span>{item.owner_role ?? 'Nobody assigned'}</p>
      <div className="flex items-center gap-2 justify-end">
        {onComplete && !selfContained && (
          <button
            type="button"
            onClick={onComplete}
            disabled={busy}
            aria-label={`Mark done: ${item.title}`}
            title="Mark done"
            className="p-2 rounded-lg border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}
          </button>
        )}
        {selfContained ? (
          <button type="button" onClick={onComplete} disabled={busy} aria-label={`Mark done: ${item.title}`} className={actionClass}>Mark done</button>
        ) : (
          <Link href={item.href} aria-label={`${item.action}: ${item.title}`} className={actionClass}>{item.action}</Link>
        )}
      </div>
    </li>
  );
}

const actionClass = clsx('btn btn-secondary text-sm !px-3 !py-1.5 md:min-w-[8.5rem] text-center');
