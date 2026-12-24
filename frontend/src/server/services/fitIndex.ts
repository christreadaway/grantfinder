/**
 * The fit index (0 to 100): how well a grant lines up with this parish or school. It is not the odds
 * of winning and never carries a percent sign. Claude rates five criteria; the arithmetic is here,
 * and any overall score Claude sends is ignored. What it can't rate stays null and lowers coverage;
 * under half the weight, the grant is left unscored rather than guessed at.
 */
import crypto from 'node:crypto';

import { asNumber, asRecord, clamp } from '../json';
import type { Applicant, Project } from '../lifecycle/types';
import type { FitBreakdown, FitCriterionId, Grant, MatchScoreTier, OrganizationProfile } from '../types';

export const FIT_WEIGHTS: Record<FitCriterionId, number> = {
  project_priorities: 30,
  comparable_awards: 25,
  evidence_outcomes: 15,
  readiness: 15,
  timeline_effort: 15,
};

export const FIT_LABELS: Record<FitCriterionId, string> = {
  project_priorities: 'Matches the funder\'s priorities',
  comparable_awards: 'Similar past awards',
  evidence_outcomes: 'Evidence and results',
  readiness: 'Ready to carry out',
  timeline_effort: 'Time and effort',
};

export const FIT_CRITERIA = Object.keys(FIT_WEIGHTS) as FitCriterionId[];

/** Under this share of the weight, there is too little to give a number. */
export const MIN_COVERAGE = 50;

/** One rating: a number 0-100, or null for "can't tell" (null, "N/A", missing); 105 reads as 100. */
function rating(value: unknown): number | null {
  const raw = value !== null && typeof value === 'object' && !Array.isArray(value) ? asRecord(value).score ?? asRecord(value).rating : value;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const text = typeof raw === 'string' ? raw.trim().replace(/\s*%$|\s*\/\s*100$/, '') : raw;
  if (text === '') return null;
  const number = asNumber(text, null);
  return number !== null && Number.isFinite(number) ? Math.round(clamp(number, 0, 100)) : null;
}

/** The criteria in one of Claude's answers, or null when it holds none of them. */
export function readCriteria(item: Record<string, unknown>): Record<FitCriterionId, number | null> | null {
  const nested = asRecord(item.criteria ?? item.ratings);
  const from = FIT_CRITERIA.some((key) => key in nested) ? nested : item;
  if (!FIT_CRITERIA.some((key) => key in from)) return null;
  return Object.fromEntries(FIT_CRITERIA.map((key) => [key, rating(from[key])])) as Record<FitCriterionId, number | null>;
}

export function fitIndex(criteria: Record<FitCriterionId, number | null>): { score: number | null; fit: FitBreakdown } {
  let weight = 0;
  let sum = 0;
  for (const key of FIT_CRITERIA) {
    const value = criteria[key];
    if (value === null) continue;
    weight += FIT_WEIGHTS[key];
    sum += value * FIT_WEIGHTS[key];
  }
  return { score: weight >= MIN_COVERAGE ? Math.round(sum / weight) : null, fit: { criteria, coverage: weight } };
}

export function tierFor(score: number | null): MatchScoreTier {
  if (score === null) return 'unscored';
  if (score >= 85) return 'excellent';
  if (score >= 70) return 'good';
  if (score >= 50) return 'possible';
  return 'weak';
}

// =============================================================================
// What a match was based on
// =============================================================================

const digest = (value: unknown): string => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim());
const listed = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);

/** The grant facts that decide eligibility and fit. A new "last verified" date alone changes nothing. */
export function grantBasis(grant: Grant): string {
  return digest([
    text(grant.grant_name), text(grant.funder), text(grant.deadline), text(grant.amount), text(grant.description), text(grant.status),
    text(grant.geo_qualified), text(grant.eligibility_notes), text(grant.deadline_notes), text(grant.geography), text(grant.religious_eligibility),
    text(grant.religious_eligibility_text), text(grant.typical_award), listed(grant.funds_for), listed(grant.focus_areas), listed(grant.applicants),
    grant.funder_intel ?? null, grant.federal?.eligible_codes ?? null, grant.federal?.match_required ?? null, text(grant.lead_status),
  ]);
}

/** The projects matching looks at, in a steady order. */
export function activeProjects(projects: Project[]): Project[] {
  return projects.filter((project) => project.status === 'active').sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, 8);
}

/** The profile and project facts the matching prompt uses (evidence is left out: the writer adds to it all the time). */
export function profileBasis(profile: OrganizationProfile, projects: Project[] = []): string {
  return digest([
    text(profile.organization_name), text(profile.organization_type), text(profile.city), text(profile.state), text(profile.diocese), Boolean(profile.has_school),
    listed(profile.facility_needs), listed(profile.program_needs), listed(profile.security_concerns), listed(profile.current_initiatives),
    text(profile.annual_budget), text(profile.free_form_notes), listed(profile.previous_grants), profile.student_count ?? null, profile.questionnaire_answers ?? [],
    activeProjects(projects).map((project) => [text(project.name), text(project.description), listed(project.tags), project.purpose, project.readiness, text(project.need), text(project.outcomes), project.total_cost_cents ?? null]),
  ]);
}

export function applicantsBasis(applicants: Applicant[]): string {
  return digest(
    applicants
      .map((applicant) => [applicant.kind, applicant.tax_status, text(applicant.city), text(applicant.state), text(applicant.county), listed(applicant.service_counties).sort(), text(applicant.diocese)])
      .map((entry) => JSON.stringify(entry))
      .sort(),
  );
}
