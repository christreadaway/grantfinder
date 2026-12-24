/** What the workspace screens read. Worked out on every read, never stored. */
import type { EligibilityDecision, GrantStatus, MatchScoreTier, OpportunityLane } from '../types';
import type { Pursuit, Project } from './types';

export type DeadlineKind = 'fixed' | 'estimated' | 'rolling' | 'unknown' | 'passed';

export type Freshness = 'fresh' | 'due' | 'stale' | 'never';

export interface OpportunityRow {
  grant_id: string;
  grant_name: string;
  funder: string;
  url: string | null;
  amount: string;
  typical_award: string | null;
  /** institution: cash to the school or parish; individual: teachers or families; in_kind; service: district or diocese program. */
  award_type: 'institution' | 'individual' | 'in_kind' | 'service';
  status: GrantStatus;
  deadline_text: string;
  next_deadline: string | null;
  deadline_kind: DeadlineKind;
  days_left: number | null;
  lane: OpportunityLane;
  /** The best route found across the person's applicants (and the chosen project, when one is given). */
  decision: EligibilityDecision;
  /** 0-100 fit index from the newest matching, null when not assessed. Not odds of winning. */
  fit: number | null;
  fit_tier: MatchScoreTier | null;
  fit_note: string | null;
  last_verified: string | null;
  freshness: Freshness;
  confidence: 'verified' | 'partial' | null;
  source: string;
  sources: string[];
  tags: string[];
  /** Projects whose tags line up with this grant. */
  project_ids: string[];
  pursuits: Array<Pick<Pursuit, 'id' | 'stage' | 'project_id' | 'applicant_id' | 'cycle'>>;
  application_id: string | null;
  dismissed: { reason: string | null; at: string } | null;
  next_action: string;
  /** Only for St. Theresa: is this one worth the time? Kept apart from eligibility and fit. */
  advice: GrantAdvice | null;
}

/** A judgment made by reading the grant's record against St. Theresa's public facts. */
export interface GrantAdvice {
  level: 'strong' | 'possible' | 'unlikely' | 'no';
  why: string;
  for: 'school' | 'parish' | 'teachers' | 'families' | 'diocese' | 'conference';
  /** What St. Theresa could ask for: an option to confirm, never a known need. */
  idea: string | null;
  first_step: string | null;
  effort: 'low' | 'medium' | 'high';
  reviewed: string;
  /** The grant was checked again after the judgment was made. */
  outdated: boolean;
}

export type OrganizationFact = 'name' | 'city' | 'state' | 'county' | 'diocese';
export interface OrganizationView {
  name: string;
  kind: 'both' | 'parish' | 'school' | null;
  city: string;
  state: string;
  county: string;
  diocese: string;
  student_count: number | null;
  st_theresa: boolean;
  missing: OrganizationFact[];
  /** Name, city and state are known, so grants can be checked. */
  ready: boolean;
  tax_known: boolean;
}

export interface OpportunitiesView {
  organization: OrganizationView;
  rows: OpportunityRow[];
  counts: Record<OpportunityLane, number>;
  /** False until matching has run once. */
  matched: boolean;
  matched_at: string | null;
  /** Things to confirm that would move the most grants out of "verify". */
  confirmations: Array<{
    task: string;
    /** Grants waiting on it. */
    grants: number;
    /** Of those, the grants with nothing else left to confirm. */
    unblocks: number;
    href: string;
  }>;
  /** Rows left out of the end of the list because the answer would be too large to send (0 in normal use). */
  omitted: number;
  as_of: string;
}

export type TodayKind = 'response' | 'report' | 'payment' | 'deadline' | 'task' | 'next_step' | 'renewal' | 'term_end' | 'condition' | 'verify';

export interface TodayItem {
  id: string;
  kind: TodayKind;
  title: string;
  /** Why it is here, in one plain sentence. */
  reason: string;
  due_date: string | null;
  days_left: number | null;
  owner_role: string | null;
  href: string;
  action: string;
}

export interface TodayView {
  organization: OrganizationView;
  overdue: TodayItem[];
  this_week: TodayItem[];
  next_30_days: TodayItem[];
  no_date: TodayItem[];
  /** Kept apart on purpose: requested is not awarded, awarded is not received. */
  money: { requested_pending_cents: number; awarded_cents: number; received_cents: number; spent_cents: number; restricted_remaining_cents: number };
  stages: Array<{ stage: string; count: number }>;
  database: { grants: number; updated: string | null; days_old: number | null; stale: boolean; not_checked_90_days: number };
  /** What a new person should do first; empty once set up. */
  setup: Array<{ title: string; done: boolean; href: string }>;
  as_of: string;
}

export interface ProjectView extends Project {
  committed_cents: number;
  requested_cents: number;
  match_available_cents: number;
  /** total cost - committed - awards linked to it (null when the cost is unknown). Never below zero. */
  gap_cents: number | null;
  awarded_cents: number;
  /** Money that looks counted twice, or a gap that can't be right yet, in plain words. */
  warnings: string[];
}

/** An editable starting point: no amounts and no claimed needs. `prompts` are questions to answer, not answers. */
export interface ProjectTemplate extends Pick<Project, 'name' | 'description' | 'tags' | 'purpose'> {
  id: string;
  prompts: string[];
}
