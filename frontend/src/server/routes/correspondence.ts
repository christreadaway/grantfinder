/**
 * /api/correspondence: messages to and from funders. Contract: lib/workspaceApi.ts (`correspondence`).
 *
 * Everything works by hand without an API key. The two AI steps (extract, draft) run as jobs. The
 * original message and its attachments are never changed once saved, and the app never sends anything.
 */
import { requireApiKey } from '../auth';
import { maxUploadBytes } from '../config';
import { HttpError } from '../errors';
import type { RequestContext } from '../http';
import { startJob } from '../jobs';
import { logger } from '../log';
import {
  CATEGORIES, LIMITS, STATUSES, addDraft, approveDraft, checkStatusChange, choiceField, confirmClaim, dateField, editDraft, isOver, manualDraft,
  messageId, recordSent, requireDraftable, sentDate, statusLine, textField, withDraftChange,
} from '../lifecycle/correspondence';
import { withoutStale } from '../lifecycle/correspondenceClaims';
import { LIVE_REFS, liveFacts } from '../lifecycle/correspondenceDraft';
import { ensureTasks, releaseTasks } from '../lifecycle/correspondenceExtract';
import { addItem, changeItem, syncTask } from '../lifecycle/correspondenceItems';
import { bump, deleteRecord, getItem, getRecord, listRecords, newBase, notFound, recordKey, requireRecord, updateRecord } from '../lifecycle/repo';
import type { Correspondence } from '../lifecycle/types';
import { getApplication } from '../repo';
import type { Router } from '../router';
import { cutText, getGrantOrFoundation } from '../services/ai';
import { INVALID_DOCUMENT_TYPE, extractDocumentText, isAllowedDocument } from '../services/documents';
import { kv } from '../store';

const KIND = 'correspondence';
type Body = Record<string, unknown>;
type Links = Pick<Correspondence, 'grant_id' | 'pursuit_id' | 'application_id' | 'award_id' | 'reply_to_id'>;
const LINKS: Array<keyof Links> = ['grant_id', 'pursuit_id', 'application_id', 'award_id', 'reply_to_id'];
/** The list shows a preview of attachments; the message itself (GET one) has them whole. */
const LIST_ATTACHMENT_CHARS = 500;
const FORM_OVERHEAD_BYTES = 64 * 1024;

const MAY_BE_BLANK = { body: LIMITS.body, subject: LIMITS.short, funder: LIMITS.short, counterpart: LIMITS.short, owner_role: LIMITS.short } as const;

/** Checks one link is this person's own record, and says who the funder is. */
async function linked(userId: string, field: keyof Links, id: string): Promise<{ funder: string }> {
  const found = {
    grant_id: async () => getGrantOrFoundation(userId, id),
    pursuit_id: async () => getItem(userId, 'pursuits', id),
    application_id: async () => getApplication(userId, id),
    award_id: async () => getRecord(userId, 'awards', id),
    reply_to_id: async () => getRecord(userId, KIND, id),
  }[field];
  const record = await found();
  if (!record) {
    const what = { grant_id: 'Grant', pursuit_id: 'Pursuit', application_id: 'Application', award_id: 'Award', reply_to_id: 'Message being answered' }[field];
    throw new HttpError(404, `${what} not found. Pick one from your list, or leave that link empty.`);
  }
  return { funder: record.funder };
}

function linkField(body: Body, field: keyof Links): string | null {
  const id = textField(body, field, 200);
  // Storage keys are built from ids, so anything that can't be an id is simply not found.
  if (id && !/^[\w.-]+$/.test(id)) throw new HttpError(404, 'That link was not found. Pick one from your list, or leave it empty.');
  return id;
}

const changed = (event: string, userId: string, record: Correspondence, fields: Record<string, unknown> = {}) =>
  logger.info(event, { user_id: userId, correspondence_id: record.id, status: record.status, version: record.version, ...fields });

// --- Messages ------------------------------------------------------------------

async function list(ctx: RequestContext) {
  const user = await ctx.user();
  const items = (await listRecords(user.id, KIND)).sort(
    (a, b) => (b.message_date ?? b.created_at.slice(0, 10)).localeCompare(a.message_date ?? a.created_at.slice(0, 10)) || b.created_at.localeCompare(a.created_at),
  );
  return {
    items: items.map((item) => ({ ...item, attachments: item.attachments.map((file) => ({ ...file, text: cutText(file.text, LIST_ATTACHMENT_CHARS) })) })),
  };
}

async function get(ctx: RequestContext) {
  const user = await ctx.user();
  return requireRecord(user.id, KIND, ctx.params.id);
}

async function create(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  const direction = choiceField(body, 'direction', ['incoming', 'outgoing'] as const) ?? 'incoming';
  const text = textField(body, 'body', MAY_BE_BLANK.body, true) ?? '';
  const subject = textField(body, 'subject', LIMITS.short) ?? cutText(text.split('\n').find((line) => line.trim())?.trim() ?? '', 120);
  if (!subject) throw new HttpError(422, 'Paste the message, or give it a subject and attach the letter afterward.');

  const links = Object.fromEntries(LINKS.map((field) => [field, linkField(body, field)])) as unknown as Links;
  let funder = textField(body, 'funder', LIMITS.short);
  for (const field of LINKS) {
    const id = links[field];
    if (!id) continue;
    const found = await linked(user.id, field, id);
    funder ??= found.funder.trim().slice(0, LIMITS.short) || null;
  }
  if (!funder) throw new HttpError(422, 'Say which funder this is ("funder"), or link it to a grant.');

  const messageDate = dateField(body, 'message_date');
  const sentOn = body.sent_on === undefined || body.sent_on === null || body.sent_on === '' ? null : sentDate(body);
  if (sentOn && direction === 'incoming') throw new HttpError(422, 'Only a message you sent has a sent date. For one you received, use "message_date".');
  const category = choiceField(body, 'category', CATEGORIES);
  const responseDue = dateField(body, 'response_due');
  const counterpart = textField(body, 'counterpart', LIMITS.short);
  const date = messageDate ?? sentOn;

  const base = newBase(KIND, direction === 'incoming' ? 'Logged a message received' : sentOn ? `Logged a message sent on ${sentOn}` : 'Logged an outgoing message');
  const record: Correspondence = {
    ...base,
    id: messageId({ direction, subject, funder, message_date: date, counterpart, body: text }),
    direction, funder, subject, counterpart,
    message_date: date,
    body: text,
    attachments: [],
    category: category ?? 'other',
    status: sentOn ? 'sent' : 'new',
    response_due: responseDue,
    owner_role: textField(body, 'owner_role', LIMITS.short),
    ...links,
    items: [],
    drafts: [],
    sent_on: sentOn,
    sent_note: textField(body, 'sent_note', LIMITS.note, true),
    hand_set: [...(category && category !== 'other' ? ['category' as const] : []), ...(responseDue ? ['response_due' as const] : [])],
  };
  // The same message logged twice (a double click, a second paste) opens the first one.
  if (!(await kv().setIf(recordKey(user.id, KIND, record.id), record, null))) {
    const first = await getRecord(user.id, KIND, record.id);
    if (first) return first;
    throw new HttpError(409, 'This message was being saved or deleted at the same moment. Try again.');
  }
  changed('correspondence_created', user.id, record, { direction, chars: text.length, links: LINKS.filter((field) => links[field]).length });
  return record;
}

/** The original message can't be edited. A whole record sent back with it unchanged is fine. */
function refuseOriginalEdits(record: Correspondence, body: Body): void {
  if (body.body !== undefined && (typeof body.body !== 'string' || (textField(body, 'body', Infinity, true) ?? '') !== record.body)) {
    throw new HttpError(422, "The original message can't be edited, so there is always a true copy of what was written. Log a new message, or delete this one if it was a mistake.");
  }
  if (body.attachments !== undefined) {
    const sent = body.attachments;
    const same = Array.isArray(sent) && sent.length === record.attachments.length && record.attachments.every((file, i) => {
      const other = (sent[i] ?? {}) as Partial<typeof file>;
      return other.name === file.name && (other.text === undefined || (typeof other.text === 'string' && file.text.startsWith(other.text)));
    });
    if (!same) throw new HttpError(422, "Attachments can't be edited or removed once saved. You can attach another file.");
  }
  if (body.direction !== undefined && body.direction !== record.direction) {
    throw new HttpError(422, "A message can't switch between received and sent. Delete it and log it again.");
  }
  const own: Array<[keyof Correspondence, string]> = [
    ['items', 'Answer the questions one at a time instead of replacing the list.'],
    ['drafts', 'Save the reply as a draft instead of replacing the list.'],
    ['sent_on', 'To record that you sent it, use the sent date on an approved reply.'],
    ['sent_note', 'Record the note together with the sent date.'],
  ];
  for (const [field, reason] of own) {
    if (body[field] !== undefined && JSON.stringify(body[field]) !== JSON.stringify(record[field])) throw new HttpError(422, reason);
  }
}

async function change(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  const before = await requireRecord(user.id, KIND, ctx.params.id);
  for (const field of LINKS) {
    const id = field in body ? linkField(body, field) : null;
    if (id && id === before.id && field === 'reply_to_id') throw new HttpError(422, "A message can't be a reply to itself.");
    // A link that was already there may point at a grant since retired; only a new one is checked.
    if (id && id !== before[field]) await linked(user.id, field, id);
  }
  const saved = await updateRecord(user.id, KIND, before.id, (record) => {
    refuseOriginalEdits(record, body);
    const next: Correspondence = { ...record };
    const lines: string[] = [];
    if ('subject' in body) next.subject = textField(body, 'subject', LIMITS.short) ?? reject('The subject can\'t be empty.');
    if ('funder' in body) next.funder = textField(body, 'funder', LIMITS.short) ?? reject('The funder can\'t be empty.');
    if ('counterpart' in body) next.counterpart = textField(body, 'counterpart', LIMITS.short);
    if ('owner_role' in body) next.owner_role = textField(body, 'owner_role', LIMITS.short);
    if ('message_date' in body) next.message_date = dateField(body, 'message_date');
    if ('response_due' in body) next.response_due = dateField(body, 'response_due');
    if ('category' in body) next.category = choiceField(body, 'category', CATEGORIES) ?? 'other';
    for (const field of LINKS) if (field in body) next[field] = linkField(body, field);
    for (const [field, label] of FIELD_LABELS) {
      if (next[field] !== record[field]) lines.push(`${label} changed${SHOWN.has(field) ? ` from ${record[field] ?? 'none'} to ${next[field] ?? 'none'}` : ''}`);
    }
    const handSet = new Set(record.hand_set ?? []);
    if (next.category !== record.category) handSet.add('category');
    if (next.response_due !== record.response_due) handSet.add('response_due');
    next.hand_set = [...handSet];

    const status = choiceField(body, 'status', STATUSES);
    if (status && status !== record.status) {
      checkStatusChange(record, status);
      next.status = status;
      lines.push(statusLine(record.status, status));
      // Going back to work on it (from approved, or by reopening) means approving again.
      if (status !== 'closed' && record.status !== 'sent' && !record.sent_on && record.drafts.some((draft) => draft.approved_at)) {
        next.drafts = record.drafts.map((draft) => ({ ...draft, approved_at: null }));
        lines.push('Approval withdrawn');
      }
    }
    if (!lines.length) {
      if (body.version !== undefined && body.version !== null) bump(record, record, null, body.version);
      return undefined;
    }
    return bump(record, next, lines, body.version);
  });
  if (saved.version !== before.version) changed('correspondence_updated', user.id, saved);
  return saved;
}

const FIELD_LABELS: Array<[keyof Correspondence, string]> = [
  ['subject', 'Subject'], ['funder', 'Funder'], ['counterpart', 'From or to'], ['owner_role', 'Owner'], ['message_date', 'Message date'],
  ['response_due', 'Response due date'], ['category', 'Category'], ['grant_id', 'Linked grant'], ['pursuit_id', 'Linked pursuit'],
  ['application_id', 'Linked application'], ['award_id', 'Linked award'], ['reply_to_id', 'Message it answers'],
];
const SHOWN = new Set<keyof Correspondence>(['message_date', 'response_due', 'owner_role']);

function reject(reason: string): never {
  throw new HttpError(422, reason);
}

async function remove(ctx: RequestContext) {
  const user = await ctx.user();
  await deleteRecord(user.id, KIND, ctx.params.id);
  await releaseTasks(user.id, ctx.params.id);
  logger.info('correspondence_deleted', { user_id: user.id, correspondence_id: ctx.params.id });
  return { deleted: true };
}

// --- Attachments ---------------------------------------------------------------------

function tooBig(limit: number): HttpError {
  return new HttpError(413, `That file is too large. The limit is ${Math.floor(limit / (1024 * 1024))} MB. Save just the pages that matter as a new PDF, or paste the text.`);
}

async function attach(ctx: RequestContext) {
  const user = await ctx.user();
  const before = await requireRecord(user.id, KIND, ctx.params.id);
  const limit = maxUploadBytes();
  if (Number(ctx.req.headers.get('content-length') || 0) > limit + FORM_OVERHEAD_BYTES) throw tooBig(limit);
  const file = (await ctx.formData()).get('file');
  if (!file || typeof file === 'string') throw new HttpError(422, 'No file was uploaded. Choose a PDF, Word (.docx), or text (.txt) file and try again.');
  const name = (file.name || '').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(-200);
  if (!isAllowedDocument(name)) throw new HttpError(400, INVALID_DOCUMENT_TYPE);
  if (file.size > limit) throw tooBig(limit);
  if (file.size === 0) throw new HttpError(400, `"${name}" is empty (0 bytes). Check that you picked the right file.`);
  if (before.attachments.length >= LIMITS.attachments) throw tooMany();
  const full = await extractDocumentText(new Uint8Array(await file.arrayBuffer()), name);
  const text = cutText(full, LIMITS.attachment);
  const saved = await updateRecord(user.id, KIND, before.id, (record) => {
    if (record.attachments.some((item) => item.name === name && item.text === text)) return undefined; // the same file again
    if (record.attachments.length >= LIMITS.attachments) throw tooMany();
    const kept = full.length > text.length ? ` (the first ${text.length.toLocaleString('en-US')} of ${full.length.toLocaleString('en-US')} characters)` : '';
    return bump(record, { ...record, attachments: [...record.attachments, { name, chars: full.length, text }] }, `Attached ${name}${kept}`);
  });
  changed('correspondence_attached', user.id, saved, { attachments: saved.attachments.length, chars: full.length });
  return saved;
}

const tooMany = () => new HttpError(422, `A message can hold ${LIMITS.attachments} attachments. Log a separate message for the rest.`);

// --- Questions ------------------------------------------------------------------------

async function postItem(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  const saved = await updateRecord(user.id, KIND, ctx.params.id, (record) => addItem(record, body));
  const { record, created } = await ensureTasks(user.id, saved);
  changed('correspondence_item_added', user.id, record, { items: record.items.length, tasks_created: created });
  return record;
}

async function putItem(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  const itemId = ctx.params.itemId;
  let before = null as Correspondence['items'][number] | null;
  const saved = await updateRecord(user.id, KIND, ctx.params.id, (record) => {
    before = record.items.find((item) => item.id === itemId) ?? null;
    return changeItem(record, itemId, body);
  });
  const after = saved.items.find((item) => item.id === itemId);
  if (before && after) await syncTask(user.id, saved.id, before, after);
  changed('correspondence_item_changed', user.id, saved, { item_id: itemId, item_status: after?.status });
  return saved;
}

// --- Drafts, approval, sending ------------------------------------------------------------

async function saveDraft(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  const text = textField(body, 'body', LIMITS.draft, true);
  const draftId = textField(body, 'draft_id', 100);
  const saved = await updateRecord(user.id, KIND, ctx.params.id, (record) => {
    requireDraftable(record);
    if (!text) throw new HttpError(422, 'Write the reply before saving it.');
    return draftId ? editDraft(record, draftId, text, body.version) : addDraft(record, manualDraft(text), 'Reply written', body.version);
  });
  changed('correspondence_draft_saved', user.id, saved, { drafts: saved.drafts.length, edited: Boolean(draftId), chars: text?.length });
  return saved;
}

async function putClaim(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  if (typeof body.confirmed !== 'boolean') throw new HttpError(422, '"confirmed" must be true or false.');
  const confirmed = body.confirmed;
  const { id, draftId, claimId } = ctx.params;
  const saved = await updateRecord(user.id, KIND, id, (record) => confirmClaim(record, draftId, claimId, confirmed, body.version));
  changed('correspondence_claim_confirmed', user.id, saved, { draft_id: draftId, claim_id: claimId, confirmed });
  return saved;
}

async function approve(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  const facts = await liveFacts(user.id, await requireRecord(user.id, KIND, ctx.params.id));
  let refused = null as HttpError | null;
  const saved = await updateRecord(user.id, KIND, ctx.params.id, (record) => {
    refused = null;
    const old = record.drafts.find((item) => item.id === ctx.params.draftId);
    const now = old && !isOver(record) ? withoutStale(old, LIVE_REFS, facts) : old;
    if (!old || now === old) return approveDraft(record, ctx.params.draftId, body.version);
    // The award or submission changed since the reply was written: show which statements went stale, and don't approve.
    const changedRecord = withDraftChange(record, record.drafts.map((item) => (item.id === old.id ? now! : item)), now!, 'Your records changed since this reply was written, so statements citing them need another look', body.version);
    try {
      approveDraft(changedRecord, old.id);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      refused = new HttpError(error.status, `Your records changed since this reply was written. ${error.detail}`, error.extra, error.logDetail);
    }
    return changedRecord;
  });
  if (refused) throw refused;
  changed('correspondence_approved', user.id, saved, { draft_id: ctx.params.draftId });
  return saved;
}

async function sent(ctx: RequestContext) {
  const user = await ctx.user();
  const body = await ctx.json<Body>();
  await requireRecord(user.id, KIND, ctx.params.id);
  const date = sentDate(body);
  const note = textField(body, 'note', LIMITS.note, true);
  const saved = await updateRecord(user.id, KIND, ctx.params.id, (record) => recordSent(record, date, note, body.version));
  changed('correspondence_sent_recorded', user.id, saved);
  return saved;
}

// --- AI steps ---------------------------------------------------------------------------------

async function readable(ctx: RequestContext): Promise<{ userId: string; record: Correspondence }> {
  const user = await ctx.user();
  const record = await requireRecord(user.id, KIND, ctx.params.id);
  if (!record.body && !record.attachments.length) throw new HttpError(422, 'There is no text to read yet. Attach the letter first.');
  return { userId: user.id, record };
}

async function extract(ctx: RequestContext) {
  const { userId, record } = await readable(ctx);
  if (record.direction === 'outgoing') throw new HttpError(422, "This is a message you sent. AI reading is for a funder's messages.");
  await requireApiKey(userId);
  return startJob(ctx, 'correspondence_extract', { correspondence_id: record.id }, { exclusiveKey: `correspondence_extract:${record.id}` });
}

async function draft(ctx: RequestContext) {
  const { userId, record } = await readable(ctx);
  if (record.direction === 'outgoing') throw new HttpError(422, "This is a message you sent. Log the funder's message to draft a reply to it.");
  requireDraftable(record);
  if (record.drafts.length >= LIMITS.drafts) throw new HttpError(422, `This message already has ${LIMITS.drafts} drafts. Edit one of them instead.`);
  const instruction = textField(await ctx.json<Body>(), 'instruction', LIMITS.note, true);
  await requireApiKey(userId);
  return startJob(ctx, 'correspondence_draft', { correspondence_id: record.id, instruction }, { exclusiveKey: `correspondence_draft:${record.id}` });
}

export function registerCorrespondenceRoutes(router: Router): void {
  const base = '/api/correspondence';
  const one = `${base}/:id`;
  /** An id that can't be one of ours is a plain 404, not a storage error. */
  const guarded = <T>(handler: (ctx: RequestContext) => Promise<T>) => async (ctx: RequestContext) => {
    if (ctx.params.id && !/^[\w-]{1,100}$/.test(ctx.params.id)) {
      await ctx.user();
      throw notFound(KIND);
    }
    return handler(ctx);
  };
  router.get(base, list);
  router.post(base, create);
  router.get(one, guarded(get));
  router.put(one, guarded(change));
  router.delete(one, guarded(remove));
  router.post(`${one}/attachments`, guarded(attach));
  router.post(`${one}/items`, guarded(postItem));
  router.put(`${one}/items/:itemId`, guarded(putItem));
  router.post(`${one}/extract`, guarded(extract));
  router.post(`${one}/draft`, guarded(draft));
  router.post(`${one}/drafts`, guarded(saveDraft));
  router.put(`${one}/drafts/:draftId/claims/:claimId`, guarded(putClaim));
  router.post(`${one}/drafts/:draftId/approve`, guarded(approve));
  router.post(`${one}/sent`, guarded(sent));
}
