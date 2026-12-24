'use client';

/** Pieces the Correspondence and Awards screens share, on top of ../ui. */
import clsx from 'clsx';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { api, errorDetail } from '@/lib/api';
import type { DraftClaim, DraftEvidence, HistoryEntry } from '@/lib/workspaceApi';
import { Button, Chip, Modal, formatDate, type Tone } from '../ui';
import type { AiStep } from './aiSteps';

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** Today where the person is, YYYY-MM-DD. */
export function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Whole days from today to an ISO date; negative once it has passed; null without a date. */
export function daysUntil(iso: string | null | undefined): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!match) return null;
  const [year, month, day] = localToday().split('-').map(Number);
  return Math.round((Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - Date.UTC(year, month - 1, day)) / 86_400_000);
}

export const dueTone = (days: number | null): Tone => (days === null ? 'muted' : days < 0 ? 'bad' : days <= 14 ? 'caution' : 'muted');

/** "Jan 15, 2027" with how soon that is, in words as well as color. */
/** `past`: the word for a date that has gone by when that isn't lateness, like the end of a term. */
export function Due({ date, none = 'No date', quiet, past }: { date: string | null; none?: string; quiet?: boolean; past?: string }) {
  if (!date) return <span className="text-[var(--muted)]">{none}</span>;
  const days = daysUntil(date);
  const soon = !quiet && days !== null && days <= 30;
  const text = days === null ? '' : days < 0 ? past ?? `${-days} ${days === -1 ? 'day' : 'days'} late` : days === 0 ? 'today' : `in ${days} ${days === 1 ? 'day' : 'days'}`;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="whitespace-nowrap">{formatDate(date)}</span>
      {soon && <Chip tone={past && (days ?? 0) < 0 ? 'muted' : dueTone(days)}>{text}</Chip>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export function Section({ id, title, intro, actions, children, className }: { id?: string; title: string; intro?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section id={id} aria-label={title} className={clsx('card !p-4 sm:!p-5 min-w-0 scroll-mt-16', className)}>
      <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h3 className="font-semibold">{title}</h3>
          {intro && <p className="mt-0.5 text-sm text-[var(--muted)] max-w-2xl">{intro}</p>}
        </div>
        {actions && <div className="flex flex-wrap sm:flex-nowrap gap-2 shrink-0">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Labeled facts in a compact grid. A null fact reads "Unknown" unless the caller says otherwise. */
export function Facts({ items, className }: { items: Array<[label: string, value: ReactNode]>; className?: string }) {
  return (
    <dl className={clsx('grid gap-x-6 gap-y-3 text-sm', className ?? 'grid-cols-2 sm:grid-cols-3')}>
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-[var(--muted)]">{label}</dt>
          <dd className="break-words">{value ?? <span className="text-[var(--muted)]">Unknown</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export const linkClass = 'text-[var(--link)] underline underline-offset-2 rounded focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
/** A readable link color in both themes (the brand blue is too dark on dark cards for small text). */
export const linkVars = '[--link:#60a5fa] [.light_&]:[--link:#1d4ed8]';

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className={clsx(linkClass, 'inline-block text-sm mb-3')}>{children}</Link>;
}

export function Timeline({ history }: { history: HistoryEntry[] }) {
  const [all, setAll] = useState(false);
  const newest = [...history].reverse();
  const shown = all ? newest : newest.slice(0, 8);
  if (newest.length === 0) return <p className="text-sm text-[var(--muted)]">Nothing recorded yet.</p>;
  return (
    <>
      <ol className="text-sm">
        {shown.map((entry, index) => (
          <li key={`${entry.at}-${index}`} className="grid sm:grid-cols-[8rem_1fr] gap-x-4 py-1.5 border-b border-[var(--card-border)] last:border-b-0">
            <time dateTime={entry.at} className="text-[var(--muted)]">{new Date(entry.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</time>
            <span className="break-words min-w-0">{entry.what}</span>
          </li>
        ))}
      </ol>
      {newest.length > 8 && <Button className="mt-3" onClick={() => setAll(!all)} aria-expanded={all}>{all ? 'Show only the latest' : `Show all ${newest.length} entries`}</Button>}
    </>
  );
}

/** The browser's own file picker, dressed like the other buttons. */
export const fileInputClass = 'block w-full text-sm cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-[var(--primary)] disabled:opacity-50 file:mr-3 file:rounded-lg file:px-4 file:py-2 file:cursor-pointer file:bg-[var(--secondary)] file:text-[var(--foreground)] file:border file:border-solid file:border-[var(--card-border)]';

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

const responseOf = (error: unknown) => (error as { response?: { status?: number; data?: { detail?: unknown; reasons?: unknown; blockers?: unknown; open?: unknown } } })?.response;

/** A 409 for a stale version, not for a rule (closing with open items is a 409 too): the wording of SAVED_ELSEWHERE in server/lifecycle/repo.ts. */
const savedElsewhere = (error: unknown) => {
  const response = responseOf(error);
  return response?.status === 409 && typeof response.data?.detail === 'string' && /changed in another tab/i.test(response.data.detail);
};

/** The separate reasons a refusal came with, when the server listed them. */
const reasonsOf = (error: unknown): string[] => {
  const data = responseOf(error)?.data;
  const reasons = data?.reasons ?? data?.blockers ?? data?.open;
  return Array.isArray(reasons) ? reasons.filter((reason): reason is string => typeof reason === 'string').map((reason) => reason.charAt(0).toUpperCase() + reason.slice(1)) : [];
};

/**
 * Run one save at a time. When the record was saved somewhere else in between, `conflict` turns on,
 * the form keeps its text, and the person loads the latest and saves again.
 */
export function useSave() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [conflict, setConflict] = useState(false);
  const running = useRef(false);
  const run = useCallback(async (name: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(name);
    setError(null);
    setReasons([]);
    setConflict(false);
    try {
      await action();
      return true;
    } catch (problem) {
      console.error(`[GrantFinder] ${name} failed:`, problem);
      if (savedElsewhere(problem)) setConflict(true);
      else {
        setError(errorDetail(problem, 'That did not work. Please try again.'));
        setReasons(reasonsOf(problem));
      }
      return false;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);
  const clear = useCallback(() => {
    setError(null);
    setConflict(false);
  }, []);
  return { busy, error, reasons, conflict, run, setError, clear };
}

export type Save = ReturnType<typeof useSave>;

/** What went wrong with a save, and the way out of a version conflict. */
export function SaveProblem({ save, onReload, refusal }: { save: Save; onReload?: () => Promise<unknown>; refusal?: string }) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!save.error && !save.conflict) return null;
  const reload = async () => {
    setLoading(true);
    setFailed(null);
    try {
      await onReload?.();
      save.clear();
    } catch (error) {
      setFailed(errorDetail(error, 'The latest version could not be loaded.'));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div role="alert" className="my-3 rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3 text-sm">
      {save.conflict ? (
        <>
          <p>This record was changed somewhere else after you opened it, so your change was not saved. What you typed is still here.</p>
          <p className="mt-1">Load the latest version, check it, then save again.</p>
          {failed && <p className="mt-1 font-medium">{failed}</p>}
          <Button className="mt-3" busy={loading} onClick={reload}>Load the latest version</Button>
        </>
      ) : save.reasons.length > 0 ? (
        <>
          <p className="font-medium">{refusal ?? 'This is still in the way'}</p>
          <ul className="mt-1 list-disc pl-5 space-y-1">{save.reasons.map((reason, index) => <li key={index} className="break-words">{reason}</li>)}</ul>
        </>
      ) : (
        <p className="break-words whitespace-pre-line">{save.error}</p>
      )}
    </div>
  );
}

/** A form in a dialog. Closing it with something typed asks first; the footer keeps Save in reach. */
export function FormModal({ open = true, title, dirty, onClose, onSubmit, submitLabel, save, onReload, disabled, wide, children, extra }: {
  open?: boolean; title: string; dirty: boolean; onClose: () => void; onSubmit: () => void; submitLabel: string; save: Save; onReload?: () => Promise<unknown>;
  disabled?: boolean; wide?: boolean; children: ReactNode; extra?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  // A problem can appear below the fold of a long form: bring it into view.
  const form = useRef<HTMLFormElement>(null);
  const shown = useRef('');
  useEffect(() => {
    const alerts = [...(form.current?.querySelectorAll('[role="alert"]') ?? [])].filter((item) => item.textContent);
    const text = alerts.map((item) => item.textContent).join('|');
    if (text && text !== shown.current) alerts[0].scrollIntoView({ block: 'center' });
    shown.current = text;
  });
  const close = () => {
    if (save.busy) return;
    if (dirty && !asking) setAsking(true);
    else if (!asking) onClose();
  };
  return (
    <Modal open={open} onClose={close} title={title} wide={wide}>
      <form ref={form}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          event.stopPropagation();
          setAsking(false);
          onSubmit();
        }}
      >
        <div className="space-y-4">{children}</div>
        <SaveProblem save={save} onReload={onReload} />
        <div className="sticky z-10 -bottom-4 sm:-bottom-6 -mx-4 sm:-mx-6 -mb-4 sm:-mb-6 mt-4 px-4 sm:px-6 py-3 border-t border-[var(--card-border)] bg-[var(--card-bg)]">
          {asking ? (
            <div role="alertdialog" aria-label="Discard what you typed?" className="flex flex-wrap items-center gap-2">
              <p className="text-sm mr-auto">Discard what you typed?</p>
              <button ref={keep} type="button" className="btn btn-secondary text-sm" onClick={() => setAsking(false)}>Keep editing</button>
              <Button variant="danger" onClick={onClose}>Discard</Button>
            </div>
          ) : (
            <div className="flex flex-wrap justify-end gap-2">
              {extra && <div className="mr-auto">{extra}</div>}
              <Button onClick={close} disabled={save.busy !== null}>Cancel</Button>
              <Button type="submit" variant="primary" busy={save.busy !== null} disabled={disabled}>{submitLabel}</Button>
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmDialog({ title, children, confirmLabel, danger = true, onConfirm, onClose }: { title: string; children: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const save = useSave();
  return (
    <Modal open onClose={() => !save.busy && onClose()} title={title}>
      <div className="text-sm space-y-2">{children}</div>
      <SaveProblem save={save} />
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose} disabled={save.busy !== null}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} busy={save.busy !== null} onClick={() => void save.run(confirmLabel, onConfirm).then((ok) => ok && onClose())}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

/** Warn before a tab with unsaved text is closed or reloaded. */
export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

const kept = new Map<string, string>();
/**
 * Text typed but not saved. It survives moving to another screen and back, and any reload of the
 * record around it. null = nothing typed, so the saved text shows.
 */
export function useKeptText(key: string): [string | null, (text: string | null) => void] {
  const [state, setState] = useState(() => ({ key, text: kept.get(key) ?? null }));
  const current = state.key === key ? state.text : kept.get(key) ?? null;
  const set = useCallback((text: string | null) => {
    if (text === null) kept.delete(key);
    else kept.set(key, text);
    setState({ key, text });
  }, [key]);
  return [current, set];
}

// ---------------------------------------------------------------------------
// AI steps
// ---------------------------------------------------------------------------

/** Whether a Claude API key is saved: null while checking, or when the check itself failed. */
export function useHasApiKey(): boolean | null {
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    api.getApiKeyStatus().then(
      (status: { is_set?: boolean }) => live && setHasKey(Boolean(status?.is_set)),
      (error) => console.warn('[GrantFinder] Could not check for an API key:', error),
    );
    return () => {
      live = false;
    };
  }, []);
  return hasKey;
}

export function NoKeyNote({ what }: { what: string }) {
  return (
    <p className="text-sm text-[var(--muted)]">
      {what} needs a Claude API key, and none is saved. Add yours under <Link href="/dashboard" className={linkClass}>Find &amp; set up</Link>, step 1 (API Key), then come back. Everything else here works without one.
    </p>
  );
}

export function StepProgress({ step, label, onDismiss }: { step: AiStep | null; label: string; onDismiss: () => void }) {
  if (step?.status === 'running') {
    return (
      <div role="status" className="my-3 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm flex items-start gap-3">
        <Loader2 className="w-4 h-4 mt-0.5 shrink-0 animate-spin" aria-hidden="true" />
        <span className="min-w-0"><span className="font-medium">{label}</span> <span className="break-words">{step.progress}</span><span className="block text-[var(--muted)]">This usually takes under two minutes. You can leave this page and come back.</span></span>
      </div>
    );
  }
  if (step?.status === 'failed') {
    return (
      <div role="alert" className="my-3 rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3 text-sm flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 break-words">{step.error}</span>
        <Button onClick={onDismiss}>Dismiss</Button>
      </div>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------

export const claimsToConfirm = (claims: DraftClaim[]) => claims.filter((claim) => !claim.confirmed && (claim.kind === 'commitment' || !claim.supported));

/** Every factual statement and promise in a draft, what backs it, and a confirm box where a person has to decide. */
export function Claims({ claims, evidence = [], disabled, onConfirm }: { claims: DraftClaim[]; evidence?: DraftEvidence[]; disabled: boolean; onConfirm: (claim: DraftClaim, confirmed: boolean) => void }) {
  // The box shows the click at once; the saved value takes over when the save ends.
  const [clicked, setClicked] = useState<{ id: string; confirmed: boolean } | null>(null);
  if (claims.length === 0) return <p className="text-sm text-[var(--muted)]">No claims were listed for this draft. Read it closely before you approve it.</p>;
  const rank = (claim: DraftClaim) => (claim.kind === 'commitment' ? 0 : claim.supported ? 2 : 1);
  return (
    <ul className="space-y-2">
      {[...claims].sort((a, b) => rank(a) - rank(b)).map((claim) => {
        const decide = claim.kind === 'commitment' || !claim.supported;
        return (
          <li key={claim.id} className="rounded-lg border border-[var(--card-border)] px-3 py-2 text-sm">
            <div className="flex flex-wrap gap-1.5 mb-1">
              {claim.kind === 'commitment' && <Chip tone="caution">Commitment</Chip>}
              {claim.supported ? <Chip tone="good">Backed by the record</Chip> : claim.kind !== 'commitment' && <Chip tone="bad">Nothing in the record backs this</Chip>}
            </div>
            <p className="break-words">{claim.text}</p>
            {claim.evidence_ids.map((id) => {
              const source = evidence.find((item) => item.id === id);
              return source && (
                <p key={id} className="mt-1 text-xs text-[var(--muted)] break-words">
                  <span className="font-medium">{source.source}:</span> {source.text.length > 220 ? `${source.text.slice(0, 220).trimEnd()}...` : source.text}
                </p>
              );
            })}
            {decide && (
              <label className="mt-2 flex items-start gap-2">
                <input type="checkbox" className="mt-1 accent-[var(--primary)]" checked={disabled && clicked?.id === claim.id ? clicked.confirmed : claim.confirmed} disabled={disabled}
                  onChange={(event) => {
                    setClicked({ id: claim.id, confirmed: event.target.checked });
                    onConfirm(claim, event.target.checked);
                  }} />
                <span>{claim.kind === 'commitment' ? 'We agree to do this.' : 'I checked this and it is true.'}</span>
              </label>
            )}
          </li>
        );
      })}
    </ul>
  );
}
