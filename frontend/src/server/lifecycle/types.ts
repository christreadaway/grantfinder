/**
 * The grant lifecycle: applicants, projects, pursuits, tasks, correspondence and awards.
 *
 * These records sit beside the existing single sources of truth and never copy them: facts about
 * the organization stay on the profile (repo.ts), grants stay in the grant list, and writing stays
 * in the writer. Lifecycle records point at those by id.
 *
 * Rules every record follows:
 * - money is whole cents (integers, USD); dates are YYYY-MM-DD; timestamps are ISO-8601 UTC
 * - an unknown is null (or 'unknown'), never a guessed value or false
 * - `version` goes up by one on every save; a PUT may send the version it read, and gets a 409
 *   when someone saved in between
 * - `history` is append-only and never trimmed
 * - nothing here ever sends a message, submits anything, or accepts terms
 */

export const LIFECYCLE_SCHEMA = 1;

export interface HistoryEntry {
  at: string;
  /** Plain words: "Stage changed from preparing to submitted". */
  what: string;
}

export interface BaseRecord {
  id: string;
  schema: number;
  version: number;
  created_at: string;
  updated_at: string;
  history: HistoryEntry[];
}

// ---------------------------------------------------------------------------
// Applicants: the legal entities that can apply (the facts eligibility rules read)
// ---------------------------------------------------------------------------

export type ApplicantKind = 'parish' | 'school' | 'diocese' | 'nonprofit';
/** unknown: nobody has confirmed it (never assumed to be 501(c)(3)). */
export type TaxStatus = 'unknown' | '501c3_own' | '501c3_group_exemption' | 'fiscal_sponsor' | 'not_exempt';

export interface Applicant extends BaseRecord {
  name: string;
  kind: ApplicantKind;
  tax_status: TaxStatus;
  /** How the tax status was confirmed (never an EIN or an account number). */
  tax_status_basis: string | null;
  fiscal_sponsor: string | null;
  city: string | null;
  /** Two-letter code. */
  state: string | null;
  county: string | null;
  /** Counties served beyond the home county. */
  service_counties: string[];
  diocese: string | null;
  /** Can sign and submit for this entity (a role, e.g. "Pastor", not a person's name). */
  signer_role: string | null;
  /** SAM.gov registration, needed for federal grants. */
  sam_registered: 'yes' | 'no' | 'unknown';
  notes: string | null;
  /** True for a stand-in built from the organization profile until the person saves a real one. */
  derived?: boolean;
}

// ---------------------------------------------------------------------------
// Projects: what the money is for
// ---------------------------------------------------------------------------

export type ProjectPurpose = 'secular' | 'religious' | 'mixed' | 'unknown';
export type ProjectReadiness = 'idea' | 'defined' | 'approved' | 'ready';

export interface CommittedFunding {
  id: string;
  source: string;
  amount_cents: number;
  /** committed: promised or in hand; requested: asked for, not promised (never counted as funding). */
  status: 'committed' | 'requested';
  /** Can be used as matching funds. */
  counts_as_match: boolean;
  /** The award record this line is the same money as; the award is then what gets counted. */
  award_id?: string | null;
}

export interface Project extends BaseRecord {
  name: string;
  applicant_id: string | null;
  description: string;
  /** Grant tags (GrantBase.funds_for vocabulary), used to line projects up with grants. */
  tags: string[];
  purpose: ProjectPurpose;
  beneficiaries: string | null;
  /** The need, and how results will be measured. */
  need: string | null;
  outcomes: string | null;
  total_cost_cents: number | null;
  committed: CommittedFunding[];
  start_date: string | null;
  end_date: string | null;
  readiness: ProjectReadiness;
  /** A role, not a person's name. */
  owner_role: string | null;
  status: 'active' | 'funded' | 'on_hold' | 'archived';
  notes: string | null;
}

// ---------------------------------------------------------------------------
// Pursuits: one grant cycle + one applicant + one project
// ---------------------------------------------------------------------------

export type PursuitStage =
  | 'lead'
  | 'qualifying'
  | 'selected'
  | 'preparing'
  | 'internal_review'
  | 'ready'
  | 'submitted'
  | 'awarded'
  | 'declined'
  | 'withdrawn'
  | 'lapsed'
  | 'passed';

export interface Pursuit extends BaseRecord {
  /** grant + cycle + applicant + project; unique (a second create returns the first). */
  key: string;
  grant_id: string;
  /** Copied when created, so the record still reads after a grant is retired. */
  grant_name: string;
  funder: string;
  /** "2027-01-15" for a dated cycle, "2027" for an annual one, "rolling", or "unscheduled". */
  cycle: string;
  applicant_id: string | null;
  project_id: string | null;
  application_id: string | null;
  award_id: string | null;
  stage: PursuitStage;
  /** Why it was passed, declined, withdrawn... in the person's words. */
  reason: string | null;
  owner_role: string | null;
  priority: 'high' | 'normal' | 'low';
  /** Staff hours, the person's own estimate. */
  hours_estimate: number | null;
  requested_cents: number | null;
  submitted_on: string | null;
  /** Portal confirmation number or how the receipt was recorded. */
  submission_receipt: string | null;
  decision_on: string | null;
  next_step: string | null;
  next_step_due: string | null;
  notes: string | null;
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export type LinkKind = 'grant' | 'pursuit' | 'application' | 'project' | 'correspondence' | 'award' | 'report';

export interface Task extends BaseRecord {
  title: string;
  detail: string | null;
  due_date: string | null;
  owner_role: string | null;
  status: 'open' | 'done' | 'dropped';
  done_at: string | null;
  link_kind: LinkKind | null;
  link_id: string | null;
  /** Set on tasks the app made (e.g. "correspondence:abc:q1"): creating it again returns the first. */
  origin_key: string | null;
}

// ---------------------------------------------------------------------------
// Correspondence
// ---------------------------------------------------------------------------

export type CorrespondenceCategory =
  | 'inquiry'
  | 'invitation'
  | 'loi_feedback'
  | 'clarification'
  | 'budget_revision'
  | 'interview_or_visit'
  | 'award_notice'
  | 'denial'
  | 'payment_issue'
  | 'amendment'
  | 'progress_report'
  | 'final_report'
  | 'renewal'
  | 'other';

export type CorrespondenceStatus = 'new' | 'triaged' | 'draft' | 'awaiting_information' | 'approved' | 'sent' | 'closed';

/** A question, request or obligation in a funder's message, with the words it came from. */
export interface MessageItem {
  id: string;
  kind: 'question' | 'request' | 'obligation' | 'deadline';
  text: string;
  /** Word for word from the message; checked in code. */
  quote: string;
  due_date: string | null;
  owner_role: string | null;
  /** The person's answer, or null while it is open. */
  answer: string | null;
  status: 'open' | 'answered' | 'not_applicable';
  task_id: string | null;
}

/** A factual statement in a draft and what backs it. */
export interface DraftClaim {
  id: string;
  text: string;
  /** Ids from the evidence list the draft was given; empty = unsupported. */
  evidence_ids: string[];
  supported: boolean;
  /** commitment: promises the organization to do, spend or accept something. */
  kind: 'fact' | 'commitment';
  /** The person confirmed it is true (or accepts the commitment). */
  confirmed: boolean;
}

export interface ResponseDraft {
  id: string;
  created_at: string;
  /** ai: written by Claude; manual: typed by the person. */
  origin: 'ai' | 'manual';
  body: string;
  claims: DraftClaim[];
  /** Questions the draft couldn't answer from the record. */
  unanswered: string[];
  approved_at: string | null;
  /** What the claims' evidence ids point at, as it read when the draft was written (cited items only). */
  evidence?: DraftEvidence[];
  /** Earlier texts of this draft, oldest first, kept each time it is edited. */
  versions?: Array<{ saved_at: string; body: string }>;
}

/** One numbered item from the record that a draft was allowed to rely on. */
export interface DraftEvidence {
  id: string;
  /** Where it came from, in words: "Your answer", "Application draft: Budget". */
  source: string;
  text: string;
  /** What it is, for the engine: "answer:{item id}", "message:{item id}", "application", "award"... */
  ref: string;
}

export interface Correspondence extends BaseRecord {
  direction: 'incoming' | 'outgoing';
  funder: string;
  subject: string;
  /** Who it is from or to, as the person wrote it. */
  counterpart: string | null;
  message_date: string | null;
  /** The original message, never changed after it is saved. */
  body: string;
  attachments: Array<{ name: string; chars: number; text: string }>;
  category: CorrespondenceCategory;
  status: CorrespondenceStatus;
  response_due: string | null;
  owner_role: string | null;
  grant_id: string | null;
  pursuit_id: string | null;
  application_id: string | null;
  award_id: string | null;
  /** The message this one answers. */
  reply_to_id: string | null;
  items: MessageItem[];
  drafts: ResponseDraft[];
  sent_on: string | null;
  sent_note: string | null;
  /** Fields the person set by hand; reading the message with AI never changes them. */
  hand_set?: Array<'category' | 'response_due'>;
}

// ---------------------------------------------------------------------------
// Awards
// ---------------------------------------------------------------------------

export type AwardStatus = 'pending' | 'conditional' | 'active' | 'reporting' | 'closed' | 'declined' | 'terminated';

export interface AwardPayment {
  id: string;
  label: string;
  expected_cents: number;
  expected_on: string | null;
  received_cents: number | null;
  received_on: string | null;
  condition: string | null;
}

export interface AwardBudgetLine {
  id: string;
  category: string;
  /** Funder-approved amount for the category. */
  approved_cents: number;
  /** Why spending differs from the approved amount, in the person's words. Reports explain a difference only from this. */
  variance_reason?: string | null;
}

export interface AwardExpense {
  id: string;
  spent_on: string;
  /** Aggregate description only: no student, donor or employee names. */
  description: string;
  budget_line_id: string | null;
  amount_cents: number;
  /** grant: paid from the award; match: counts toward matching funds. */
  fund: 'grant' | 'match';
  /** Where the proof is kept. */
  proof: string | null;
  reconciled: boolean;
}

export interface AwardMetric {
  id: string;
  name: string;
  /** What the application promised. */
  target: string | null;
  /** What was measured, with where it came from. Never filled in by AI. */
  actual: string | null;
  source: string | null;
}

export interface AwardReport {
  id: string;
  kind: 'progress' | 'financial' | 'final' | 'other';
  title: string;
  due_date: string | null;
  requirements: string | null;
  status: 'not_started' | 'drafting' | 'approved' | 'submitted';
  draft: string | null;
  claims: DraftClaim[];
  approved_at: string | null;
  submitted_on: string | null;
  receipt: string | null;
}

export interface AwardAmendment {
  id: string;
  requested_on: string | null;
  description: string;
  status: 'requested' | 'approved' | 'denied';
  decided_on: string | null;
  /** Applied when approved; the earlier terms are kept in `previous`. */
  changes: Partial<Pick<Award, 'awarded_cents' | 'term_start' | 'term_end' | 'purpose' | 'budget'>>;
  previous: AwardAmendment['changes'] | null;
}

export interface Award extends BaseRecord {
  title: string;
  funder: string;
  /** The funder's award or agreement number, when it has one. */
  external_id: string | null;
  grant_id: string | null;
  pursuit_id: string | null;
  application_id: string | null;
  applicant_id: string | null;
  project_id: string | null;
  /** The award this one renews. */
  renews_id: string | null;
  status: AwardStatus;
  requested_cents: number | null;
  awarded_cents: number | null;
  match_required_cents: number | null;
  decision_on: string | null;
  term_start: string | null;
  term_end: string | null;
  /** What the money may be used for, in the funder's words where possible. */
  purpose: string | null;
  conditions: Array<{ id: string; text: string; met: boolean }>;
  owner_role: string | null;
  budget: AwardBudgetLine[];
  payments: AwardPayment[];
  expenses: AwardExpense[];
  metrics: AwardMetric[];
  reports: AwardReport[];
  amendments: AwardAmendment[];
  renewal_on: string | null;
  closed_on: string | null;
  /** How this record got here: "typed in", "award letter", "spreadsheet: grants.xlsx row 4". */
  source_note: string | null;
  notes: string | null;
}

/** Worked out in code on every read, never stored. Each number says what it is; none stands in for another. */
export interface AwardTotals {
  awarded_cents: number | null;
  received_cents: number;
  /** Payments due by today and not received. */
  overdue_cents: number;
  /** Grant-fund expenses. */
  spent_cents: number;
  /** awarded - spent (null when the award amount is unknown). */
  remaining_cents: number | null;
  /** received - spent: negative means spending is ahead of the cash received. */
  cash_on_hand_cents: number;
  match_required_cents: number | null;
  match_recorded_cents: number;
  by_line: Array<{ budget_line_id: string | null; category: string; approved_cents: number | null; spent_cents: number; variance_cents: number | null }>;
  /** Plain-word problems: overspent line, expense outside the term, unreconciled items... */
  warnings: string[];
}

export interface AwardView extends Award {
  totals: AwardTotals;
}
