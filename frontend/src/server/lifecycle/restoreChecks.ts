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
import { MAX_CENTS } from './money';
import { cycleField, PURSUIT_DEFAULTS, pursuitFields, pursuitKey } from './pursuits';
import { PROJECT_DEFAULTS, projectFields } from './projects';
import { TASK_DEFAULTS, taskFields } from './tasks';
import { LIFECYCLE_SCHEMA, type Applicant, type Award, type BaseRecord, type Correspondence, type Project, type Pursuit, type Task } from './types';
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
    if (field.endsWith('_cents') && item !== null && !(typeof item === 'number' && Number.isSafeInteger(item) && Math.abs(item) <= MAX_CENTS)) throw wrong(`"${field}" is not a whole number of cents.`);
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

export function award(raw: Body): Award {
  assertValues(raw);
  const lists = objectLists(raw, ['conditions', 'budget', 'payments', 'expenses', 'metrics', 'reports', 'amendments']);
  for (const [list, field] of [['payments', 'expected_cents'], ['expenses', 'amount_cents'], ['budget', 'approved_cents']] as const) {
    if ((lists[list] as Body[]).some((item) => typeof item[field] !== 'number')) throw wrong(`one of its ${list} has no amount.`);
  }
  return {
    ...extras(raw),
    ...nulls(raw, [
      'external_id', 'grant_id', 'pursuit_id', 'application_id', 'applicant_id', 'project_id', 'renews_id', 'requested_cents', 'awarded_cents', 'match_required_cents',
      'decision_on', 'term_start', 'term_end', 'purpose', 'owner_role', 'renewal_on', 'closed_on', 'source_note', 'notes',
    ]),
    ...lists,
    payments: (lists.payments as Body[]).map((item) => ({ ...item, expected_on: item.expected_on ?? null, received_cents: item.received_cents ?? null, received_on: item.received_on ?? null })),
    title: words(raw, 'title', true),
    funder: words(raw, 'funder'),
    status: oneOf(raw, 'status', ['pending', 'conditional', 'active', 'reporting', 'closed', 'declined', 'terminated'] as const),
    ...base(raw),
  } as unknown as Award;
}

export function message(raw: Body): Correspondence {
  // The claims, answers and attachments inside are the person's own text: shape is all that matters here.
  assertValues(raw);
  const lists = objectLists(raw, ['attachments', 'items', 'drafts']);
  return {
    ...extras(raw),
    ...nulls(raw, ['counterpart', 'message_date', 'response_due', 'owner_role', 'grant_id', 'pursuit_id', 'application_id', 'award_id', 'reply_to_id', 'sent_on', 'sent_note']),
    ...lists,
    drafts: (lists.drafts as Body[]).map((item) => ({ ...item, ...objectLists(item, ['claims']), unanswered: Array.isArray(item.unanswered) ? item.unanswered : [] })),
    direction: oneOf(raw, 'direction', ['incoming', 'outgoing'] as const),
    status: oneOf(raw, 'status', ['new', 'triaged', 'draft', 'awaiting_information', 'approved', 'sent', 'closed'] as const),
    category: words(raw, 'category') || 'other',
    funder: words(raw, 'funder'),
    subject: words(raw, 'subject'),
    body: words(raw, 'body'),
    ...base(raw),
  } as unknown as Correspondence;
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
