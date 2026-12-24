/**
 * Saved match results as they stand today. Computed on every read and never stored, so results
 * saved before something changed don't keep offering a grant the rules now stop, and don't pass off
 * an old fit index as current.
 */
import { daysUntil, parseDeadline, todayIso } from '../deadlines';
import { grantDetails } from '../grantDetails';
import { applicantsFor, applicantsFromProfile } from '../lifecycle/applicants';
import { listItems } from '../lifecycle/repo';
import type { Applicant, Project } from '../lifecycle/types';
import type { DeadlineKind } from '../lifecycle/views';
import { logger } from '../log';
import { getFoundations, getGrants, getProfile } from '../repo';
import type { EligibilityDecision, Foundation, Grant, GrantMatch, MatchResults, OpportunityLane, OrganizationProfile } from '../types';
import { byFit, foundationGrants, isUnscored, minimalProfile, noApplicationsReason, NOT_AI_SCORED, tierCounts } from './ai';
import { bestEligibility, deadlineInfo, failureReason } from './eligibility';
import { applicantsBasis, grantBasis, profileBasis, tierFor } from './fitIndex';

/** A match as the website reads it: its deadline worked out for today. */
export interface MatchWithDeadline extends GrantMatch {
  /** The next due date (YYYY-MM-DD), or null when there is none (Rolling, "Check website"). For deadline_kind "estimated" it is only the likely date. */
  next_deadline: string | null;
  deadline_kind: DeadlineKind;
  /** Whole days from today until next_deadline (negative once it has passed), or null. */
  days_left: number | null;
  deadline_passed: boolean;
}

export function withDeadlines(results: MatchResults, today = todayIso()): Omit<MatchResults, 'matches'> & { matches: MatchWithDeadline[] } {
  if (!Array.isArray(results.matches)) return results as Omit<MatchResults, 'matches'> & { matches: MatchWithDeadline[] };
  return {
    ...results,
    matches: results.matches.map((match) => {
      const next = parseDeadline(match.deadline, today);
      const days = next === null ? null : daysUntil(next, today);
      const kind = deadlineInfo({ deadline: match.deadline, status: match.status ?? 'Check deadline' }, today).deadline_kind;
      return { ...match, next_deadline: next, deadline_kind: kind, days_left: days, deadline_passed: days !== null && days < 0 };
    }),
  };
}

/** Starts the explanation of a match whose grant was retired or deleted after matching. */
export const GRANT_REMOVED_PREFIX = 'No longer in your grant database. ';
/** A grant ruled out at matching time that the rules no longer stop: it was never scored. */
export const NOW_OPEN_EXPLANATION = `${NOT_AI_SCORED} this grant was ruled out when you last ran matching, and that has changed. Run matching again to score it.`;

export const NOW_OPEN = 'The rule that stopped this grant no longer does. Run matching again to score it.';
export const STALE_GRANT = 'This grant changed since it was matched. Run matching again to update its fit.';
export const STALE_PROFILE = 'Your profile or projects changed since matching. Run matching again to update the fit.';
export const STALE_APPLICANTS = 'Who can apply changed since matching. Run matching again to update the fit.';
export const STALE_METHOD = 'Scored with the earlier method. Run matching again for a current fit index.';

export interface CurrentDetailsOptions {
  /** YYYY-MM-DD the rules use (default: today in GRANTFINDER_TIMEZONE). */
  today?: string;
  /** The person's foundations: their "(Foundation)" matches are found by id, and one that takes no applications is ruled out. */
  foundations?: Foundation[];
  /** Who can apply (default: stand-ins from the profile). */
  applicants?: Applicant[];
  projects?: Project[];
}

/** Ruled out by code before the fit index existed: score 0, nothing else. A low score from Claude back then was an opinion, not a rule. */
function ruledOutByCode(match: GrantMatch): boolean {
  if (match.score_tier !== 'not_eligible') return false;
  return match.score === null || (match.score === 0 && match.score_breakdown?.eligibility_fit === 0 && match.score_breakdown?.completeness === 100);
}

function staleReason(match: GrantMatch, now: { grant: string; profile: string; applicants: string }): string | null {
  if (!match.basis) return match.score === null ? null : STALE_METHOD;
  if (match.basis.grant !== now.grant) return STALE_GRANT;
  if (match.basis.profile !== now.profile) return STALE_PROFILE;
  return match.basis.applicants !== now.applicants ? STALE_APPLICANTS : null;
}

/** The foundation rules win: one that takes no applications can't be applied to, whatever the rest says. */
function noApplications(decision: EligibilityDecision, reason: string): EligibilityDecision {
  const rules = decision.rules.map((rule) => (rule.rule === 'invitation' ? { ...rule, outcome: 'fail' as const, reason, task: null } : rule));
  return { ...decision, outcome: 'fail', lane: 'not_eligible', rules };
}

/**
 * - Each match carries its grant's current details and the rules' decision for the best applicant.
 * - A match whose grant is gone (retired by a starter refresh, or deleted) keeps what it saved, is
 *   flagged grant_removed, says so first, and counts in no tier or lane.
 * - A match the rules stop today is not eligible: no index, the reason, and score_before.
 * - A match the rules stopped then but not now is unscored and asks for matching again.
 * - Grants never assessed (including older results saved with a neutral 50) are unscored.
 * - `stale` says the grant, profile, projects or applicants changed after matching.
 * - Counts are worked out again; best first, unscored, not eligible, then removed ones.
 */
export function withGrantDetails(results: MatchResults, grants: Grant[], profile: OrganizationProfile | null, options: CurrentDetailsOptions = {}): MatchResults {
  if (!Array.isArray(results.matches)) return results;
  const today = options.today ?? todayIso();
  const byId = new Map(grants.map((grant) => [grant.id, grant]));
  const offered = new Set(byId.keys());
  const monitorOnly = new Map<string, string>();
  for (const entry of foundationGrants(grants, options.foundations ?? [], results.user_id)) {
    if (!byId.has(entry.grant.id)) byId.set(entry.grant.id, entry.grant);
    if (!entry.skip) offered.add(entry.grant.id);
    if (entry.skip === 'no_applications') monitorOnly.set(entry.grant.id, noApplicationsReason(entry.foundation));
  }
  const person = profile ?? minimalProfile(results.user_id);
  const applicants = options.applicants ?? applicantsFromProfile(person);
  const people = { profile: profileBasis(person, options.projects), applicants: applicantsBasis(applicants) };

  const matches = results.matches.map((saved): GrantMatch => {
    const unscored = isUnscored(saved);
    const match: GrantMatch = unscored ? { ...saved, score: null, score_tier: 'unscored', score_breakdown: null } : saved;
    const grant = byId.get(match.grant_id);
    if (!grant) return { ...match, eligibility: null, grant_removed: true, explanation: `${GRANT_REMOVED_PREFIX}${match.explanation ?? ''}`.trim() };

    const monitored = monitorOnly.get(grant.id);
    const best = bestEligibility(grant, applicants, null, today);
    const eligibility = best && monitored ? noApplications(best, monitored) : best;
    const current: GrantMatch = {
      ...match,
      deadline: grant.deadline || match.deadline,
      amount: grant.amount || match.amount,
      url: grant.url || match.url,
      ...grantDetails(grant),
      eligibility,
    };
    const wasOut = ruledOutByCode(match);
    if (eligibility?.outcome === 'fail') {
      return {
        ...current,
        ...(match.score_tier !== 'not_eligible' && match.score !== null ? { score_before: match.score } : {}),
        score: null,
        score_tier: 'not_eligible',
        score_breakdown: null,
        fit: null,
        explanation: monitored ?? failureReason(eligibility),
        evidence: [],
      };
    }
    if (wasOut) {
      return { ...current, score: null, score_tier: 'unscored', score_breakdown: null, fit: null, explanation: NOW_OPEN_EXPLANATION, stale: true, stale_reason: NOW_OPEN };
    }
    const reason = staleReason(match, { grant: grantBasis(grant), ...people });
    return { ...current, score_tier: tierFor(match.score), ...(reason ? { stale: true, stale_reason: reason } : {}) };
  });
  matches.sort((a, b) => Number(Boolean(a.grant_removed)) - Number(Boolean(b.grant_removed)) || byFit(a, b));

  const kept = matches.filter((match) => !match.grant_removed);
  const lanes: Record<OpportunityLane, number> = { pursue: 0, verify: 0, watch: 0, not_eligible: 0 };
  for (const match of kept) if (match.eligibility) lanes[match.eligibility.lane]++;
  const matched = new Set(results.matches.map((match) => match.grant_id));
  return {
    ...results,
    matches,
    ...tierCounts(kept),
    lanes,
    stale_matches: kept.filter((match) => match.stale).length,
    grants_added_since: [...offered].filter((id) => !matched.has(id)).length,
  };
}

/** What withGrantDetails needs to know about a person. */
export async function currentGrantFacts(userId: string): Promise<{ grants: Grant[]; foundations: Foundation[]; profile: OrganizationProfile | null; applicants: Applicant[]; projects: Project[] }> {
  const [grants, foundations, profile, projects] = await Promise.all([getGrants(userId), getFoundations(userId), getProfile(userId), listItems(userId, 'projects')]);
  return { grants, foundations, profile, projects, applicants: await applicantsFor(userId, profile ?? minimalProfile(userId)) };
}

/** Saved results as they stand today (see withGrantDetails), with one log line when anything changed since they were saved. */
export async function currentMatchResults(userId: string, results: MatchResults): Promise<MatchResults> {
  const { grants, profile, ...options } = await currentGrantFacts(userId);
  const current = withGrantDetails(results, grants, profile, options);
  if (Array.isArray(current.matches)) {
    const removed = current.matches.filter((match) => match.grant_removed).length;
    const ruledOut = current.matches.filter((match) => typeof match.score_before === 'number').length;
    if (removed || ruledOut || current.stale_matches) {
      logger.info('match_results_changed_since_matching', {
        user_id: userId,
        session_id: results.session_id,
        grants_removed: removed,
        now_not_eligible: ruledOut,
        stale: current.stale_matches,
        added_since: current.grants_added_since,
      });
    }
  }
  return current;
}

/** Saved results as the website reads them: as they stand today, then today's deadlines. */
export async function readableResults(userId: string, results: MatchResults) {
  return withDeadlines(await currentMatchResults(userId, results));
}
