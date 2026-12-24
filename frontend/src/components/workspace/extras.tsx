'use client';

/** Larger shared pieces: the side panel, the undo bar, the "someone saved first" notice, labeled facts. */
import * as Dialog from '@radix-ui/react-dialog';
import clsx from 'clsx';
import { ExternalLink as ExternalIcon, Undo2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { errorDetail } from '@/lib/api';
import { UnsavedScope, mayLeave } from './hooks';
import { Button, ErrorNote, useReturnFocus } from './ui';

/** Text links at 4.5:1 or better in both themes. */
export const linkClass =
  'text-blue-400 [.light_&]:text-blue-700 underline underline-offset-2 decoration-1 hover:no-underline rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]';

/** Only web addresses become links, so a pasted "javascript:" address is shown as text. */
export function ExternalLink({ href, children, className }: { href: string | null | undefined; children: ReactNode; className?: string }) {
  if (!href || !/^https?:\/\//i.test(href)) return <span className={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={clsx(linkClass, 'break-words', className)}>
      {children}
      <ExternalIcon className="inline w-3.5 h-3.5 ml-1 align-[-2px]" aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** A panel from the right on a computer, the whole screen on a phone. Escape closes it and focus goes back. */
export function SidePanel({ open, onClose, title, subtitle, bar, contentKey, children, wide }: { open: boolean; onClose: () => void; title: string; subtitle?: ReactNode; bar?: ReactNode; /** Changing it starts the content over, scrolled to the top. */ contentKey?: string; children: ReactNode; wide?: boolean }) {
  const focus = useReturnFocus();
  const scope = useRef(new Set<symbol>());
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && mayLeave(scope) && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-40" />
        <Dialog.Content
          aria-describedby={undefined}
          // Start at the title, not on whichever button happens to be first.
          onCloseAutoFocus={focus.back}
          onOpenAutoFocus={(event) => {
            focus.keep();
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          className={clsx(
            'fixed z-50 inset-y-0 right-0 w-full bg-[var(--card-bg)] text-[var(--foreground)] sm:border-l border-[var(--card-border)] shadow-2xl flex flex-col focus:outline-none',
            wide ? 'sm:max-w-3xl' : 'sm:max-w-xl',
          )}
        >
          <UnsavedScope.Provider value={scope}>
          <div className="flex items-start gap-3 px-4 sm:px-6 pt-4 pb-3 border-b border-[var(--card-border)]">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-bold leading-snug break-words">{title}</Dialog.Title>
              {subtitle && <div className="mt-0.5 text-sm text-[var(--muted)] break-words">{subtitle}</div>}
            </div>
            {bar}
            <Dialog.Close className="p-2 -mr-2 -mt-1 rounded-lg text-[var(--muted)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]" aria-label="Close">
              <X className="w-5 h-5" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div key={contentKey} className="flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-6 py-5">{children}</div>
          </UnsavedScope.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const UNDO_MS = 15_000;

/** One "Done. Undo" bar at a time. It waits while the pointer or keyboard is on it. */
export function useUndo() {
  const [item, setItem] = useState<{ message: string; undo?: () => Promise<unknown>; key: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const start = useCallback(() => {
    hold();
    timer.current = setTimeout(() => setItem(null), UNDO_MS);
  }, [hold]);
  const show = useCallback((message: string, undo?: () => Promise<unknown>) => {
    setError(null);
    setItem({ message, undo, key: Date.now() });
    start();
  }, [start]);
  useEffect(() => hold, [hold]);

  const undo = async () => {
    if (!item?.undo || busy) return;
    hold();
    setBusy(true);
    try {
      await item.undo();
      setItem(null);
    } catch (problem) {
      setError(errorDetail(problem, 'That could not be undone.'));
    } finally {
      setBusy(false);
    }
  };

  const bar = (
    <div role="status" aria-live="polite" className="fixed print:hidden z-[60] bottom-4 inset-x-4 flex justify-center pointer-events-none">
      {item && (
        <div
          key={item.key}
          className="pointer-events-auto max-w-lg w-full sm:w-auto rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] text-[var(--foreground)] shadow-lg px-4 py-2 flex items-center gap-3 text-sm"
          onMouseEnter={hold}
          onMouseLeave={start}
          onFocus={hold}
          onBlur={start}
        >
          <span className="min-w-0 flex-1 break-words">{error ?? item.message}</span>
          {item.undo && (
            <Button busy={busy} onClick={undo} className="!px-3 !py-1.5">
              <Undo2 className="w-4 h-4" aria-hidden="true" /> Undo
            </Button>
          )}
          <button type="button" aria-label="Dismiss this message" onClick={() => setItem(null)} className="p-2 -mr-2 rounded text-[var(--muted)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
  return { show, bar };
}

/** What useDraft has to say: the error, and the way out when someone else saved first. */
export function DraftNotice({ form, labels }: {
  form: { error: string | null; conflict: boolean; clashes: PropertyKey[] | null; loadLatest: () => Promise<void>; busy: boolean };
  labels: Record<string, string>;
}) {
  if (form.conflict) {
    return (
      <div role="alert" className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm">
        <p>Someone saved this record after you opened it, so your changes are not saved yet.</p>
        <Button busy={form.busy} onClick={form.loadLatest} className="mt-3">Load the latest and keep what I typed</Button>
      </div>
    );
  }
  if (form.error) return <ErrorNote message={form.error} />;
  if (!form.clashes) return null;
  return (
    <p role="status" className="mb-4 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm">
      The latest version is loaded and your changes are still here.{' '}
      {form.clashes.length > 0
        ? `These fields were changed by both of you: ${form.clashes.map((key) => labels[String(key)] ?? String(key)).join(', ')}. Yours are shown. Check them, then save.`
        : 'Nothing you changed was touched. Save when you are ready.'}
    </p>
  );
}

export function Facts({ items }: { items: Array<[label: string, value: ReactNode]> }) {
  return (
    <dl className="grid grid-cols-1 min-[420px]:grid-cols-[9rem_1fr] gap-x-4 gap-y-1 min-[420px]:gap-y-2 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-[var(--muted)]">{label}</dt>
          <dd className="min-w-0 break-words mb-2 min-[420px]:mb-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
