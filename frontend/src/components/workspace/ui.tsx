'use client';

/** Small shared pieces for the workspace screens, so every screen looks and behaves the same. */
import * as Dialog from '@radix-ui/react-dialog';
import clsx from 'clsx';
import { Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

import { errorDetail } from '@/lib/api';
import { dollarsToCents, formatCents } from './format';
import { UnsavedScope, mayLeave } from './hooks';

export * from './format';

export type Tone = 'good' | 'caution' | 'bad' | 'muted';

export function Chip({ tone = 'muted', title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  return <span className={`info-chip ${tone}`} title={title}>{children}</span>;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card text-center py-10">
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-2 text-sm text-[var(--muted)] max-w-md mx-auto">{children}</div>}
      {action && <div className="mt-4 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { message: string | null; onRetry?: () => void }) {
  if (!message) return null;
  return (
    <div role="alert" className="mb-4 rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3 text-sm flex flex-wrap items-center gap-3">
      <span className="min-w-0 break-words flex-1">{message}</span>
      {onRetry && <button type="button" className="btn btn-secondary text-sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Button({ busy, variant = 'secondary', className, children, disabled, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; variant?: 'primary' | 'secondary' | 'danger' }) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} aria-busy={busy || undefined}
      className={clsx('btn text-sm', variant === 'primary' ? 'btn-primary !bg-[var(--primary-hover)] hover:!bg-blue-700' : 'btn-secondary', variant === 'danger' && 'btn-danger', className)}>
      {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** A labeled field; the hint and label are tied to the control for screen readers. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (props: { id: string; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium mb-1">{label}</label>
      {children({ id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-[var(--muted)]">{hint}</p>}
    </div>
  );
}

export const TextInput = ({ label, hint, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode }) => (
  <Field label={label} hint={hint}>{(props) => <input {...rest} {...props} className={clsx('input', className)} />}</Field>
);
export const TextArea = ({ label, hint, className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: ReactNode }) => (
  <Field label={label} hint={hint}>{(props) => <textarea rows={4} {...rest} {...props} className={clsx('input', className)} />}</Field>
);
export const Select = ({ label, hint, className, options, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; hint?: ReactNode; options: Array<{ value: string; label: string }> }) => (
  <Field label={label} hint={hint}>
    {(props) => (
      <select {...rest} {...props} className={clsx('input', className)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    )}
  </Field>
);

/** Dollars in, whole cents out. onCents gets undefined while the text isn't an amount. */
export function MoneyInput({ label, hint, cents, onCents, required }: { label: string; hint?: ReactNode; cents: number | null; onCents: (cents: number | null | undefined) => void; required?: boolean }) {
  const [text, setText] = useState(cents === null ? '' : formatCents(cents).replace('$', ''));
  const bad = text.trim() !== '' && dollarsToCents(text) === null;
  return (
    <TextInput label={label} hint={bad ? 'Enter a dollar amount, like 12,500 or 12,500.50' : hint} inputMode="decimal" placeholder="0.00" value={text} required={required} aria-invalid={bad || undefined}
      onChange={(event) => {
        const value = event.target.value;
        setText(value);
        onCents(value.trim() === '' ? null : dollarsToCents(value) ?? undefined);
      }} />
  );
}

/** These dialogs open from state, not from a trigger the library knows, so put the keyboard back where it was by hand. */
export function useReturnFocus() {
  const from = useRef<HTMLElement | null>(null);
  return {
    keep: () => {
      from.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    back: (event: Event) => {
      event.preventDefault();
      if (from.current?.isConnected) from.current.focus();
    },
  };
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const focus = useReturnFocus();
  const scope = useRef(new Set<symbol>());
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && mayLeave(scope) && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-40" />
        <Dialog.Content aria-describedby={undefined} onOpenAutoFocus={focus.keep} onCloseAutoFocus={focus.back} className={clsx('fixed z-50 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto card', wide ? 'max-w-3xl' : 'max-w-lg')}>
          <div className="flex items-start justify-between gap-3 mb-4">
            <Dialog.Title className="text-lg font-bold">{title}</Dialog.Title>
            <Dialog.Close className="p-2 -mr-2 -mt-1 rounded-lg focus-visible:outline-2 focus-visible:outline-[var(--primary)] text-[var(--muted)] hover:text-[var(--foreground)]" aria-label="Close"><X className="w-5 h-5" aria-hidden="true" /></Dialog.Close>
          </div>
          <UnsavedScope.Provider value={scope}>{children}</UnsavedScope.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Load on mount, on reload(), and whenever `loader` changes: pass a module-level function or one
 * from useCallback. Keeps the last good data while reloading; ignores answers that arrive late.
 */
export function useLoad<T>(loader: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const run = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++run.current;
    setLoading(true);
    try {
      const next = await loader();
      if (mine !== run.current) return;
      setData(next);
      setError(null);
    } catch (problem) {
      if (mine !== run.current) return;
      console.error('[GrantFinder] Load failed:', problem);
      setError(errorDetail(problem, 'This could not be loaded.'));
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [loader]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);
  return { data, setData, error, loading, reload };
}

/** Run one action at a time: which one is busy, and the plain-English error if it failed. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(async (name: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      await action();
      return true;
    } catch (problem) {
      console.error(`[GrantFinder] ${name} failed:`, problem);
      setError(errorDetail(problem, 'That did not work. Please try again.'));
      return false;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);
  return { busy, error, setError, run };
}
