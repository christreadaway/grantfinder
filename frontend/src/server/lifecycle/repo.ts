/**
 * Storage for lifecycle records. One small list per kind per user, saved with compare-and-swap, so
 * uniqueness checks and edits are atomic. Correspondence and awards are one record per key, because
 * a message with attachments or an award with years of expenses can be large.
 *
 *   life/{userId}/applicants | projects | pursuits | tasks    T[]
 *   life/{userId}/correspondence/{id}                         Correspondence
 *   life/{userId}/awards/{id}                                 Award
 */
import crypto from 'node:crypto';

import { HttpError } from '../errors';
import { getMany, keyPart, kv, update } from '../store';
import { LIFECYCLE_SCHEMA, type Applicant, type Award, type BaseRecord, type Correspondence, type Project, type Pursuit, type Task } from './types';

export interface ListKinds {
  applicants: Applicant;
  projects: Project;
  pursuits: Pursuit;
  tasks: Task;
}
export interface RecordKinds {
  correspondence: Correspondence;
  awards: Award;
}
export type ListKind = keyof ListKinds;
export type RecordKind = keyof RecordKinds;

const base = (userId: string) => `life/${keyPart(userId)}`;
export const listKey = (userId: string, kind: ListKind) => `${base(userId)}/${kind}`;
export const recordPrefix = (userId: string, kind: RecordKind) => `${base(userId)}/${kind}/`;
export const recordKey = (userId: string, kind: RecordKind, id: string) => `${recordPrefix(userId, kind)}${keyPart(id)}`;

const PREFIX: Record<ListKind | RecordKind, string> = {
  applicants: 'apl',
  projects: 'prj',
  pursuits: 'pur',
  tasks: 'tsk',
  correspondence: 'cor',
  awards: 'awd',
};
const LABEL: Record<ListKind | RecordKind, string> = {
  applicants: 'Applicant',
  projects: 'Project',
  pursuits: 'Pursuit',
  tasks: 'Task',
  correspondence: 'Message',
  awards: 'Award',
};

export const newLifecycleId = (prefix: string) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

/** The bookkeeping fields for a new record. */
export function newBase(kind: ListKind | RecordKind, what = 'Created'): BaseRecord {
  const now = new Date().toISOString();
  return { id: newLifecycleId(PREFIX[kind]), schema: LIFECYCLE_SCHEMA, version: 1, created_at: now, updated_at: now, history: [{ at: now, what }] };
}

export const SAVED_ELSEWHERE = 'This was changed in another tab or by someone else since you opened it. Reload to see the latest, then make your change again.';

/** Checks the version the caller read, then stamps the next one. `what` adds a history line. */
export function bump<T extends BaseRecord>(before: T, after: T, what?: string | string[] | null, expectedVersion?: unknown): T {
  if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== before.version) throw new HttpError(409, SAVED_ELSEWHERE);
  const now = new Date().toISOString();
  const lines = (Array.isArray(what) ? what : what ? [what] : []).map((line) => ({ at: now, what: line }));
  return { ...after, id: before.id, schema: LIFECYCLE_SCHEMA, created_at: before.created_at, version: before.version + 1, updated_at: now, history: [...before.history, ...lines] };
}

/** Made in the last few seconds: the same thing asked for again is a double click, not a second one. */
export const madeJustNow = (record: { created_at: string }) => Math.abs(Date.now() - Date.parse(record.created_at)) < 5000;

/** Same content, ids and bookkeeping aside, however deep. */
export function sameContent(a: object, b: object): boolean {
  const skip = new Set(['id', 'version', 'created_at', 'updated_at', 'history']);
  const text = (value: object) => JSON.stringify(value, (key, item) => (skip.has(key) ? undefined : item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([x], [y]) => (x < y ? -1 : 1))) : item));
  return text(a) === text(b);
}

export const notFound = (kind: ListKind | RecordKind) => new HttpError(404, `${LABEL[kind]} not found`);

// --- Lists -----------------------------------------------------------------

export async function listItems<K extends ListKind>(userId: string, kind: K): Promise<ListKinds[K][]> {
  return (await kv().get<ListKinds[K][]>(listKey(userId, kind))) ?? [];
}

/** Read-modify-write the whole list; `fn` may throw HttpError, or return undefined to change nothing. */
export async function updateItems<K extends ListKind>(
  userId: string,
  kind: K,
  fn: (items: ListKinds[K][]) => ListKinds[K][] | undefined,
): Promise<ListKinds[K][]> {
  return (await update<ListKinds[K][]>(listKey(userId, kind), (current) => fn(current ?? []))) ?? [];
}

export async function getItem<K extends ListKind>(userId: string, kind: K, id: string): Promise<ListKinds[K] | null> {
  return (await listItems(userId, kind)).find((item) => item.id === id) ?? null;
}

/** Change one item (404 when missing). `fn` returns the new item from bump(). */
export async function updateItem<K extends ListKind>(
  userId: string,
  kind: K,
  id: string,
  fn: (item: ListKinds[K]) => ListKinds[K],
): Promise<ListKinds[K]> {
  let saved: ListKinds[K] | null = null;
  await updateItems(userId, kind, (items) => {
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) throw notFound(kind);
    saved = fn(items[index]);
    const next = [...items];
    next[index] = saved;
    return next;
  });
  return saved!;
}

export async function deleteItem(userId: string, kind: ListKind, id: string): Promise<void> {
  await updateItems(userId, kind, (items) => {
    if (!items.some((item) => item.id === id)) throw notFound(kind);
    return items.filter((item) => item.id !== id);
  });
}

// --- Single records ----------------------------------------------------------

export async function listRecords<K extends RecordKind>(userId: string, kind: K): Promise<RecordKinds[K][]> {
  return getMany<RecordKinds[K]>(await kv().list(recordPrefix(userId, kind)));
}

export async function getRecord<K extends RecordKind>(userId: string, kind: K, id: string): Promise<RecordKinds[K] | null> {
  return kv().get<RecordKinds[K]>(recordKey(userId, kind, id));
}

export async function requireRecord<K extends RecordKind>(userId: string, kind: K, id: string): Promise<RecordKinds[K]> {
  const record = await getRecord(userId, kind, id);
  if (!record) throw notFound(kind);
  return record;
}

export async function saveNewRecord<K extends RecordKind>(userId: string, kind: K, record: RecordKinds[K]): Promise<RecordKinds[K]> {
  await kv().set(recordKey(userId, kind, record.id), record);
  return record;
}

/** Change one record (404 when missing). `fn` returns the new record from bump(), or undefined to change nothing. */
export async function updateRecord<K extends RecordKind>(
  userId: string,
  kind: K,
  id: string,
  fn: (record: RecordKinds[K]) => RecordKinds[K] | undefined,
): Promise<RecordKinds[K]> {
  const saved = await update<RecordKinds[K]>(recordKey(userId, kind, id), (current) => {
    if (!current) throw notFound(kind);
    return fn(current);
  });
  if (!saved) throw notFound(kind);
  return saved;
}

export async function deleteRecord(userId: string, kind: RecordKind, id: string): Promise<void> {
  await requireRecord(userId, kind, id);
  await kv().delete(recordKey(userId, kind, id));
}
