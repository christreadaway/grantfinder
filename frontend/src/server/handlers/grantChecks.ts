/**
 * Jobs that read funder pages one at a time: re-check a saved grant, re-check the most urgent ones,
 * and import a grant from a link. Page text is data: the only Claude call here has no tools, and
 * every fact it reports is checked against the page in code (services/evidence.ts).
 */
import { getApiKey } from '../auth';
import type { Claude } from '../claude';
import { directJobBudgetMs } from '../config';
import { deadlinePassed, todayIso } from '../deadlines';
import { ClaudeError, HttpError } from '../errors';
import type { JobContext, JobHandler } from '../jobs';
import { logger } from '../log';
import { getGrant, getGrants } from '../repo';
import { endRun, newRun, requireRun, saveRun } from '../services/discoveryRuns';
import { checkLead, claimLabel, isListingSite, namedOnPage, readPage } from '../services/evidence';
import { discoveryResult, mergeIntoDatabase } from '../services/grantMerge';
import { textOf } from '../services/grantRecord';
import { lookAtGrant, readPageFacts, saveFinding, type GrantRefreshResult } from '../services/pageFacts';
import type { DiscoveryResult, Grant } from '../types';

/** A page can take this long to open, leaving Claude most of a direct step's minute. */
const pageTimeout = (ctx: JobContext) => Math.min(12_000, Math.max(500, Math.round(ctx.timeLeftMs() * 0.3)));

async function claudeIfKeySet(ctx: JobContext): Promise<Claude | null> {
  return (await getApiKey(ctx.userId)) ? ctx.claude() : null;
}

function logCheck(ctx: JobContext, result: GrantRefreshResult): void {
  logger.info('grant_checked', {
    user_id: ctx.userId,
    grant_id: result.grant_id,
    outcome: result.outcome,
    page_changed: result.page_changed,
    changed: result.changes.map((change) => change.field),
    conflicts: result.conflicts.length,
  });
}

// =============================================================================
// discovery.refresh_grant
// =============================================================================

async function runRefreshGrant(ctx: JobContext): Promise<GrantRefreshResult & { grant: Grant | null }> {
  const grantId = String((ctx.input as { grant_id?: unknown })?.grant_id ?? '');
  const grant = await getGrant(ctx.userId, grantId);
  if (!grant) throw new HttpError(404, 'Grant not found');
  await ctx.progress("Opening the funder's page...");
  const finding = await lookAtGrant(grant, await claudeIfKeySet(ctx), pageTimeout(ctx));
  const result = await saveFinding(ctx.userId, grantId, finding);
  if (!result) throw new HttpError(404, 'This grant was removed while its page was being checked.');
  logCheck(ctx, result);
  return { ...result, grant: await getGrant(ctx.userId, grantId) };
}

// =============================================================================
// discovery.refresh_top
// =============================================================================

export interface RefreshTopResult {
  results: GrantRefreshResult[];
  refreshed: number;
  unchanged: number;
  failed: number;
  no_source: number;
}

const CHECKS_AT_ONCE = 4;

async function runRefreshTop(ctx: JobContext): Promise<unknown> {
  const input = (ctx.input ?? {}) as { run_id?: unknown; grant_ids?: string[] };
  const run = Array.isArray(input.grant_ids) ? newRun('refresh_top', input.grant_ids) : await requireRun(ctx.userId, 'refresh_top', input.run_id);
  const ai = await claudeIfKeySet(ctx);
  const all = run.pending.length + run.results.length;
  let first = true;
  while (run.pending.length) {
    // A page and one Claude call need most of a direct step's minute; the next batch gets its own step.
    if (ctx.mode === 'direct' && !first && ctx.timeLeftMs() < directJobBudgetMs() * (ai ? 0.6 : 0.35)) break;
    first = false;
    await ctx.progress(`Checking funder pages (${run.results.length + 1} of ${all})...`);
    const batch = run.pending.slice(0, CHECKS_AT_ONCE);
    const saved = new Map((await getGrants(ctx.userId)).map((grant) => [grant.id, grant]));
    const looks = await Promise.allSettled(
      batch.map(async (id) => {
        const grant = saved.get(id);
        return grant ? { id, finding: await lookAtGrant(grant, ai, pageTimeout(ctx)) } : null;
      }),
    );
    for (const look of looks) {
      if (look.status !== 'fulfilled' || !look.value) continue;
      const result = await saveFinding(ctx.userId, look.value.id, look.value.finding);
      if (!result) continue;
      logCheck(ctx, result);
      run.results.push(result);
    }
    run.pending = run.pending.slice(batch.length);
    await saveRun(ctx.userId, run);
    // A rejected key or an empty balance stops everything that is left; what finished is saved.
    const broken = looks.find((look): look is PromiseRejectedResult => look.status === 'rejected');
    if (broken) throw broken.reason;
  }
  if (run.pending.length) {
    ctx.note(`${run.pending.length} grants left; continuing in another step`);
    return { __continue: { path: '/api/grants/refresh-top', body: { run_id: run.id } } };
  }
  await endRun(ctx.userId, 'refresh_top');
  const count = (outcome: GrantRefreshResult['outcome']) => run.results.filter((result) => result.outcome === outcome).length;
  const answer: RefreshTopResult = { results: run.results, refreshed: count('refreshed'), unchanged: count('unchanged'), failed: count('failed'), no_source: count('no_source') };
  logger.info('grants_refresh_top_done', { user_id: ctx.userId, checked: run.results.length, refreshed: answer.refreshed, failed: answer.failed });
  return answer;
}

// =============================================================================
// discovery.import_url
// =============================================================================

export interface ImportUrlResult extends DiscoveryResult {
  /** The saved grant, new or already in the list; null when it was left out. */
  grant_id: string | null;
  grant: Grant | null;
}

async function runImportUrl(ctx: JobContext): Promise<ImportUrlResult> {
  const url = String((ctx.input as { url?: unknown })?.url ?? '');
  await ctx.progress('Opening the page...');
  const page = await readPage(url, pageTimeout(ctx));
  if (!page.ok) {
    throw new HttpError(422, `That page couldn't be opened: ${(page.error ?? 'no readable text').replace(/\.$/, '')}. Check the link, or add the grant by hand.`);
  }
  if (isListingSite(page.url)) {
    throw new HttpError(422, "That link goes to a grant directory or news site. Open the funder's own page for the program and paste that link instead.");
  }
  await ctx.progress('Claude is reading the page...');
  const ai = await ctx.claude();
  let entry: Record<string, unknown> | null;
  try {
    entry = await readPageFacts(ai, page, null);
  } catch (error) {
    if (error instanceof ClaudeError && error.kind === 'timeout') throw new HttpError(504, "Claude didn't finish reading that page in time. Try again.");
    throw error;
  }
  const name = textOf(entry?.grant_name);
  // The name itself has to be on the page: Claude can't bring in a program from somewhere else.
  if (!entry || !name || namedOnPage(page, name, '') !== 'program') {
    throw new HttpError(422, "No grant program was found on that page. Link to the page that describes the program itself, or add the grant by hand.");
  }
  // Only the person's link and the page's own facts: an address or a check date in the answer is ignored.
  const checked = checkLead(ctx.userId, 'link', { ...entry, url }, page);
  if (!checked?.confirmed) throw new HttpError(422, "That page couldn't be matched to a grant program. Add the grant by hand.");
  const { grant } = checked;
  if (checked.excluded) {
    const merge = await mergeIntoDatabase(ctx.userId, [], [grant]);
    logger.info('grant_import_excluded', { user_id: ctx.userId });
    const words = grant.religious_eligibility_text ? `: "${grant.religious_eligibility_text}"` : '';
    return { ...discoveryResult('link', 0, merge, [`Not added. The page says religious organizations or private schools may not apply${words}`]), grant_id: null, grant: null };
  }
  if (deadlinePassed(grant.deadline, todayIso())) grant.status = 'CLOSED';
  const merge = await mergeIntoDatabase(ctx.userId, [grant]);
  const id = merge.ids[0];
  const saved = await getGrant(ctx.userId, id);
  const notes: string[] = [];
  if (!merge.added) notes.push(merge.updated ? 'You already had this grant. Its facts were refreshed from the page.' : 'You already had this grant, and the page says nothing new.');
  if (merge.conflicts) notes.push('The page differs from something you entered. Your entry was kept.');
  if (saved?.status === 'CLOSED') notes.push('It looks closed right now.');
  const missing = (saved?.unconfirmed ?? []).map((claim) => claimLabel(claim.field));
  if (missing.length) notes.push(`Not confirmed on the page, so left blank: ${missing.join(', ')}.`);
  logger.info('grant_imported', { user_id: ctx.userId, grant_id: id, added: merge.added, updated: merge.updated, proven: grant.evidence?.length ?? 0 });
  return { ...discoveryResult('link', 1, merge, notes), confirmed: 1, unconfirmed: 0, grant_id: id, grant: saved };
}

export const grantCheckJobs: Record<string, JobHandler> = {
  'discovery.refresh_grant': runRefreshGrant,
  'discovery.refresh_top': runRefreshTop,
  'discovery.import_url': runImportUrl,
};
