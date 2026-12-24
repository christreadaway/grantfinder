/**
 * Checking the records in a backup file. The file may have been edited or made up, so every record is
 * read as data: wrong shapes are refused one by one with a plain reason, and any user id inside is
 * replaced with the signed-in person's. Each check answers the record to save, or throws a 422.
 */
import { HttpError } from '../errors';
import { parseFunderIntel } from '../grantDetails';
import { parseProfileBody } from '../routes/profile';
import { cleanUrl } from '../services/discovery';
import { isMatchSessionId } from '../services/ai';
import { changeAttachment, MAX_ATTACHMENTS } from '../services/attachments';
import { parseBudget } from '../services/budget';
import {
  APPLICANT_TYPES, GEO_QUALIFIED_VALUES, GRANT_CATEGORIES, GRANT_STATUSES,
  type Application, type AttachmentItem, type Foundation, type Grant, type MatchResults, type OrganizationProfile, type PackageApproval, type SubmissionRecord,
} from '../types';
import { dateValue, isObject, type Body } from './fields';
import { REPORT_KINDS } from './awardFields';
import { approvalBlockers as reportBlockers } from './awardReport';
import { assertSound } from './awardRules';
import { approvalBlockers, CATEGORIES, ITEM_KINDS, ITEM_STATUSES } from './correspondence';
import { claimsForUncovered } from './correspondenceClaims';
import { sentencesOf } from './correspondenceText';
import { MAX_CENTS } from './money';
import { cycleField, PURSUIT_DEFAULTS, pursuitFields, pursuitKey } from './pursuits';
import { PROJECT_DEFAULTS, projectFields } from './projects';
import { refuseSensitive } from './sensitive';
import { TASK_DEFAULTS, taskFields } from './tasks';
import { LIFECYCLE_SCHEMA, type Applicant, type Award, type AwardReport, type BaseRecord, type Correspondence, type Project, type Pursuit, type Task } from './types';
import { APPLICANT_DEFAULTS, applicantFields } from './workspaceApplicants';

const wrong = (message: string) => new HttpError(422, message);
export const ID_RE = /^[A-Za-z0-9_@-][A-Za-z0-9_.@-]{0,199}$/;

export function recordId(raw: Body): string {
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) throw wrong('it has no usable id.');
  return raw.id;
}

const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
const timeOr = (value: unknown, fallback: string) => (isTime(value) ? value : fallback);

function words(raw: Body, field: string, required = false): string {
  const value = raw[field];
  if (typeof value === 'string' && (value.trim() || !required)) return value;
  if ((value === undefined || value === null) && !required) return '';
  throw wrong(`"${field}" ${required ? 'is missing or not text' : 'is not text'}.`);
}

function oneOf<T extends string>(raw: Body, field: string, choices: readonly T[]): T {
  if (!(choices as readonly unknown[]).includes(raw[field])) throw wrong(`"${field}" is not a value GrantFinder knows.`);
  return raw[field] as T;
}

/** A saved link, unless it could run something. */
const safeLink = (value: string) => (/^\s*(?:javascript|data|vbscript|file):/i.test(value) ? '' : value);

function base(raw: Body): BaseRecord {
  const now = new Date().toISOString();
  const version = raw.version;
  return {
    id: recordId(raw),
    schema: LIFECYCLE_SCHEMA,
    version: typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : 1,
    created_at: timeOr(raw.created_at, now),
    updated_at: timeOr(raw.updated_at, now),
    history: (Array.isArray(raw.history) ? raw.history : []).filter(isObject).filter((line) => isTime(line.at) && typeof line.what === 'string').map((line) => ({ at: line.at as string, what: line.what as string })),
  };
}

/** Fields a newer edition added travel along untouched; bookkeeping and ownership never do. */
const extras = (raw: Body): Body => Object.fromEntries(Object.entries(raw).filter(([field]) => !['user_id', 'derived', '__proto__'].includes(field)));

export function applicant(raw: Body): Applicant {
  const fields = applicantFields(raw);
  if (!fields.name || !fields.kind) throw wrong('it has no name or kind.');
  return { ...APPLICANT_DEFAULTS, ...extras(raw), ...fields, name: fields.name, kind: fields.kind, ...base(raw) };
}

export function project(raw: Body): Project {
  const fields = projectFields(raw);
  if (!fields.name) throw wrong('it has no name.');
  return { ...PROJECT_DEFAULTS, ...extras(raw), ...fields, name: fields.name, ...base(raw) };
}

export function pursuit(raw: Body): Pursuit {
  const record: Pursuit = {
    ...PURSUIT_DEFAULTS,
    ...extras(raw),
    ...pursuitFields(raw),
    grant_id: words(raw, 'grant_id', true),
    grant_name: words(raw, 'grant_name', true),
    funder: words(raw, 'funder'),
    cycle: cycleField(raw) ?? 'unscheduled',
    key: '',
    ...base(raw),
  };
  return { ...record, key: pursuitKey(record) };
}

export function task(raw: Body): Task {
  const fields = taskFields(raw);
  if (!fields.title) throw wrong('it has no title.');
  return {
    ...TASK_DEFAULTS,
    ...extras(raw),
    ...fields,
    title: fields.title,
    done_at: isTime(raw.done_at) ? raw.done_at : null,
    origin_key: typeof raw.origin_key === 'string' && raw.origin_key ? raw.origin_key : null,
    ...base(raw),
  };
}

const DATE_FIELD_RE = /(?:_on|_date|_due|^term_start|^term_end)$/;

/** Every "_cents" is whole cents, every date a real date, however deep. */
function assertValues(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(assertValues);
  if (!isObject(value)) return;
  for (const [field, item] of Object.entries(value)) {
    if (field.endsWith('_cents') && item !== null && !(typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 && item <= MAX_CENTS)) throw wrong(`"${field}" is not a whole number of cents.`);
    if (DATE_FIELD_RE.test(field)) dateValue(item, field);
    assertValues(item);
  }
}

/** Lists of objects a screen loops over: missing is empty, anything else is refused. */
function objectLists(raw: Body, fields: string[]): Body {
  return Object.fromEntries(
    fields.map((field) => {
      const value = raw[field] ?? [];
      if (!Array.isArray(value) || !value.every(isObject)) throw wrong(`"${field}" is not a list of entries.`);
      return [field, value];
    }),
  );
}

const nulls = (raw: Body, fields: string[]): Body =>
  Object.fromEntries(
    fields.map((field) => {
      const value = raw[field] ?? null;
      if (value !== null && typeof value !== 'string' && !(field.endsWith('_cents') && typeof value === 'number')) throw wrong(`"${field}" is not text.`);
      return [field, value];
    }),
  );

type PartType = 'text' | 'text?' | 'cents' | 'cents?' | 'flag' | readonly string[];

/** The entries of a list inside a record, each with an id of its own and the fields the screens and the arithmetic read. */
function parts(value: unknown, name: string, fields: Record<string, PartType>): Body[] {
  const seen = new Set<string>();
  return (value as Body[]).map((item) => {
    const damaged = (field: string) => wrong(`one of its ${name} is damaged ("${field}").`);
    if (typeof item.id !== 'string' || !ID_RE.test(item.id) || seen.has(item.id)) throw damaged('id');
    seen.add(item.id);
    const read = Object.entries(fields).map(([field, type]) => {
      const held = (type === 'text?' && item[field] === '' ? null : item[field]) ?? null;
      const good =
        typeof type !== 'string' ? type.includes(held as string)
          : type === 'text' ? typeof held === 'string' && (held !== '' || !DATE_FIELD_RE.test(field))
            : type === 'text?' ? held === null || typeof held === 'string'
              : type === 'flag' ? typeof held === 'boolean'
                : typeof held === 'number' || (type === 'cents?' && held === null);
      if (!good) throw damaged(field);
      return [field, held];
    });
    return { ...item, ...Object.fromEntries(read) };
  });
}

const textList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

/** The statements of a draft. Confirmed means a plain true. */
const claims = (raw: Body): Body[] =>
  parts(objectLists(raw, ['claims']).claims, 'statements', { text: 'text', kind: ['fact', 'commitment'] }).map((item) => ({ ...item, evidence_ids: textList(item.evidence_ids), supported: item.supported === true, confirmed: item.confirmed === true }));

/** An approval in the file counts only when nothing in the report is still open. */
function approvedReport(report: Body): Body {
  if (report.status !== 'approved' || (isTime(report.approved_at) && report.draft && !reportBlockers(report as unknown as AwardReport).length)) return report;
  return { ...report, status: report.draft ? 'drafting' : 'not_started', approved_at: null };
}

/** The terms an amendment changes. */
function terms(raw: unknown): Body | null {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw)) throw wrong('one of its amendments is damaged.');
  const { awarded_cents, term_start, term_end, purpose, budget } = raw;
  if ([term_start, term_end, purpose].some((value) => value !== undefined && value !== null && typeof value !== 'string')) throw wrong('one of its amendments is damaged.');
  return Object.fromEntries(
    Object.entries({ awarded_cents, term_start, term_end, purpose, budget: budget === undefined ? undefined : parts(objectLists({ budget }, ['budget']).budget, 'budget', { category: 'text', approved_cents: 'cents' }) }).filter(([, value]) => value !== undefined),
  );
}

export function award(raw: Body): Award {
  assertValues(raw);
  const lists = objectLists(raw, ['conditions', 'budget', 'payments', 'expenses', 'metrics', 'reports', 'amendments']);
  const record = {
    ...extras(raw),
    ...nulls(raw, [
      'external_id', 'grant_id', 'pursuit_id', 'application_id', 'applicant_id', 'project_id', 'renews_id', 'requested_cents', 'awarded_cents', 'match_required_cents',
      'decision_on', 'term_start', 'term_end', 'purpose', 'owner_role', 'renewal_on', 'closed_on', 'source_note', 'notes',
    ]),
    conditions: parts(lists.conditions, 'conditions', { text: 'text', met: 'flag' }),
    budget: parts(lists.budget, 'budget', { category: 'text', approved_cents: 'cents' }),
    payments: parts(lists.payments, 'payments', { label: 'text', expected_cents: 'cents', expected_on: 'text?', received_cents: 'cents?', received_on: 'text?', condition: 'text?' }),
    expenses: parts(lists.expenses, 'expenses', { spent_on: 'text', description: 'text', budget_line_id: 'text?', amount_cents: 'cents', fund: ['grant', 'match'], proof: 'text?', reconciled: 'flag' }),
    metrics: parts(lists.metrics, 'metrics', { name: 'text', target: 'text?', actual: 'text?', source: 'text?' }),
    reports: parts(lists.reports, 'reports', {
      kind: REPORT_KINDS, title: 'text', due_date: 'text?', requirements: 'text?', status: ['not_started', 'drafting', 'approved', 'submitted'], draft: 'text?', approved_at: 'text?', submitted_on: 'text?', receipt: 'text?',
    }).map((item) => approvedReport({ ...item, claims: claims(item) })),
    amendments: parts(lists.amendments, 'amendments', { requested_on: 'text?', description: 'text', status: ['requested', 'approved', 'denied'], decided_on: 'text?' }).map((item) => ({ ...item, changes: terms(item.changes) ?? {}, previous: terms(item.previous) })),
    title: words(raw, 'title', true),
    funder: words(raw, 'funder'),
    status: oneOf(raw, 'status', ['pending', 'conditional', 'active', 'reporting', 'closed', 'declined', 'terminated'] as const),
    ...base(raw),
  } as unknown as Award;
  // The rules every saved award passes: nothing a hand-edited file says can get around them.
  assertSound(record);
  const { history: _history, ...rest } = record;
  void _history;
  refuseSensitive(rest);
  return record;
}

export function message(raw: Body): Correspondence {
  assertValues(raw);
  const lists = objectLists(raw, ['attachments', 'items', 'drafts']);
  if (!(lists.attachments as Body[]).every((file) => typeof file.name === 'string' && typeof file.text === 'string')) throw wrong('one of its attachments is damaged.');
  const record = {
    ...extras(raw),
    ...nulls(raw, ['counterpart', 'message_date', 'response_due', 'owner_role', 'grant_id', 'pursuit_id', 'application_id', 'award_id', 'reply_to_id', 'sent_on', 'sent_note']),
    attachments: (lists.attachments as Body[]).map((file) => ({ ...file, chars: typeof file.chars === 'number' ? file.chars : (file.text as string).length })),
    items: parts(lists.items, 'questions', { kind: ITEM_KINDS, text: 'text', quote: 'text', due_date: 'text?', owner_role: 'text?', answer: 'text?', status: ITEM_STATUSES, task_id: 'text?' }),
    drafts: parts(lists.drafts, 'drafts', { origin: ['ai', 'manual'], body: 'text' }).map((item) => ({
      ...item,
      created_at: timeOr(item.created_at, new Date().toISOString()),
      claims: claims(item),
      unanswered: textList(item.unanswered),
      approved_at: isTime(item.approved_at) ? item.approved_at : null,
      ...(item.evidence === undefined ? {} : { evidence: parts(objectLists(item, ['evidence']).evidence, 'evidence', { source: 'text', text: 'text', ref: 'text' }) }),
      ...(item.versions === undefined ? {} : { versions: (objectLists(item, ['versions']).versions as Body[]).filter((old) => typeof old.body === 'string') }),
    })),
    ...(raw.hand_set === undefined ? {} : { hand_set: textList(raw.hand_set) }),
    direction: oneOf(raw, 'direction', ['incoming', 'outgoing'] as const),
    status: oneOf(raw, 'status', ['new', 'triaged', 'draft', 'awaiting_information', 'approved', 'sent', 'closed'] as const),
    category: (CATEGORIES as unknown[]).includes(raw.category) ? raw.category : 'other',
    funder: words(raw, 'funder'),
    subject: words(raw, 'subject'),
    body: words(raw, 'body'),
    ...base(raw),
  } as unknown as Correspondence;
  return withRealApproval(record);
}

/** An approval in the file counts only when a person could have given it: nothing open, every promise listed and confirmed. */
function withRealApproval(record: Correspondence): Correspondence {
  if (record.status !== 'approved' && !record.drafts.some((draft) => draft.approved_at)) return record;
  const drafts = record.drafts.map((draft) => {
    if (!draft.approved_at) return draft;
    const missing = claimsForUncovered(sentencesOf(draft.body), draft.claims).filter((claim) => claim.kind === 'commitment');
    const checked = { ...draft, claims: [...draft.claims, ...missing] };
    return approvalBlockers(checked).length ? { ...checked, approved_at: null } : draft;
  });
  if (record.status !== 'approved' || drafts.some((draft) => draft.approved_at)) return record.status === 'sent' || record.status === 'closed' ? record : { ...record, drafts };
  return { ...record, drafts, status: drafts.length ? 'draft' : 'triaged' };
}

/** A grant or foundation holds text and lists of text; the funder's track record is the one nested field. */
function plainFields(raw: Body, nested: string[] = []): void {
  for (const [field, value] of Object.entries(raw)) {
    if (nested.includes(field) || value === null || typeof value === 'string') continue;
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) continue;
    throw wrong(`"${field}" is not text.`);
  }
}

export function grant(raw: Body, userId: string): Grant {
  plainFields(raw, ['funder_intel']);
  const list = (field: string) => (Array.isArray(raw[field]) ? (raw[field] as string[]) : []);
  return {
    ...extras(raw),
    id: recordId(raw),
    user_id: userId,
    created_at: timeOr(raw.created_at, new Date().toISOString()),
    grant_name: words(raw, 'grant_name', true),
    funder: words(raw, 'funder'),
    deadline: words(raw, 'deadline'),
    amount: words(raw, 'amount'),
    description: words(raw, 'description'),
    contact: words(raw, 'contact'),
    url: safeLink(words(raw, 'url')),
    source: words(raw, 'source') || 'upload',
    status: oneOf(raw, 'status', GRANT_STATUSES),
    geo_qualified: oneOf(raw, 'geo_qualified', GEO_QUALIFIED_VALUES),
    category: oneOf(raw, 'category', GRANT_CATEGORIES),
    funds_for: list('funds_for'),
    ...(raw.applicants === undefined ? {} : { applicants: list('applicants').filter((item) => (APPLICANT_TYPES as string[]).includes(item)) }),
    ...(raw.sources === undefined ? {} : { sources: list('sources').filter((item) => cleanUrl(item) !== '') }),
    ...(raw.funder_intel === undefined ? {} : { funder_intel: parseFunderIntel(raw.funder_intel) }),
  } as Grant;
}

export function foundation(raw: Body, userId: string): Foundation {
  plainFields(raw);
  return {
    ...extras(raw),
    id: recordId(raw),
    user_id: userId,
    created_at: timeOr(raw.created_at, new Date().toISOString()),
    foundation_name: words(raw, 'foundation_name', true),
    application_cycle: words(raw, 'application_cycle'),
    focus_areas: words(raw, 'focus_areas'),
    location: words(raw, 'location'),
    contact: words(raw, 'contact'),
    website: safeLink(words(raw, 'website')),
    annual_giving: words(raw, 'annual_giving'),
  } as Foundation;
}

export const profile = (raw: Body): Partial<OrganizationProfile> => parseProfileBody(raw);

const wholeVersion = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** The final approval. It only counts while its fingerprint matches the restored package. */
function approval(raw: unknown): PackageApproval | null {
  if (!isObject(raw) || !isTime(raw.approved_at) || typeof raw.fingerprint !== 'string') return null;
  return { approved_at: raw.approved_at, approved_by_role: words(raw, 'approved_by_role') || null, fingerprint: raw.fingerprint };
}

function submission(raw: unknown): SubmissionRecord | null {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) throw wrong('its record of being submitted is damaged.');
  const submitted_on = dateValue(raw.submitted_on ?? null, 'submitted_on');
  if (!submitted_on) throw wrong('its record of being submitted has no date.');
  const amount = raw.amount_cents;
  return {
    submitted_on,
    amount_cents: typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0 && amount <= MAX_CENTS ? amount : null,
    receipt: words(raw, 'receipt') || null,
    recorded_at: timeOr(raw.recorded_at, new Date().toISOString()),
    package_approved: raw.package_approved === true,
  };
}

export function application(raw: Body, userId: string): Application {
  const app = {
    ...extras(raw),
    id: recordId(raw),
    user_id: userId,
    grant_id: words(raw, 'grant_id', true),
    grant_name: words(raw, 'grant_name'),
    funder: words(raw, 'funder'),
    status: oneOf(raw, 'status', ['analysis', 'intake', 'drafting', 'review', 'export', 'submitted'] as const),
    strategy: words(raw, 'strategy') || null,
    // An approval has to be the real thing, not "yes" or 1.
    strategy_confirmed: raw.strategy_confirmed === true,
    deadline: words(raw, 'deadline') || null,
    urgent: raw.urgent === true,
    correlation_id: words(raw, 'correlation_id') || recordId(raw),
    created_at: timeOr(raw.created_at, new Date().toISOString()),
    updated_at: timeOr(raw.updated_at, new Date().toISOString()),
    // Older applications have none of these, and stay that way.
    ...('approval' in raw ? { approval: approval(raw.approval) } : {}),
    ...('package_exported_at' in raw ? { package_exported_at: isTime(raw.package_exported_at) ? raw.package_exported_at : null } : {}),
    ...('submission' in raw ? { submission: submission(raw.submission) } : {}),
  } as Application;
  // "Submitted" always has its record, and a record always shows as submitted.
  if (app.submission) app.status = 'submitted';
  else if (app.status === 'submitted') app.status = 'review';
  return app;
}

export function matchResults(raw: Body, userId: string): MatchResults {
  if (typeof raw.session_id !== 'string' || !isMatchSessionId(raw.session_id)) throw wrong('it has no usable session id.');
  const matches = raw.matches;
  if (!Array.isArray(matches) || !matches.every((item) => isObject(item) && typeof item.grant_id === 'string' && (item.score === null || typeof item.score === 'number') && Array.isArray(item.evidence ?? []))) {
    throw wrong('its list of matches is damaged.');
  }
  return { ...extras(raw), user_id: userId, profile_id: userId, created_at: timeOr(raw.created_at, new Date().toISOString()), matches } as unknown as MatchResults;
}

/** What each kind of writer record must hold as a list, so the writer page can open it. */
const WRITER_LISTS: Record<string, string[]> = {
  specs: ['required_sections', 'format_constraints', 'deliverables', 'rubric', 'funder_language_cues', 'funder_priorities'],
  funder: ['source_files', 'research_sources'],
  fit: ['fit_map', 'strength_leads', 'honesty_ledger'],
  scorecard: ['per_criterion', 'ranked_fixes', 'compliance_results'],
  sections: ['versions', 'claims', 'banned_phrase_hits', 'compliance_notes'],
};

function attachmentItem(raw: unknown): AttachmentItem {
  if (!isObject(raw) || !['requirements', 'added'].includes(raw.source as string)) throw wrong('one of its documents is damaged.');
  const name = words(raw, 'name', true);
  const blank: AttachmentItem = { id: recordId(raw), name, source: 'added', status: 'needed', location: null, expires_on: null, note: null, no_longer_required: false, version: 0 };
  return { ...changeAttachment(blank, raw), source: raw.source as AttachmentItem['source'], version: wholeVersion(raw.version) };
}

/** Claims are worked out again on every read, but each has to be readable. */
const isClaim = (value: unknown) =>
  isObject(value) && typeof value.claim === 'string' && ['string', 'undefined'].includes(typeof value.id) && ['reason', 'sentence', 'evidence_ref', 'criterion_ref', 'decided_at'].every((field) => value[field] === undefined || value[field] === null || typeof value[field] === 'string') &&
  [undefined, null, 'confirmed', 'wrong'].includes(value.decision as undefined) &&
  (value.evidence === undefined || (Array.isArray(value.evidence) && value.evidence.every((fact) => isObject(fact) && [fact.id, fact.label, fact.text].every((part) => typeof part === 'string'))));

/** A writer record by its key under writer/{user}/ ("apps/{app}/sections/{section}"). */
export function writerRecord(key: string, value: unknown): unknown {
  const parts = key.split('/');
  if (key.length > 420 || parts.length < 2 || parts.length > 6 || !parts.every((part) => ID_RE.test(part))) throw wrong("GrantFinder doesn't recognize where it belongs.");
  if (value === null || typeof value !== 'object') throw wrong('it is not a record.');
  const kind = parts[0] === 'apps' ? parts[2] : parts[0];
  if (kind === 'gaps' || kind === 'intake') {
    if (!Array.isArray(value) || !value.every(isObject)) throw wrong('it is not a list of entries.');
  } else if (WRITER_LISTS[kind]) {
    if (!isObject(value) || WRITER_LISTS[kind].some((field) => !Array.isArray(value[field]))) throw wrong('part of it is missing or damaged.');
    if (kind === 'sections' && (typeof value.current_draft !== 'string' || !(value.claims as unknown[]).every(isClaim) || !(isObject(value.claims_review ?? {})))) throw wrong('its text or its claims are damaged.');
    if (kind === 'specs' && !(value.deliverables as unknown[]).every((item) => typeof item === 'string')) throw wrong('its list of documents to send is damaged.');
  } else if (kind === 'budget') {
    if (!isObject(value)) throw wrong('it is not a budget.');
    return { ...parseBudget(value, parts[1], wholeVersion(value.version)), updated_at: timeOr(value.updated_at, '') };
  } else if (kind === 'attachments') {
    if (!isObject(value) || !Array.isArray(value.items) || value.items.length > MAX_ATTACHMENTS * 2) throw wrong('its list of documents is damaged.');
    return { application_id: parts[1], items: value.items.map(attachmentItem), updated_at: timeOr(value.updated_at, '') };
  }
  return value;
}

/** Refuses a file nested deeper than anything GrantFinder writes, before anything walks it. */
export function assertShallow(value: unknown, depth = 0): void {
  if (value === null || typeof value !== 'object') return;
  if (depth > 40) throw wrong("This file isn't a GrantFinder backup: its contents are nested too deeply.");
  for (const item of Array.isArray(value) ? value : Object.values(value)) assertShallow(item, depth + 1);
}
