/**
 * Projects: what the money is for, and how much is still needed.
 *
 * Money rule (decided here): each dollar counts once. An award linked to the project counts through
 * its award record. A line in `committed` that is the same money is left out of committed_cents:
 *   - for certain, when the line names the award (`award_id`), whatever became of that award;
 *   - as a match, when the line's source is the award's funder or title and the amount is the same
 *     now or before an approved amendment (one line per award). The view then says so in `warnings`.
 * The same funder with a different amount is counted, with a warning to link it. 'requested' lines
 * and pending awards never count as funding.
 */
import { HttpError } from '../errors';
import { logger } from '../log';
import { seedTemplates } from './projectTemplates';
import { listApplicants } from './workspaceApplicants';
import {
  assertRoom, changedFields, choiceField, countWords, dateField, idField, isObject, moneyField, nameField, sent, textField, textListField, versionField, type Body,
} from './fields';
import { centsField, formatCents } from './money';
import { bump, deleteItem, getItem, listItems, listRecords, madeJustNow, newBase, newLifecycleId, notFound, sameContent, updateItem, updateItems } from './repo';
import type { Award, CommittedFunding, Project } from './types';
import type { ProjectView } from './views';

const PURPOSES = ['secular', 'religious', 'mixed', 'unknown'] as const;
const READINESS = ['idea', 'defined', 'approved', 'ready'] as const;
const STATUSES = ['active', 'funded', 'on_hold', 'archived'] as const;
const MAX_FUNDING_LINES = 100;

export const projectTemplates = seedTemplates;

function fundingLines(body: Body): CommittedFunding[] | undefined {
  const value = body.committed;
  if (value === undefined) return undefined;
  if (value === null) return [];
  if (!Array.isArray(value) || !value.every(isObject)) throw new HttpError(422, '"committed" must be a list of funding lines.');
  if (value.length > MAX_FUNDING_LINES) throw new HttpError(422, `A project can hold ${MAX_FUNDING_LINES} funding lines at most. Combine small ones.`);
  const seen = new Set<string>();
  return value.map((line, index) => {
    const at = (error: unknown): never => {
      throw error instanceof HttpError ? new HttpError(422, `Funding line ${index + 1}: ${error.detail}`) : error;
    };
    try {
      const source = nameField(line, 'source', 200);
      if (!source) throw new HttpError(422, '"source" is required: who the money comes from.');
      const amount = centsField(line.amount_cents, 'amount_cents');
      if (amount === null) throw new HttpError(422, '"amount_cents" is required.');
      if (line.counts_as_match !== undefined && line.counts_as_match !== null && typeof line.counts_as_match !== 'boolean') {
        throw new HttpError(422, '"counts_as_match" must be true or false.');
      }
      const given = idField(line, 'id');
      const id = given && !seen.has(given) ? given : newLifecycleId('fund');
      seen.add(id);
      return {
        id,
        source,
        amount_cents: amount,
        // Not promised unless the person says so.
        status: choiceField(line, 'status', ['committed', 'requested'] as const) ?? 'requested',
        counts_as_match: line.counts_as_match === true,
        award_id: idField(line, 'award_id') ?? null,
      };
    } catch (error) {
      return at(error);
    }
  });
}

/** The project fields in a body, checked. Shared with restore. */
export function projectFields(body: Body): Partial<Project> {
  return sent({
    name: nameField(body, 'name', 200),
    applicant_id: idField(body, 'applicant_id'),
    description: body.description === undefined ? undefined : (textField(body, 'description', 10_000) ?? ''),
    tags: textListField(body, 'tags', 30, 60)?.map((tag) => tag.toLowerCase().replace(/[\s-]+/g, '_')),
    purpose: choiceField(body, 'purpose', PURPOSES),
    beneficiaries: textField(body, 'beneficiaries', 5000),
    need: textField(body, 'need', 10_000),
    outcomes: textField(body, 'outcomes', 10_000),
    total_cost_cents: moneyField(body, 'total_cost_cents'),
    committed: fundingLines(body),
    start_date: dateField(body, 'start_date'),
    end_date: dateField(body, 'end_date'),
    readiness: choiceField(body, 'readiness', READINESS),
    owner_role: textField(body, 'owner_role', 100),
    status: choiceField(body, 'status', STATUSES),
    notes: textField(body, 'notes', 10_000),
  });
}

export const PROJECT_DEFAULTS: Omit<Project, keyof ReturnType<typeof newBase> | 'name'> = {
  applicant_id: null, description: '', tags: [], purpose: 'unknown', beneficiaries: null, need: null, outcomes: null, total_cost_cents: null,
  committed: [], start_date: null, end_date: null, readiness: 'idea', owner_role: null, status: 'active', notes: null,
};

function assertDates(project: Project): void {
  if (project.start_date && project.end_date && project.end_date < project.start_date) {
    throw new HttpError(422, 'The project ends before it starts. Check "start_date" and "end_date".');
  }
}

async function assertLinks(userId: string, fields: Partial<Project>, before: Project | null): Promise<void> {
  if (fields.applicant_id && fields.applicant_id !== before?.applicant_id) {
    if (!(await listApplicants(userId)).some((applicant) => applicant.id === fields.applicant_id)) throw notFound('applicants');
  }
  const known = new Set((before?.committed ?? []).map((line) => line.award_id));
  const wanted = (fields.committed ?? []).map((line) => line.award_id).filter((id): id is string => Boolean(id) && !known.has(id));
  if (wanted.length) {
    const awards = new Set((await listRecords(userId, 'awards')).map((award) => award.id));
    if (wanted.some((id) => !awards.has(id))) throw notFound('awards');
  }
}

// --- Money ---------------------------------------------------------------------

/**
 * What an award brings in: the awarded amount once the funder has decided (conditional, active,
 * reporting, closed); only what was received for one that was terminated; nothing while it is pending or declined.
 */
export function awardFunding(award: Award): number {
  if (award.status === 'pending' || award.status === 'declined') return 0;
  if (award.status === 'terminated') return receivedCents(award);
  return award.awarded_cents ?? 0;
}

export const receivedCents = (award: Award): number => (award.payments ?? []).reduce((total, payment) => total + (payment.received_cents ?? 0), 0);
export const spentCents = (award: Award): number =>
  (award.expenses ?? []).reduce((total, expense) => total + (expense.fund === 'grant' ? expense.amount_cents : 0), 0);

const plain = (text: string | null | undefined) => (text ?? '').normalize('NFKC').toLowerCase().replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sameSource = (line: CommittedFunding, award: Award) => {
  const source = plain(line.source);
  return source !== '' && (source === plain(award.funder) || source === plain(award.title));
};
/** What the award brings in now, and what it was before each approved amendment: the line may still say the first amount. */
const amountsOf = (award: Award) => [awardFunding(award), ...(award.amendments ?? []).flatMap((item) => (item.status === 'approved' && item.previous?.awarded_cents ? [item.previous.awarded_cents] : []))];
const sum = (lines: CommittedFunding[]) => lines.reduce((total, line) => total + line.amount_cents, 0);

const NO_MONEY: Partial<Record<Award['status'], string>> = { pending: 'is still waiting for a decision', declined: 'was declined', terminated: 'ended before any money arrived' };

export function projectView(project: Project, awards: Award[]): ProjectView {
  const linked = awards.filter((award) => award.project_id === project.id);
  const funded = linked.filter((award) => awardFunding(award) > 0);
  const promised = project.committed.filter((line) => line.status === 'committed');
  const counted: CommittedFunding[] = [];
  const warnings: string[] = [];
  const matched = new Set<string>();
  const live: CommittedFunding[] = [];
  const rest: CommittedFunding[] = [];
  for (const line of promised) {
    const own = line.award_id ? awards.find((award) => award.id === line.award_id) : undefined;
    if (own && awardFunding(own) === 0) {
      // The line is that award's money, and there is none: still waiting, turned down, or ended before a payment.
      if (own.status !== 'pending' || own.project_id !== project.id) warnings.push(`${line.source} (${formatCents(line.amount_cents)}) is tied to an award that ${NO_MONEY[own.status] ?? 'has no amount yet'}, so it isn't counted.`);
      continue;
    }
    live.push(line);
    if (own?.project_id === project.id) matched.add(own.id);
    else rest.push(line);
  }
  for (const line of rest) {
    const twin = funded.find((award) => !matched.has(award.id) && sameSource(line, award) && amountsOf(award).includes(line.amount_cents));
    if (twin) {
      matched.add(twin.id);
      warnings.push(`${line.source} (${formatCents(line.amount_cents)}) is listed as committed funding and also recorded as an award. It is counted once, as the award.`);
      continue;
    }
    counted.push(line);
    const close = funded.find((award) => !matched.has(award.id) && sameSource(line, award));
    if (close) {
      warnings.push(
        `${line.source} is listed as committed funding (${formatCents(line.amount_cents)}) and also has an award (${formatCents(awardFunding(close))}). If they are the same money, remove the funding line so it isn't counted twice.`,
      );
    }
  }
  const committed = sum(counted);
  const awarded = linked.reduce((total, award) => total + awardFunding(award), 0);
  const unknown = linked.filter((award) => !['pending', 'declined', 'terminated'].includes(award.status) && award.awarded_cents === null).length;
  if (unknown) warnings.push(`${unknown === 1 ? 'One award' : `${unknown} awards`} linked to this project ${unknown === 1 ? 'has' : 'have'} no amount yet, so the amount still needed may be too high.`);
  return {
    ...project,
    committed_cents: committed,
    requested_cents: sum(project.committed.filter((line) => line.status === 'requested')),
    match_available_cents: sum(live.filter((line) => line.counts_as_match)),
    awarded_cents: awarded,
    gap_cents: project.total_cost_cents === null ? null : Math.max(0, project.total_cost_cents - committed - awarded),
    warnings,
  };
}

// --- Calls -----------------------------------------------------------------------

export async function listProjects(userId: string): Promise<ProjectView[]> {
  const [projects, awards] = await Promise.all([listItems(userId, 'projects'), listRecords(userId, 'awards')]);
  return projects.map((project) => projectView(project, awards));
}

const view = async (userId: string, project: Project) => projectView(project, await listRecords(userId, 'awards'));

export async function createProject(userId: string, body: Body): Promise<ProjectView> {
  const fields = projectFields(body);
  if (!fields.name) throw new HttpError(422, '"name" is required: a few words for what the money is for.');
  const project: Project = { ...PROJECT_DEFAULTS, ...fields, name: fields.name, ...newBase('projects') };
  assertDates(project);
  await assertLinks(userId, fields, null);
  let first: Project | undefined;
  await updateItems(userId, 'projects', (items) => {
    first = items.find((item) => madeJustNow(item) && sameContent(item, project));
    if (first) return undefined;
    assertRoom(items, 'projects');
    return [...items, project];
  });
  if (first) return view(userId, first);
  logger.info('project_created', { user_id: userId, project_id: project.id, funding_lines: project.committed.length });
  return view(userId, project);
}

export async function updateProject(userId: string, id: string, body: Body): Promise<ProjectView> {
  const fields = projectFields(body);
  const version = versionField(body);
  const current = await getItem(userId, 'projects', id);
  if (!current) throw notFound('projects');
  await assertLinks(userId, fields, current);
  const saved = await updateItem(userId, 'projects', id, (before) => {
    const after = { ...before, ...fields };
    assertDates(after);
    const changed = changedFields(before, after);
    const lines = changed.filter((field) => field !== 'status' && field !== 'readiness').join(', ');
    const next = bump(
      before,
      after,
      [
        ...(before.status !== after.status ? [`Status changed from ${before.status} to ${after.status}`] : []),
        ...(before.readiness !== after.readiness ? [`Readiness changed from ${before.readiness} to ${after.readiness}`] : []),
        ...(lines ? [`Changed ${lines}`] : []),
      ],
      version,
    );
    return changed.length ? next : before;
  });
  logger.info('project_updated', { user_id: userId, project_id: id, version: saved.version, fields: Object.keys(fields) });
  return view(userId, saved);
}

export async function removeProject(userId: string, id: string): Promise<void> {
  if (!(await getItem(userId, 'projects', id))) throw notFound('projects');
  const [pursuits, awards] = await Promise.all([listItems(userId, 'pursuits'), listRecords(userId, 'awards')]);
  const used = countWords([
    [pursuits.filter((pursuit) => pursuit.project_id === id).length, 'pursuit'],
    [awards.filter((award) => award.project_id === id).length, 'award'],
  ]);
  if (used) {
    throw new HttpError(409, `This project is used by ${used}, so it can't be deleted without losing what the money was for. Archive it instead: it leaves your active list and keeps its history.`);
  }
  await deleteItem(userId, 'projects', id);
  logger.info('project_deleted', { user_id: userId, project_id: id });
}
