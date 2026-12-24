/**
 * /api/health, /api/jobs, /api/debug/report.
 */
import { hasApiKey } from '../auth';
import { allowGuestLogin, anthropicHost, APP_VERSION, claudeModel, googleClientId, jobMode, onNetlify, storeKind } from '../config';
import { daysUntil, todayIso } from '../deadlines';
import { errorMessage, HttpError } from '../errors';
import { listJobs, getJob, runDirectJob, toPublicJob, type Job } from '../jobs';
import { listItems, listRecords } from '../lifecycle/repo';
import { logger } from '../log';
import { privateTerms } from '../privateTerms';
import { redactReport } from '../redact';
import { getGrants, getProfile, listApplications } from '../repo';
import type { Router } from '../router';
import { seedVersion } from '../services/discovery';
import { kv } from '../store';
import type { Grant } from '../types';

function fence(text: string): string {
  return '```\n' + text.replace(/```/g, "'''") + '\n```';
}

function describeJob(job: Job): string {
  const lines: string[] = [];
  const ms = job.started_at && job.finished_at ? Date.parse(job.finished_at) - Date.parse(job.started_at) : null;
  lines.push(`### ${job.kind}: ${job.status.toUpperCase()}`);
  lines.push(`- Job: \`${job.id}\` | correlation \`${job.correlation_id}\`${job.application_id ? ` | application \`${job.application_id}\`` : ''}`);
  lines.push(`- Created ${job.created_at}${ms !== null ? ` | ran ${(ms / 1000).toFixed(1)}s` : ''}${job.progress ? ` | last status: ${job.progress}` : ''}`);
  if (job.error) lines.push(`- Error shown to user (HTTP ${job.error.status}): ${job.error.detail}`);
  if (job.error_debug) lines.push(`- Internal error:\n${fence(job.error_debug)}`);
  if (job.ai_calls.length) {
    const cost = job.ai_calls.reduce((sum, call) => sum + call.cost_estimate_usd, 0);
    const tokensIn = job.ai_calls.reduce((sum, call) => sum + call.input_tokens, 0);
    const tokensOut = job.ai_calls.reduce((sum, call) => sum + call.output_tokens, 0);
    lines.push(`- AI calls: ${job.ai_calls.length} | tokens in/out ${tokensIn}/${tokensOut} | est. cost $${cost.toFixed(4)}`);
    for (const call of job.ai_calls.slice(-12)) {
      lines.push(
        `  - ${call.timestamp} ${call.stage}/${call.prompt_id} ${call.model} ${call.status} ` +
          `${call.latency_ms}ms in=${call.input_tokens} out=${call.output_tokens}` +
          `${call.web_searches ? ` searches=${call.web_searches}` : ''}` +
          `${call.stop_reason && call.stop_reason !== 'end_turn' ? ` stop=${call.stop_reason}` : ''}` +
          `${call.error ? ` error: ${call.error}` : ''}`,
      );
    }
  }
  if (job.notes.length) {
    lines.push('- Notes:');
    for (const note of job.notes.slice(-15)) lines.push(`  - ${note}`);
  }
  return lines.join('\n');
}

/** "submitted 2, preparing 1", most first. */
function tally(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([value, count]) => `${value} ${count}`).join(', ');
}

/** One line per kind of lifecycle record: how many, and in which state. A kind that can't be read says so. */
async function describeLifecycle(userId: string): Promise<string[]> {
  const line = async (label: string, load: Promise<unknown[]>, state?: (item: never) => string) => {
    try {
      const items = await load;
      if (!Array.isArray(items) || items.some((item) => !item)) throw new Error('the saved list is damaged');
      const states = state && items.length ? ` (${tally((items as never[]).map(state))})` : '';
      return `- ${label}: ${items.length}${states}`;
    } catch (error) {
      return `- ${label}: COULD NOT BE READ (${errorMessage(error).slice(0, 200)})`;
    }
  };
  return Promise.all([
    line('Applicants', listItems(userId, 'applicants'), (a: { tax_status: string }) => `tax status ${a.tax_status}`),
    line('Projects', listItems(userId, 'projects'), (p: { status: string }) => p.status),
    line('Pursuits', listItems(userId, 'pursuits'), (p: { stage: string }) => p.stage),
    line('Tasks', listItems(userId, 'tasks'), (t: { status: string }) => t.status),
    line('Messages', listRecords(userId, 'correspondence'), (m: { status: string }) => m.status),
    line('Awards', listRecords(userId, 'awards'), (a: { status: string }) => a.status),
  ]);
}

/** How old the grant facts are: the starter edition in this deploy, and this person's own records. */
function describeDatabaseAge(grants: Grant[]): string {
  const today = todayIso();
  const age = (date: string) => (/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}, ${-daysUntil(date, today)} days ago` : date);
  const checked = grants.map((grant) => grant.last_verified ?? '').filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  const old = checked.filter((date) => -daysUntil(date, today) > 90).length;
  const mine = checked.length ? `newest check ${age(checked[checked.length - 1])}, oldest ${age(checked[0])}, ${old} not checked in 90 days, ` : '';
  return `- Starter database edition: ${age(seedVersion())} | your grants: ${mine}${grants.length - checked.length} with no check date`;
}

/** The newest failure in each area (processing, discovery, writer...), so an old one isn't pushed out by later steps. */
function lastErrors(jobs: Job[]): string[] {
  const seen = new Map<string, string>();
  for (const job of jobs) {
    const area = job.kind.split('.')[0];
    if (job.status !== 'failed' || seen.has(area)) continue;
    const call = job.ai_calls.filter((item) => item.status === 'error').pop();
    seen.set(
      area,
      `- ${area}: ${job.finished_at ?? job.updated_at} \`${job.kind}\` (job \`${job.id}\`) HTTP ${job.error?.status ?? '?'}` +
        `${call ? ` after ${call.prompt_id} failed` : ''}: ${job.error?.detail ?? 'no detail saved'}`,
    );
  }
  return seen.size ? [...seen.values()] : ['_No failed steps in the last 60._'];
}

export function registerSystemRoutes(router: Router): void {
  router.get('/api/health', async () => {
    let storeOk = true;
    try {
      await kv().get('health/ping');
    } catch (error) {
      storeOk = false;
      logger.error('health_store_failed', { error: (error as Error).message });
    }
    return {
      status: storeOk ? 'healthy' : 'degraded',
      version: APP_VERSION,
      runtime: onNetlify() ? 'netlify' : 'local',
      store: storeKind(),
      // direct: every AI step runs inside a normal request (any Netlify plan);
      // background: Netlify background functions (GRANTFINDER_BACKGROUND_JOBS=true).
      jobs: jobMode(),
      model: claudeModel(),
      // Where Claude calls go: api.anthropic.com once deployed (never Netlify's AI Gateway).
      claude_api: anthropicHost(),
      services: { api: true, database: storeOk },
    };
  });

  router.get('/api/jobs/:jobId', async (ctx) => {
    const user = await ctx.user();
    const job = await getJob(user.id, ctx.params.jobId);
    if (!job) throw new HttpError(404, 'Job not found');
    return toPublicJob(job);
  });

  /** Direct mode: run a queued job inside this request (see jobs.ts runDirectJob). */
  router.post('/api/jobs/:jobId/run', async (ctx) => {
    const user = await ctx.user();
    const job = await runDirectJob(user.id, ctx.params.jobId);
    if (!job) throw new HttpError(404, 'Job not found');
    return toPublicJob(job);
  });

  router.get('/api/jobs', async (ctx) => {
    const user = await ctx.user();
    const jobs = await listJobs(user.id, 25);
    return { jobs: jobs.map((job) => ({ ...toPublicJob(job), result: null })) };
  });

  /**
   * Paste-ready markdown for Claude Code: environment, recent steps, every
   * error with its internal detail, and the AI calls behind each step.
   * Goes through redactReport: no keys, contact details, names or the organization's own words.
   */
  router.get('/api/debug/report', async (ctx) => {
    const user = await ctx.user();
    const [allJobs, profile, grants, applications, keySaved, lifecycle, terms] = await Promise.all([
      listJobs(user.id, 60),
      getProfile(user.id),
      getGrants(user.id),
      listApplications(user.id),
      hasApiKey(user.id),
      describeLifecycle(user.id),
      privateTerms(user),
    ]);
    const jobs = allJobs.slice(0, 15);
    const lines: string[] = [
      '# GrantFinder debug report',
      '',
      `- Generated: ${new Date().toISOString()}`,
      `- Version ${APP_VERSION} | runtime ${onNetlify() ? 'Netlify' : 'local'} | AI steps run ${jobMode()} | storage ${storeKind()} | model ${claudeModel()} | Claude API ${anthropicHost()}`,
      `- Sign-in options: Google ${googleClientId() ? 'on' : 'off'}, guest ${allowGuestLogin() ? 'on' : 'off'}`,
      `- User \`${user.id}\` | Claude key saved: ${keySaved ? 'yes' : 'NO'}`,
      `- Profile: ${profile ? `yes (${profile.sources.length} sources, ${profile.questionnaire_answers.length} questionnaire answers, ${profile.evidence.length} evidence items)` : 'NO'}`,
      `- Grants in database: ${grants.length} | Applications: ${applications.length}`,
      describeDatabaseAge(grants),
      `- Website: ${ctx.req.headers.get('user-agent') || 'unknown browser'}`,
      '',
      '## Lifecycle records',
      '',
      ...lifecycle,
      '',
      '## Last error in each area',
      '',
      ...lastErrors(allJobs),
      '',
      `## Recent steps (newest first, ${jobs.length})`,
      '',
    ];
    if (!jobs.length) lines.push('_No background steps yet._');
    for (const job of jobs) {
      lines.push(describeJob(job), '');
    }
    const markdown = redactReport(lines.join('\n'), terms);
    if (ctx.query.get('format') === 'json') return { markdown };
    return new Response(markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' } });
  });
}
