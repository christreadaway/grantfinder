/**
 * The rules of a correspondence record, in plain code: what may be typed into it, which status
 * may follow which, what blocks an approval, and what an edit does to an approval. The routes and
 * the AI jobs both go through here, so neither can skip a rule.
 *
 * Approving and sending are two separate things a person does. The app never sends anything.
 */
import crypto from 'node:crypto';

import { parseDate, todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { bump, newLifecycleId } from './repo';
import { isCommitment, normalizeQuote, placeholdersIn, sentencesOf } from './correspondenceText';
import { draftClaimsAfterEdit } from './correspondenceClaims';
import type { Correspondence, CorrespondenceCategory, CorrespondenceStatus, MessageItem, ResponseDraft } from './types';

export const CATEGORIES: CorrespondenceCategory[] = [
  'inquiry', 'invitation', 'loi_feedback', 'clarification', 'budget_revision', 'interview_or_visit', 'award_notice', 'denial',
  'payment_issue', 'amendment', 'progress_report', 'final_report', 'renewal', 'other',
];
export const STATUSES: CorrespondenceStatus[] = ['new', 'triaged', 'draft', 'awaiting_information', 'approved', 'sent', 'closed'];
export const ITEM_KINDS: MessageItem['kind'][] = ['question', 'request', 'obligation', 'deadline'];
export const ITEM_STATUSES: MessageItem['status'][] = ['open', 'answered', 'not_applicable'];

export const LIMITS = {
  body: 40_000,
  short: 300,
  note: 2_000,
  answer: 5_000,
  itemText: 500,
  quote: 1_500,
  draft: 30_000,
  /** Characters kept of one attachment's text. */
  attachment: 100_000,
  attachments: 10,
  items: 60,
  drafts: 30,
  versions: 20,
} as const;

/**
 * What a person may set by hand. "approved" and "sent" are never here: approving is its own act on
 * one draft, and sending is recorded with a date.
 */
const NEXT_BY_HAND: Record<CorrespondenceStatus, CorrespondenceStatus[]> = {
  new: ['triaged', 'awaiting_information', 'closed'],
  triaged: ['new', 'draft', 'awaiting_information', 'closed'],
  draft: ['triaged', 'awaiting_information', 'closed'],
  awaiting_information: ['triaged', 'draft', 'closed'],
  approved: ['triaged', 'draft', 'awaiting_information', 'closed'],
  sent: ['closed'],
  closed: ['triaged', 'sent'],
};

const STATUS_WORDS: Record<CorrespondenceStatus, string> = {
  new: 'new', triaged: 'sorted', draft: 'drafting', awaiting_information: 'waiting for information', approved: 'approved', sent: 'sent', closed: 'closed',
};

/** Throws a plain reason when the person can't move the message to `to` by hand. */
export function checkStatusChange(record: Correspondence, to: CorrespondenceStatus): void {
  if (to === record.status) return;
  if (to === 'approved') throw new HttpError(409, 'Approve a draft to mark this approved. Open the draft, read it, and choose Approve.');
  if (to === 'sent' && !(record.status === 'closed' && record.sent_on)) {
    throw new HttpError(409, 'To mark this sent, record the date you sent it yourself. GrantFinder never sends anything.');
  }
  if (record.status === 'closed' && to === 'triaged' && record.sent_on) {
    throw new HttpError(409, 'This one was already sent, so it can only reopen as sent. Log a new message to keep the conversation going.');
  }
  if (to === 'draft' && !record.drafts.length) throw new HttpError(409, 'There is no draft yet. Write a reply first.');
  if (!NEXT_BY_HAND[record.status].includes(to)) {
    throw new HttpError(409, `A message that is ${STATUS_WORDS[record.status]} can't go straight to ${STATUS_WORDS[to]}.`);
  }
}

export const statusLine = (from: CorrespondenceStatus, to: CorrespondenceStatus) => `Status changed from ${STATUS_WORDS[from]} to ${STATUS_WORDS[to]}`;

// --- Fields from a request body ------------------------------------------------

type Body = Record<string, unknown>;

const charCount = (text: string) => Array.from(text).length;

/** Text, trimmed; null when empty. Line breaks and other control characters become spaces unless `multiline`. */
export function textField(body: Body, field: string, max: number, multiline = false): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(422, `"${field}" must be text.`);
  let text = value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  if (!multiline) text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  text = text.trim();
  if (charCount(text) > max) throw new HttpError(422, `"${field}" is too long (${charCount(text).toLocaleString('en-US')} characters). Keep it to ${max.toLocaleString('en-US')} or fewer.`);
  return text || null;
}

export function dateField(body: Body, field: string): string | null {
  const value = body[field];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || parseDate(value) !== value) {
    throw new HttpError(422, `"${field}" must be a real date, like 2027-03-15.`);
  }
  return value;
}

export function choiceField<T extends string>(body: Body, field: string, choices: readonly T[]): T | null {
  const value = body[field];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) throw new HttpError(422, `"${field}" must be one of: ${choices.join(', ')}.`);
  return value as T;
}

/** The date a person says something was sent: real, and not in the future. */
export function sentDate(body: Body): string {
  const date = dateField(body, 'sent_on');
  if (!date) throw new HttpError(422, 'Enter the date you sent it ("sent_on").');
  if (date > todayIso()) throw new HttpError(422, 'The sent date can\'t be in the future. Record it once you have sent it.');
  return date;
}

// --- Drafts ----------------------------------------------------------------------

export const isOver = (record: Correspondence) => record.status === 'sent' || record.status === 'closed';

export function requireDraftable(record: Correspondence): void {
  if (record.status === 'sent') throw new HttpError(409, 'This reply is already recorded as sent, so its text stays as it was. Log a new message to write again.');
  if (record.status === 'closed') throw new HttpError(409, 'This message is closed. Reopen it to work on a reply.');
}

export function requireDraft(record: Correspondence, draftId: string): ResponseDraft {
  const draft = record.drafts.find((item) => item.id === draftId);
  if (!draft) throw new HttpError(404, 'Draft not found');
  return draft;
}

const clearApprovals = (drafts: ResponseDraft[]) => drafts.map((draft) => (draft.approved_at ? { ...draft, approved_at: null } : draft));

/** The status a message has while its newest draft is being worked on. */
const workingStatus = (draft: ResponseDraft): CorrespondenceStatus => (draft.unanswered.length ? 'awaiting_information' : 'draft');

/** Any change to what would be sent withdraws an approval: a person approves the exact text that goes out. */
export function withDraftChange(record: Correspondence, drafts: ResponseDraft[], current: ResponseDraft, what: string, version?: unknown): Correspondence {
  const wasApproved = record.drafts.some((draft) => draft.approved_at);
  const lines = [what, ...(wasApproved ? ['Approval withdrawn because the reply changed'] : [])];
  return bump(record, { ...record, drafts: clearApprovals(drafts), status: workingStatus(current) }, lines, version);
}

export function addDraft(record: Correspondence, draft: Omit<ResponseDraft, 'id' | 'created_at' | 'approved_at'>, what: string, version?: unknown): Correspondence {
  requireDraftable(record);
  if (record.drafts.length >= LIMITS.drafts) throw new HttpError(422, `This message already has ${LIMITS.drafts} drafts. Edit one of them instead.`);
  const added: ResponseDraft = { ...draft, id: newLifecycleId('drf'), created_at: new Date().toISOString(), approved_at: null };
  return withDraftChange(record, [...record.drafts, added], added, what, version);
}

export function manualDraft(body: string): Omit<ResponseDraft, 'id' | 'created_at' | 'approved_at'> {
  // The person's own words need no evidence, but a promise is still confirmed on its own.
  const claims = [...new Set(sentencesOf(body).filter(isCommitment))].map((text) => ({
    id: newLifecycleId('clm'), text, evidence_ids: [], supported: false, kind: 'commitment' as const, confirmed: false,
  }));
  return { origin: 'manual', body, claims, unanswered: placeholdersIn(body) };
}

export function editDraft(record: Correspondence, draftId: string, body: string, version?: unknown): Correspondence | undefined {
  requireDraftable(record);
  const draft = requireDraft(record, draftId);
  if (draft.body === body) {
    // Nothing changed, so an approval stands; a stale tab still hears about it.
    if (version !== undefined && version !== null) bump(record, record, null, version);
    return undefined;
  }
  const versions = [...(draft.versions ?? []), { saved_at: new Date().toISOString(), body: draft.body }];
  const edited: ResponseDraft = {
    ...draft,
    body,
    claims: draftClaimsAfterEdit(draft, body),
    unanswered: placeholdersIn(body),
    approved_at: null,
    // The first text is always kept; the middle ones go first.
    versions: versions.length > LIMITS.versions ? [versions[0], ...versions.slice(1 - LIMITS.versions)] : versions,
  };
  return withDraftChange(record, record.drafts.map((item) => (item.id === draftId ? edited : item)), edited, 'Draft edited', version);
}

const short = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max).trimEnd()}...` : text);

/** Everything that stops this draft from being approved, in plain words. Empty = it can be. */
export function approvalBlockers(draft: ResponseDraft): string[] {
  const reasons: string[] = [];
  if (!draft.body.trim()) reasons.push('The draft is empty.');
  for (const missing of placeholdersIn(draft.body)) reasons.push(`Still to fill in: ${short(missing)}`);
  for (const claim of draft.claims) {
    if (claim.confirmed) continue;
    if (claim.kind === 'commitment') reasons.push(`Confirm you agree to this promise: "${short(claim.text)}"`);
    else if (!claim.supported) reasons.push(`Nothing in your records backs this up. Confirm it is true, or change it: "${short(claim.text)}"`);
  }
  return reasons;
}

export function approveDraft(record: Correspondence, draftId: string, version?: unknown): Correspondence | undefined {
  requireDraftable(record);
  const draft = requireDraft(record, draftId);
  const reasons = approvalBlockers(draft);
  if (reasons.length) {
    const shown = reasons.slice(0, 5).map((reason) => (/[.!?"]$/.test(reason) ? reason : `${reason}.`)).join(' ');
    throw new HttpError(409, `This draft can't be approved yet. ${shown}${reasons.length > 5 ? ` And ${reasons.length - 5} more.` : ''}`, { reasons }, `draft not approved: ${reasons.length} reason(s)`);
  }
  if (draft.approved_at && record.status === 'approved') return undefined; // a second click
  const drafts = clearApprovals(record.drafts).map((item) => (item.id === draftId ? { ...item, approved_at: new Date().toISOString() } : item));
  return bump<Correspondence>(record, { ...record, drafts, status: 'approved' }, 'Reply approved', version);
}

export function confirmClaim(record: Correspondence, draftId: string, claimId: string, confirmed: boolean, version?: unknown): Correspondence | undefined {
  requireDraftable(record);
  const draft = requireDraft(record, draftId);
  const claim = draft.claims.find((item) => item.id === claimId);
  if (!claim) throw new HttpError(404, 'Statement not found');
  if (claim.confirmed === confirmed) return undefined;
  const changed: ResponseDraft = { ...draft, claims: draft.claims.map((item) => (item.id === claimId ? { ...item, confirmed } : item)) };
  const drafts = record.drafts.map((item) => (item.id === draftId ? changed : item));
  const what = `${confirmed ? 'Confirmed' : 'Took back the confirmation of'}: "${short(claim.text)}"`;
  // Taking a confirmation back changes what the approval rested on.
  if (!confirmed && draft.approved_at) return withDraftChange(record, drafts, changed, what, version);
  return bump(record, { ...record, drafts }, what, version);
}

/** Records that the person sent it themselves. The only way to "sent". */
export function recordSent(record: Correspondence, sentOn: string, note: string | null, version?: unknown): Correspondence | undefined {
  if (record.status === 'sent') {
    if (record.sent_on === sentOn && (note === null || note === record.sent_note)) return undefined;
    return bump(record, { ...record, sent_on: sentOn, sent_note: note ?? record.sent_note }, `Sent date corrected from ${record.sent_on} to ${sentOn}`, version);
  }
  if (record.status === 'closed') throw new HttpError(409, 'This message is closed. Reopen it first, then record the date it was sent.');
  if (record.direction === 'incoming' && record.message_date && sentOn < record.message_date) {
    throw new HttpError(422, `The reply can't be sent before the message arrived (${record.message_date}). Check the date.`);
  }
  // A letter logged after the fact has no draft here: the date is all there is to record.
  const afterTheFact = record.direction === 'outgoing' && !record.drafts.length;
  if (!afterTheFact && !(record.status === 'approved' && record.drafts.some((draft) => draft.approved_at))) {
    throw new HttpError(
      409,
      record.drafts.length
        ? 'Approve the draft first. Its text has to be approved exactly as it was sent.'
        : 'There is no approved reply here. Write one and approve it, or log what you sent as an outgoing message.',
    );
  }
  return bump(record, { ...record, status: 'sent', sent_on: sentOn, sent_note: note }, `Recorded as sent on ${sentOn}`, version);
}

// --- Identity ---------------------------------------------------------------------

/** The same message logged twice (a double click, a second paste) gets the same id. */
export function messageId(fields: Pick<Correspondence, 'direction' | 'subject' | 'funder' | 'message_date' | 'counterpart' | 'body'>): string {
  if (!fields.body) return newLifecycleId('cor');
  const parts = [fields.direction, fields.funder, fields.subject, fields.message_date ?? '', fields.counterpart ?? '', fields.body].map(normalizeQuote);
  return `cor_${crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)}`;
}
