/**
 * Background jobs for grant discovery: Grants.gov search and AI web discovery.
 *
 * Each handler returns the DiscoveryResult JSON the website shows, or, in direct mode when a step's
 * minute isn't enough, {__continue} with the run to finish (services/discoveryRuns.ts).
 * The routes in routes/discovery.ts check sign-in, the API key and the request body before a job is
 * created. Checks of single pages are in handlers/grantChecks.ts.
 *
 * Must not import exceljs or docx (keeps the background function small).
 */
import type { Claude, ClaudeCallResult } from '../claude';
import { directJobBudgetMs, WEB_DISCOVERY_MAX_SEARCHES } from '../config';
import { deadlinePassed, todayIso } from '../deadlines';
import { ClaudeError, HttpError } from '../errors';
import type { JobContext, JobHandler } from '../jobs';
import { logger } from '../log';
import { getGrants, getProfile } from '../repo';
import { endRun, newRun, requireRun, saveRun, type DiscoveryRun, type RunTotals } from '../services/discoveryRuns';
import { checkLead, readPage, type PageRead } from '../services/evidence';
import { discoveryResult, mergeIntoDatabase, type MergeOutcome } from '../services/grantMerge';
import { cleanUrl, makeGrant } from '../services/grantRecord';
import { judgeHits, searchGrantsGov, type GrantsGovTiming } from '../services/grantsGov';
import { buildWebDiscoveryPrompt, parseWebDiscoveryAnswer, WEB_DISCOVERY_DIRECT, WEB_DISCOVERY_PROMPT_ID } from '../services/webDiscovery';
import type { DiscoveryResult, Grant } from '../types';
import { grantCheckJobs } from './grantChecks';

/** A Claude call stopped by this step's own time limit (direct mode: about a minute per step). */
function stoppedByTimeLimit(ctx: JobContext, error: unknown): boolean {
  return ctx.mode === 'direct' && error instanceof ClaudeError && error.kind === 'timeout' && ctx.timeLeftMs() < 1_000;
}

// =============================================================================
// discovery.grants_gov
// =============================================================================

export interface GrantsGovJobInput {
  keywords: string[];
  max_results: number | null;
  /** Finish this run instead of searching. */
  run_id?: string;
}

/** Direct mode: when nothing could be searched before the step's minute ran out. */
export const GRANTS_GOV_OUT_OF_TIME =
  'Grants.gov search ran out of time before it could search (each step on this site can run for about a minute). Try again in a moment.';

/**
 * Direct mode: up to 4 requests at once, each allowed 10 seconds, all finished a few seconds before
 * the step's cutoff so the grants can be saved. Shorter budgets (tests) scale down the same way.
 */
function directGrantsGovTiming(ctx: JobContext): GrantsGovTiming {
  const saveRoom = Math.min(3_000, Math.round(ctx.timeLeftMs() * 0.2));
  return { endBy: ctx.deadline - saveRoom, requestTimeoutMs: 10_000, concurrency: 4 };
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What the merge did to grants the person already had. */
function knownNotes(totals: RunTotals): string[] {
  const notes: string[] = [];
  if (totals.updated) notes.push(`Refreshed ${plural(totals.updated, 'grant')} you already had`);
  if (totals.conflicts) notes.push(`Kept your own entries on ${plural(totals.conflicts, 'grant')} where the source now says something different`);
  return notes;
}

function runResult(source: 'grants_gov' | 'web_discovery', run: DiscoveryRun, total: number, notes: string[]): DiscoveryResult {
  const { found, added, duplicates, updated, conflicts, confirmed, unconfirmed } = run.totals;
  return { ...discoveryResult(source, found, { added, duplicates, updated, conflicts, total }, notes), confirmed, unconfirmed };
}

function addMerge(totals: RunTotals, merge: MergeOutcome): void {
  totals.added += merge.added;
  totals.duplicates += merge.duplicates;
  totals.updated += merge.updated ?? 0;
  totals.conflicts += merge.conflicts ?? 0;
}

/** The step's answer when some of the work is left: the website asks for the next part. */
function nextPart(ctx: JobContext, path: string, run: DiscoveryRun): { __continue: { path: string; body: Record<string, unknown> } } {
  ctx.note(`${run.pending.length} left; continuing in another step`);
  return { __continue: { path, body: { run_id: run.id } } };
}

async function startGrantsGovRun(ctx: JobContext, input: Partial<GrantsGovJobInput>, timing: GrantsGovTiming): Promise<DiscoveryRun<'grants_gov'>> {
  const keywords = Array.isArray(input.keywords) ? input.keywords.filter((k): k is string => typeof k === 'string' && k.trim() !== '') : [];
  const maxResults = typeof input.max_results === 'number' ? input.max_results : null;
  ctx.note(`Grants.gov keywords: ${keywords.join(' | ')}`);
  if (ctx.mode === 'direct') ctx.note('Runs inside one request (about a minute): up to 4 searches at once, 10 seconds each at most');

  const search = await searchGrantsGov(keywords, maxResults, (message) => ctx.progress(message), timing);
  search.notes.forEach((note) => ctx.note(`Grants.gov ${note}`));

  if (search.searched === 0 && search.skipped > 0) {
    logger.error('grants_gov_out_of_time', { user_id: ctx.userId, skipped: search.skipped });
    throw new HttpError(504, GRANTS_GOV_OUT_OF_TIME);
  }
  if (search.searched > 0 && search.failures.length === search.searched) {
    logger.error('grants_gov_unreachable', { user_id: ctx.userId, searches: search.searched, first_error: search.failures[0] });
    throw new HttpError(502, `Grants.gov didn't answer; try again later. (${search.failures[0]})`);
  }
  return newRun('grants_gov', search.hits, search.notes);
}

async function runGrantsGov(ctx: JobContext): Promise<unknown> {
  const input = (ctx.input ?? {}) as Partial<GrantsGovJobInput>;
  const direct = ctx.mode === 'direct';
  const timing = direct ? directGrantsGovTiming(ctx) : {};
  const run = input.run_id ? await requireRun(ctx.userId, 'grants_gov', input.run_id) : await startGrantsGovRun(ctx, input, timing);

  const all = run.pending.length;
  const { verdicts, rest } = await judgeHits(ctx.userId, run.pending, { ...timing, concurrency: 4, minimum: input.run_id ? 1 : 0 }, (done) =>
    ctx.progress(`Reading Grants.gov details (${done} of ${all})...`),
  );
  const keep: Grant[] = [];
  const updateOnly: Grant[] = [];
  for (const verdict of verdicts) {
    if (verdict.kind === 'keep' || verdict.kind === 'unconfirmed') {
      keep.push(verdict.grant);
      run.totals[verdict.kind === 'keep' ? 'confirmed' : 'unconfirmed'] += 1;
      continue;
    }
    updateOnly.push(verdict.grant);
    const tally = verdict.kind === 'ended' ? 'closed' : verdict.kind;
    run.totals[tally] = (run.totals[tally] ?? 0) + 1;
    if (verdict.kind === 'not_open') ctx.note(`Left out ${verdict.grant.federal?.opportunity_number ?? 'an opportunity'}: ${verdict.why}`);
  }
  const merge = await mergeIntoDatabase(ctx.userId, keep, updateOnly);
  run.totals.found += keep.length;
  addMerge(run.totals, merge);
  run.pending = rest;
  if (rest.length) {
    await saveRun(ctx.userId, run);
    return nextPart(ctx, '/api/discovery/grants-gov', run);
  }

  await endRun(ctx.userId, 'grants_gov');
  const { totals } = run;
  const notes = [...run.notes];
  if (totals.not_open) {
    notes.push(`Left out ${plural(totals.not_open, 'opportunity', 'opportunities')} that Grants.gov lists as not open to nonprofits or private schools (for example, only state governments or universities may apply)`);
  }
  if (totals.off_topic) notes.push(`Left out ${plural(totals.off_topic, 'opportunity', 'opportunities')} whose official description has nothing to do with a school or parish`);
  if (totals.excluded) notes.push(`Left out ${plural(totals.excluded, 'opportunity', 'opportunities')} whose listing says religious organizations may not apply`);
  if (totals.closed) notes.push(`Left out ${plural(totals.closed, 'opportunity', 'opportunities')} that already closed or were forecast long ago and never opened`);
  if (totals.unconfirmed) notes.push(`Details couldn't be read for ${plural(totals.unconfirmed, 'opportunity', 'opportunities')}: saved as unconfirmed, check the listing before applying`);
  notes.push(...knownNotes(totals));
  logger.info('grants_gov_discovery_merged', { user_id: ctx.userId, ...totals, total: merge.total });
  return runResult('grants_gov', run, merge.total, notes);
}

// =============================================================================
// discovery.web_search
// =============================================================================

export interface WebSearchJobInput {
  focus: string | null;
  /** Finish this run's pages instead of searching. */
  run_id?: string;
}

type Tool = ReturnType<Claude['webSearchTool']>;
const BASIC_WEB_SEARCH_TYPE = 'web_search_20250305';

function toolType(tool: Tool): string {
  return (tool as { type?: string }).type ?? '';
}

function basicWebSearchTool(maxUses: number): Tool {
  return { type: BASIC_WEB_SEARCH_TYPE, name: 'web_search', max_uses: maxUses } as Tool;
}

/** Web searches Claude ran: the usage counter, or the search blocks if usage is missing. */
function countSearches(response: ClaudeCallResult): number {
  // Dynamic-filtering web search also emits code-execution tool blocks; only count searches.
  const blocks = response.content.filter(
    (block) => block.type === 'server_tool_use' && (block as { name?: string }).name === 'web_search',
  ).length;
  return Math.max(response.webSearches, blocks);
}

/** Direct mode: the web search was still running when the step's minute ended, and no grants had been listed. */
export const WEB_DISCOVERY_OUT_OF_TIME =
  'AI web discovery needs more time than this site allows for one step (about a minute), so it stopped before Claude listed any grants. ' +
  'Try again, perhaps with a narrower focus (for example, "security cameras"); the starter database and Grants.gov search are quicker ways to add grants.';

/**
 * The web grants worth saving. The prompt asks Claude to leave these out; any that slip through are
 * never saved: grants that don't fund religious organizations (`excluded`), and grants already
 * closed or whose deadline has passed (`closed`; a yearly "Annual: ..." deadline never has).
 */
export function keepOpenEligible(found: Grant[], today: string): { grants: Grant[]; excluded: number; closed: number } {
  const grants: Grant[] = [];
  let excluded = 0;
  let closed = 0;
  for (const grant of found) {
    if (grant.religious_eligibility === 'excluded') excluded += 1;
    else if (grant.status === 'CLOSED' || deadlinePassed(grant.deadline, today)) closed += 1;
    else grants.push(grant);
  }
  return { grants, excluded, closed };
}

/** Direct mode: leave this much of the step for saving and the answer. */
const PAGE_SAVE_ROOM_MS = 2_500;
const PAGES_AT_ONCE = 4;

/**
 * Open the pages of the leads still pending, a few at a time, and save what each one proves. Stops
 * in time for the step's minute; the first batch of a follow-up step always runs, so every step
 * gets somewhere.
 */
async function checkPendingLeads(ctx: JobContext, run: DiscoveryRun<'web'>, mustStart: boolean): Promise<number> {
  const all = run.pending.length;
  const direct = ctx.mode === 'direct';
  const room = Math.min(PAGE_SAVE_ROOM_MS, Math.round(directBudget(ctx) * 0.2));
  let total = 0;
  let first = mustStart;
  while (run.pending.length) {
    const left = ctx.timeLeftMs() - room;
    // Without the direct-mode cutoff there are 15 minutes, far more than the pages need.
    if (direct && !first && left < Math.min(8_000, directBudget(ctx) * 0.25)) break;
    first = false;
    await ctx.progress(`Opening the funders' own pages (${all - run.pending.length + 1} of ${all})...`);
    const batch = run.pending.slice(0, PAGES_AT_ONCE);
    const timeoutMs = direct ? Math.max(500, Math.min(10_000, left)) : 15_000;
    const pages = new Map<string, Promise<PageRead>>();
    const pageOf = (entry: Record<string, unknown>) => {
      const url = cleanUrl(entry.url);
      if (!url) return Promise.resolve(null);
      if (!pages.has(url)) pages.set(url, readPage(url, timeoutMs));
      return pages.get(url)!;
    };
    const checked = await Promise.all(batch.map(async (entry) => checkLead(ctx.userId, 'web_discovery', entry, await pageOf(entry))));

    const keep: Grant[] = [];
    const updateOnly: Grant[] = [];
    const today = todayIso();
    for (const lead of checked) {
      if (!lead) continue;
      const ended = lead.grant.status === 'CLOSED' || deadlinePassed(lead.grant.deadline, today);
      if (lead.excluded || ended) {
        run.totals[lead.excluded ? 'excluded' : 'closed'] += 1;
        // Not worth adding, but worth knowing about a grant the person already has.
        updateOnly.push(lead.grant);
      } else {
        keep.push(lead.grant);
        run.totals[lead.confirmed ? 'confirmed' : 'unconfirmed'] += 1;
      }
    }
    const merge = await mergeIntoDatabase(ctx.userId, keep, updateOnly);
    total = merge.total;
    run.totals.found += keep.length;
    addMerge(run.totals, merge);
    run.pending = run.pending.slice(batch.length);
    if (run.pending.length) await saveRun(ctx.userId, run);
  }
  return total;
}

const directBudget = (ctx: JobContext) => (ctx.mode === 'direct' ? directJobBudgetMs() : ctx.timeLeftMs());

async function runWebSearch(ctx: JobContext): Promise<unknown> {
  const input = (ctx.input ?? {}) as Partial<WebSearchJobInput>;
  const run = input.run_id ? await requireRun(ctx.userId, 'web', input.run_id) : await searchTheWeb(ctx, input);
  let total = await checkPendingLeads(ctx, run, Boolean(input.run_id));
  if (run.pending.length) return nextPart(ctx, '/api/discovery/web-search', run);
  await endRun(ctx.userId, 'web');

  const { totals } = run;
  const notes = [...run.notes];
  if (totals.excluded) notes.push(`Skipped ${plural(totals.excluded, 'grant')} that ${totals.excluded === 1 ? "doesn't" : "don't"} fund religious organizations`);
  if (totals.closed) notes.push(`Skipped ${plural(totals.closed, 'closed or past-deadline grant')}`);
  if (totals.confirmed) notes.push(`Found ${plural(totals.confirmed, 'grant')} named on ${totals.confirmed === 1 ? "its funder's own page" : "their funders' own pages"}, with only the facts that page proves`);
  if (totals.unconfirmed) {
    notes.push(`Saved ${plural(totals.unconfirmed, 'unconfirmed lead')}: ${totals.unconfirmed === 1 ? "its page couldn't be opened or doesn't name the program" : "their pages couldn't be opened or don't name the program"}. Check the funder's site before relying on ${totals.unconfirmed === 1 ? 'it' : 'them'}`);
  }
  notes.push(...knownNotes(totals));
  if (!total) total = (await getGrants(ctx.userId)).length;
  logger.info('web_discovery_done', { user_id: ctx.userId, ...totals, total });
  return runResult('web_discovery', run, total, notes);
}

/** The paid part: Claude searches the web and lists leads. They are saved before any page is opened, so a closed browser loses nothing. */
async function searchTheWeb(ctx: JobContext, input: Partial<WebSearchJobInput>): Promise<DiscoveryRun<'web'>> {
  const focus = typeof input.focus === 'string' && input.focus.trim() ? input.focus.trim() : null;
  const profile = await getProfile(ctx.userId);
  const direct = ctx.mode === 'direct';
  const budget = ctx.timeLeftMs();
  const maxSearches = direct ? WEB_DISCOVERY_DIRECT.maxSearches : WEB_DISCOVERY_MAX_SEARCHES;
  const prompt = buildWebDiscoveryPrompt(profile, focus, direct ? WEB_DISCOVERY_DIRECT.aim : undefined);
  ctx.note(`Web discovery for ${profile ? 'the saved profile' : 'a generic Catholic parish/school (no profile yet)'}${focus ? `, focus: ${focus}` : ''}`);
  if (direct) {
    ctx.note(
      `Runs inside one request (about a minute): at most ${maxSearches} web searches and ${WEB_DISCOVERY_DIRECT.maxContinuations} continuation; asks for ${WEB_DISCOVERY_DIRECT.aim} grants`,
    );
  }

  const ai = await ctx.claude();
  const notes: string[] = [];
  const primaryTool = ai.webSearchTool(maxSearches);
  const request = {
    stage: 'discovery',
    promptId: WEB_DISCOVERY_PROMPT_ID,
    prompt,
    maxTokens: 8000,
    ...(direct ? { maxContinuations: WEB_DISCOVERY_DIRECT.maxContinuations } : {}),
  };
  /** The plain direct-mode message when the step's own time limit stopped Claude; other errors unchanged. */
  const outOfTime = (error: unknown): unknown => {
    if (!stoppedByTimeLimit(ctx, error)) return error;
    logger.warn('web_discovery_out_of_time', { user_id: ctx.userId });
    return new HttpError(504, WEB_DISCOVERY_OUT_OF_TIME);
  };

  await ctx.progress(
    direct
      ? 'Claude is searching the web for grants that fit your profile (up to about a minute)...'
      : 'Claude is searching the web for grants that fit your profile (usually 1-3 minutes)...',
  );
  let response: ClaudeCallResult;
  try {
    response = await ai.call({ ...request, tools: [primaryTool] });
  } catch (error) {
    // Like the Python: some accounts/models reject the newest web search tool,
    // so retry once with the basic one. Only for a plain "bad request"; key,
    // billing and model problems fail right away, and a second failure
    // fails the job with Claude's message. In direct mode the retry runs
    // only while most of the step's minute is left (the rejection is instant).
    const retryable = error instanceof ClaudeError && error.kind === 'bad_request' && toolType(primaryTool) !== BASIC_WEB_SEARCH_TYPE;
    if (!retryable || (direct && ctx.timeLeftMs() < budget * 0.6)) throw outOfTime(error);
    logger.warn('web_discovery_tool_retry', { user_id: ctx.userId, tool: toolType(primaryTool), error: error.detail.slice(0, 300) });
    ctx.note(`Web search tool ${toolType(primaryTool)} was rejected (${error.detail.slice(0, 200)}); retrying with ${BASIC_WEB_SEARCH_TYPE}`);
    notes.push('Retried with basic web search tool');
    await ctx.progress('Retrying with the basic web search tool...');
    try {
      response = await ai.call({ ...request, tools: [basicWebSearchTool(maxSearches)] });
    } catch (retryError) {
      throw outOfTime(retryError);
    }
  }

  const searches = countSearches(response);
  notes.push(`Ran ${searches} web search${searches === 1 ? '' : 'es'}`);

  const parsed = parseWebDiscoveryAnswer(response.text);
  // Direct mode allows one continuation of a paused search: a turn still
  // paused after that ran out of this step's time.
  const stillSearching = direct && response.stopReason === 'pause_turn';
  if (stillSearching && !parsed.entries?.length) {
    logger.warn('web_discovery_out_of_time', { user_id: ctx.userId, stop_reason: response.stopReason, searches });
    ctx.note(`Claude was still searching (stop reason pause_turn after ${searches} searches) when this step had to stop`);
    throw new HttpError(504, WEB_DISCOVERY_OUT_OF_TIME);
  }
  if (stillSearching && parsed.entries?.length) {
    notes.push(`Claude was still searching when it had to stop; kept the ${parsed.entries.length} grant(s) it had already listed`);
  }
  if (parsed.entries === null) {
    const preview = response.text.slice(0, 300);
    logger.warn('web_discovery_unparseable', {
      user_id: ctx.userId,
      stop_reason: response.stopReason,
      chars: response.text.length,
      searches,
      preview,
    });
    ctx.note(`No parseable grant list in AI response (stop reason ${response.stopReason ?? 'unknown'}, ${response.text.length} chars). Start: ${preview}`);
    // The website shows these after "Discovery failed: ".
    if (response.stopReason === 'max_tokens') {
      throw new HttpError(502, "Claude's web search answer was cut off before the grant list was complete. Please try again.");
    }
    if (response.stopReason === 'refusal') {
      throw new HttpError(502, 'Claude declined to answer this web search. Please try again.');
    }
    throw new HttpError(
      502,
      "Claude's web search answer didn't include a readable grant list. Try again in a minute; if it keeps happening, use \"Copy debug report\".",
    );
  }
  if (parsed.salvaged) {
    notes.push('Recovered grants from a partly malformed AI answer');
    ctx.note(`Grant list was malformed; recovered ${parsed.entries.length} complete entries`);
  }
  if (parsed.entries.length === 0) {
    notes.push('Claude found no grants on the web that fit');
  }

  // Leads the search itself calls closed or not open to religious organizations aren't worth opening.
  const today = todayIso();
  const run = newRun('web', [], notes, focus);
  for (const entry of parsed.entries) {
    const grant = makeGrant(ctx.userId, 'web_discovery', entry);
    if (!grant) continue;
    const { grants, excluded, closed } = keepOpenEligible([grant], today);
    if (grants.length) run.pending.push(entry);
    run.totals.excluded += excluded;
    run.totals.closed += closed;
  }
  if (run.pending.length) await saveRun(ctx.userId, run);
  logger.info('web_discovery_leads', { user_id: ctx.userId, leads: run.pending.length, searches });
  return run;
}

export const discoveryJobs: Record<string, JobHandler> = {
  'discovery.grants_gov': runGrantsGov,
  'discovery.web_search': runWebSearch,
  ...grantCheckJobs,
};
