/**
 * Grant discovery: the ways grants enter the database besides a spreadsheet.
 *
 *   1. The starter database: the researched list in data/seed_grants.json (this file)
 *   2. Grants.gov: the free federal API (grantsGov.ts)
 *   3. AI web discovery: Claude with web search, each lead then checked in code (webDiscovery.ts, evidence.ts)
 *   4. One funder page the person points at, and re-checks of saved grants (pageFacts.ts)
 *
 * Every source saves through grantMerge.ts, so running discovery again refreshes instead of duplicating.
 *
 * The background job function imports this module: never import exceljs, docx or mammoth here.
 */
import seed from '../data/seed_grants.json';
import { daysUntil, todayIso } from '../deadlines';
import { asRecord } from '../json';
import { logger } from '../log';
import type { Foundation, Grant } from '../types';
import { makeGrant, newFoundationId, tagList, textOf } from './grantRecord';

export * from './grantRecord';
export * from './grantIdentity';
export * from './grantMerge';
export * from './seedRefresh';
export * from './grantsGov';
export * from './webDiscovery';

interface SeedFile {
  grants?: unknown[];
  foundations?: unknown[];
  /** YYYY-MM-DD of the last research run (tools/grant-research). */
  updated?: string;
  version?: string;
}

/** Which edition of the starter database this deploy carries (its last research date). */
export function seedVersion(): string {
  const data = seed as unknown as SeedFile;
  return textOf(data.updated) || textOf(data.version) || 'unknown';
}

/** Past this many days the starter database is called out of date (the research runs monthly). */
export const STARTER_STALE_DAYS = 45;

/** When the starter database was last researched, and whether that is too long ago to trust its dates. */
export function starterFreshness(today = todayIso()): { researched_on: string | null; days_old: number | null; stale: boolean } {
  const date = seedVersion();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { researched_on: null, days_old: null, stale: true };
  const days = Math.max(0, -daysUntil(date, today));
  return { researched_on: date, days_old: days, stale: days > STARTER_STALE_DAYS };
}

/**
 * The built-in curated grant database, as fresh records for this user, plus the names each
 * grant used to have ("renamed_from" in the file), so a reload updates the old record in place.
 */
export function loadSeedGrants(userId: string): { grants: Grant[]; foundations: Foundation[]; previousNames: Map<string, string[]> } {
  const data = seed as unknown as SeedFile;
  const grants: Grant[] = [];
  const previousNames = new Map<string, string[]>();
  for (const entry of data.grants ?? []) {
    const record = asRecord(entry);
    const grant = makeGrant(userId, 'seed', record);
    if (!grant) continue;
    grants.push(grant);
    const before = tagList(record.renamed_from);
    if (before.length) previousNames.set(grant.grant_name, before);
  }

  const foundations: Foundation[] = [];
  for (const raw of data.foundations ?? []) {
    const entry = asRecord(raw);
    const name = textOf(entry.foundation_name);
    if (!name) {
      logger.warn('seed_foundation_skipped', { reason: 'no foundation_name' });
      continue;
    }
    foundations.push({
      id: newFoundationId(),
      user_id: userId,
      foundation_name: name,
      application_cycle: entry.application_cycle === undefined ? 'Check website' : textOf(entry.application_cycle),
      focus_areas: textOf(entry.focus_areas),
      location: textOf(entry.location),
      contact: entry.contact === undefined ? 'See website' : textOf(entry.contact),
      website: textOf(entry.website),
      annual_giving: textOf(entry.annual_giving),
      notes: textOf(entry.notes) || null,
      created_at: new Date().toISOString(),
    });
  }

  logger.info('seed_grants_loaded', { grants: grants.length, foundations: foundations.length });
  return { grants, foundations, previousNames };
}
