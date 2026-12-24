/**
 * Eligibility decided by rules in code, apart from fit. Contract (filled in by the matching work):
 * a failed rule can never be outweighed by a score, and an unknown is never treated as a yes.
 */
import type { Applicant, Project } from '../lifecycle/types';
import type { EligibilityDecision, Grant } from '../types';

export const ELIGIBILITY_VERSION = 'elig_v1';

/** One grant, one applicant, optionally one project. Pure: no storage, no clock (pass today). */
export function evaluateEligibility(grant: Grant, applicant: Applicant, project: Project | null, today: string): EligibilityDecision {
  void project;
  return {
    grant_id: grant.id,
    applicant_id: applicant.id,
    applicant_name: applicant.name,
    project_id: project?.id ?? null,
    outcome: 'unknown',
    lane: 'verify',
    route: `${applicant.name} applies`,
    rules: [],
    as_of: today,
    engine_version: ELIGIBILITY_VERSION,
  };
}

/** The best decision across applicants (pass, then conditional, unknown, fail). Null without applicants. */
export function bestEligibility(grant: Grant, applicants: Applicant[], project: Project | null, today: string): EligibilityDecision | null {
  const rank = { pass: 0, conditional: 1, unknown: 2, fail: 3 } as const;
  return applicants.map((applicant) => evaluateEligibility(grant, applicant, project, today)).sort((a, b) => rank[a.outcome] - rank[b.outcome])[0] ?? null;
}
