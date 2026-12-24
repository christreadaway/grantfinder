/**
 * Saving what discovery and page checks find. A grant already in the list is refreshed in place
 * under the same id: proven new facts replace old ones and are listed in `changes`, the person's own
 * values always stay (a source that disagrees goes to `conflicts`), and an unproven claim changes
 * nothing. Nothing here deletes a grant.
 */
import { daysUntil, deadlinePassed, parseDate, parseDeadline } from '../deadlines';
import { listItems, listRecords } from '../lifecycle/repo';
import { listApplications, updateFoundations, updateGrants } from '../repo';
import type { DiscoveryResult, DiscoverySource, Foundation, Grant, GrantChange, GrantConflict } from '../types';
import { KEY_CLAIMS, UNCONFIRMED_LEAD_START } from './evidence';
import { GrantIndex } from './grantIdentity';

/** Records GrantFinder found itself. Any other record (an upload, one typed in by hand) is the person's own. */
const FOUND_BY_US = new Set(['seed', 'grants_gov', 'web_discovery', 'link']);
const MAX_CHANGES = 60;
/** Facts that need proof before they replace what is saved. */
const PROVABLE = ['deadline', 'amount', 'applicants', 'religious_eligibility', 'geography', 'typical_award', 'status'] as const;
/** Descriptions: they only fill a gap, except when Grants.gov itself is the source. */
const DESCRIPTIVE = ['description', 'contact', 'url', 'funds_for', 'focus_areas', 'eligibility_notes'] as const;
const PLACEHOLDER = /^(?:check website|check deadline|check eligibility|see website|see listing|see grants\.gov listing|varies|unknown|unclear)?$/i;

type Loose = Record<string, unknown>;
const loose = (grant: Grant) => grant as unknown as Loose;

/** Nothing known: empty, or a placeholder such as "Check website". */
export function isUnknown(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === 'string' && (PLACEHOLDER.test(value.trim()) || value.startsWith(UNCONFIRMED_LEAD_START) || value.startsWith('Reported but not confirmed'));
}

const comparable = (value: unknown): string => {
  if (typeof value === 'string') return parseDate(value) ?? value.toLowerCase().replace(/\s+/g, ' ').trim();
  return JSON.stringify(Array.isArray(value) ? [...value].sort() : value ?? null);
};
const same = (a: unknown, b: unknown) => (isUnknown(a) && isUnknown(b)) || comparable(a) === comparable(b);

const isPersons = (grant: Grant, field: string): boolean =>
  Boolean(grant.user_edited_fields?.includes(field)) || (!FOUND_BY_US.has(grant.source) && !isUnknown(loose(grant)[field]));

/** Do these proven fields show the record is current? The deadline must be among them when the record has one. */
export const provesCurrent = (grant: Grant, proven: ReadonlySet<string>): boolean =>
  isUnknown(grant.deadline) && grant.status !== 'Rolling' ? KEY_CLAIMS.some((field) => proven.has(field)) : proven.has('deadline');

/** A page still showing an earlier cycle's date: it says nothing against a later or a yearly deadline already on record. */
const LAST_CYCLE_DAYS = 120;
function isLastCycle(existing: Grant, incoming: Grant): boolean {
  const theirs = parseDate(incoming.deadline);
  if (!theirs || !deadlinePassed(incoming.deadline) || isUnknown(existing.deadline)) return false;
  if (!parseDate(existing.deadline)) return true;
  const saved = parseDeadline(existing.deadline);
  return saved !== null && !deadlinePassed(existing.deadline) && daysUntil(saved, theirs) > LAST_CYCLE_DAYS;
}

export interface RefreshedGrant {
  grant: Grant;
  changes: GrantChange[];
  conflicts: GrantConflict[];
}

/** The saved grant with a newer reading of the same grant applied (pure). */
export function refreshGrant(existing: Grant, incoming: Grant, at = new Date().toISOString()): RefreshedGrant {
  if (incoming.lead_status !== 'confirmed') return { grant: existing, changes: [], conflicts: [] };
  const source = incoming.sources?.[0] || incoming.url || incoming.source;
  const next = { ...existing };
  const out = loose(next);
  const theirs = loose(incoming);
  const official = Boolean(incoming.federal);
  const proof = new Map((incoming.evidence ?? []).map((item) => [item.field, item]));
  const changes: GrantChange[] = [];
  const conflicts: GrantConflict[] = [];
  const changed = (field: string, from: unknown, to: unknown) => changes.push({ field, from: from ?? null, to: to ?? null, at, source });

  const apply = (field: string, value: unknown): boolean => {
    if (same(out[field], value)) return true;
    if (isPersons(existing, field)) {
      conflicts.push({ field, yours: existing[field as keyof Grant] ?? null, theirs: value, at, source });
      return false;
    }
    changed(field, out[field], value);
    out[field] = value;
    return true;
  };

  const applied = new Set<string>();
  const lastCycle = !official && isLastCycle(existing, incoming);
  for (const field of PROVABLE) {
    const value = theirs[field];
    if (isUnknown(value) || (!official && !proof.has(field) && !(field === 'status' && value === 'Rolling'))) continue;
    if (field === 'deadline' && lastCycle) continue;
    // "Now open" says nothing new about a grant that takes applications all year.
    if (field === 'status' && value === 'OPEN' && existing.status === 'Rolling') continue;
    // The researched starter list says a Catholic school may apply; one page saying otherwise makes it a question, not a no.
    const contradicts = field === 'religious_eligibility' && value === 'excluded' && existing.source === 'seed'
      && (existing.religious_eligibility === 'eligible' || existing.religious_eligibility === 'secular_purpose_only');
    if (!apply(field, contradicts ? 'unclear' : value)) continue;
    applied.add(field);
    if (field === 'deadline' && !isUnknown(incoming.deadline_notes) && !isPersons(existing, 'deadline_notes')) {
      // A new date replaces the old details; the same date keeps the fuller ones already there.
      if (changes.some((change) => change.field === 'deadline') || isUnknown(existing.deadline_notes)) next.deadline_notes = incoming.deadline_notes;
    }
    if (field === 'religious_eligibility' && incoming.religious_eligibility_text && !isPersons(existing, 'religious_eligibility_text')) {
      next.religious_eligibility_text = incoming.religious_eligibility_text;
    }
    if (field === 'geography' && isUnknown(existing.geo_qualified) && !isPersons(existing, 'geo_qualified')) next.geo_qualified = incoming.geo_qualified;
  }
  // A closed program with a new date is taking applications again (unless the person or the starter list closed it).
  if (next.status === 'CLOSED' && existing.status === 'CLOSED' && existing.source !== 'seed' && changes.some((change) => change.field === 'deadline')) apply('status', 'Check deadline');

  for (const field of DESCRIPTIVE) {
    const value = theirs[field];
    if (isPersons(existing, field)) continue;
    if (field === 'eligibility_notes' && isUnknown(existing.eligibility_notes)) out[field] = value ?? null;
    else if (!isUnknown(value) && (isUnknown(out[field]) || (official && !same(out[field], value)))) out[field] = value;
  }

  const kept = (existing.evidence ?? []).filter((item) => !applied.has(item.field) || !proof.has(item.field));
  const evidence = [...kept, ...Array.from(proof.values()).filter((item) => applied.has(item.field))];
  if (evidence.length || existing.evidence) next.evidence = evidence;
  const proven = new Set(evidence.map((item) => item.field));
  const unconfirmed = (incoming.unconfirmed ?? []).filter((claim) => isUnknown(out[claim.field]));
  if (lastCycle) unconfirmed.push({ field: 'deadline', value: incoming.deadline, reason: "the funder's page still shows this earlier date; it has passed" });
  if (unconfirmed.length || existing.unconfirmed) next.unconfirmed = unconfirmed;
  if (incoming.federal) next.federal = incoming.federal;
  if (existing.lead_status !== 'confirmed' && existing.source !== 'seed' && FOUND_BY_US.has(existing.source)) next.lead_status = 'confirmed';
  if (applied.size) next.sources = Array.from(new Set([...(incoming.sources ?? []), ...(existing.sources ?? [])])).slice(0, 8);
  if (incoming.last_verified && provesCurrent(next, applied)) {
    if (!next.last_verified || incoming.last_verified > next.last_verified) next.last_verified = incoming.last_verified;
  }
  if (official ? incoming.confidence === 'verified' : KEY_CLAIMS.every((field) => proven.has(field))) next.confidence = 'verified';
  else if (!next.confidence && next.last_verified) next.confidence = 'partial';
  if (changes.length) next.changes = [...(existing.changes ?? []), ...changes].slice(-MAX_CHANGES);

  // One open disagreement per field: the newest. It goes away once the source agrees with the person.
  const settled = new Set(conflicts.map((conflict) => conflict.field));
  const open = (existing.conflicts ?? []).filter((conflict) => !settled.has(conflict.field) && !applied.has(conflict.field));
  const known = conflicts.map((conflict) => (existing.conflicts ?? []).find((old) => old.field === conflict.field && same(old.theirs, conflict.theirs) && same(old.yours, conflict.yours)) ?? conflict);
  if (open.length + known.length || existing.conflicts) next.conflicts = [...open, ...known];
  return { grant: JSON.stringify(next) === JSON.stringify(existing) ? existing : next, changes, conflicts };
}

export interface MergeOutcome {
  added: number;
  /** Already in the list (refreshed or unchanged). */
  duplicates: number;
  /** Of those, how many had facts that changed. */
  updated?: number;
  /** Of those, how many disagree with something the person entered. */
  conflicts?: number;
  /** Grants in the user's database after the merge. */
  total: number;
}

/**
 * Merge incoming grants into the current list. A known grant is refreshed in place; `updateOnly`
 * grants refresh a known one but are never added. Returns a new list; the inputs are not changed.
 */
export function mergeGrants(
  current: Grant[],
  incoming: Grant[],
  updateOnly: Grant[] = [],
): { merged: Grant[]; added: number; duplicates: number; updated: number; conflicts: number; ids: string[]; touched: boolean } {
  const merged = [...current];
  const index = new GrantIndex(merged);
  let added = 0;
  let duplicates = 0;
  const updated = new Set<string>();
  const conflicted = new Set<string>();
  const ids: string[] = [];
  let touched = false;
  const refresh = (position: number, grant: Grant) => {
    const result = refreshGrant(merged[position], grant);
    if (result.grant !== merged[position]) touched = true;
    if (result.changes.length) updated.add(result.grant.id);
    if (result.conflicts.length) conflicted.add(result.grant.id);
    merged[position] = result.grant;
  };
  for (const grant of incoming) {
    const position = index.find(grant);
    if (position === -1) {
      merged.push(grant);
      index.add(merged.length - 1);
      ids.push(grant.id);
      added += 1;
      continue;
    }
    refresh(position, grant);
    ids.push(merged[position].id);
    duplicates += 1;
  }
  for (const grant of updateOnly) {
    const position = index.find(grant);
    if (position !== -1) refresh(position, grant);
  }
  return { merged, added, duplicates, updated: updated.size, conflicts: conflicted.size, ids, touched: touched || added > 0 };
}

/**
 * Merge into the user's saved list with compare-and-swap, so two discovery jobs finishing at the
 * same moment never overwrite each other. `ids` are the saved ids, in the order given.
 */
export async function mergeIntoDatabase(userId: string, incoming: Grant[], updateOnly: Grant[] = []): Promise<MergeOutcome & { ids: string[] }> {
  let outcome: MergeOutcome & { ids: string[] } = { added: 0, duplicates: 0, updated: 0, conflicts: 0, total: 0, ids: [] };
  const saved = await updateGrants(userId, (current) => {
    const { merged, touched, ...counts } = mergeGrants(current, incoming, updateOnly);
    outcome = { ...counts, total: merged.length };
    return touched ? merged : undefined;
  });
  outcome.total = saved.length;
  return outcome;
}

/** Merge foundations by name (case-insensitive); existing records win. */
export function mergeFoundations(current: Foundation[], incoming: Foundation[]): { merged: Foundation[]; added: number } {
  const names = new Set(current.map((foundation) => foundation.foundation_name.trim().toLowerCase()));
  const merged = [...current];
  let added = 0;
  for (const foundation of incoming) {
    const name = foundation.foundation_name.trim().toLowerCase();
    if (names.has(name)) continue;
    names.add(name);
    merged.push(foundation);
    added += 1;
  }
  return { merged, added };
}

/** Same for foundations (by name). Returns how many were new and the new total. */
export async function mergeFoundationsIntoDatabase(userId: string, incoming: Foundation[]): Promise<{ added: number; total: number }> {
  let added = 0;
  const saved = await updateFoundations(userId, (current) => {
    const result = mergeFoundations(current, incoming);
    added = result.added;
    return result.added > 0 ? result.merged : undefined;
  });
  return { added, total: saved.length };
}

/** Grants and foundations that an application, a pursuit, an award or a message points at: never deleted. */
export async function referencedGrantIds(userId: string): Promise<Set<string>> {
  const [applications, pursuits, awards, messages] = await Promise.all([
    listApplications(userId),
    listItems(userId, 'pursuits'),
    listRecords(userId, 'awards'),
    listRecords(userId, 'correspondence'),
  ]);
  return new Set([...applications, ...pursuits, ...awards, ...messages].map((record) => record.grant_id).filter((id): id is string => Boolean(id)));
}

export function discoveryResult(source: DiscoverySource, found: number, merge: MergeOutcome, notes: string[]): DiscoveryResult {
  return {
    source,
    found,
    added: merge.added,
    duplicates: merge.duplicates,
    total_grants: merge.total,
    notes,
    ...(merge.updated === undefined ? {} : { updated: merge.updated }),
  };
}
