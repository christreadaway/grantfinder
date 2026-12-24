/**
 * Work a discovery step hasn't finished: leads still to open, federal listings still to look up,
 * grants still to re-check. In direct mode each step has about a minute, so the rest is saved here
 * and the website asks for the next part (__continue). One run per kind per person.
 *
 *   discoveryruns/{userId}/{kind}   DiscoveryRun
 */
import crypto from 'node:crypto';

import { HttpError } from '../errors';
import { keyPart, kv } from '../store';
import type { GrantsGovHit } from './grantsGov';
import type { GrantRefreshResult } from './pageFacts';

export type RunKind = 'web' | 'grants_gov' | 'refresh_top';
export interface RunPending {
  web: Record<string, unknown>;
  grants_gov: GrantsGovHit;
  refresh_top: string;
}

export interface RunTotals {
  found: number;
  added: number;
  duplicates: number;
  updated: number;
  conflicts: number;
  confirmed: number;
  unconfirmed: number;
  excluded: number;
  closed: number;
  not_open: number;
  /** Nothing a school or parish does (Grants.gov matches any word of a search). */
  off_topic?: number;
}

export interface DiscoveryRun<K extends RunKind = RunKind> {
  id: string;
  kind: K;
  created_at: string;
  /** What the person asked to focus on (web). */
  focus: string | null;
  pending: Array<RunPending[K]>;
  totals: RunTotals;
  notes: string[];
  results: GrantRefreshResult[];
}

const runKey = (userId: string, kind: RunKind) => `discoveryruns/${keyPart(userId)}/${kind}`;
/** Leads older than this are searched again rather than picked up. */
const RESUME_MS = 60 * 60_000;

export function newRun<K extends RunKind>(kind: K, pending: Array<RunPending[K]>, notes: string[] = [], focus: string | null = null): DiscoveryRun<K> {
  return {
    id: `run_${crypto.randomBytes(8).toString('hex')}`,
    kind,
    created_at: new Date().toISOString(),
    focus,
    pending,
    totals: { found: 0, added: 0, duplicates: 0, updated: 0, conflicts: 0, confirmed: 0, unconfirmed: 0, excluded: 0, closed: 0, not_open: 0, off_topic: 0 },
    notes,
    results: [],
  };
}

export async function saveRun(userId: string, run: DiscoveryRun): Promise<void> {
  await kv().set(runKey(userId, run.kind), run);
}

export async function endRun(userId: string, kind: RunKind): Promise<void> {
  await kv().delete(runKey(userId, kind));
}

/** The unfinished run with this id; 404 when it is finished, replaced or someone else's. */
export async function requireRun<K extends RunKind>(userId: string, kind: K, id: unknown): Promise<DiscoveryRun<K>> {
  const run = await kv().get<DiscoveryRun<K>>(runKey(userId, kind));
  if (!run || run.id !== id) throw new HttpError(404, 'There is nothing left to finish here. Start again to run it from the beginning.');
  return run;
}

/** A paid web search whose pages were never all opened (the browser closed): finished instead of searched again. */
export async function unfinishedWebRun(userId: string, focus: string | null, now = Date.now()): Promise<DiscoveryRun<'web'> | null> {
  const run = await kv().get<DiscoveryRun<'web'>>(runKey(userId, 'web'));
  return run && run.pending.length > 0 && run.focus === focus && now - Date.parse(run.created_at) < RESUME_MS ? run : null;
}
