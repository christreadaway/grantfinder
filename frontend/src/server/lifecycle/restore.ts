/**
 * Restore: add what a backup has and the account doesn't.
 *
 * - A dry run (the default) answers the same counts and problems without saving anything.
 * - A record already there, by id, is kept as it is: a restore never overwrites newer work.
 * - The same thing under another id also counts as there: a grant with the same name and funder, a
 *   foundation with the same name, an application for the same grant, an applicant with the same name and type, a pursuit for the same cycle, a
 *   task from the same source. Records in the file that point at it are pointed at the one kept.
 * - User ids in the file are ignored.
 */
import { HttpError } from '../errors';
import { logger } from '../log';
import {
  applicationKey, applicationsPrefix, getFoundations, getGrants, getProfile, listApplications, matchesPrefix, updateFoundations, updateGrants, updateProfile,
} from '../repo';
import { foundationGrantId, minimalProfile, questionnaireKey } from '../services/ai';
import { keyPart, kv, update } from '../store';
import type { Application, Foundation, Grant, MatchResults } from '../types';
import { applicantsFromProfile } from './applicants';
import type { Applicant } from './types';
import { BACKUP_FORMAT, BACKUP_VERSION, MAX_BACKUP_BYTES, MAX_RESTORE_BYTES, writerPrefix } from './backup';
import { dismissalsKey, type Dismissals } from './dismissals';
import { isObject, type Body } from './fields';
import { programKey } from './grantFacts';
import { pursuitKey } from './pursuits';
import { listItems, recordKey, recordPrefix, updateItems, type ListKind, type ListKinds, type RecordKind } from './repo';
import * as check from './restoreChecks';
import { asSaved } from './workspaceApplicants';

export interface RestoreResult {
  dry_run: boolean;
  added: Record<string, number>;
  kept: Record<string, number>;
  problems: string[];
}

const MAX_PROBLEMS = 50;
const foundationName = (item: Pick<Foundation, 'foundation_name'>) => item.foundation_name.trim().toLowerCase();
/** One applicant per name and type, as when adding one by hand. */
const applicantName = (item: Pick<Applicant, 'name' | 'kind'>) => `${item.kind}|${item.name.trim().toLowerCase()}`;

export const tooLargeToRestore = (bytes: number) =>
  new HttpError(
    413,
    `This backup is ${(bytes / 1_000_000).toFixed(1)} MB, and one restore can take ${(MAX_BACKUP_BYTES / 1_000_000).toFixed(1)} MB. Download the backup in parts and restore them one at a time: a restore only adds what is missing.`,
  );

/** Every id in the file that stands for something the account already has, replaced, however deep. */
function repoint(value: unknown, ids: Map<string, string>): unknown {
  if (!ids.size) return value;
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => repoint(item, ids));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.split('/').map((part) => ids.get(part) ?? part).join('/'), repoint(item, ids)]));
}

class Report {
  added: Record<string, number> = {};
  kept: Record<string, number> = {};
  private notes: string[] = [];
  private more = 0;

  count(name: string, added: number, kept: number): void {
    this.added[name] = added;
    this.kept[name] = kept;
  }
  problem(text: string): void {
    if (this.notes.length < MAX_PROBLEMS) this.notes.push(text);
    else this.more += 1;
  }
  get problems(): string[] {
    return this.more ? [...this.notes, `And ${this.more} more like these.`] : this.notes;
  }
}

const LABELS: Record<string, string> = {
  grants: 'Grant', foundations: 'Foundation', applicants: 'Applicant', projects: 'Project', pursuits: 'Pursuit', tasks: 'Task', awards: 'Award',
  correspondence: 'Message', applications: 'Application', matches: 'Match results',
};
const label = (raw: unknown): string => {
  const record = isObject(raw) ? raw : {};
  const name = [record.name, record.title, record.grant_name, record.foundation_name, record.subject].find((value) => typeof value === 'string' && value.trim());
  return name ? ` ("${Array.from(name as string).slice(0, 60).join('')}")` : '';
};

/** The good records of one list, with a problem for each bad one. */
function readList<T>(data: Body, name: string, idOf: (item: T) => string, read: (raw: Body) => T, report: Report): T[] {
  const list = data[name];
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) {
    report.problem(`"${name}" is not a list, so none of it can be restored.`);
    return [];
  }
  const out: T[] = [];
  const seen = new Set<string>();
  list.forEach((raw, index) => {
    const where = `${LABELS[name]} ${index + 1}${label(raw)}`;
    try {
      if (!isObject(raw)) throw new HttpError(422, 'it is not a record.');
      const item = read(raw);
      if (seen.has(idOf(item))) throw new HttpError(422, 'the same id appears twice in the file. The first one is used.');
      seen.add(idOf(item));
      out.push(item);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      report.problem(`${where} was left out: ${error.detail}`);
    }
  });
  return out;
}

const byId = <T extends { id: string }>(item: T) => item.id;

export async function restore(userId: string, body: Body): Promise<RestoreResult> {
  const dryRun = body.dry_run !== false; // only a plain false saves
  const file = body.backup;
  if (!isObject(file) || file.format !== BACKUP_FORMAT || !isObject(file.data)) {
    throw new HttpError(422, "This file isn't a GrantFinder backup. Choose the .json file you downloaded with Back up.");
  }
  if (file.version !== BACKUP_VERSION) {
    throw new HttpError(422, `This backup is version ${String(file.version).slice(0, 20)}, and this GrantFinder reads version ${BACKUP_VERSION}. Update GrantFinder, or make the backup again.`);
  }
  check.assertShallow(file.data);
  const bytes = Buffer.byteLength(JSON.stringify(file));
  if (bytes > MAX_RESTORE_BYTES) throw tooLargeToRestore(bytes);
  const report = new Report();

  // --- What the account has ---
  const store = kv();
  const [profile, grants, foundations, apps, pursuits, tasks, applicants] = await Promise.all([
    getProfile(userId), getGrants(userId), getFoundations(userId), listApplications(userId), listItems(userId, 'pursuits'), listItems(userId, 'tasks'), listItems(userId, 'applicants'),
  ]);

  // --- The same things under other ids ---
  let data: Body = file.data;
  const list = (name: string) => (Array.isArray(data[name]) ? (data[name] as unknown[]).filter(isObject) : []);
  const same = new Map<string, string>();
  const alias = (from: unknown, to: string | undefined) => {
    if (typeof from === 'string' && check.ID_RE.test(from) && to && from !== to) same.set(from, to);
  };
  const grantIds = new Set(grants.map(byId));
  const grantByProgram = new Map([...grants].reverse().map((grant) => [programKey(grant.grant_name, grant.funder), grant.id]));
  for (const raw of list('grants')) {
    if (!grantIds.has(raw.id as string) && typeof raw.grant_name === 'string') alias(raw.id, grantByProgram.get(programKey(raw.grant_name, typeof raw.funder === 'string' ? raw.funder : '')));
  }
  const foundationByName = new Map(foundations.map((item) => [foundationName(item), item]));
  for (const raw of list('foundations')) {
    const mine = typeof raw.foundation_name === 'string' ? foundationByName.get(foundationName(raw as unknown as Foundation)) : undefined;
    if (!mine || typeof raw.id !== 'string') continue;
    alias(raw.id, mine.id);
    alias(foundationGrantId({ ...mine, id: raw.id }), foundationGrantId(mine)); // the "(Foundation)" grant made from it
  }
  data = repoint(data, same) as Body;
  same.clear();

  // The writer keeps one application per grant. When the account has one, the file's writing for it stays out.
  const appIds = new Set(apps.map(byId));
  const appByGrant = new Map(apps.map((app) => [app.grant_id, app.id]));
  const appsLeftOut = new Set<string>(appIds);
  for (const raw of list('applications')) {
    if (typeof raw.id !== 'string' || appIds.has(raw.id) || !appByGrant.has(raw.grant_id as string)) continue;
    appsLeftOut.add(raw.id);
    alias(raw.id, appByGrant.get(raw.grant_id as string));
  }
  // Before pursuits, whose identity includes who applies. Applied to the file's records at once for that reason.
  const applicantIds = new Set(applicants.map(byId));
  const people = new Map<string, string>();
  for (const raw of list('applicants')) {
    if (typeof raw.id !== 'string' || !check.ID_RE.test(raw.id) || applicantIds.has(raw.id) || typeof raw.name !== 'string') continue;
    const mine = applicants.find((item) => applicantName(item) === applicantName(raw as unknown as Applicant));
    if (mine) people.set(raw.id, mine.id);
  }
  data = { ...(repoint({ ...data, writer: null }, people) as Body), writer: data.writer };
  const pursuitIds = new Set(pursuits.map(byId));
  const pursuitByKey = new Map(pursuits.map((item) => [item.key, item.id]));
  for (const raw of list('pursuits')) {
    if (pursuitIds.has(raw.id as string) || typeof raw.grant_id !== 'string') continue;
    const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
    alias(raw.id, pursuitByKey.get(pursuitKey({ grant_id: raw.grant_id, cycle: text(raw.cycle) ?? 'unscheduled', applicant_id: text(raw.applicant_id), project_id: text(raw.project_id) })));
  }
  const taskIds = new Set(tasks.map(byId));
  const taskByOrigin = new Map(tasks.filter((item) => item.origin_key).map((item) => [item.origin_key!, item.id]));
  for (const raw of list('tasks')) if (!taskIds.has(raw.id as string) && typeof raw.origin_key === 'string') alias(raw.id, taskByOrigin.get(raw.origin_key));
  const writer = data.writer; // keyed by application, so read before the applications are repointed
  data = { ...(repoint({ ...data, writer: null }, same) as Body), writer };

  // --- Lists: one save each ---
  const addMissing = <T extends { id: string }>(current: T[], incoming: T[], also?: (item: T) => string | null) => {
    const ids = new Set(current.map(byId));
    const keys = new Set(current.map((item) => also?.(item)).filter(Boolean));
    const add = incoming.filter((item) => {
      const key = also?.(item);
      if (ids.has(item.id) || (key && keys.has(key))) return false;
      if (key) keys.add(key);
      return true;
    });
    return { next: [...current, ...add], added: add.length, kept: incoming.length - add.length };
  };
  /** Runs `plan` against what is saved now (again on a retry) and reports what it did. */
  async function saveList<T>(name: string, read: () => Promise<T[]>, write: (fn: (items: T[]) => T[] | undefined) => Promise<unknown>, plan: (items: T[]) => { next: T[]; added: number; kept: number }) {
    let done = { added: 0, kept: 0 };
    const run = (items: T[]) => {
      const result = plan(items);
      done = result;
      return result.added ? result.next : undefined;
    };
    if (dryRun) run(await read());
    else await write(run);
    report.count(name, done.added, done.kept);
  }

  // Applicants first: until some are saved the account shows stand-ins, and those must not vanish.
  const standIns = profile ? applicantsFromProfile(profile) : [];

  if (isObject(data.profile)) {
    try {
      const fields = check.profile(data.profile);
      let added = profile === null;
      if (!dryRun) {
        await updateProfile(userId, (current) => {
          added = current === null;
          return current ? undefined : { ...minimalProfile(userId), ...fields, id: null, user_id: userId };
        });
      }
      report.count('profile', added ? 1 : 0, added ? 0 : 1);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      report.problem(`The organization profile was left out: ${error.detail}`);
    }
  }

  const newGrants = readList<Grant>(data, 'grants', byId, (raw) => check.grant(raw, userId), report);
  await saveList('grants', () => getGrants(userId), (fn) => updateGrants(userId, fn), (items) => addMissing(items, newGrants));
  const newFoundations = readList<Foundation>(data, 'foundations', byId, (raw) => check.foundation(raw, userId), report);
  await saveList('foundations', () => getFoundations(userId), (fn) => updateFoundations(userId, fn), (items) => addMissing(items, newFoundations, foundationName));

  const life = async <K extends ListKind>(name: K, read: (raw: Body) => ListKinds[K], plan: (items: ListKinds[K][], incoming: ListKinds[K][]) => { next: ListKinds[K][]; added: number; kept: number }) => {
    const incoming = readList<ListKinds[K]>(data, name, byId, read, report);
    await saveList(name, () => listItems(userId, name), (fn) => updateItems(userId, name, fn), (items) => plan(items, incoming));
  };
  await life('applicants', check.applicant, (items, incoming) => {
    const result = addMissing(items, incoming, applicantName);
    if (items.length || !result.added) return result;
    const inFile = new Set(incoming.map(byId));
    return { ...result, next: [...standIns.filter((item) => !inFile.has(item.id)).map(asSaved), ...result.next] };
  });
  await life('projects', check.project, (items, incoming) => addMissing(items, incoming));
  await life('pursuits', check.pursuit, (items, incoming) => addMissing(items, incoming, (item) => item.key));
  await life('tasks', check.task, (items, incoming) => addMissing(items, incoming, (item) => item.origin_key));

  // --- One record per key: written only where nothing is saved ---
  const saveKeys = async (name: string, prefix: string, entries: Array<{ key: string; value: unknown; keep?: boolean }>) => {
    const existing = new Set(await store.list(prefix));
    let added = 0;
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(8, entries.length) }, async () => {
        while (next < entries.length) {
          const entry = entries[next++];
          if (entry.keep || existing.has(entry.key)) continue;
          if (dryRun || (await store.setIf(entry.key, entry.value, null))) added += 1;
        }
      }),
    );
    report.count(name, added, entries.length - added);
  };
  const records = async (kind: RecordKind, read: (raw: Body) => { id: string }) =>
    saveKeys(kind, recordPrefix(userId, kind), readList(data, kind, byId, read, report).map((value) => ({ key: recordKey(userId, kind, value.id), value })));
  await records('awards', check.award);
  await records('correspondence', check.message);

  const matches = readList<MatchResults>(data, 'matches', (item) => item.session_id, (raw) => check.matchResults(raw, userId), report);
  await saveKeys('matches', matchesPrefix(userId), matches.map((value) => ({ key: `${matchesPrefix(userId)}${keyPart(value.session_id)}`, value })));

  const appsInFile = new Set(readList<Application>(file.data, 'applications', byId, (raw) => check.application(raw, userId), new Report()).map(byId));
  const writing: Array<{ key: string; value: unknown; keep?: boolean }> = [];
  for (const [key, value] of Object.entries(isObject(writer) ? writer : {})) {
    try {
      const record = check.writerRecord(key, value);
      const [area, owner] = key.split('/');
      const byApp = area === 'apps' || area === 'checklist';
      if (byApp && !appsInFile.has(owner) && !appsLeftOut.has(owner)) throw new HttpError(422, 'its application is not in this backup.');
      writing.push({ key: `${writerPrefix(userId)}${key}`, value: record, keep: byApp && appsLeftOut.has(owner) });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      report.problem(`Writer record "${key.slice(0, 80)}" was left out: ${error.detail}`);
    }
  }
  await saveKeys('writer', writerPrefix(userId), writing);
  // After its writing: if a restore stops halfway, running it again still finds the application missing and finishes the job.
  const newApps = readList<Application>(data, 'applications', byId, (raw) => check.application(raw, userId), report);
  await saveKeys('applications', applicationsPrefix(userId), newApps.map((value) => ({ key: applicationKey(userId, value.id), value })));

  if (isObject(data.questionnaire)) {
    const questionnaire = data.questionnaire;
    if (!Array.isArray(questionnaire.questions) || !questionnaire.questions.every(isObject)) report.problem('The saved questionnaire was left out: its questions are damaged.');
    else await saveKeys('questionnaire', questionnaireKey(userId), [{ key: questionnaireKey(userId), value: questionnaire }]);
  }

  if (isObject(data.dismissals)) {
    const incoming = Object.entries(data.dismissals).filter(
      (entry): entry is [string, Dismissals[string]] => check.ID_RE.test(entry[0]) && isObject(entry[1]) && typeof entry[1].at === 'string' && (entry[1].reason === null || (typeof entry[1].reason === 'string' && entry[1].reason.length <= 2000)),
    );
    let added = 0;
    const plan = (current: Dismissals | null): Dismissals | undefined => {
      const missing = incoming.filter(([id]) => !Object.hasOwn(current ?? {}, id));
      added = missing.length;
      return added ? { ...(current ?? {}), ...Object.fromEntries(missing.map(([id, item]) => [id, { reason: item.reason, at: item.at }])) } : undefined;
    };
    if (dryRun) plan(await store.get<Dismissals>(dismissalsKey(userId)));
    else await update<Dismissals>(dismissalsKey(userId), plan);
    report.count('dismissals', added, incoming.length - added);
  }

  logger.info(dryRun ? 'restore_checked' : 'restore_done', { user_id: userId, bytes, added: report.added, kept: report.kept, problems: report.problems.length });
  return { dry_run: dryRun, added: report.added, kept: report.kept, problems: report.problems };
}
