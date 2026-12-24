'use client';

/**
 * Long AI steps that survive leaving the page. A step belongs to one record (its key): going to
 * another screen and back finds it still running; a full reload picks its job up again by the id
 * kept in this browser. The job itself runs on the server either way (lib/api.ts).
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import { api, errorDetail, onJobProgress } from '@/lib/api';

export interface AiStep {
  /** Which button started it, e.g. "extract". */
  name: string;
  status: 'running' | 'done' | 'failed';
  progress: string;
  error: string | null;
  /** The finished job's answer, exactly as the call would have returned it. */
  result: unknown;
}

const steps = new Map<string, AiStep>();
const listeners = new Set<() => void>();
const storageKey = (key: string) => `grantfinder_step:${key}`;

function put(key: string, step: AiStep | null) {
  if (step) steps.set(key, step);
  else steps.delete(key);
  listeners.forEach((listener) => listener());
}

function remember(key: string, value: { job_id: string; kind: string; name: string } | null) {
  try {
    if (value) localStorage.setItem(storageKey(key), JSON.stringify(value));
    else localStorage.removeItem(storageKey(key));
  } catch {
    // Storage blocked: the step still survives moving between screens, just not a reload.
  }
}

function recall(key: string): { job_id: string; kind: string; name: string } | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(key)) ?? 'null');
    return typeof value?.job_id === 'string' && typeof value.kind === 'string' && typeof value.name === 'string' ? value : null;
  } catch {
    return null;
  }
}

async function follow(key: string, name: string, work: () => Promise<unknown>, resuming = false): Promise<void> {
  if (steps.get(key)?.status === 'running') return;
  put(key, { name, status: 'running', progress: 'Starting...', error: null, result: null });
  const mine = new Set<string>();
  let kind: string | null = null;
  const stop = onJobProgress((info) => {
    // Progress events are shared by the whole app: take the first job that starts after this click, and its later parts.
    if (!mine.has(info.jobId)) {
      const starting = info.progress === 'Starting...' || info.progress?.startsWith('Already running');
      if (!starting || (kind !== null && kind !== info.kind)) return;
      kind = info.kind;
      mine.add(info.jobId);
      remember(key, { job_id: info.jobId, kind: info.kind, name });
    }
    const current = steps.get(key);
    if (current?.status === 'running') put(key, { ...current, progress: info.progress || current.progress });
  });
  try {
    const result = await work();
    put(key, { name, status: 'done', progress: '', error: null, result });
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404 && resuming) {
      put(key, null); // A step from long ago that the server no longer keeps.
    } else {
      console.error(`[GrantFinder] AI step "${name}" failed:`, error);
      put(key, { name, status: 'failed', progress: '', error: errorDetail(error, 'That step did not finish. Please try again.'), result: null });
    }
  } finally {
    stop();
    remember(key, null);
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The AI step for one record. onDone runs once per finished step, on whichever visit sees it finish. */
export function useAiStep(record: string, onDone: (result: unknown, name: string) => void) {
  // One person's steps, even when two people sign in one after the other in the same tab.
  const key = `${api.person()}:${record}`;
  const step = useSyncExternalStore(subscribe, () => steps.get(key) ?? null, () => null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const kept = recall(key);
    if (!kept || steps.has(key)) return;
    void follow(key, kept.name, () => api.waitForJob(kept.job_id, kept.kind), true);
  }, [key]);
  useEffect(() => {
    if (step?.status !== 'done') return;
    put(key, null);
    done.current(step.result, step.name);
  }, [key, step]);
  const run = useCallback((name: string, work: () => Promise<unknown>) => void follow(key, name, work), [key]);
  const dismiss = useCallback(() => put(key, null), [key]);
  return { step, running: step?.status === 'running', run, dismiss };
}
