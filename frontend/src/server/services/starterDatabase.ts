/**
 * Loading the starter database into one person's list: the "Load Starter Database" button and
 * organization setup both do exactly this. Safe to run more than once.
 */
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { logger } from '../log';
import { keyPart, kv } from '../store';
import { discoveryResult, loadSeedGrants, mergeFoundationsIntoDatabase, referencedGrantIds, refreshSeedIntoDatabase, seedVersion } from './discovery';

/** The edition of the starter database a user last loaded, so the website can say when a newer one is out. */
export const seedLoadedKey = (userId: string) => `seedloaded/${keyPart(userId)}`;
export interface SeedLoaded {
  version: string;
  loaded_at: string;
}

/** "1 starter grant", "2 starter grants". */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** The names of retired grants for the note: at most five, then how many more. */
function retiredList(names: string[]): string {
  const shown = names.slice(0, 5).join('; ');
  return names.length > 5 ? `${shown}; and ${names.length - 5} more` : shown;
}

/**
 * What loading the starter database did, as full sentences (the website shows them after its own
 * "Starter database loaded: ..." line, so they never repeat "Starter database").
 */
export function seedNotes(
  refresh: { updated: number; retired: number; retired_names: string[]; kept_user_changes: number },
  foundationsAdded: number,
): string[] {
  const notes: string[] = [];
  if (refresh.updated) notes.push(`Updated ${count(refresh.updated, 'starter grant')} with the latest deadlines and details.`);
  if (refresh.kept_user_changes) notes.push(`Kept your own changes to ${count(refresh.kept_user_changes, 'starter grant')}.`);
  if (refresh.retired) {
    notes.push(`Retired ${count(refresh.retired, 'grant')} no longer offered or not open to Catholic schools: ${retiredList(refresh.retired_names)}.`);
  }
  if (foundationsAdded) notes.push(`Also added ${count(foundationsAdded, 'foundation')} to monitor.`);
  return notes;
}

export async function loadStarterDatabase(userId: string) {
  let seed: ReturnType<typeof loadSeedGrants>;
  try {
    seed = loadSeedGrants(userId);
  } catch (error) {
    logger.error('seed_load_failed', { user_id: userId, error });
    throw new HttpError(500, 'Failed to load starter database');
  }
  // Grants something points at are closed, never deleted, if the starter database drops them.
  const keepIds = await referencedGrantIds(userId);
  const refresh = await refreshSeedIntoDatabase(userId, seed.grants, seed.previousNames, keepIds, todayIso());
  const foundations = await mergeFoundationsIntoDatabase(userId, seed.foundations);
  const loaded: SeedLoaded = { version: seedVersion(), loaded_at: new Date().toISOString() };
  await kv().set(seedLoadedKey(userId), loaded);
  logger.info('seed_merged', {
    version: loaded.version,
    user_id: userId,
    found: seed.grants.length,
    added: refresh.added,
    updated: refresh.updated,
    retired: refresh.retired,
    retired_names: refresh.retired_names,
    duplicates: refresh.duplicates,
    kept_user_changes: refresh.kept_user_changes,
    total: refresh.total,
    foundations_added: foundations.added,
  });
  const notes = seedNotes(refresh, foundations.added);
  return {
    ...discoveryResult('seed', seed.grants.length, { added: refresh.added, duplicates: refresh.duplicates, total: refresh.total }, notes),
    updated: refresh.updated,
    retired: refresh.retired,
  };
}
