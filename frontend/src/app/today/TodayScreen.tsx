'use client';

import { AlertTriangle, CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import { linkClass, useUndo } from '@/components/workspace/extras';
import { useRefreshOnReturn, useUrlParams } from '@/components/workspace/hooks';
import { stageLabel } from '@/components/workspace/labels';
import { Empty, ErrorNote, formatCents, formatDate, useAction, useLoad } from '@/components/workspace/ui';
import { workspace, type Task, type TodayItem, type TodayView } from '@/lib/workspaceApi';
import { AddTask } from './AddTask';
import { TodayRow, taskId } from './TodayRow';

type GroupKey = 'overdue' | 'this_week' | 'next_30_days' | 'no_date' | 'later';
/** Today, plus the open tasks due after the 30 days it covers, so a task added for spring doesn't seem to vanish. */
const loadToday = async () => {
  const [view, tasks] = await Promise.all([workspace.today(), workspace.tasks.list()]);
  const limit = addDays(view.as_of, 30);
  const later = tasks
    .filter((task) => task.status === 'open' && task.due_date !== null && task.due_date > limit)
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!))
    .map((task): TodayItem => ({
      id: `task:${task.id}`,
      kind: 'task',
      title: task.title,
      reason: 'Moves up to Next 30 days when it gets close.',
      due_date: task.due_date,
      days_left: dayNumber(task.due_date!) - dayNumber(view.as_of),
      owner_role: task.owner_role,
      href: '/today',
      action: '',
    }));
  return { ...view, later };
};
type Loaded = TodayView & { later: TodayItem[] };
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const addDays = (date: string, days: number) => new Date((dayNumber(date) + days) * 86_400_000).toISOString().slice(0, 10);

const GROUPS: Array<{ key: GroupKey; title: string }> = [
  { key: 'overdue', title: 'Overdue' },
  { key: 'this_week', title: 'This week' },
  { key: 'next_30_days', title: 'Next 30 days' },
  { key: 'no_date', title: 'No date set' },
  { key: 'later', title: 'Later tasks' },
];

export function TodayScreen() {
  const { data, setData, error, loading, reload } = useLoad(loadToday);
  const action = useAction();
  const undo = useUndo();
  const wanted = useUrlParams().get('task');
  useRefreshOnReturn(reload);

  const complete = useCallback(async (item: TodayItem, id: string) => {
    const saved = await action.run(item.id, () => workspace.tasks.update(id, { status: 'done' }));
    if (!saved) return;
    // The finished row goes away: the keyboard moves on to the one after it (or before it), not to the top of the page.
    const rows = [...document.querySelectorAll<HTMLElement>('[data-row]')];
    const at = rows.findIndex((row) => row.dataset.row === item.id);
    const next = rows[at + 1] ?? rows[at - 1];
    const held = document.activeElement === document.body || rows[at]?.contains(document.activeElement);
    setData((view) => view && dropItem(view, item.id));
    if (held) requestAnimationFrame(() => next?.focus());
    undo.show(`Done: ${item.title}`, async () => {
      await workspace.tasks.update(id, { status: 'open' });
      await reload();
    });
  }, [action, reload, setData, undo]);

  const changed = async (task: Task, what: string, before: Partial<Task>) => {
    await reload();
    undo.show(`${what}: ${task.title}`, async () => {
      await workspace.tasks.update(task.id, before);
      await reload();
    });
  };

  if (!data) {
    if (error) return <ErrorNote message={error} onRetry={reload} />;
    return <p role="status" className="text-sm text-[var(--muted)]">Loading your day...</p>;
  }

  const total = GROUPS.reduce((sum, group) => sum + data[group.key].length, 0);
  const setupLeft = data.setup.filter((step) => !step.done);
  const addTask = (
    <AddTask
      onAdded={async (task) => {
        await reload();
        undo.show(`Added: ${task.title}`, async () => {
          await workspace.tasks.remove(task.id);
          await reload();
        });
      }}
    />
  );

  return (
    <div className="flex flex-col gap-6" aria-busy={loading}>
      {(error || action.error) && <ErrorNote message={action.error ?? error} onRetry={action.error ? undefined : reload} />}
      {data.database.stale && <StaleDatabase database={data.database} />}
      {setupLeft.length > 0 && <Setup steps={data.setup} brief={total > 0} />}

      <section aria-label="Your list" className="flex flex-col gap-6 lg:order-1">
        {total === 0 ? (
          <Empty
            title="Nothing needs you right now"
            action={<Link href="/opportunities" className="btn btn-secondary text-sm">Look through opportunities</Link>}
          >
            Deadlines, replies to funders, reports and payments show up here on their own. Add anything else you want to remember below.
          </Empty>
        ) : (
          GROUPS.map(({ key, title }) => <Group key={key} title={title} items={data[key]} urgent={key === 'overdue'} busy={action.busy} wanted={wanted} onComplete={complete} onChanged={changed} />)
        )}
        {addTask}
      </section>

      <Money view={data} />
      {undo.bar}
    </div>
  );
}

const dropItem = (view: Loaded, id: string): Loaded => ({
  ...view,
  ...Object.fromEntries(GROUPS.map(({ key }) => [key, view[key].filter((item) => item.id !== id)])),
});

const FIRST = 12;

function Group({ title, items, urgent, busy, wanted, onComplete, onChanged }: {
  title: string;
  items: TodayItem[];
  urgent: boolean;
  busy: string | null;
  /** The task a link points at (/today?task=...). */
  wanted: string;
  onComplete: (item: TodayItem, id: string) => void;
  onChanged: (task: Task, what: string, before: Partial<Task>) => Promise<void>;
}) {
  const [all, setAll] = useState(() => Boolean(wanted) && items.some((item) => taskId(item) === wanted));
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, FIRST);
  return (
    <section aria-label={title}>
      <h2 className="flex items-center gap-2 text-sm font-semibold mb-2">
        <span className={urgent ? 'text-red-300 [.light_&]:text-red-800' : undefined}>{title}</span>
        <span className="font-normal text-[var(--muted)]">{items.length}</span>
      </h2>
      <ul className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] divide-y divide-[var(--card-border)]">
        {shown.map((item) => (
          <TodayRow key={item.id} item={item} busy={busy === item.id} highlight={Boolean(wanted) && taskId(item) === wanted} onChanged={onChanged} onComplete={taskId(item) ? () => onComplete(item, taskId(item)!) : undefined} />
        ))}
      </ul>
      {items.length > shown.length && (
        <button type="button" className={`mt-2 text-sm ${linkClass}`} onClick={() => setAll(true)}>Show {items.length - shown.length} more</button>
      )}
    </section>
  );
}

function Money({ view }: { view: TodayView }) {
  const { money } = view;
  const figures: Array<[label: string, cents: number, meaning: string]> = [
    ['Requested', money.requested_pending_cents, 'asked for, no answer yet'],
    ['Awarded', money.awarded_cents, 'promised by funders'],
    ['Received', money.received_cents, 'paid to you so far'],
    ['Spent', money.spent_cents, 'from grant money'],
    ['Remaining', money.restricted_remaining_cents, 'awarded, not spent yet'],
  ];
  const stages = view.stages.filter((stage) => stage.count > 0);
  if (!stages.length && figures.every(([, cents]) => cents === 0)) return null;
  return (
    <section aria-label="Money and pipeline" className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)]">
      <dl className="grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-5 gap-x-6 gap-y-2 sm:gap-y-4 px-4 py-3">
        {figures.map(([label, cents, meaning]) => (
          <div key={label} className="min-w-0 flex sm:block items-baseline justify-between gap-3">
            <dt className="text-xs text-[var(--muted)]">
              <span className="font-medium text-[var(--foreground)]">{label}</span> <span className="block">{meaning}</span>
            </dt>
            <dd className="text-lg font-semibold tabular-nums break-words sm:mt-0.5">{formatCents(cents)}</dd>
          </div>
        ))}
      </dl>
      {stages.length > 0 && (
        <p className="border-t border-[var(--card-border)] px-4 py-2 text-sm text-[var(--muted)]">
          <span className="font-medium text-[var(--foreground)]">Pursuits by stage</span>{' '}
          {stages.map((stage) => `${stageLabel(stage.stage)} ${stage.count}`).join(' · ')}{' '}
          <Link href="/projects" className={`${linkClass} whitespace-nowrap ml-1`}>See them by project</Link>
        </p>
      )}
    </section>
  );
}

function StaleDatabase({ database }: { database: TodayView['database'] }) {
  const age = database.days_old === null ? 'has never been updated' : `was last updated ${formatDate(database.updated)}, ${database.days_old} days ago`;
  return (
    <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm flex flex-wrap items-center gap-x-4 gap-y-2">
      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300 [.light_&]:text-amber-800" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-60">
        Your grant list {age}.{' '}
        {database.not_checked_90_days > 0 && `${database.not_checked_90_days} of ${database.grants} grants haven't been checked in 90 days. `}
        Dates and rules may have changed, so check the funder&apos;s page before you act.
      </p>
      <Link href="/dashboard" className="btn btn-secondary text-sm">Update my grants</Link>
    </div>
  );
}

/** The whole checklist while there is nothing else to do; one line once there is. */
function Setup({ steps, brief }: { steps: TodayView['setup']; brief: boolean }) {
  const next = steps.find((step) => !step.done);
  const count = `${steps.filter((step) => step.done).length} of ${steps.length} done`;
  if (brief && next) {
    return (
      <p className="text-sm">
        <span className="font-semibold">Finish setting up</span> <span className="text-[var(--muted)]">({count}).</span> Next: <Link href={next.href} className={linkClass}>{next.title}</Link>
      </p>
    );
  }
  return (
    <section aria-label="Finish setting up" className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] px-4 py-3">
      <h2 className="text-sm font-semibold">
        Finish setting up <span className="font-normal text-[var(--muted)]">{count}</span>
      </h2>
      <ol className="mt-2 grid sm:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-1 text-sm">
        {steps.map((step) => (
          <li key={step.title} className="flex items-start gap-2 py-1">
            {step.done ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-green-500 [.light_&]:text-green-700" aria-hidden="true" /> : <Circle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />}
            {step.done ? (
              <span className="text-[var(--muted)]"><span className="sr-only">Done: </span>{step.title}</span>
            ) : (
              <span><Link href={step.href} className={`${linkClass} ${step === next ? 'font-semibold' : ''}`}>{step.title}</Link>{step === next && <span className="text-[var(--muted)]"> (do this next)</span>}</span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
