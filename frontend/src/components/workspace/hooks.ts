'use client';

/** Shared behavior for the workspace screens: filters in the address, saves that never lose typing, undo. */
import { useSearchParams } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

import { errorDetail } from '@/lib/api';
import { holdUnsaved } from '@/lib/session';

declare global {
  interface Window {
    /** Called by the script in app/layout.tsx on every Back or Forward. */
    grantfinderBack?: (event: PopStateEvent) => void;
  }
}

const LEAVE = 'Leave this without saving? What you typed will be lost.';
/** Set when the person already agreed to close, so going back in history doesn't ask twice. */
let agreed = false;
let stopWatching: (() => void) | null = null;
let watchers = 0;
/** The Back button closes a panel: ask first when it holds typing. Seen before the router acts on it. */
function watchBack(): () => void {
  if (watchers++ === 0) {
    let returning = false;
    const ask = (event: PopStateEvent) => {
      const known = returning || agreed;
      returning = agreed = false;
      if (known || window.confirm(LEAVE)) return;
      event.stopImmediatePropagation();
      returning = true;
      window.history.forward();
    };
    window.grantfinderBack = ask;
    stopWatching = () => { delete window.grantfinderBack; };
  }
  return () => {
    if (--watchers === 0) stopWatching?.();
  };
}

/** The forms with unsaved typing inside one dialog or panel. */
export const UnsavedScope = createContext<RefObject<Set<symbol>> | null>(null);

/**
 * Mark a form as holding typing that isn't saved: the dialog or panel around it asks before closing, the
 * browser asks before a reload, and an ended sign-in stays on the page instead of dropping the text.
 */
export function useUnsaved(dirty: boolean) {
  const scope = useContext(UnsavedScope);
  useEffect(() => {
    if (!dirty) return;
    const inside = scope?.current;
    const key = Symbol('form');
    inside?.add(key);
    const release = holdUnsaved();
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    const unwatch = watchBack();
    return () => {
      inside?.delete(key);
      release();
      unwatch();
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, scope]);
}

export const mayLeave = (scope: RefObject<Set<symbol>> | null): boolean => !scope?.current.size || window.confirm(LEAVE);
/** Ask before moving away from typing inside this dialog or panel. True means go ahead. */
export function useMayLeave(): () => boolean {
  const scope = useContext(UnsavedScope);
  return useCallback(() => mayLeave(scope), [scope]);
}

/** For a form that opens inside the page: when it closes, the keyboard goes back to the button that opened it. */
export function useFocusBack(fallbackId?: string) {
  useEffect(() => {
    const from = document.activeElement;
    return () => {
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now.getAttribute('role') !== 'dialog') return;
        const target = from instanceof HTMLElement && from !== document.body && from.isConnected ? from : fallbackId ? document.getElementById(fallbackId) : null;
        target?.focus();
      });
    };
  }, [fallbackId]);
}

/**
 * Read and change the page's query string. An empty value removes the key. `push` adds a history entry, so the
 * phone's Back button closes a panel instead of leaving the screen; close() undoes it.
 */
export function useUrlParams() {
  const params = useSearchParams();
  const set = useCallback((changes: Record<string, string | null>, push = false) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const query = next.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    const state = window.history.state as { panel?: boolean } | null;
    if (push && !state?.panel) window.history.pushState({ panel: true }, '', url);
    else window.history.replaceState({ panel: state?.panel }, '', url);
  }, []);
  /** Close what `push` opened: back to the entry before it, or the same changes in place when a link opened it. */
  const close = useCallback((changes: Record<string, string | null>) => {
    if ((window.history.state as { panel?: boolean } | null)?.panel) {
      agreed = true;
      window.addEventListener('popstate', () => { agreed = false; }, { once: true });
      window.history.back();
    }
    else set(changes);
  }, [set]);
  return { get: (key: string) => params.get(key) ?? '', set, close };
}

const REFRESH_AFTER_MS = 5 * 60 * 1000;

/** These pages stay open all day: read the data again when the person comes back to the tab after a while. */
export function useRefreshOnReturn(reload: () => Promise<void>) {
  const last = useRef(0);
  useEffect(() => {
    last.current = Date.now();
    const check = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last.current < REFRESH_AFTER_MS) return;
      last.current = Date.now();
      void reload();
    };
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [reload]);
}

/** True when a save was refused because the record changed since it was read (SAVED_ELSEWHERE in server/lifecycle/repo.ts). Other 409s explain themselves. */
export const isConflict = (error: unknown): boolean =>
  (error as { response?: { status?: number } } | null)?.response?.status === 409 && /since you opened it/i.test(errorDetail(error, ''));

/** Whether the window matches a media query, kept up to date. Only for screens that render after sign-in. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener('change', listener);
    return () => list.removeEventListener('change', listener);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => true);
}

/** Room for a full-width table beside the navigation. */
export const TABLE_WIDTH = '(min-width: 1280px)';

/**
 * Edit one record. Only the fields the person changed are kept and sent, so when someone else saved
 * first the latest record can be loaded underneath without losing what was typed.
 */
export function useDraft<T extends { version: number }>(record: T, save: (changes: Partial<T>) => Promise<unknown>, latest: () => Promise<T | null>) {
  const [base, setBase] = useState(record);
  const [changes, setChanges] = useState<Partial<T>>({});
  const [invalid, setInvalid] = useState<ReadonlySet<keyof T>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  /** Fields changed here and by the other save. Null until a latest version was loaded. */
  const [clashes, setClashes] = useState<Array<keyof T> | null>(null);
  const running = useRef(false);
  const dirty = Object.keys(changes).length > 0 || invalid.size > 0;
  useUnsaved(dirty);

  const set = useCallback(<K extends keyof T>(key: K, value: T[K] | undefined) => {
    setInvalid((current) => {
      if (current.has(key) === (value === undefined)) return current;
      const next = new Set(current);
      if (value === undefined) next.add(key);
      else next.delete(key);
      return next;
    });
    if (value !== undefined) setChanges((current) => ({ ...current, [key]: value }));
  }, []);

  const submit = async (): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await save({ ...changes, version: base.version } as Partial<T>);
      return true;
    } catch (problem) {
      console.error('[GrantFinder] Save failed:', problem);
      setConflict(isConflict(problem));
      setError(errorDetail(problem, 'This could not be saved. Your changes are still here. Please try again.'));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const loadLatest = async () => {
    setBusy(true);
    try {
      const next = await latest();
      if (!next) {
        setConflict(false);
        setError('This record was deleted somewhere else. Copy anything you need before you close this.');
        return;
      }
      const typed = Object.keys(changes) as Array<keyof T>;
      setClashes(typed.filter((key) => JSON.stringify(next[key]) !== JSON.stringify(base[key]) && JSON.stringify(next[key]) !== JSON.stringify(changes[key])));
      setBase(next);
      setConflict(false);
      setError(null);
    } catch (problem) {
      setError(errorDetail(problem, 'The latest version could not be loaded. Your changes are still here.'));
    } finally {
      setBusy(false);
    }
  };

  return {
    values: { ...base, ...changes } as T,
    version: base.version,
    dirty,
    invalid,
    set,
    submit,
    busy,
    error,
    conflict,
    clashes,
    loadLatest,
  };
}
