/**
 * Pursuits: one grant cycle, one applicant, one project. The record copies the grant's name and
 * funder, so it still reads after the grant is retired, and a new cycle is a new pursuit.
 *
 * Only a person moves a pursuit. Nothing in the app sets submitted or awarded on its own: not an
 * export, not a linked award, not a passed deadline.
 */
import { dayOf, parseDate, todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { logger } from '../log';
import { getGrants, listApplications } from '../repo';
import { getGrantOrFoundation } from '../services/ai';
import type { Application, Grant } from '../types';
import {
  assertRoom, changedFields, choiceField, countWords, dateField, idField, moneyField, numberField, sent, textField, versionField, type Body,
} from './fields';
import { cycleOf, programKey } from './grantFacts';
import { bump, deleteItem, getItem, getRecord, listItems, listRecords, newBase, notFound, updateItems, updateRecord } from './repo';
import type { Pursuit, PursuitStage } from './types';
import { listApplicants } from './workspaceApplicants';

export const STAGES: PursuitStage[] = [
  'lead', 'qualifying', 'selected', 'preparing', 'internal_review', 'ready', 'submitted', 'awarded', 'declined', 'withdrawn', 'lapsed', 'passed',
];
/** Still working toward an application. */
export const PREPARING_STAGES: PursuitStage[] = ['lead', 'qualifying', 'selected', 'preparing', 'internal_review', 'ready'];

/**
 * Where each stage can go. Submitting is possible from the point a grant is selected, since plenty of
 * applications are one web form. Closed stages can reopen, because people click the wrong one.
 */
export const TRANSITIONS: Record<PursuitStage, PursuitStage[]> = {
  lead: ['qualifying', 'selected', 'preparing', 'passed', 'lapsed'],
  qualifying: ['lead', 'selected', 'preparing', 'passed', 'lapsed'],
  selected: ['qualifying', 'preparing', 'internal_review', 'ready', 'submitted', 'passed', 'lapsed'],
  preparing: ['selected', 'internal_review', 'ready', 'submitted', 'passed', 'lapsed'],
  internal_review: ['preparing', 'ready', 'submitted', 'passed', 'lapsed'],
  ready: ['preparing', 'internal_review', 'submitted', 'passed', 'lapsed'],
  submitted: ['ready', 'awarded', 'declined', 'withdrawn'],
  awarded: ['submitted', 'withdrawn'],
  declined: ['submitted'],
  withdrawn: ['submitted'],
  lapsed: ['lead', 'qualifying', 'selected', 'preparing', 'submitted', 'passed'],
  passed: ['lead', 'qualifying', 'selected', 'preparing'],
};
const NEEDS_REASON: PursuitStage[] = ['passed', 'declined', 'withdrawn'];
const AFTER_SUBMITTING: PursuitStage[] = ['submitted', 'awarded', 'declined', 'withdrawn'];
const stageWords = (stage: PursuitStage) => stage.replace(/_/g, ' ');

export const pursuitKey = (pursuit: Pick<Pursuit, 'grant_id' | 'cycle' | 'applicant_id' | 'project_id'>) =>
  [pursuit.grant_id, pursuit.cycle, pursuit.applicant_id ?? 'none', pursuit.project_id ?? 'none'].join('|');

export function cycleField(body: Body): string | undefined {
  const value = body.cycle;
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && (value === 'rolling' || value === 'unscheduled' || /^(19|20|21)\d{2}$/.test(value) || (/^\d{4}-/.test(value) && parseDate(value) === value))) return value;
  throw new HttpError(422, '"cycle" must be a due date (YYYY-MM-DD), a year (YYYY), "rolling" or "unscheduled".');
}

/** The pursuit fields in a body, checked. Shared with restore. */
export function pursuitFields(body: Body): Partial<Pursuit> {
  return sent({
    cycle: cycleField(body),
    applicant_id: idField(body, 'applicant_id'),
    project_id: idField(body, 'project_id'),
    application_id: idField(body, 'application_id'),
    award_id: idField(body, 'award_id'),
    stage: choiceField(body, 'stage', STAGES),
    reason: textField(body, 'reason', 2000),
    owner_role: textField(body, 'owner_role', 100),
    priority: choiceField(body, 'priority', ['high', 'normal', 'low'] as const),
    hours_estimate: numberField(body, 'hours_estimate', 10_000),
    requested_cents: moneyField(body, 'requested_cents'),
    submitted_on: dateField(body, 'submitted_on'),
    submission_receipt: textField(body, 'submission_receipt', 500),
    decision_on: dateField(body, 'decision_on'),
    next_step: textField(body, 'next_step', 500),
    next_step_due: dateField(body, 'next_step_due'),
    notes: textField(body, 'notes', 10_000),
  });
}

export const PURSUIT_DEFAULTS: Omit<Pursuit, keyof ReturnType<typeof newBase> | 'key' | 'grant_id' | 'grant_name' | 'funder' | 'cycle'> = {
  applicant_id: null, project_id: null, application_id: null, award_id: null, stage: 'lead', reason: null, owner_role: null, priority: 'normal',
  hours_estimate: null, requested_cents: null, submitted_on: null, submission_receipt: null, decision_on: null, next_step: null, next_step_due: null, notes: null,
};

/** What each stage needs to be true. `moved` is set when this save changes the stage (then a reason must come with it). */
function assertStage(pursuit: Pursuit, fields: Partial<Pursuit>, moved: boolean, today: string): void {
  const stage = pursuit.stage;
  if (NEEDS_REASON.includes(stage) && !(moved ? fields.reason : pursuit.reason)) {
    throw new HttpError(422, `Say why this was ${stage}, in a sentence. Send it as "reason": it helps next year.`);
  }
  if (AFTER_SUBMITTING.includes(stage)) {
    if (!pursuit.submitted_on) throw new HttpError(422, 'Enter the date it was submitted ("submitted_on").');
    if (pursuit.submitted_on > today) throw new HttpError(422, `The submitted date (${pursuit.submitted_on}) is in the future. Enter the day it was sent to the funder.`);
  } else if (pursuit.submitted_on) {
    throw new HttpError(422, `A submitted date goes with the "submitted" stage, and this pursuit is at "${stageWords(stage)}". Move it to submitted to record the date.`);
  }
  if (pursuit.decision_on && pursuit.submitted_on && pursuit.decision_on < pursuit.submitted_on) {
    throw new HttpError(422, `The decision date (${pursuit.decision_on}) is before the submitted date (${pursuit.submitted_on}).`);
  }
}

/** The award keeps its own link to the pursuit, so both sides say the same thing. */
async function syncAward(userId: string, pursuit: Pursuit, was: string | null): Promise<void> {
  if (pursuit.award_id === was) return;
  const link = (id: string, from: string | null, to: string | null, what: string) =>
    updateRecord(userId, 'awards', id, (award) => (award.pursuit_id === from ? bump(award, { ...award, pursuit_id: to }, what) : undefined));
  if (was && (await getRecord(userId, 'awards', was))) await link(was, pursuit.id, null, 'Pursuit link removed');
  if (pursuit.award_id) await link(pursuit.award_id, null, pursuit.id, 'Linked to its pursuit');
}

async function assertLinks(userId: string, fields: Partial<Pursuit>, before: Pursuit | null): Promise<void> {
  const changed = <K extends 'applicant_id' | 'project_id' | 'award_id' | 'application_id'>(field: K) => (fields[field] && fields[field] !== before?.[field] ? fields[field] : null);
  const applicant = changed('applicant_id');
  if (applicant && !(await listApplicants(userId)).some((item) => item.id === applicant)) throw notFound('applicants');
  const project = changed('project_id');
  if (project && !(await getItem(userId, 'projects', project))) throw notFound('projects');
  const award = changed('award_id');
  if (award) {
    const linked = await getRecord(userId, 'awards', award);
    if (!linked) throw notFound('awards');
    if (linked.pursuit_id && linked.pursuit_id !== before?.id) throw new HttpError(409, 'That award already belongs to another pursuit. Take it off that one first, so its money counts once.');
    if (before && (await listRecords(userId, 'awards')).some((item) => item.id !== award && item.pursuit_id === before.id)) throw new HttpError(409, 'This pursuit already has an award. Take that one off first, so its money counts once.');
  }
  const application = changed('application_id');
  if (application && !(await listApplications(userId)).some((app) => app.id === application)) throw new HttpError(404, 'Application not found');
}

// --- The writer's application for the grant ---------------------------------------------

/**
 * The writer keeps one application per grant, so it belongs to one cycle: the one a pursuit already
 * saved it for, else the cycle of the deadline it was opened with, else the newest pursuit's.
 */
export function applicationFor(pursuit: Pursuit, pursuits: Pursuit[], applications: Application[]): string | null {
  if (pursuit.application_id) return pursuit.application_id;
  const app = applications.find((item) => item.grant_id === pursuit.grant_id);
  if (!app) return null;
  const same = pursuits.filter((item) => item.grant_id === pursuit.grant_id);
  const cycle =
    same.find((item) => item.application_id === app.id)?.cycle ??
    same.find((item) => item.cycle === cycleOf(app.deadline, app.created_at ? dayOf(app.created_at) : todayIso()))?.cycle ??
    [...same].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.cycle;
  return cycle === pursuit.cycle ? app.id : null;
}

export const withApplications = (pursuits: Pursuit[], applications: Application[]): Pursuit[] =>
  pursuits.map((pursuit) => (pursuit.application_id ? pursuit : { ...pursuit, application_id: applicationFor(pursuit, pursuits, applications) }));

export async function listPursuits(userId: string): Promise<Pursuit[]> {
  const [pursuits, applications] = await Promise.all([listItems(userId, 'pursuits'), listApplications(userId)]);
  return withApplications(pursuits, applications);
}

// --- Calls -----------------------------------------------------------------------------

/** Create a pursuit, or return the one already there for the same grant cycle, applicant and project. */
export async function createPursuit(userId: string, body: Body): Promise<Pursuit> {
  const fields = pursuitFields(body);
  const grantId = idField(body, 'grant_id');
  if (!grantId) throw new HttpError(422, '"grant_id" is required.');
  const grant = await getGrantOrFoundation(userId, grantId);
  if (!grant) throw new HttpError(404, 'Grant not found');
  await assertLinks(userId, fields, null);
  const today = todayIso();
  const [applications, listed] = await Promise.all([fields.application_id ? [] : listApplications(userId), getGrants(userId)]);
  const listedIds = new Set(listed.map((item) => item.id));
  const program = programKey(grant.grant_name, grant.funder);
  const stage = fields.stage ?? 'lead';
  const base: Pursuit = {
    ...PURSUIT_DEFAULTS,
    ...fields,
    grant_id: grant.id,
    grant_name: grant.grant_name,
    funder: grant.funder,
    cycle: fields.cycle ?? cycleOf(grant.deadline, today),
    key: '',
    ...newBase('pursuits', `Created at stage ${stageWords(stage)}${fields.reason ? `: ${fields.reason}` : ''}`),
  };
  base.key = pursuitKey(base);
  assertStage(base, fields, true, today);
  let result = base;
  await updateItems(userId, 'pursuits', (items) => {
    const first =
      items.find((item) => item.key === base.key) ??
      // The same program under the id it had before the grant list was cleared and loaded again.
      items.find(
        (item) =>
          item.grant_id !== grant.id && !listedIds.has(item.grant_id) && programKey(item.grant_name, item.funder) === program && pursuitKey({ ...item, grant_id: grant.id }) === base.key,
      );
    if (first) {
      result = first;
      return undefined;
    }
    assertRoom(items, 'pursuits');
    result = { ...base, application_id: applicationFor(base, [...items, base], applications) };
    return [...items, result];
  });
  if (result.id === base.id) {
    await syncAward(userId, result, null);
    logger.info('pursuit_created', { user_id: userId, pursuit_id: result.id, grant_id: grant.id, cycle: result.cycle, stage, application_linked: Boolean(result.application_id) });
  }
  return result;
}

export async function updatePursuit(userId: string, id: string, body: Body): Promise<Pursuit> {
  const fields = pursuitFields(body);
  const version = versionField(body);
  const current = await getItem(userId, 'pursuits', id);
  if (!current) throw notFound('pursuits');
  await assertLinks(userId, fields, current);
  const today = todayIso();
  let from: PursuitStage = current.stage;
  let saved: Pursuit | null = null;
  await updateItems(userId, 'pursuits', (items) => {
    const before = items.find((item) => item.id === id);
    if (!before) throw notFound('pursuits');
    from = before.stage;
    const after: Pursuit = { ...before, ...fields };
    bump(before, after, null, version); // the version first: a stale tab should hear that, not a stage rule
    const moved = after.stage !== before.stage;
    if (moved && !TRANSITIONS[before.stage].includes(after.stage)) {
      throw new HttpError(
        409,
        `This can't go from "${stageWords(before.stage)}" to "${stageWords(after.stage)}". From here it can move to: ${TRANSITIONS[before.stage].map(stageWords).join(', ')}.`,
      );
    }
    const lines: string[] = [];
    if (moved) {
      const wasClosed = NEEDS_REASON.includes(before.stage) || before.stage === 'lapsed';
      if (wasClosed && (!fields.reason || fields.reason === before.reason)) after.reason = null;
      if (AFTER_SUBMITTING.includes(before.stage) && !AFTER_SUBMITTING.includes(after.stage)) {
        // Marked submitted by mistake: the old date stays in the history line below.
        after.submitted_on = null;
        after.submission_receipt = null;
        after.decision_on = null;
      } else if (after.stage === 'submitted' && fields.decision_on === undefined) {
        after.decision_on = null;
      }
      const detail = after.stage === 'submitted' && after.submitted_on ? ` on ${after.submitted_on}` : before.submitted_on && !after.submitted_on ? ` (it had been marked submitted on ${before.submitted_on})` : '';
      // A finished pursuit has nothing left to do; the step it had stays in the history.
      if ((NEEDS_REASON.includes(after.stage) || after.stage === 'lapsed') && before.next_step && fields.next_step === undefined) {
        after.next_step = null;
        after.next_step_due = null;
        lines.push(`Next step dropped: ${before.next_step}`);
      }
      lines.push(`Stage changed from ${stageWords(before.stage)} to ${stageWords(after.stage)}${detail}${fields.reason ? `: ${fields.reason}` : ''}`);
    }
    assertStage(after, fields, moved, today);

    if (AFTER_SUBMITTING.includes(before.stage) && AFTER_SUBMITTING.includes(after.stage)) {
      const swapped = (['cycle', 'applicant_id', 'project_id'] as const).filter((field) => before[field] !== null && before[field] !== after[field]);
      if (swapped.length) {
        throw new HttpError(409, `This was already submitted, so its ${swapped.map((field) => field.replace('_id', '')).join(' and ')} can't change. Add a new pursuit for the other one.`);
      }
    }
    after.key = pursuitKey(after);
    if (after.key !== before.key && items.some((item) => item.id !== id && item.key === after.key)) {
      throw new HttpError(409, 'You already have a pursuit for this grant with that cycle, applicant and project. Open that one instead.');
    }
    const other = changedFields(before, after).filter((field) => field !== 'stage' && !(moved && ['reason', 'submitted on', 'submission receipt', 'decision on'].includes(field)));
    if (other.length) lines.push(`Changed ${other.join(', ')}`);
    if (!changedFields(before, after).length) {
      saved = before;
      return undefined;
    }
    saved = bump(before, after, lines);
    return items.map((item) => (item.id === id ? saved! : item));
  });
  const result = saved! as Pursuit;
  await syncAward(userId, result, current.award_id);
  logger.info('pursuit_updated', { user_id: userId, pursuit_id: id, version: result.version, ...(from !== result.stage ? { from, to: result.stage } : {}) });
  return result;
}

export async function removePursuit(userId: string, id: string): Promise<void> {
  if (!(await getItem(userId, 'pursuits', id))) throw notFound('pursuits');
  const [awards, messages] = await Promise.all([listRecords(userId, 'awards'), listRecords(userId, 'correspondence')]);
  const used = countWords([
    [awards.filter((award) => award.pursuit_id === id).length, 'award'],
    [messages.filter((message) => message.pursuit_id === id).length, 'message'],
  ]);
  if (used) throw new HttpError(409, `This pursuit is linked to ${used}, so it can't be deleted. Mark it passed or withdrawn instead: it leaves your active list and keeps its history.`);
  await deleteItem(userId, 'pursuits', id);
  logger.info('pursuit_deleted', { user_id: userId, pursuit_id: id });
}

/** The grant a pursuit is about: by id, or its new record after the list was cleared and loaded again. */
export function grantLookup(grants: Grant[], today: string): (pursuit: Pursuit) => Grant | undefined {
  const byId = new Map(grants.map((grant) => [grant.id, grant]));
  return (pursuit) => {
    const own = byId.get(pursuit.grant_id);
    if (own) return own;
    const key = programKey(pursuit.grant_name, pursuit.funder);
    const same = grants.filter((grant) => programKey(grant.grant_name, grant.funder) === key);
    return same.length === 1 ? same[0] : same.find((grant) => cycleOf(grant.deadline, today) === pursuit.cycle);
  };
}

type GrantRef = Pick<Grant, 'id' | 'grant_name' | 'funder' | 'deadline'>;

/**
 * The pursuits of a grant, by id. Once the grant a pursuit was made from is gone (the list was cleared
 * and loaded again, so the program has a new id), by name, funder and cycle instead; the cycle only
 * has to agree when the list holds several records of the program.
 */
export function pursuitsByGrant(pursuits: Pursuit[], grants: GrantRef[], today: string): (grant: GrantRef) => Pursuit[] {
  const ids = new Set(grants.map((grant) => grant.id));
  const group = <T>(items: T[], keyOf: (item: T) => string) => {
    const lists = new Map<string, T[]>();
    for (const item of items) {
      const key = keyOf(item);
      const list = lists.get(key);
      if (list) list.push(item);
      else lists.set(key, [item]);
    }
    return lists;
  };
  const byId = group(pursuits.filter((pursuit) => ids.has(pursuit.grant_id)), (pursuit) => pursuit.grant_id);
  const orphans = group(pursuits.filter((pursuit) => !ids.has(pursuit.grant_id)), (pursuit) => programKey(pursuit.grant_name, pursuit.funder));
  const records = orphans.size ? group(grants, (grant) => programKey(grant.grant_name, grant.funder)) : new Map<string, GrantRef[]>();
  return (grant) => {
    const own = byId.get(grant.id) ?? [];
    if (!orphans.size) return own;
    const key = programKey(grant.grant_name, grant.funder);
    const only = (records.get(key) ?? []).length === 1;
    return [...own, ...(orphans.get(key) ?? []).filter((pursuit) => only || pursuit.cycle === cycleOf(grant.deadline, today))];
  };
}
