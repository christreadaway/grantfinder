/**
 * Bringing a user's starter grants up to date with the edition this site carries.
 */
import { updateGrants } from '../repo';
import type { Grant } from '../types';
import { dedupKey } from './grantIdentity';

/** What loading the starter database changed in a user's grants. */
export interface SeedRefreshOutcome {
  added: number;
  /** Starter records already there whose details changed (same id, so applications still point at them). */
  updated: number;
  /** Starter records the starter database no longer lists: removed, or closed when an application uses them. */
  retired: number;
  /** Already there and unchanged, or a grant the person added themselves under the same name (theirs is kept). */
  duplicates: number;
  total: number;
  retired_names: string[];
  /**
   * Starter grants whose own changes (from the person's spreadsheet) were kept: refreshed with the
   * person's values where the starter database says something else, or kept although retired.
   */
  kept_user_changes: number;
}

const DATA_FIELDS_SKIPPED = new Set(['id', 'user_id', 'created_at']);
/** Never taken from the person's edits: the record's identity and bookkeeping. */
const NEVER_USER_FIELDS = new Set(['id', 'user_id', 'created_at', 'source', 'grant_name', 'funder', 'user_edited_fields']);
/** How a retired starter grant's note begins (it is kept, closed, only while something points at it). */
const RETIRED_NOTE_START = "No longer in GrantFinder's starter database";
const normalName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const sameData = (a: Grant, b: Grant) => {
  const pick = (grant: Grant) =>
    JSON.stringify(Object.keys(grant).filter((key) => !DATA_FIELDS_SKIPPED.has(key)).sort().map((key) => [key, grant[key as keyof Grant]]));
  return pick(a) === pick(b);
};
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The refreshed starter record with the person's own values put back (the fields they changed with
 * their spreadsheet, listed in `user_edited_fields`, which the record keeps). `kept` is true when a
 * value the person set differs from the starter database's (so the refresh would have overwritten it).
 */
function withUserEdits(existing: Grant, refreshed: Grant): { grant: Grant; kept: boolean } {
  const fields = (existing.user_edited_fields ?? []).filter((field) => !NEVER_USER_FIELDS.has(field));
  if (!fields.length) return { grant: refreshed, kept: false };
  const own = existing as unknown as Record<string, unknown>;
  const out = { ...refreshed } as unknown as Record<string, unknown>;
  let kept = false;
  for (const field of fields) {
    if (!sameValue(own[field], out[field])) kept = true;
    if (own[field] === undefined) delete out[field];
    else out[field] = own[field];
  }
  out.user_edited_fields = [...(existing.user_edited_fields ?? [])];
  return { grant: out as unknown as Grant, kept };
}

const KEPT_FROM_CHECKS = ['evidence', 'changes', 'conflicts', 'check', 'unconfirmed', 'federal', 'lead_status'] as const;
const COMPANIONS: Record<string, string[]> = { deadline: ['deadline_notes', 'status'], religious_eligibility: ['religious_eligibility_text'], geography: ['geo_qualified'] };
/** Changes worth a line in the record's history when a new edition brings them. */
const TRACKED = ['deadline', 'amount', 'status', 'url', 'religious_eligibility', 'applicants'];

/**
 * A fact proven on the funder's page after this edition was researched is newer than the edition, so
 * it stays. Everything else comes from the edition. Check results and history carry over.
 */
function withNewerProof(existing: Grant, refreshed: Grant): Grant {
  const own = existing as unknown as Record<string, unknown>;
  const out = { ...refreshed } as unknown as Record<string, unknown>;
  for (const field of KEPT_FROM_CHECKS) if (own[field] !== undefined) out[field] = own[field];
  if (existing.evidence) {
    const newer = existing.evidence.filter((item) => item.checked_at.slice(0, 10) > (refreshed.last_verified ?? ''));
    out.evidence = newer;
    for (const { field } of newer) for (const name of [field, ...(COMPANIONS[field] ?? [])]) if (own[name] !== undefined) out[name] = own[name];
    if (newer.length && existing.last_verified && existing.last_verified > (refreshed.last_verified ?? '')) out.last_verified = existing.last_verified;
  }
  return out as unknown as Grant;
}

function withHistory(existing: Grant, next: Grant): Grant {
  const [a, b] = [existing, next] as unknown as Array<Record<string, unknown>>;
  const at = new Date().toISOString();
  const changes = TRACKED.filter((field) => !sameValue(a[field], b[field])).map((field) => ({ field, from: a[field] ?? null, to: b[field] ?? null, at, source: 'starter database' }));
  return changes.length ? { ...next, changes: [...(existing.changes ?? []), ...changes].slice(-60) } : next;
}

/**
 * Bring a user's starter grants up to date with the starter database (pure; inputs unchanged):
 * - a starter grant already there (same name, or a name it was renamed from) gets the new details
 *   but keeps its id and created_at, so applications, shortlists and results still point at it;
 * - a new starter grant is added, unless the person already added a grant with the same name and
 *   funder themselves (theirs is kept);
 * - a starter grant the database no longer lists (the program ended, or Catholic schools turned
 *   out not to be eligible) is removed, or, when an application, pursuit, award or message points at it (`keepIds`) or the person
 *   changed it with their own spreadsheet, kept and marked CLOSED with a note saying why;
 * - the fields the person changed with their own spreadsheet (`user_edited_fields`) keep the
 *   person's values: a refresh never overwrites their corrections.
 * Grants from uploads, Grants.gov or web discovery are never changed.
 */
export function refreshSeedGrants(
  current: Grant[],
  incoming: Grant[],
  previousNames: ReadonlyMap<string, readonly string[]>,
  keepIds: ReadonlySet<string>,
  today: string,
): { merged: Grant[]; outcome: SeedRefreshOutcome } {
  const seedByName = new Map<string, Grant>();
  for (const grant of current) if (grant.source === 'seed') seedByName.set(normalName(grant.grant_name), grant);
  const ownKeys = new Set(current.filter((grant) => grant.source !== 'seed').map((grant) => dedupKey(grant.grant_name, grant.funder)));
  const replaced = new Map<string, Grant>();
  const added: Grant[] = [];
  let updated = 0;
  let duplicates = 0;
  let keptUserChanges = 0;

  for (const grant of incoming) {
    const names = [grant.grant_name, ...(previousNames.get(grant.grant_name) ?? [])].map(normalName);
    const existing = names.map((name) => seedByName.get(name)).find((found) => found && !replaced.has(found.id));
    if (existing) {
      const refreshed = withNewerProof(existing, { ...grant, id: existing.id, user_id: existing.user_id, created_at: existing.created_at });
      const { grant: next, kept } = withUserEdits(existing, refreshed);
      if (kept) keptUserChanges += 1;
      const unchanged = sameData(existing, next);
      replaced.set(existing.id, unchanged ? next : withHistory(existing, next));
      if (unchanged) duplicates += 1;
      else updated += 1;
      continue;
    }
    const key = dedupKey(grant.grant_name, grant.funder);
    if (ownKeys.has(key)) {
      duplicates += 1;
      continue;
    }
    ownKeys.add(key);
    added.push(grant);
  }

  const retiredNames: string[] = [];
  const merged: Grant[] = [];
  for (const grant of current) {
    const next = replaced.get(grant.id);
    if (next) {
      merged.push(next);
      continue;
    }
    if (grant.source !== 'seed') {
      merged.push(grant);
      continue;
    }
    const edited = (grant.user_edited_fields ?? []).length > 0;
    const hasNote = Boolean(grant.eligibility_notes?.startsWith(RETIRED_NOTE_START));
    // Closed by an earlier load, or closed then reopened by the person's own spreadsheet: left as it is.
    const alreadyRetired = hasNote && (grant.status === 'CLOSED' || Boolean(grant.user_edited_fields?.includes('status')));
    if (keepIds.has(grant.id) || edited) {
      // Kept for its application or for the person's own changes. A record an earlier load already
      // closed stays as it is (not retired again).
      if (alreadyRetired) {
        merged.push(grant);
        continue;
      }
      const note = `${RETIRED_NOTE_START} as of ${today}: the program ended or Catholic schools aren't eligible. Check the funder's site before applying.`;
      merged.push({ ...grant, status: 'CLOSED', eligibility_notes: hasNote ? grant.eligibility_notes : [note, grant.eligibility_notes].filter(Boolean).join(' ') });
      if (edited) keptUserChanges += 1;
    }
    retiredNames.push(grant.grant_name);
  }
  merged.push(...added);
  return {
    merged,
    outcome: {
      added: added.length,
      updated,
      retired: retiredNames.length,
      duplicates,
      total: merged.length,
      retired_names: retiredNames,
      kept_user_changes: keptUserChanges,
    },
  };
}

/** refreshSeedGrants against the stored grants (compare-and-swap). */
export async function refreshSeedIntoDatabase(
  userId: string,
  incoming: Grant[],
  previousNames: ReadonlyMap<string, readonly string[]>,
  keepIds: ReadonlySet<string>,
  today: string,
): Promise<SeedRefreshOutcome> {
  let outcome: SeedRefreshOutcome = { added: 0, updated: 0, retired: 0, duplicates: 0, total: 0, retired_names: [], kept_user_changes: 0 };
  const saved = await updateGrants(userId, (current) => {
    const result = refreshSeedGrants(current, incoming, previousNames, keepIds, today);
    outcome = result.outcome;
    const changed = result.outcome.added > 0 || result.outcome.updated > 0 || result.outcome.retired > 0;
    return changed ? result.merged : undefined;
  });
  outcome.total = saved.length;
  return outcome;
}
