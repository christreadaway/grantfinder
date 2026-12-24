/**
 * Data models for the GrantFinder engine.
 *
 * A TypeScript port of backend/models/schemas.py and writer_schemas.py.
 * Field names stay snake_case so the JSON the website already reads is
 * unchanged. Dates are ISO-8601 strings.
 */

// =============================================================================
// Enums (string unions)
// =============================================================================

/** 5-category grant database structure (spec v2.6). */
export type GrantCategory = 'church_parish' | 'catholic_school' | 'mixed' | 'non_catholic' | 'foundations';
export const GRANT_CATEGORIES: GrantCategory[] = ['church_parish', 'catholic_school', 'mixed', 'non_catholic', 'foundations'];

export type GrantStatus = 'OPEN' | 'Rolling' | 'Check deadline' | 'CLOSED';
export const GRANT_STATUSES: GrantStatus[] = ['OPEN', 'Rolling', 'Check deadline', 'CLOSED'];

export type GeoQualified = 'Yes' | 'No' | 'Yes - TX Only' | 'Check eligibility';
export const GEO_QUALIFIED_VALUES: GeoQualified[] = ['Yes', 'No', 'Yes - TX Only', 'Check eligibility'];

/**
 * Whether a Catholic school or parish may apply. eligible: yes; secular_purpose_only: may apply,
 * but the money can't pay for religious activity; excluded: the funder doesn't fund religious
 * organizations (matching rules it out); unclear: not stated, check before applying.
 */
export type ReligiousEligibility = 'eligible' | 'secular_purpose_only' | 'excluded' | 'unclear';
export const RELIGIOUS_ELIGIBILITY_VALUES: ReligiousEligibility[] = ['eligible', 'secular_purpose_only', 'excluded', 'unclear'];

/**
 * Who submits the application. A school can use a teacher grant (its teachers apply) or a
 * diocesan program (the diocese applies for it), but it can't apply for those itself.
 */
export type ApplicantType = 'school' | 'parish' | 'diocese' | 'teacher' | 'family' | 'nonprofit';
export const APPLICANT_TYPES: ApplicantType[] = ['school', 'parish', 'diocese', 'teacher', 'family', 'nonprofit'];

/**
 * How well a grant lines up, from its fit index: excellent 85-100, good 70-84, possible 50-69, weak
 * under 50. unscored: not assessed (it has no index). not_eligible: a rule in code failed.
 */
export type MatchScoreTier = 'excellent' | 'good' | 'possible' | 'weak' | 'not_eligible' | 'unscored';

export type DiscoverySource = 'seed' | 'grants_gov' | 'web_discovery' | 'link';

// =============================================================================
// Users
// =============================================================================

export interface User {
  id: string;
  google_id: string;
  email: string;
  name?: string | null;
  picture?: string | null;
  created_at: string;
  claude_api_key_set: boolean;
}

export interface TokenResponse {
  access_token: string;
  token_type: 'bearer';
  user: User;
}

// =============================================================================
// Grants and foundations
// =============================================================================

export interface GrantBase {
  grant_name: string;
  deadline: string;
  amount: string;
  funder: string;
  description: string;
  contact: string;
  url: string;
  status: GrantStatus;
  geo_qualified: GeoQualified;
  funder_stats?: string | null;
  category: GrantCategory;
  /** upload | seed | grants_gov | web_discovery | link (imported from one address) */
  source: string;
  eligibility_notes?: string | null;
  funds_for: string[];
  /** Every cycle, letter-of-inquiry step or invitation rule behind `deadline`. */
  deadline_notes?: string | null;
  /** Where applicants must be: "National", "Texas", "Central Texas (Travis, Williamson, Hays counties)". */
  geography?: string | null;
  religious_eligibility?: ReligiousEligibility | null;
  /** The funder's current priorities for this program, in its own words where possible. */
  focus_areas?: string[];
  /** Typical or median award, when the funder publishes it. */
  typical_award?: string | null;
  /** YYYY-MM-DD the record was last checked against the funder's own site. */
  last_verified?: string | null;
  /** verified: every field confirmed; partial: some fields could not be confirmed (see the notes). */
  confidence?: 'verified' | 'partial' | null;
  /** Pages the record was checked against. */
  sources?: string[];
  /** What the funder has actually funded, at what levels, and what it has announced (grant research). */
  funder_intel?: FunderIntel | null;
  /** Who submits the application (empty: not stated). */
  applicants?: ApplicantType[];
  /** The religious-eligibility words exactly as the source wrote them (spreadsheet, web discovery), kept even when they couldn't be read. */
  religious_eligibility_text?: string | null;
  /** Fields the person changed with their own spreadsheet: a starter refresh, a rediscovery or a page check keeps them. */
  user_edited_fields?: string[];
  /** confirmed: the funder's page (or Grants.gov) names the program. unconfirmed: a lead nobody has checked yet. */
  lead_status?: 'confirmed' | 'unconfirmed';
  /** Word-for-word proof for single fields, checked in code against the page it came from. */
  evidence?: FieldEvidence[];
  /** What a search or page reading claimed without proof. Never used as a fact. */
  unconfirmed?: UnconfirmedClaim[];
  /** What later discovery and page checks changed on this record, oldest first. */
  changes?: GrantChange[];
  /** Where a source disagrees with a value the person set. The person's value stays. */
  conflicts?: GrantConflict[];
  /** The last time GrantFinder tried this grant's page, apart from last_verified. */
  check?: GrantCheck | null;
  /** Grants.gov's own record of the opportunity. */
  federal?: FederalDetail | null;
}

/** One field's proof: the exact words, where and when they were read, and the page's fingerprint at that moment. */
export interface FieldEvidence {
  field: string;
  url: string;
  quote: string;
  /** ISO-8601 time. */
  checked_at: string;
  content_hash: string;
}

export interface UnconfirmedClaim {
  field: string;
  value: string;
  /** Plain words: why it isn't used. */
  reason: string;
}

export interface GrantChange {
  field: string;
  from: unknown;
  to: unknown;
  at: string;
  /** The page or service the new value came from. */
  source: string;
}

export interface GrantConflict {
  field: string;
  yours: unknown;
  theirs: unknown;
  at: string;
  source: string;
}

/** refreshed: facts changed. unchanged: the page was reached and nothing changed on the record. */
export type CheckOutcome = 'refreshed' | 'unchanged' | 'failed' | 'no_source';

export interface GrantCheck {
  /** ISO-8601 time of the last try, whatever came of it. Never moves last_verified by itself. */
  last_attempt: string;
  outcome: CheckOutcome;
  /** Plain words for the person. */
  note: string;
  /** Fingerprint of the page's text the last time it loaded. */
  content_hash: string | null;
  /** Whether the page's text differs from the time before; null when there was nothing to compare. */
  page_changed: boolean | null;
  /** The page with this fingerprint was read for facts, not only opened. */
  facts_read: boolean;
}

/** What Grants.gov says about an opportunity. Unknown is null or empty, never a guess. */
export interface FederalDetail {
  opportunity_id: string;
  opportunity_number: string | null;
  agency: string | null;
  synopsis: string | null;
  /** Grants.gov applicant type codes, e.g. 12 = nonprofits with 501(c)(3) status. */
  eligible_codes: Array<{ code: string; label: string }>;
  eligibility_text: string | null;
  award_floor_cents: number | null;
  award_ceiling_cents: number | null;
  match_required: boolean | null;
  /** YYYY-MM-DD */
  posted_date: string | null;
  close_date: string | null;
  /** True for a forecast: its dates are the agency's estimates. */
  forecast: boolean;
  link: string;
}

/** One real past award, the recipient described by type and city (never by name). */
export interface PastAward {
  year: number | null;
  amount: string;
  recipient: string;
  purpose: string;
}

/** A funder's track record and outlook, gathered by the grant research from its filings, grant lists and announcements. */
export interface FunderIntel {
  /** False for entitlement or formula programs with no discretionary awards (then only `note`). */
  applicable: boolean;
  note?: string | null;
  past_awards: PastAward[];
  /** Typical award levels with the year they describe. */
  award_levels?: string | null;
  /** What it has funded in practice (can differ from its stated priorities). */
  funded_focus: string[];
  catholic_school_track_record?: string | null;
  giving_trend?: string | null;
  /** Announced changes: final round, new focus, bigger or smaller awards. */
  outlook?: string | null;
  as_of?: string | null;
  sources: string[];
}

/** The grant details a match carries so the results can show them (all optional: older results lack them). */
export type GrantDetails = Pick<
  GrantBase,
  | 'eligibility_notes'
  | 'deadline_notes'
  | 'geography'
  | 'religious_eligibility'
  | 'focus_areas'
  | 'typical_award'
  | 'last_verified'
  | 'confidence'
  | 'funder_intel'
  | 'applicants'
  | 'religious_eligibility_text'
> & {
  /** The grant's current status (CLOSED once it is retired), so results can tell. */
  status?: GrantStatus;
};

export interface Grant extends GrantBase {
  id: string;
  user_id: string;
  created_at: string;
}

export interface FoundationBase {
  foundation_name: string;
  application_cycle: string;
  focus_areas: string;
  location: string;
  contact: string;
  website: string;
  annual_giving: string;
  notes?: string | null;
}

export interface Foundation extends FoundationBase {
  id: string;
  user_id: string;
  created_at: string;
}

export interface GrantDatabaseUpload {
  total_grants: number;
  categories: Record<string, number>;
  foundations_count: number;
  upload_id: string;
}

// =============================================================================
// Organization profile (shared by matching and the writer)
// =============================================================================

export interface OrganizationProfile {
  id?: string | null;
  user_id: string;

  organization_name: string;
  /** "parish" | "school" | "both" */
  organization_type: string;
  diocese?: string | null;
  city: string;
  state: string;
  zip_code?: string | null;

  website_url?: string | null;
  school_website_url?: string | null;
  pastor_name?: string | null;
  principal_name?: string | null;
  staff_count?: number | null;
  student_count?: number | null;
  parish_size?: string | null;

  facility_needs: string[];
  program_needs: string[];
  security_concerns: string[];
  current_initiatives: string[];

  /** What the profile says: true yes, false no, null nobody has said. True is not proof: eligibility reads the applicant's confirmed tax status. */
  is_501c3: boolean | null;
  has_school: boolean;
  has_food_pantry: boolean;
  has_outreach_programs: boolean;
  annual_budget?: string | null;
  previous_grants: string[];
  questionnaire_answers: Array<Record<string, unknown>>;

  free_form_notes?: string | null;

  // Writer extension (GrantWriter PRD 4.1): one profile powers matching and drafting.
  voice_profile?: Record<string, unknown> | null;
  evidence: Array<Record<string, unknown>>;
  team_members: Array<Record<string, unknown>>;
  collaborations: Array<Record<string, unknown>>;
  validators: Array<Record<string, unknown>>;
  in_kind_resources: Array<Record<string, unknown>>;
  prior_grants_detail: Array<Record<string, unknown>>;
  financial_capacity?: string | null;

  sources: string[];
  confidence_score: number;
  last_updated?: string | null;
}

/** Fill every list/boolean default the Python model had, so partial objects are safe. */
export function normalizeProfile(input: Partial<OrganizationProfile> & { user_id: string }): OrganizationProfile {
  const list = <T>(v: T[] | undefined | null): T[] => (Array.isArray(v) ? v : []);
  return {
    id: input.id ?? null,
    user_id: input.user_id,
    organization_name: input.organization_name ?? '',
    organization_type: input.organization_type ?? 'parish',
    diocese: input.diocese ?? null,
    city: input.city ?? '',
    state: input.state ?? '',
    zip_code: input.zip_code ?? null,
    website_url: input.website_url ?? null,
    school_website_url: input.school_website_url ?? null,
    pastor_name: input.pastor_name ?? null,
    principal_name: input.principal_name ?? null,
    staff_count: input.staff_count ?? null,
    student_count: input.student_count ?? null,
    parish_size: input.parish_size ?? null,
    facility_needs: list(input.facility_needs),
    program_needs: list(input.program_needs),
    security_concerns: list(input.security_concerns),
    current_initiatives: list(input.current_initiatives),
    is_501c3: typeof input.is_501c3 === 'boolean' ? input.is_501c3 : null,
    has_school: input.has_school ?? false,
    has_food_pantry: input.has_food_pantry ?? false,
    has_outreach_programs: input.has_outreach_programs ?? false,
    annual_budget: input.annual_budget ?? null,
    previous_grants: list(input.previous_grants),
    questionnaire_answers: list(input.questionnaire_answers),
    free_form_notes: input.free_form_notes ?? null,
    voice_profile: input.voice_profile ?? null,
    evidence: list(input.evidence),
    team_members: list(input.team_members),
    collaborations: list(input.collaborations),
    validators: list(input.validators),
    in_kind_resources: list(input.in_kind_resources),
    prior_grants_detail: list(input.prior_grants_detail),
    financial_capacity: input.financial_capacity ?? null,
    sources: list(input.sources),
    confidence_score: typeof input.confidence_score === 'number' ? input.confidence_score : 0,
    last_updated: input.last_updated ?? null,
  };
}

// =============================================================================
// Matching
// =============================================================================

/** The parts of the first scoring method (before the fit index). Read from older saved results, never written. */
export interface MatchScoreBreakdown {
  eligibility_fit: number; // 40% weight
  need_alignment: number; // 30%
  capacity_signals: number; // 15%
  timing: number; // 10%
  completeness: number; // 5%
}

export type FitCriterionId = 'project_priorities' | 'comparable_awards' | 'evidence_outcomes' | 'readiness' | 'timeline_effort';

/** The fit index's parts: Claude rates each criterion, code does the arithmetic (services/fitIndex.ts). */
export interface FitBreakdown {
  /** 0-100, or null when there was too little to tell. */
  criteria: Record<FitCriterionId, number | null>;
  /** Share of the total weight that could be rated, 0-100. */
  coverage: number;
}

/** Short fingerprints of what a match was based on, so a later change can be noticed. */
export interface MatchBasis {
  grant: string;
  profile: string;
  applicants: string;
}

export interface GrantMatch extends GrantDetails {
  grant_id: string;
  grant_name: string;
  funder: string;
  amount: string;
  deadline: string;
  url: string;
  contact: string;
  category: GrantCategory;
  geo_qualified: GeoQualified;
  /** The fit index, 0-100: how well it lines up, not the odds of winning. Null when not assessed or not eligible. */
  score: number | null;
  score_tier: MatchScoreTier;
  /** Set for matches scored with the fit index. */
  fit?: FitBreakdown | null;
  /** Only on results saved before the fit index. */
  score_breakdown?: MatchScoreBreakdown | null;
  explanation: string;
  evidence: string[];
  is_shortlisted: boolean;
  /** Set when results are read and the grant is no longer in the person's database (retired or deleted). */
  grant_removed?: boolean;
  /** Set when results are read and the grant's current record rules it out (closed, excluded, deadline passed): the score it had when it was matched. */
  score_before?: number | null;
  basis?: MatchBasis | null;
  /** Worked out when results are read, never stored: the rules' decision for the best applicant today. */
  eligibility?: EligibilityDecision | null;
  /** Worked out when results are read: something this match was based on has changed since. */
  stale?: boolean;
  stale_reason?: string | null;
}

export interface MatchResults {
  session_id: string;
  user_id: string;
  profile_id: string;
  total_grants_evaluated: number;
  matches: GrantMatch[];
  excellent_matches: number;
  good_matches: number;
  possible_matches: number;
  weak_matches: number;
  not_eligible: number;
  /** Not assessed: in no other count, and never a top pick. */
  unscored_matches?: number;
  /** Worked out when results are read: how many matches are in each lane, out of date, or missing because the grant came later. */
  lanes?: Record<OpportunityLane, number>;
  stale_matches?: number;
  grants_added_since?: number;
  created_at: string;
  expires_at: string;
}

// =============================================================================
// AI processing
// =============================================================================

export interface WebsiteScanResult {
  organization_basics: Record<string, unknown>;
  leadership: Record<string, unknown>;
  school_info: Record<string, unknown> | null;
  facilities: string[];
  current_initiatives: string[];
  extracted_text_length: number;
}

export interface QuestionnaireQuestion {
  id: number;
  question: string;
  /** "text" | "boolean" | "select" | "multiselect" */
  question_type: string;
  options?: string[] | null;
  required: boolean;
  grant_relevance: string[];
}

export interface Questionnaire {
  questions: QuestionnaireQuestion[];
  total_questions: number;
}

export interface QuestionnaireAnswer {
  question_id: number;
  answer: unknown;
  /** The question text the person saw, when the website sends it (wins over the id lookup). */
  question?: string | null;
}

export interface DocumentExtractionResult {
  document_id: string;
  filename: string;
  extracted_text_length: number;
  facility_needs: string[];
  program_needs: string[];
  security_concerns: string[];
  other_signals: string[];
  /** Citable facts stated in the document (at most 15); also saved as profile evidence for the writer. */
  key_facts?: string[];
  /** Older facts removed because the profile was full; absent when none were. */
  evidence_dropped?: number;
}

export interface DiscoveryResult {
  source: DiscoverySource;
  found: number;
  added: number;
  duplicates: number;
  total_grants: number;
  notes: string[];
  /** Records already known that were refreshed in place. */
  updated?: number;
  /** Starter database only: records retired (no longer offered). */
  retired?: number;
  /** Grants.gov and web search: how many were confirmed on the official source, and how many are leads still to check. */
  confirmed?: number;
  unconfirmed?: number;
}

// =============================================================================
// GrantWriter
// =============================================================================

/**
 * export: the final submission package was downloaded and nothing has changed since (a working
 * draft never sets it). submitted: a person sent it themselves and recorded that here.
 */
export type ApplicationStatus = 'analysis' | 'intake' | 'drafting' | 'review' | 'export' | 'submitted';

/** A person's final approval of the whole package. It counts only while nothing has changed since (`fingerprint`). */
export interface PackageApproval {
  approved_at: string;
  /** Who approved, as a role ("Principal"), never a name. */
  approved_by_role: string | null;
  fingerprint: string;
}

/** What the person recorded after sending the application themselves (the app never submits). */
export interface SubmissionRecord {
  submitted_on: string;
  /** The amount asked for, in whole cents; null when not recorded. */
  amount_cents: number | null;
  /** Confirmation number, or how the receipt was kept. */
  receipt: string | null;
  recorded_at: string;
  /** The final checks passed and the approval was current when this was recorded. */
  package_approved: boolean;
}

export interface Application {
  id: string;
  user_id: string;
  grant_id: string;
  grant_name: string;
  funder: string;
  status: ApplicationStatus;
  strategy?: string | null;
  strategy_confirmed: boolean;
  deadline?: string | null;
  urgent: boolean;
  correlation_id: string;
  created_at: string;
  updated_at: string;
  /** Absent on applications saved before these existed. */
  approval?: PackageApproval | null;
  package_exported_at?: string | null;
  submission?: SubmissionRecord | null;
}

export interface RubricCriterion {
  id: string;
  name: string;
  description: string;
  weight?: number | null;
}

export interface RequiredSection {
  id: string;
  title: string;
  prompt: string;
  word_limit?: number | null;
  char_limit?: number | null;
  notes: string;
}

export interface GrantSpec {
  grant_id: string;
  required_sections: RequiredSection[];
  format_constraints: string[];
  deliverables: string[];
  rubric: RubricCriterion[];
  /** "explicit" | "inferred" */
  rubric_source: string;
  funder_language_cues: string[];
  funder_priorities: string[];
  guidelines_text?: string | null;
  enriched_at?: string | null;
}

export interface FitEntry {
  criterion_id: string;
  criterion_name: string;
  /** "strong" | "partial" | "weak" | "missing" */
  rating: string;
  evidence: string[];
  missing?: string | null;
}

export type GapStatus = 'open' | 'routed' | 'answered' | 'confirmed_gap' | 'waived';

export interface Gap {
  id: string;
  application_id: string;
  criterion_ref: string;
  description: string;
  /** "high" blocks drafting until resolved or waived */
  severity: string;
  suggested_owner_role: string;
  status: GapStatus;
  answer?: string | null;
}

export interface FitAnalysis {
  application_id: string;
  fit_map: FitEntry[];
  strength_leads: string[];
  honesty_ledger: string[];
  recommended_strategy: string;
  generated_at: string;
}

export interface IntakeRequest {
  id: string;
  application_id: string;
  stakeholder_role: string;
  gap_ids: string[];
  framing: string;
  questions: string[];
  expected_format: string;
  suggested_deadline?: string | null;
  email_packet: string;
  /** draft | sent | answered | confirmed_gap */
  status: string;
  response?: string | null;
}

/**
 * supported: the cited facts exist now and hold every figure in the claim (checked in code).
 * needs_review: the sentence or a cited fact changed, or code can't tell that the fact says this.
 * unsupported: no fact backs it, a figure is not in the cited facts, or a person marked it wrong.
 * confirmed_by_person: a person said it is true (decided_at).
 */
export type ClaimState = 'supported' | 'needs_review' | 'unsupported' | 'confirmed_by_person';

/** One factual statement in a section. `state`, `flagged`, `reason` and `evidence` are worked out on every read (services/claims.ts). */
export interface ClaimFlag {
  claim: string;
  criterion_ref?: string | null;
  /** The cited facts in words, for reading. Never proof of anything. */
  evidence_ref?: string | null;
  /** True unless supported or confirmed by a person. */
  flagged: boolean;
  reason?: string | null;
  /** The rest is absent on claims saved by an older version. */
  id?: string;
  state?: ClaimState;
  /** The sentence of the section that makes the claim, word for word; null when it isn't in the text. */
  sentence?: string | null;
  /** Ids from the evidence list (services/facts.ts). */
  evidence_ids?: string[];
  /** The cited facts as they read when they were cited. */
  evidence?: Array<{ id: string; label: string; text: string }>;
  /** Ids Claude cited that were never on the evidence list. */
  unknown_refs?: string[];
  /** The sentence changed after the claim was checked. */
  stale?: boolean;
  /** What a person decided, and when. */
  decision?: 'confirmed' | 'wrong' | null;
  decided_at?: string | null;
}

/** When a section's claims were last compared with its text. Any text change makes it stale. */
export interface ClaimsReview {
  status: 'current' | 'stale';
  at: string;
  /** draft: with the draft itself; check: "Check claims again"; person: read by hand. */
  by: 'draft' | 'check' | 'person';
  text_hash: string;
}

/** A number or amount in the text that no claim covers. */
export interface UncoveredFigure {
  figure: string;
  sentence: string;
}

/** What the website shows for a section's claims (worked out on every read, never stored). */
export interface ClaimCheckView {
  current: boolean;
  checked_at: string | null;
  checked_by: ClaimsReview['by'] | null;
  /** Send it back when marking the section as read, so a stale tab can't approve text it never showed. */
  text_hash: string;
  open: number;
  uncovered: UncoveredFigure[];
  /** One plain sentence: what is left to check, or that nothing is. */
  message: string;
}

export interface SectionDraft {
  id: string;
  application_id: string;
  section_id: string;
  title: string;
  current_draft: string;
  versions: string[];
  claims: ClaimFlag[];
  word_count: number;
  char_count: number;
  over_limit: boolean;
  banned_phrase_hits: string[];
  compliance_notes: string[];
  /** When the text last changed (absent on older drafts). */
  text_updated_at?: string | null;
  claims_review?: ClaimsReview | null;
  /** Only in answers to the website. */
  claim_check?: ClaimCheckView;
}

export interface CriterionScore {
  criterion_id: string;
  criterion_name: string;
  score: number;
  weight?: number | null;
  commentary: string;
}

export interface Scorecard {
  application_id: string;
  per_criterion: CriterionScore[];
  overall_score: number;
  top_fix: string;
  ranked_fixes: string[];
  compliance_results: Array<Record<string, unknown>>;
  generated_at: string;
  /** Said on screen when part of the draft did not fit in the review. */
  note?: string | null;
}

export type WriterExportFormat = 'docx' | 'md' | 'txt' | 'form_map';
/** draft: always allowed, labeled as a working draft. submission: only when every final check passes. */
export type WriterExportKind = 'draft' | 'submission';

/** One line of an application's budget, in whole cents. */
export interface BudgetLine {
  id: string;
  description: string;
  requested_cents: number;
  match_cents: number;
  /** Other money already committed to this line that isn't match. */
  other_cents: number;
  note: string | null;
}

/** Stored at writer/{user}/apps/{app}/budget. Totals and checks are worked out on read (services/budget.ts). */
export interface ApplicationBudget {
  application_id: string;
  version: number;
  lines: BudgetLine[];
  /** The most the funder gives, when it says. */
  request_cap_cents: number | null;
  /** Required match in hundredths of a percent (2500 = 25%), and what it is a percent of. */
  match_rate_bps: number | null;
  match_basis: 'request' | 'total';
  /** What the whole project costs, as the person states it elsewhere; the lines must add up to it. */
  stated_total_cents: number | null;
  updated_at: string;
}

export interface BudgetView extends ApplicationBudget {
  totals: { requested_cents: number; match_cents: number; other_cents: number; total_cents: number };
  match_required_cents: number | null;
  /** Plain sentences; empty when the budget adds up. */
  problems: string[];
}

export type AttachmentStatus = 'needed' | 'ready' | 'not_applicable';

/** One document to send with the application. The app keeps no files, only where each one is. */
export interface AttachmentItem {
  id: string;
  name: string;
  /** requirements: from the grant requirements; added: by the person. */
  source: 'requirements' | 'added';
  status: AttachmentStatus;
  /** Where the document is kept ("Office drive, Grants folder"). */
  location: string | null;
  expires_on: string | null;
  note: string | null;
  /** The current requirements no longer ask for it. */
  no_longer_required: boolean;
  /** Raised on every change to this item; send it back when saving. */
  version: number;
}

/** Stored at writer/{user}/apps/{app}/attachments: only what a person set. The full list adds what the requirements ask for. */
export interface AttachmentsRecord {
  application_id: string;
  items: AttachmentItem[];
  updated_at: string;
}

export interface PreflightCheck {
  id: string;
  title: string;
  passed: boolean;
  /** One plain sentence. */
  message: string;
  /** Each thing to fix, when there is more than one. */
  details: string[];
  /** Where on the writer page to fix it (an element id), and the button's words. */
  fix: { anchor: string; label: string } | null;
}

/** GET /api/writer/applications/:id/preflight */
export interface Preflight {
  /** Every check passes, approval included. */
  ready: boolean;
  /** Everything but the approval passes, so a person can approve. */
  can_approve: boolean;
  checks: PreflightCheck[];
  approval: { approved_at: string; approved_by_role: string | null; current: boolean } | null;
  /** What was looked at. Send it back when approving, so a stale tab can't approve something else. */
  fingerprint: string;
  as_of: string;
}

// =============================================================================
// Funder history (what a grantor has actually funded; one record per grant)
// =============================================================================

export interface FunderPriority {
  priority: string;
  /** Where the material shows it. */
  evidence: string;
}

export interface FunderGivingPatterns {
  typical_range: string;
  median_award: string | null;
  grants_per_year: string | null;
  geography: string;
  recipient_types: string[];
}

/** A grant the material says this funder made. Never invented: entries without a recipient are dropped. */
export interface ComparableGrant {
  /** As written in the source material. */
  recipient: string;
  year: string | null;
  amount: string | null;
  purpose: string;
  why_comparable: string;
  /** The recipient appears word for word in the material (otherwise shown flagged and left out of drafting). */
  verified: boolean;
}

export interface AskRecommendation {
  range: string;
  /** Cites the comparable grants. */
  rationale: string;
}

/** Built by funder_profile_v1 from pasted notes, uploaded files, web research and the grant record. */
export interface FunderProfile {
  summary: string;
  priorities: FunderPriority[];
  giving_patterns: FunderGivingPatterns;
  comparable_grants: ComparableGrant[];
  exclusions: string[];
  process_requirements: string[];
  ask_recommendation: AskRecommendation | null;
  language_cues: string[];
  /** Concrete recommendations for framing this application to match the funder's history. */
  positioning: string[];
  /** What the material doesn't show. */
  unknowns: string[];
  /** "pasted notes", file names, URLs. */
  sources: string[];
  generated_at: string;
}

export interface FunderSourceFile {
  name: string;
  chars: number;
  /** The file's text (kept for rebuilding; never sent back to the website). */
  text: string;
  added_at: string;
}

/** Stored per user per grant at writer/{user}/funder/{grant_id}, reused by any application to that grant. */
export interface FunderRecord {
  grant_id: string;
  /** What the person pasted (capped). */
  notes_text: string;
  source_files: FunderSourceFile[];
  /** Web research findings with source URLs (funder_research_v1). */
  research_notes: string;
  research_sources: string[];
  researched_at: string | null;
  profile: FunderProfile | null;
  /** When the notes, files or research last changed (a profile built before this is out of date). */
  material_updated_at: string | null;
  updated_at: string;
}

/** What the website gets (GET application state `funder_profile`): the record without the big texts. */
export interface FunderRecordView {
  grant_id: string;
  notes_text: string;
  source_files: Array<{ name: string; chars: number; added_at: string }>;
  /** Length of the saved web research findings. */
  research_chars: number;
  research_sources: string[];
  researched_at: string | null;
  profile: FunderProfile | null;
  /** The notes, files or research changed after the profile was built. */
  profile_outdated: boolean;
  material_updated_at: string | null;
  updated_at: string;
}

/** One logged Claude call (PRD Section 8). */
export interface AICallLog {
  correlation_id: string;
  application_id?: string | null;
  job_id?: string | null;
  /** extract | map | route | draft | score | refine | enforce | scan | questionnaire | documents | match | discovery */
  stage: string;
  prompt_id: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  web_searches: number;
  latency_ms: number;
  cost_estimate_usd: number;
  /** ok | error */
  status: string;
  stop_reason?: string | null;
  error?: string | null;
  timestamp: string;
}

// =============================================================================
// Eligibility decisions (services/eligibility.ts): rules in code, separate from fit
// =============================================================================

export type RuleOutcome = 'pass' | 'conditional' | 'unknown' | 'fail';

export type EligibilityRuleId =
  | 'religious_eligibility'
  | 'applicant_type'
  | 'geography'
  | 'tax_status'
  | 'program_status'
  | 'deadline'
  | 'invitation'
  | 'use_of_funds'
  | 'match_funds'
  | 'source_freshness';

export interface RuleCheck {
  rule: EligibilityRuleId;
  outcome: RuleOutcome;
  /** One plain sentence a school principal understands. */
  reason: string;
  /** The grant words or field the rule read, and where they came from. */
  evidence?: { text: string; source_url: string | null } | null;
  /** conditional/unknown: the precise thing to do to resolve it. */
  task?: string | null;
}

/**
 * pursue: every rule passes (or is conditional with a clear task). verify: something is unknown.
 * watch: may apply, but the window isn't open or no date is posted. not_eligible: a rule fails.
 */
export type OpportunityLane = 'pursue' | 'verify' | 'watch' | 'not_eligible';

export interface EligibilityDecision {
  grant_id: string;
  applicant_id: string;
  applicant_name: string;
  project_id: string | null;
  outcome: RuleOutcome;
  lane: OpportunityLane;
  /** Who submits, in words: "The parish applies", "Your teachers apply individually", "The diocese applies". */
  route: string;
  rules: RuleCheck[];
  as_of: string;
  engine_version: string;
}
