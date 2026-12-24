/**
 * Everything that changes an award. Each change is one compare-and-swap on the award's record, so two
 * people editing at once both keep their work, and a caller that sends the `version` it read gets a
 * clear 409 when someone saved in between.
 */
import crypto from 'node:crypto';

import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { logger } from '../log';
import { getApplication, getProfile } from '../repo';
import { getGrantOrFoundation } from '../services/ai';
import { kv, update } from '../store';
import { applicantsFor } from './applicants';
import {
  AWARD_STATUSES, type Body, dateField, describeChanges, listField, readAmendment, readExpense, readPayment, readReport, readTerms, textField,
} from './awardFields';
import { approvalBlockers, checkDraft, reportEvidence } from './awardReport';
import { assertConditionsMet, assertMove, assertNotClosed, assertSound, decideAmendment } from './awardRules';
import { awardView, openItems } from './awardTotals';
import { formatCents, readableDay } from './money';
import { bump, deleteRecord, getItem, getRecord, listItems, listRecords, madeJustNow, newBase, recordKey, requireRecord, sameContent, SAVED_ELSEWHERE, updateItems, updateRecord } from './repo';
import type { Award, AwardReport, AwardStatus, AwardView, DraftClaim, Task } from './types';

type PartKind = 'payments' | 'expenses' | 'reports' | 'amendments';
const PART_NAME: Record<PartKind, string> = { payments: 'Payment', expenses: 'Expense', reports: 'Report', amendments: 'Amendment' };
type Change = { next: Award; what?: string | string[] } | undefined;

/** One atomic change. `fn` sees the newest record, and may answer undefined to change nothing. */
export async function changeAward(userId: string, awardId: string, body: Body, event: string, fn: (award: Award) => Change, fields: Record<string, unknown> = {}): Promise<AwardView> {
  let changed = false;
  let saved: Award;
  try {
    saved = await updateRecord(userId, 'awards', awardId, (award) => {
      changed = false;
      if (body.version !== undefined && body.version !== null && body.version !== award.version) throw new HttpError(409, SAVED_ELSEWHERE);
      const change = fn(award);
      if (!change) return undefined;
      assertSound(change.next);
      changed = true;
      return bump(award, change.next, change.what);
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('too many simultaneous changes')) throw new HttpError(409, SAVED_ELSEWHERE);
    throw error;
  }
  if (changed) logger.info(event, { user_id: userId, award_id: awardId, version: saved.version, ...fields });
  return awardView(saved);
}

// --- Creating ------------------------------------------------------------------

export function blankAward(what: string): Award {
  return {
    ...newBase('awards', what),
    title: '', funder: '', external_id: null, grant_id: null, pursuit_id: null, application_id: null, applicant_id: null, project_id: null, renews_id: null,
    status: 'pending', requested_cents: null, awarded_cents: null, match_required_cents: null, decision_on: null, term_start: null, term_end: null, purpose: null,
    conditions: [], owner_role: null, budget: [], payments: [], expenses: [], metrics: [], reports: [], amendments: [], renewal_on: null, closed_on: null, source_note: null, notes: null,
  };
}

/** Saves an award under its id only if nothing is there yet. Answers false when something was. */
export async function saveIfNew(userId: string, award: Award): Promise<boolean> {
  let mine = false;
  await update<Award>(recordKey(userId, 'awards', award.id), (current) => {
    mine = current === null;
    return mine ? award : undefined;
  });
  return mine;
}

/** An id that is always the same for the same facts, so repeating the request can't make a second award. */
export const stableAwardId = (seed: string) => `awd_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;

const LINKS = ['grant_id', 'pursuit_id', 'application_id', 'applicant_id', 'project_id', 'renews_id'] as const;

/** Links sent in the body that differ from what is saved, each checked to be this person's own record. */
async function readLinks(userId: string, body: Body, current: Award | null): Promise<Partial<Award>> {
  const links: Partial<Award> = {};
  for (const field of LINKS) {
    const id = textField(body, field, 200);
    if (id === undefined || (current && id === current[field])) continue;
    links[field] = id;
    if (id === null) continue;
    const found =
      field === 'grant_id' ? await getGrantOrFoundation(userId, id)
        : field === 'application_id' ? await getApplication(userId, id)
          : field === 'renews_id' ? id !== current?.id && (await getRecord(userId, 'awards', id))
            : field === 'applicant_id' ? (await applicantsFor(userId, await getProfile(userId))).some((item) => item.id === id)
              : await getItem(userId, field === 'project_id' ? 'projects' : 'pursuits', id);
    if (!found) throw new HttpError(422, `"${field}" doesn't match anything in your records. Pick it from the list, or leave it blank.`);
  }
  return links;
}

/** Keeps the pursuit's side of the link right: it points at this award, and no other pursuit does. */
async function syncPursuitLink(userId: string, awardId: string, pursuitId: string | null): Promise<void> {
  await updateItems(userId, 'pursuits', (items) => {
    let changed = false;
    const next = items.map((item) => {
      if (item.id === pursuitId && !item.award_id) {
        changed = true;
        return bump(item, { ...item, award_id: awardId }, 'Linked to its award');
      }
      if (item.id !== pursuitId && item.award_id === awardId) {
        changed = true;
        return bump(item, { ...item, award_id: null }, 'Award link removed');
      }
      return item;
    });
    return changed ? next : undefined;
  });
}

function readStatus(body: Body): AwardStatus | undefined {
  if (body.status === undefined) return undefined;
  if (!AWARD_STATUSES.includes(body.status as AwardStatus)) throw new HttpError(422, `"status" must be one of: ${AWARD_STATUSES.join(', ')}.`);
  return body.status as AwardStatus;
}

const TAKEN = 'That pursuit already has an award recorded, so its money would be counted twice. Open that award and change it instead.';

async function assertPursuitFree(userId: string, pursuitId: string, awardId: string | null): Promise<void> {
  if ((await listRecords(userId, 'awards')).some((item) => item.pursuit_id === pursuitId && item.id !== awardId)) throw new HttpError(409, TAKEN);
}

/** Saves a new award once, however often the button is clicked: the same facts (or the same pursuit) make the same id. */
async function saveOnce(userId: string, award: Award): Promise<Award> {
  const { id: _id, created_at: _created, updated_at: _updated, history: _history, ...facts } = award;
  void [_id, _created, _updated, _history];
  const given = award.id;
  award.id = stableAwardId(`new|${award.pursuit_id ?? JSON.stringify(facts, (key, value) => (key === 'id' ? undefined : value))}`);
  const again = await getRecord(userId, 'awards', award.id);
  if (!(again && madeJustNow(again))) {
    if (award.pursuit_id) await assertPursuitFree(userId, award.pursuit_id, null);
    if (await saveIfNew(userId, award)) return award;
  }
  const first = await getRecord(userId, 'awards', award.id);
  if (first && madeJustNow(first) && sameContent({ ...first, id: '' }, { ...award, id: '' })) return first;
  if (first && award.pursuit_id && first.pursuit_id === award.pursuit_id) throw new HttpError(409, TAKEN);
  award.id = given;
  await saveIfNew(userId, award);
  return award;
}

export async function createAward(userId: string, body: Body): Promise<AwardView> {
  const award: Award = { ...blankAward('Created'), ...readTerms(body, null), ...(await readLinks(userId, body, null)), status: readStatus(body) ?? 'pending' };
  if (award.pursuit_id && !award.grant_id) award.grant_id = (await getItem(userId, 'pursuits', award.pursuit_id))?.grant_id ?? null;
  award.payments = (listField(body, 'payments') ?? []).map((item) => readPayment(item, null));
  award.expenses = (listField(body, 'expenses') ?? []).map((item) => readExpense(item, null));
  award.reports = (listField(body, 'reports') ?? []).map((item) => readReport(item, null));
  if (listField(body, 'amendments')?.length) throw new HttpError(422, 'Save the award first, then add its amendments.');
  award.closed_on = dateField(body, 'closed_on', { past: true }) ?? null;
  if (award.closed_on && award.status !== 'closed') throw new HttpError(422, '"closed_on" is only for an award whose status is "closed".');
  award.source_note ??= 'typed in';
  assertSound(award);
  assertConditionsMet(award);
  award.history[0].what = `Created (${award.source_note})`;
  const mine = await saveOnce(userId, award);
  if (mine !== award) return awardView(mine);
  if (award.pursuit_id) await syncPursuitLink(userId, award.id, award.pursuit_id);
  logger.info('award_created', { user_id: userId, award_id: award.id, status: award.status });
  return awardView(award);
}

// --- Editing -------------------------------------------------------------------

/** Still editable once an award is closed: nothing that changes what happened. */
const OPEN_WHEN_CLOSED = new Set<string>(['notes', 'owner_role', 'renewal_on', 'source_note', ...LINKS]);
const PART_PATHS: PartKind[] = ['payments', 'expenses', 'reports', 'amendments'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function editAward(userId: string, awardId: string, body: Body): Promise<AwardView> {
  const current = await requireRecord(userId, 'awards', awardId);
  const links = await readLinks(userId, body, current);
  if (links.pursuit_id) await assertPursuitFree(userId, links.pursuit_id, awardId);
  const status = readStatus(body);
  const saved = await changeAward(userId, awardId, body, 'award_updated', (award) => {
    for (const part of PART_PATHS) {
      if (body[part] !== undefined && !same(body[part], award[part])) throw new HttpError(422, `Change ${part} one at a time (/api/awards/{id}/${part}), not through the award itself.`);
    }
    if (body.closed_on !== undefined && (body.closed_on || null) !== award.closed_on) throw new HttpError(422, 'The closing date is set by "Close award".');
    const fields = Object.fromEntries(Object.entries({ ...readTerms(body, award), ...links }).filter(([key, value]) => !same(award[key as keyof Award], value))) as Partial<Award>;
    const moving = status !== undefined && status !== award.status;
    if (!moving && !Object.keys(fields).length) return undefined;
    if (moving) assertMove(award.status, status);
    else if (Object.keys(fields).some((key) => !OPEN_WHEN_CLOSED.has(key))) assertNotClosed(award);
    const next: Award = { ...award, ...fields, status: status ?? award.status };
    const what = describeChanges(award, fields);
    if (moving) {
      assertConditionsMet(next);
      what.push(`Status changed from ${award.status} to ${status}`);
      if (award.status === 'closed') {
        what.push(`Reopened (had been closed ${award.closed_on ?? 'on an unknown date'})`);
        next.closed_on = null;
      }
    }
    return { next, what };
  }, { fields: Object.keys(body).filter((key) => key !== 'version').slice(0, 40) });
  if (links.pursuit_id !== undefined) await syncPursuitLink(userId, awardId, links.pursuit_id);
  return saved;
}

export async function deleteAward(userId: string, awardId: string): Promise<void> {
  const award = await requireRecord(userId, 'awards', awardId);
  const holds = [
    award.payments.length ? 'payments' : '',
    award.expenses.length ? 'expenses' : '',
    award.reports.some((report) => report.status === 'submitted') ? 'submitted reports' : '',
  ].filter(Boolean);
  if (holds.length) {
    throw new HttpError(409, `This award has ${holds.join(' and ')}, so it can't be deleted: funders and auditors may ask for that history. Close it instead.`);
  }
  if ((await listRecords(userId, 'awards')).some((other) => other.renews_id === awardId)) {
    throw new HttpError(409, "Another award renews this one, so it can't be deleted. Close it instead, or delete the renewal first.");
  }
  await deleteRecord(userId, 'awards', awardId);
  await syncPursuitLink(userId, awardId, null);
  logger.info('award_deleted', { user_id: userId, award_id: awardId });
}

// --- Payments, expenses, reports, amendments --------------------------------------

const missing = (kind: PartKind) => new HttpError(404, `${PART_NAME[kind]} not found`);

function find<K extends PartKind>(award: Award, kind: K, partId: string): Award[K][number] {
  const part = (award[kind] as Array<{ id: string }>).find((item) => item.id === partId);
  if (!part) throw missing(kind);
  return part as Award[K][number];
}

const swap = <T extends { id: string }>(items: T[], next: T) => items.map((item) => (item.id === next.id ? next : item));

function partLine(kind: PartKind, part: Award[PartKind][number]): string {
  if ('spent_on' in part) return `${formatCents(part.amount_cents)} on ${readableDay(part.spent_on)} for ${part.description.slice(0, 200)}${part.fund === 'match' ? ' (matching funds)' : ''}`;
  if ('expected_cents' in part) {
    const got = part.received_cents === null ? 'not received' : `${formatCents(part.received_cents)} received${part.received_on ? ` ${part.received_on}` : ''}`;
    return `${part.label}, ${formatCents(part.expected_cents)} expected${part.expected_on ? ` ${readableDay(part.expected_on)}` : ''}, ${got}`;
  }
  return 'title' in part ? part.title : part.description.slice(0, 300);
}

export async function addPart(userId: string, awardId: string, kind: PartKind, body: Body): Promise<AwardView> {
  return changeAward(userId, awardId, body, 'award_part_added', (award) => {
    assertNotClosed(award);
    if (kind === 'amendments') {
      const amendment = readAmendment(body, null, award);
      const latest = award.amendments[award.amendments.length - 1];
      const terms = ({ requested_on, description, changes }: typeof amendment) => ({ requested_on, description, changes });
      if (latest && madeJustNow({ created_at: award.updated_at }) && sameContent(terms(latest), terms(amendment))) return undefined; // a double click
      const next = { ...award, amendments: [...award.amendments, amendment] };
      const asked = `Amendment requested: ${partLine(kind, amendment)}`;
      const decided = decision(body);
      if (!decided) return { next, what: asked };
      const change = decide(next, amendment.id, decided, body);
      return { next: change.next, what: [asked, ...[change.what ?? []].flat()] };
    }
    if (kind === 'reports') refuseReportStatus(body, null);
    const part = kind === 'payments' ? readPayment(body, null) : kind === 'expenses' ? readExpense(body, null) : readReport(body, null);
    const last = award[kind][award[kind].length - 1];
    if (last && madeJustNow({ created_at: award.updated_at }) && sameContent(last, part)) return undefined; // a double click
    return { next: { ...award, [kind]: [...award[kind], part] }, what: `${PART_NAME[kind]} added: ${partLine(kind, part)}` };
  }, { part: kind });
}

export async function editPart(userId: string, awardId: string, kind: PartKind, partId: string, body: Body): Promise<AwardView> {
  const tasks = kind === 'reports' ? await listItems(userId, 'tasks') : [];
  return changeAward(userId, awardId, body, 'award_part_updated', (award) => {
    const before = find(award, kind, partId);
    if (kind === 'reports') return editReport(award, before as AwardReport, body, tasks);
    if (kind === 'amendments') return editAmendment(award, partId, body);
    const after = kind === 'payments' ? readPayment(body, find(award, 'payments', partId)) : readExpense(body, find(award, 'expenses', partId));
    if (same(before, after)) return undefined;
    assertNotClosed(award);
    return { next: { ...award, [kind]: swap(award[kind] as Array<{ id: string }>, after) }, what: `${PART_NAME[kind]} changed from ${partLine(kind, before)} to ${partLine(kind, after)}` };
  }, { part: kind, part_id: partId });
}

export async function removePart(userId: string, awardId: string, kind: PartKind, partId: string, body: Body = {}): Promise<AwardView> {
  return changeAward(userId, awardId, body, 'award_part_removed', (award) => {
    const part = find(award, kind, partId);
    assertNotClosed(award);
    if ('claims' in part && part.status === 'submitted') throw new HttpError(409, FROZEN);
    if ('changes' in part && part.status !== 'requested') throw new HttpError(409, `This amendment was already ${part.status}, so it stays on the record.`);
    return { next: { ...award, [kind]: (award[kind] as Array<{ id: string }>).filter((item) => item.id !== partId) }, what: `${PART_NAME[kind]} removed: ${partLine(kind, part)}` };
  }, { part: kind, part_id: partId });
}

// --- Amendments ------------------------------------------------------------------

function decision(body: Body): 'approved' | 'denied' | null {
  if (body.status === undefined || body.status === 'requested') return null;
  if (body.status === 'approved' || body.status === 'denied') return body.status;
  throw new HttpError(422, '"status" must be one of: requested, approved, denied.');
}

function decide(award: Award, amendmentId: string, status: 'approved' | 'denied', body: Body): NonNullable<Change> {
  const amendment = find(award, 'amendments', amendmentId);
  const on = dateField(body, 'decided_on', { past: true }) ?? todayIso();
  const next = decideAmendment(award, amendment, status, on);
  return { next, what: [`Amendment ${status} ${on}: ${partLine('amendments', amendment)}`, ...(status === 'approved' ? describeChanges(award, amendment.changes) : [])] };
}

function editAmendment(award: Award, amendmentId: string, body: Body): Change {
  const before = find(award, 'amendments', amendmentId);
  const status = decision(body);
  if (before.status !== 'requested') {
    // Repeating the decision (a double click) changes nothing.
    if (status === before.status) return undefined;
    throw new HttpError(409, `This amendment was already ${before.status}${before.decided_on ? ` on ${before.decided_on}` : ''}. Record a new amendment to change the terms again.`);
  }
  assertNotClosed(award);
  const after = readAmendment(body, before, award);
  const next = { ...award, amendments: swap(award.amendments, after) };
  if (status) return decide(next, amendmentId, status, body);
  return same(before, after) ? undefined : { next, what: `Amendment request changed: ${partLine('amendments', after)}` };
}

// --- Reports ---------------------------------------------------------------------

export const FROZEN = 'This report was submitted, so it is kept exactly as it was sent. Add a new report if the funder asked for a correction.';

function refuseReportStatus(body: Body, before: AwardReport | null): void {
  const was = before?.status ?? 'not_started';
  if (body.status !== undefined && body.status !== was && body.status !== 'drafting') {
    throw new HttpError(422, 'A report\'s status changes on its own: use "Approve" once the draft is ready, and "Record submission" after you send it.');
  }
}

/** Confirmations are the only thing about a claim a person can set. */
function withConfirmations(claims: DraftClaim[], sentClaims: unknown): DraftClaim[] {
  if (sentClaims === undefined || sentClaims === null) return claims;
  if (!Array.isArray(sentClaims)) throw new HttpError(422, '"claims" must be a list.');
  return claims.map((claim) => {
    const match = sentClaims.find((item) => item && typeof item === 'object' && (item as DraftClaim).id === claim.id) as DraftClaim | undefined;
    return match && typeof match.confirmed === 'boolean' ? { ...claim, confirmed: match.confirmed } : claim;
  });
}

function editReport(award: Award, before: AwardReport, body: Body, tasks: Task[]): Change {
  const after = readReport(body, before);
  const draft = textField(body, 'draft', 100_000);
  after.claims = withConfirmations(after.claims, body.claims);
  if (draft !== undefined && draft !== before.draft) after.draft = draft;
  if (same(before, after) && (body.status === undefined || body.status === before.status)) return undefined;
  if (before.status === 'submitted') throw new HttpError(409, FROZEN);
  assertNotClosed(award);
  refuseReportStatus(body, before);
  const rewritten = after.draft !== before.draft;
  if (rewritten) after.claims = after.draft ? checkDraft(after.draft, after.claims, reportEvidence(award, after, tasks)) : [];
  // Approval was for that text, for that purpose: a change to either needs a fresh look. A due date doesn't.
  const unapproved = before.status === 'approved' && (!same({ ...before, due_date: null }, { ...after, due_date: null }) || body.status === 'drafting');
  if (rewritten || unapproved) {
    after.status = after.draft ? 'drafting' : 'not_started';
    after.approved_at = null;
  }
  if (same(before, after)) return undefined;
  const confirmed = after.claims.filter((claim) => claim.confirmed && before.claims.some((old) => old.id === claim.id && !old.confirmed));
  const what = [
    ...(rewritten ? [`Report draft edited: ${after.title}`] : []),
    ...confirmed.map((claim) => `Confirmed in "${after.title}": ${claim.text.slice(0, 300)}`),
    ...(unapproved ? [`Approval cleared: ${after.title}`] : []),
  ];
  return { next: { ...award, reports: swap(award.reports, after) }, what: what.length ? what : `Report updated: ${after.title}` };
}

export async function approveReport(userId: string, awardId: string, reportId: string, body: Body): Promise<AwardView> {
  const tasks = await listItems(userId, 'tasks');
  let blockers: string[] = [];
  const view = await changeAward(userId, awardId, body, 'award_report_checked', (award) => {
    blockers = [];
    const report = find(award, 'reports', reportId);
    if (report.status === 'submitted') throw new HttpError(409, FROZEN);
    assertNotClosed(award);
    if (!report.draft) throw new HttpError(409, 'There is no draft to approve yet. Write one, or have one drafted, first.');
    // The record may have changed since the draft was written, so every figure is checked again now.
    const claims = checkDraft(report.draft, report.claims, reportEvidence(award, report, tasks));
    const checked: AwardReport = { ...report, claims };
    blockers = approvalBlockers(checked);
    if (blockers.length) {
      const stale: AwardReport = { ...checked, status: 'drafting', approved_at: null };
      const plain = (list: DraftClaim[]) => list.map((claim) => ({ ...claim, id: '' }));
      if (same(plain(claims), plain(report.claims)) && report.status === 'drafting') return undefined;
      return { next: { ...award, reports: swap(award.reports, stale) }, what: report.status === 'approved' ? `Approval cleared, the record changed: ${report.title}` : undefined };
    }
    if (report.status === 'approved') return undefined;
    const approved: AwardReport = { ...checked, status: 'approved', approved_at: new Date().toISOString() };
    return { next: { ...award, reports: swap(award.reports, approved) }, what: `Report approved: ${report.title}` };
  }, { report_id: reportId });
  if (blockers.length) {
    const shown = blockers.slice(0, 5).join('; ');
    throw new HttpError(409, `This report isn't ready to approve: ${shown}${blockers.length > 5 ? `; and ${blockers.length - 5} more` : ''}. Fix or remove ${blockers.length === 1 ? 'it' : 'them'}, then approve.`, { blockers }, `report not approved: ${blockers.length} reason(s)`);
  }
  return view;
}

export async function submitReport(userId: string, awardId: string, reportId: string, body: Body): Promise<AwardView> {
  const on = dateField(body, 'submitted_on', { past: true });
  if (!on) throw new HttpError(422, 'Give the date it was submitted ("submitted_on").');
  const receipt = textField(body, 'receipt', 1000) ?? null;
  return changeAward(userId, awardId, body, 'award_report_submitted', (award) => {
    const report = find(award, 'reports', reportId);
    if (report.status === 'submitted') {
      if (report.submitted_on !== on || (receipt && report.receipt && receipt !== report.receipt)) throw new HttpError(409, FROZEN);
      if (!receipt || report.receipt) return undefined;
      return { next: { ...award, reports: swap(award.reports, { ...report, receipt }) }, what: `Receipt added for ${report.title}: ${receipt}` };
    }
    assertNotClosed(award);
    if (report.draft && report.status !== 'approved') throw new HttpError(409, "This report's draft hasn't been approved. Approve it first, or clear the draft if you sent something written elsewhere.");
    const how = report.draft ? '' : ', written outside GrantFinder';
    return {
      next: { ...award, reports: swap(award.reports, { ...report, status: 'submitted', submitted_on: on, receipt }) },
      what: `Report submitted ${on}${how}: ${report.title}${receipt ? ` (receipt: ${receipt})` : ''}`,
    };
  }, { report_id: reportId });
}

/** Saves a drafted report, unless a person changed or sent it while it was being written. */
export async function saveDraftedReport(userId: string, awardId: string, started: AwardReport, body: string, claims: DraftClaim[]): Promise<AwardView> {
  return changeAward(userId, awardId, {}, 'award_report_drafted', (award) => {
    const report = find(award, 'reports', started.id);
    if (report.status === 'submitted') throw new HttpError(409, FROZEN);
    assertNotClosed(award);
    if (report.draft !== started.draft) throw new HttpError(409, 'Someone edited this report while the draft was being written, so their text was kept. Draft it again to replace it.');
    return { next: { ...award, reports: swap(award.reports, { ...report, draft: body, claims, status: 'drafting', approved_at: null }) }, what: `Report drafted from the record: ${report.title}` };
  }, { report_id: started.id, claims: claims.length, unsupported: claims.filter((claim) => !claim.supported).length });
}

// --- Closing and renewing -----------------------------------------------------------

export async function closeAward(userId: string, awardId: string, body: Body): Promise<AwardView> {
  const on = dateField(body, 'closed_on', { past: true });
  if (!on) throw new HttpError(422, 'Give the closing date ("closed_on").');
  const reason = textField(body, 'override_reason', 2000) ?? null;
  return changeAward(userId, awardId, body, 'award_closed', (award) => {
    if (award.status === 'closed') {
      if (award.closed_on === on) return undefined;
      throw new HttpError(409, `This award was already closed${award.closed_on ? ` on ${award.closed_on}` : ''}.`);
    }
    if (!['active', 'reporting', 'terminated'].includes(award.status)) assertMove(award.status, 'closed');
    const open = openItems(award);
    if (open.length && !reason) {
      throw new HttpError(409, `This award isn't ready to close. Still open: ${open.join('; ')}. Settle ${open.length === 1 ? 'it' : 'them'}, or close anyway and say why.`, { open }, `award not ready to close: ${open.length} open`);
    }
    return {
      next: { ...award, status: 'closed', closed_on: on },
      what: [`Closed ${readableDay(on)}`, ...(open.length ? [`Closed with these still open: ${open.join('; ')}`.slice(0, 4000), `Reason given: ${reason}`] : [])],
    };
  });
}

/** The next cycle as its own award. Plans carry over blank; terms, money and history don't. */
export async function renewAward(userId: string, awardId: string): Promise<AwardView> {
  const award = await requireRecord(userId, 'awards', awardId);
  if (award.status === 'pending' || award.status === 'declined') throw new HttpError(409, 'Only an award you were given can be renewed. Add the next application as a new award instead.');
  const renewals = (await listRecords(userId, 'awards')).filter((item) => item.renews_id === awardId);
  const live = renewals.find((item) => item.status !== 'declined');
  if (live) return awardView(live);
  for (let attempt = renewals.length; ; attempt++) {
    const id = stableAwardId(`renew|${awardId}|${attempt}`);
    const fresh = blankAward(`Created as the renewal of "${award.title}"`);
    const next: Award = {
      ...fresh,
      id,
      title: `${award.title.replace(/\s*\(renewal\)$/, '').slice(0, 285)} (renewal)`,
      funder: award.funder, grant_id: award.grant_id, applicant_id: award.applicant_id, project_id: award.project_id, owner_role: award.owner_role,
      renews_id: awardId,
      budget: award.budget.map((line) => ({ id: line.id, category: line.category, approved_cents: 0 })),
      metrics: award.metrics.map((metric) => ({ id: metric.id, name: metric.name, target: null, actual: null, source: null })),
      source_note: `renewal of ${award.title}`.slice(0, 500),
    };
    if (await saveIfNew(userId, next)) {
      logger.info('award_renewed', { user_id: userId, award_id: awardId, renewal_id: id });
      return awardView(next);
    }
    const existing = await kv().get<Award>(recordKey(userId, 'awards', id));
    if (existing && existing.status !== 'declined') return awardView(existing);
  }
}
