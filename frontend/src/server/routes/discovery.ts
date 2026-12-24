/**
 * /api/discovery: fill the grant database without building a spreadsheet.
 *
 *   POST /api/discovery/seed        the researched starter database (instant)
 *   POST /api/discovery/grants-gov  Grants.gov federal search (job discovery.grants_gov)
 *   POST /api/discovery/web-search  AI web discovery (job discovery.web_search; needs the Claude key)
 *   POST /api/discovery/import-url  one funder page into one grant (job discovery.import_url; needs the Claude key)
 *   GET  /api/discovery/sources     where the user's grants came from, and how fresh the starter database is
 *
 * Every source saves through services/grantMerge.ts: a known grant is refreshed in place.
 */
import { requireApiKey } from '../auth';
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import type { GrantsGovJobInput, WebSearchJobInput } from '../handlers/discovery';
import { optionalString, requireString } from '../http';
import { findActiveJob, startJob } from '../jobs';
import { logger } from '../log';
import { normalizeUrl } from '../net';
import { getGrants, getProfile } from '../repo';
import type { Router } from '../router';
import {
  buildGrantsGovKeywords,
  discoveryResult,
  loadSeedGrants,
  mergeFoundationsIntoDatabase,
  referencedGrantIds,
  refreshSeedIntoDatabase,
  seedVersion,
  starterFreshness,
} from '../services/discovery';
import { requireRun, unfinishedWebRun } from '../services/discoveryRuns';
import { keyPart, kv } from '../store';

/** The edition of the starter database a user last loaded, so the website can say when a newer one is out. */
const seedLoadedKey = (userId: string) => `seedloaded/${keyPart(userId)}`;
interface SeedLoaded {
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

/** More keywords than this would keep the job running for many minutes. */
const MAX_KEYWORDS = 10;
const MAX_RESULTS_CAP = 500;
const MAX_FOCUS_CHARS = 500;

/** keywords: optional list of search phrases (a single string is accepted too). */
function parseKeywords(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string')) {
    throw new HttpError(422, 'Field "keywords" must be a list of search phrases, for example ["school security"].');
  }
  const cleaned = (list as string[]).map((item) => item.trim().slice(0, 100)).filter(Boolean);
  return Array.from(new Set(cleaned)).slice(0, MAX_KEYWORDS);
}

/** max_results: optional whole number; 0 or less means the default (like the Python's `or`). */
function parseMaxResults(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(number) || !Number.isInteger(number)) {
    throw new HttpError(422, 'Field "max_results" must be a whole number.');
  }
  if (number <= 0) return null;
  return Math.min(number, MAX_RESULTS_CAP);
}

const AVAILABLE_SOURCES = [
  {
    id: 'seed',
    name: 'Starter Database',
    description: 'Curated Catholic and faith-eligible grants built into GrantFinder',
    requires_api_key: false,
  },
  {
    id: 'grants_gov',
    name: 'Grants.gov Federal Search',
    description: 'Live search of open and forecasted federal opportunities',
    requires_api_key: false,
  },
  {
    id: 'web_discovery',
    name: 'AI Web Discovery',
    description: 'Claude searches the web for grants matching your profile',
    requires_api_key: true,
  },
];

export function registerDiscoveryRoutes(router: Router): void {
  /**
   * Load the built-in curated grant database (national Catholic funders,
   * secular grants faith-based orgs qualify for, TX-focused foundations).
   * Merges with whatever is already there; safe to run more than once.
   */
  router.post('/api/discovery/seed', async (ctx) => {
    const user = await ctx.user();
    let seed: ReturnType<typeof loadSeedGrants>;
    try {
      seed = loadSeedGrants(user.id);
    } catch (error) {
      logger.error('seed_load_failed', { user_id: user.id, error });
      throw new HttpError(500, 'Failed to load starter database');
    }
    // Grants something points at are closed, never deleted, if the starter database drops them.
    const keepIds = await referencedGrantIds(user.id);
    const refresh = await refreshSeedIntoDatabase(user.id, seed.grants, seed.previousNames, keepIds, todayIso());
    const foundations = await mergeFoundationsIntoDatabase(user.id, seed.foundations);
    const loaded: SeedLoaded = { version: seedVersion(), loaded_at: new Date().toISOString() };
    await kv().set(seedLoadedKey(user.id), loaded);
    logger.info('seed_merged', {
      version: loaded.version,
      user_id: user.id,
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
  });

  /**
   * Search Grants.gov (free federal API) for open and forecasted
   * opportunities. Keywords come from the profile unless provided. Several
   * requests, so it runs as a job (in direct job mode several at once, with
   * shorter waits, so it ends within about a minute).
   */
  router.post('/api/discovery/grants-gov', async (ctx) => {
    const user = await ctx.user();
    const body = await ctx.json();
    if (body.run_id !== undefined) {
      const run = await requireRun(user.id, 'grants_gov', body.run_id);
      return startJob(ctx, 'discovery.grants_gov', { keywords: [], max_results: null, run_id: run.id } satisfies GrantsGovJobInput);
    }
    const requested = parseKeywords(body.keywords);
    const maxResults = parseMaxResults(body.max_results);
    const keywords = requested.length ? requested : buildGrantsGovKeywords(await getProfile(user.id));
    const input: GrantsGovJobInput = { keywords, max_results: maxResults };
    return startJob(ctx, 'discovery.grants_gov', input);
  });

  /**
   * AI web discovery: Claude searches the web for current grant
   * opportunities tailored to the profile. Needs the user's Claude API key.
   */
  router.post('/api/discovery/web-search', async (ctx) => {
    const user = await ctx.user();
    const body = await ctx.json();
    const focus = optionalString(body, 'focus');
    if (body.run_id !== undefined) {
      const run = await requireRun(user.id, 'web', body.run_id);
      return startJob(ctx, 'discovery.web_search', { focus: run.focus, run_id: run.id } satisfies WebSearchJobInput);
    }
    await requireApiKey(user.id);
    const input: WebSearchJobInput = { focus: focus && focus.trim() ? focus.trim().slice(0, MAX_FOCUS_CHARS) : null };
    // A second click joins the running search, whichever part of it is running.
    const active = await findActiveJob(user.id, 'discovery.web_search:-');
    const running = active?.input as WebSearchJobInput | undefined;
    if (running && running.focus === input.focus) return startJob(ctx, 'discovery.web_search', running);
    // Leads already paid for, whose pages were never all opened, are finished before searching again.
    const unfinished = active ? null : await unfinishedWebRun(user.id, input.focus);
    if (unfinished) input.run_id = unfinished.id;
    return startJob(ctx, 'discovery.web_search', input);
  });

  /** Read one funder page the person points at into a grant, with proof for each fact. */
  router.post('/api/discovery/import-url', async (ctx) => {
    const user = await ctx.user();
    const body = await ctx.json();
    const url = normalizeUrl(requireString(body, 'url'));
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      // Reported below.
    }
    if (!host || url.length > 2000 || /\s/.test(url) || !(host.includes('.') || host === 'localhost')) {
      throw new HttpError(422, 'Paste the full web address of the grant\'s page, for example https://www.example.org/grants.');
    }
    await requireApiKey(user.id);
    return startJob(ctx, 'discovery.import_url', { url });
  });

  /** Summarize where the user's grants came from. */
  router.get('/api/discovery/sources', async (ctx) => {
    const user = await ctx.user();
    const grants = await getGrants(user.id);
    const bySource: Record<string, number> = {};
    for (const grant of grants) {
      const source = grant.source || 'upload';
      bySource[source] = (bySource[source] ?? 0) + 1;
    }
    const loaded = await kv().get<SeedLoaded>(seedLoadedKey(user.id));
    const current = seedVersion();
    return {
      total_grants: grants.length,
      by_source: bySource,
      // Leads found by a search that nobody has confirmed on the funder's own page.
      unconfirmed: grants.filter((grant) => grant.lead_status === 'unconfirmed').length,
      available_sources: AVAILABLE_SOURCES,
      starter: {
        // The starter database's last research date, and the edition this user last loaded.
        updated: current,
        loaded: loaded?.version ?? null,
        // Only for someone who has starter grants: a newer edition is waiting for them.
        update_available: (bySource.seed ?? 0) > 0 && loaded?.version !== current,
        // researched_on, days_old and stale (more than 45 days): how far to trust its dates today.
        ...starterFreshness(),
      },
    };
  });
}
