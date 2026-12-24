/**
 * The Opportunities screen: every grant once per program and cycle, joined with who can apply, how
 * well it fits, and what has been started. Worked out on every read, never stored.
 *
 * Eligibility comes from services/eligibility.ts and is never touched here: a fit score can't move a
 * grant to another lane.
 */
import { HttpError } from '../errors';
import { logger } from '../log';
import { updateGrants } from '../repo';
import { NOT_AI_SCORED, tierFor } from '../services/ai';
import { cleanUrl, makeGrant } from '../services/discovery';
import { bestEligibility, ELIGIBILITY_VERSION } from '../services/eligibility';
import type { EligibilityDecision, EligibilityRuleId, Grant, GrantMatch, OpportunityLane } from '../types';
import { clearDismissals, loadDismissals, saveDismissal } from './dismissals';
import { nameField, textField, type Body } from './fields';
import { awardTypeOf, cycleOf, deadlineInfo, freshnessOf, programKey } from './grantFacts';
import { PREPARING_STAGES, pursuitsByGrant } from './pursuits';
import { notFound } from './repo';
import { organizationView } from './organization';
import { opportunitySnapshot } from './snapshot';
import { adviceFor } from './stTheresa';
import type { Applicant, Project, Pursuit } from './types';
import type { OpportunitiesView, OpportunityRow } from './views';

/** Tests put their own decisions in here; the app always uses the rules. */
export const rules = { best: bestEligibility };

const LANES: OpportunityLane[] = ['pursue', 'verify', 'watch', 'not_eligible'];
/** Netlify sends 6 MB at most; stay clear of it. */
const MAX_VIEW_BYTES = 4_500_000;

function noApplicantYet(grant: Grant, project: Project | null, today: string): EligibilityDecision {
  return {
    grant_id: grant.id,
    applicant_id: '',
    applicant_name: 'No applicant yet',
    project_id: project?.id ?? null,
    outcome: 'unknown',
    lane: 'verify',
    route: 'Nobody is set up to apply yet',
    rules: [{ rule: 'applicant_type', outcome: 'unknown', reason: 'GrantFinder does not know who would apply.', task: 'Say who would apply: your parish, your school, or both.' }],
    as_of: today,
    engine_version: ELIGIBILITY_VERSION,
  };
}

/**
 * The fit the newest matching gave, or nulls when it never really assessed the grant: no answer,
 * a placeholder ("Not AI-scored: ..."), or a 0 set by a rule rather than by reading it.
 */
export function fitOf(match: GrantMatch | undefined): Pick<OpportunityRow, 'fit' | 'fit_tier' | 'fit_note'> {
  if (!match) return { fit: null, fit_tier: null, fit_note: null };
  const note = match.explanation || null;
  const tier = match.score_tier as string | null;
  const score = match.score as number | null;
  if (typeof score !== 'number' || !Number.isFinite(score) || tier === 'unscored' || (note ?? '').startsWith(NOT_AI_SCORED) || (score === 0 && tier === 'not_eligible')) {
    return { fit: null, fit_tier: null, fit_note: note };
  }
  return { fit: Math.round(score), fit_tier: match.score_tier ?? tierFor(score), fit_note: note };
}

const daysWords = (days: number | null) => (days === null ? '' : days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);

const STAGE_ACTION: Record<Pursuit['stage'], string> = {
  lead: 'Decide whether to pursue this: check who applies and when it is due.',
  qualifying: 'Finish checking who applies and what the money can pay for, then select it or pass.',
  selected: 'Start the application and set the first step with a date.',
  preparing: 'Finish the draft and send it for internal review.',
  internal_review: 'Get the reviewer to approve it, then mark it ready.',
  ready: "Submit it on the funder's site, then record the date here.",
  submitted: 'Wait for the decision. Log any message the funder sends.',
  awarded: 'Record the award terms, payments and report dates under Awards.',
  declined: 'Ask the funder for feedback and note it for the next cycle.',
  withdrawn: 'Nothing to do. It was withdrawn.',
  lapsed: 'The deadline passed. Watch for the next cycle.',
  passed: 'Nothing to do. You passed on this one.',
};

const taskOf = (decision: EligibilityDecision, outcome: 'unknown' | 'conditional') => {
  const rule = decision.rules.find((item) => item.outcome === outcome);
  return rule ? rule.task || `Confirm this: ${rule.reason}` : null;
};

/** One specific next thing to do. */
export function nextAction(row: Omit<OpportunityRow, 'next_action'>, pursuits: Pursuit[]): string {
  const active = pursuits.find((pursuit) => PREPARING_STAGES.includes(pursuit.stage)) ?? pursuits.find((pursuit) => pursuit.stage === 'submitted') ?? pursuits[0];
  if (active) return active.next_step && active.stage !== 'passed' ? `${active.next_step}${active.next_step_due ? ` (by ${active.next_step_due})` : ''}` : STAGE_ACTION[active.stage];
  if (row.dismissed) return 'You dismissed this. Undo that if something changed.';
  if (row.lane === 'not_eligible') return `Skip it: ${row.decision.rules.find((rule) => rule.outcome === 'fail')?.reason ?? 'the rules for this grant rule you out.'}`;
  if (row.advice?.level === 'no') return `Skip it: ${row.advice.why}`;
  // A long shot's next step is the judgment's own: often a reason to leave it alone.
  if (row.advice?.level === 'unlikely' && !row.advice.outdated && row.advice.first_step) return row.advice.first_step;
  if (row.lane === 'verify') return taskOf(row.decision, 'unknown') ?? "Open the funder's page and confirm your organization may apply.";
  if (row.lane === 'watch') {
    if (row.next_deadline && row.deadline_kind !== 'passed') return `Due about ${row.next_deadline}. Check when it opens on the funder's page.`;
    return taskOf(row.decision, 'unknown') ?? "Check the funder's page for the next opening date.";
  }
  const condition = taskOf(row.decision, 'conditional');
  if (condition) return condition;
  if (row.application_id) return 'Open the application you started and finish it.';
  return row.days_left !== null ? `Start a pursuit: it is due ${daysWords(row.days_left)}.` : 'Start a pursuit and set your own target date.';
}

/** Which duplicate stands for the program: one in use, then the best checked, then the oldest. */
const pick = (group: Grant[], inUse: (grant: Grant) => boolean): Grant =>
  [...group].sort(
    (a, b) =>
      Number(inUse(b)) - Number(inUse(a)) || (b.last_verified ?? '').localeCompare(a.last_verified ?? '') || (a.created_at ?? '').localeCompare(b.created_at ?? ''),
  )[0];

function confirmations(rows: OpportunityRow[]): OpportunitiesView['confirmations'] {
  const groups = new Map<string, { task: string; grants: string[]; unblocks: number; rule: EligibilityRuleId }>();
  for (const row of rows) {
    if (row.lane !== 'verify' || row.dismissed) continue;
    const open = row.decision.rules.filter((rule) => rule.outcome === 'unknown');
    const tasks = new Map(open.filter((rule) => rule.task).map((rule) => [rule.task!.trim().toLowerCase(), rule]));
    for (const [key, rule] of tasks) {
      const group = groups.get(key) ?? { task: rule.task!.trim(), grants: [], unblocks: 0, rule: rule.rule };
      group.grants.push(row.grant_id);
      if (tasks.size === 1 && open.every((item) => item.task?.trim().toLowerCase() === key)) group.unblocks += 1;
      groups.set(key, group);
    }
  }
  const aboutYou: EligibilityRuleId[] = ['tax_status', 'applicant_type', 'match_funds', 'use_of_funds'];
  return Array.from(groups.values())
    .sort((a, b) => b.unblocks - a.unblocks || b.grants.length - a.grants.length || a.task.localeCompare(b.task))
    .slice(0, 8)
    .map((group) => ({
      task: group.task,
      grants: group.grants.length,
      unblocks: group.unblocks,
      href: aboutYou.includes(group.rule) ? '/projects' : group.grants.length === 1 ? `/opportunities?grant=${encodeURIComponent(group.grants[0])}` : '/opportunities',
    }));
}

/** The project's own applicant when it names one, else everyone who can apply. */
function applicantsForProject(applicants: Applicant[], project: Project | null): Applicant[] {
  const own = project?.applicant_id ? applicants.filter((applicant) => applicant.id === project.applicant_id) : [];
  return own.length ? own : applicants;
}

/** St. Theresa's list opens with the grants judged to suit it best; unjudged ones sit between possible and unlikely. */
const adviceRank = (row: OpportunityRow) => (row.advice ? { strong: 0, possible: 1, unlikely: 3, no: 4 }[row.advice.level] : 2);

export async function opportunities(userId: string, projectId: string | null): Promise<OpportunitiesView> {
  const snap = await opportunitySnapshot(userId);
  const { today } = snap;
  const project = projectId ? (snap.projects.find((item) => item.id === projectId) ?? null) : null;
  if (projectId && !project) throw notFound('projects');
  const organization = organizationView(snap.profile, snap.applicants);
  const applicants = applicantsForProject(snap.applicants, project);
  const matches = new Map((Array.isArray(snap.matches?.matches) ? snap.matches!.matches : []).map((match) => [match.grant_id, match]));
  const pursuitsOf = pursuitsByGrant(snap.pursuits, snap.grants, today);
  const applicationOf = new Map(snap.applications.map((app) => [app.grant_id, app.id]));
  const projects = snap.projects.filter((item) => item.status === 'active' || item.status === 'on_hold');

  const groups = new Map<string, Grant[]>();
  for (const grant of snap.grants) {
    const key = `${programKey(grant.grant_name, grant.funder)}|${cycleOf(grant.deadline, today)}`;
    const group = groups.get(key);
    if (group) group.push(grant);
    else groups.set(key, [grant]);
  }

  const rows = Array.from(groups.values()).map((group): OpportunityRow => {
    const grant = pick(group, (item) => applicationOf.has(item.id) || pursuitsOf(item).length > 0);
    const pursuits = Array.from(new Map(group.flatMap(pursuitsOf).map((pursuit) => [pursuit.id, pursuit])).values());
    const advice = organization.st_theresa ? (group.map(adviceFor).find(Boolean) ?? null) : null;
    let decision = rules.best(grant, applicants, project, today) ?? noApplicantYet(grant, project, today);
    // The parish and the school often may both apply. Name the one the judgment picked, when the rules treat it no worse.
    const picked = advice && applicants.filter((applicant) => applicant.kind === advice.for);
    if (picked?.length) {
      const theirs = rules.best(grant, picked, project, today);
      if (theirs && theirs.lane === decision.lane && theirs.outcome === decision.outcome) decision = theirs;
    }
    const tags = grant.funds_for ?? [];
    const words = new Set(tags.map((tag) => tag.toLowerCase()));
    const fit = fitOf(group.map((item) => matches.get(item.id)).find(Boolean));
    const dismissed = group.map((item) => (Object.hasOwn(snap.dismissals, item.id) ? snap.dismissals[item.id] : null)).find(Boolean) ?? null;
    const base: Omit<OpportunityRow, 'next_action'> = {
      advice,
      grant_id: grant.id,
      grant_name: grant.grant_name,
      funder: grant.funder,
      url: grant.url || null,
      amount: grant.amount,
      typical_award: grant.typical_award ?? null,
      award_type: awardTypeOf(grant),
      status: grant.status,
      deadline_text: grant.deadline,
      ...deadlineInfo(grant, today),
      lane: decision.lane,
      decision,
      // Fit ranks grants you may apply to; one ruled out has none to show.
      ...(decision.lane === 'not_eligible' ? { ...fit, fit: null, fit_tier: null } : fit),
      last_verified: grant.last_verified ?? null,
      freshness: freshnessOf(grant, today),
      confidence: grant.confidence ?? null,
      source: grant.source,
      sources: grant.sources ?? [],
      tags,
      project_ids: projects.filter((item) => item.tags.some((tag) => words.has(tag.toLowerCase()))).map((item) => item.id),
      pursuits: pursuits.map(({ id, stage, project_id, applicant_id, cycle }) => ({ id, stage, project_id, applicant_id, cycle })),
      application_id: group.map((item) => applicationOf.get(item.id)).find(Boolean) ?? null,
      dismissed,
    };
    return { ...base, next_action: nextAction(base, pursuits) };
  });

  rows.sort(
    (a, b) =>
      Number(Boolean(a.dismissed)) - Number(Boolean(b.dismissed)) ||
      LANES.indexOf(a.lane) - LANES.indexOf(b.lane) ||
      adviceRank(a) - adviceRank(b) ||
      (b.fit ?? -1) - (a.fit ?? -1) ||
      (a.days_left === null || a.days_left < 0 ? 1e6 : a.days_left) - (b.days_left === null || b.days_left < 0 ? 1e6 : b.days_left) ||
      a.grant_name.localeCompare(b.grant_name),
  );
  const counts = Object.fromEntries(LANES.map((lane) => [lane, 0])) as Record<OpportunityLane, number>;
  for (const row of rows) if (!row.dismissed) counts[row.lane] += 1;

  let bytes = 0;
  let shown = rows.length;
  for (let index = 0; index < rows.length; index++) {
    bytes += Buffer.byteLength(JSON.stringify(rows[index]));
    if (bytes > MAX_VIEW_BYTES) {
      shown = index;
      logger.warn('opportunities_cut', { user_id: userId, rows: rows.length, shown });
      break;
    }
  }
  return {
    organization,
    rows: rows.slice(0, shown),
    counts,
    matched: snap.matches !== null,
    matched_at: snap.matches?.created_at ?? null,
    confirmations: confirmations(rows),
    omitted: rows.length - shown,
    as_of: today,
  };
}

// --- Adding, dismissing -----------------------------------------------------------------

/** Add a grant by hand to the person's one grant list. The same name and funder returns the grant already there. */
export async function addOpportunity(userId: string, body: Body): Promise<{ grant_id: string; existing: boolean }> {
  const name = nameField(body, 'grant_name', 300);
  const funder = nameField(body, 'funder', 300);
  if (!name) throw new HttpError(422, '"grant_name" is required.');
  if (!funder) throw new HttpError(422, '"funder" is required: who gives the money.');
  const link = textField(body, 'url', 2000) ?? null;
  const url = link ? cleanUrl(link) : '';
  if (link && !url) throw new HttpError(422, '"url" must be a web address, like https://www.example.org/grants.');
  const deadline = textField(body, 'deadline', 200) ?? '';
  const grant = makeGrant(userId, 'manual', {
    grant_name: name,
    funder,
    url,
    deadline,
    amount: textField(body, 'amount', 300) ?? '',
    description: textField(body, 'description', 10_000) ?? '',
    status: cycleOf(deadline, '2000-01-01') === 'rolling' ? 'Rolling' : 'Check deadline',
    // Nobody has checked it: eligibility, geography and freshness stay unknown.
    geo_qualified: 'Check eligibility',
  })!;
  const key = programKey(name, funder);
  let id = grant.id;
  await updateGrants(userId, (grants) => {
    const same = grants.find((item) => programKey(item.grant_name, item.funder) === key);
    id = same?.id ?? grant.id;
    if (same) return undefined;
    return [...grants, grant];
  });
  const existing = id !== grant.id;
  logger.info(existing ? 'opportunity_already_listed' : 'opportunity_added', { user_id: userId, grant_id: id });
  return { grant_id: id, existing };
}

export async function dismiss(userId: string, grantId: string, reason: string | null): Promise<void> {
  const { grants } = await opportunitySnapshot(userId);
  if (!grants.some((grant) => grant.id === grantId)) throw new HttpError(404, 'Grant not found');
  await saveDismissal(userId, grantId, reason);
  logger.info('opportunity_dismissed', { user_id: userId, grant_id: grantId, has_reason: Boolean(reason) });
}

/** Undo. Fine to repeat, and also clears a dismissal saved on a duplicate record of the same program. */
export async function undismiss(userId: string, grantId: string): Promise<void> {
  const { grants } = await opportunitySnapshot(userId);
  const grant = grants.find((item) => item.id === grantId);
  const key = grant ? programKey(grant.grant_name, grant.funder) : null;
  if (!grants.some((item) => item.id === grantId) && !Object.hasOwn(await loadDismissals(userId), grantId)) throw new HttpError(404, 'Grant not found');
  await clearDismissals(userId, [grantId, ...grants.filter((item) => programKey(item.grant_name, item.funder) === key).map((item) => item.id)]);
  logger.info('opportunity_undismissed', { user_id: userId, grant_id: grantId });
}
