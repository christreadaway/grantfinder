/**
 * Backup: one JSON file with everything the person owns, except their Claude key, sign-ins and job
 * history. Restore (restore.ts) reads it back.
 *
 * Netlify caps a response at about 6 MB and an uploaded request at a little over 4 MB, so a backup is
 * kept under what restore can take back. Past that, the person downloads it in parts (?part=...):
 * restore only ever adds what is missing, so the parts can go back in any order.
 */
import { HttpError } from '../errors';
import { logger } from '../log';
import { applicationsPrefix, getFoundations, getGrants, getProfile, matchesPrefix } from '../repo';
import { questionnaireKey } from '../services/ai';
import { keyPart, kv } from '../store';
import { loadDismissals } from './dismissals';
import { listItems, recordPrefix } from './repo';

export const BACKUP_FORMAT = 'grantfinder-backup';
export const BACKUP_VERSION = 1;
/** What one backup file may weigh, and what restore accepts (a little more, for the wrapper around it). */
export const MAX_BACKUP_BYTES = 4_000_000;
export const MAX_RESTORE_BYTES = 4_200_000;

export const BACKUP_PARTS = {
  setup: ['profile', 'questionnaire', 'grants', 'foundations', 'dismissals', 'matches'],
  workspace: ['applicants', 'projects', 'pursuits', 'tasks', 'awards'],
  correspondence: ['correspondence'],
  writer: ['applications', 'writer'],
} as const;
export type BackupPart = keyof typeof BACKUP_PARTS;

export const writerPrefix = (userId: string) => `writer/${keyPart(userId)}/`;

/** Every value under a prefix, by the rest of its key. Unlike getMany, a record that can't be read fails the backup. */
async function under(prefix: string): Promise<Record<string, unknown>> {
  const store = kv();
  const keys = await store.list(prefix);
  const out: Record<string, unknown> = {};
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, keys.length) }, async () => {
      while (next < keys.length) {
        const key = keys[next++];
        const value = await store.get(key);
        if (value !== null) out[key.slice(prefix.length)] = value;
      }
    }),
  );
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);
const countOf = (value: unknown): number => (Array.isArray(value) ? value.length : value === null ? 0 : 1);

export async function makeBackup(userId: string, partName: string | null): Promise<Record<string, unknown>> {
  if (partName !== null && !Object.hasOwn(BACKUP_PARTS, partName)) {
    throw new HttpError(422, `There is no backup part called "${partName.slice(0, 40)}". Use one of: ${Object.keys(BACKUP_PARTS).join(', ')}.`);
  }
  const wanted = new Set<string>(partName ? BACKUP_PARTS[partName as BackupPart] : Object.values(BACKUP_PARTS).flat());
  const readers: Record<string, () => Promise<unknown>> = {
    profile: () => getProfile(userId),
    questionnaire: () => kv().get(questionnaireKey(userId)),
    grants: () => getGrants(userId),
    foundations: () => getFoundations(userId),
    dismissals: () => loadDismissals(userId),
    matches: async () => Object.values(await under(matchesPrefix(userId))),
    applicants: () => listItems(userId, 'applicants'),
    projects: () => listItems(userId, 'projects'),
    pursuits: () => listItems(userId, 'pursuits'),
    tasks: () => listItems(userId, 'tasks'),
    awards: async () => Object.values(await under(recordPrefix(userId, 'awards'))),
    correspondence: async () => Object.values(await under(recordPrefix(userId, 'correspondence'))),
    applications: async () => Object.values(await under(applicationsPrefix(userId))),
    writer: () => under(writerPrefix(userId)),
  };
  const data = Object.fromEntries(await Promise.all(Array.from(wanted, async (name) => [name, await readers[name]()] as const)));

  const notes: string[] = [];
  const size = () => Buffer.byteLength(JSON.stringify(data));
  let bytes = size();
  const matches = data.matches as unknown[] | undefined;
  if (bytes > MAX_BACKUP_BYTES && matches && matches.length > 1) {
    // Old match results are the one thing that can be made again; the rest is the person's own work.
    data.matches = matches.slice(-1);
    notes.push(`Only the newest match results are included, to keep the file small enough to restore. ${matches.length - 1} older ones were left out.`);
    bytes = size();
  }
  if (bytes > MAX_BACKUP_BYTES) {
    const largest = Object.entries(data).map(([name, value]) => [name, Buffer.byteLength(JSON.stringify(value))] as const).sort((a, b) => b[1] - a[1])[0];
    logger.warn('backup_too_large', { user_id: userId, part: partName, bytes });
    throw new HttpError(
      413,
      partName
        ? `This part of your backup is ${megabytes(bytes)} MB, and one file can hold ${megabytes(MAX_BACKUP_BYTES)} MB. The largest piece is ${largest[0]}. Remove attachments or records you no longer need, then try again.`
        : `Your backup is ${megabytes(bytes)} MB, and one file can hold ${megabytes(MAX_BACKUP_BYTES)} MB. Download it in parts instead: ${Object.keys(BACKUP_PARTS).join(', ')}.`,
      { parts: Object.keys(BACKUP_PARTS), bytes },
    );
  }
  const counts = Object.fromEntries(
    Object.entries(data).map(([name, value]) => [name, name === 'writer' || name === 'dismissals' ? Object.keys(value as object).length : countOf(value)]),
  );
  logger.info('backup_made', { user_id: userId, part: partName, bytes, counts });
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: new Date().toISOString(),
    part: partName,
    counts,
    notes,
    not_included: ['Your Claude API key', 'Sign-ins', 'The history of AI steps'],
    data,
  };
}
