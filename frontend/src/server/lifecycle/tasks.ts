/** Tasks: things a person has to do, typed by hand or made from a message, award or report. */
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { logger } from '../log';
import { getApplication } from '../repo';
import { getGrantOrFoundation } from '../services/ai';
import { assertRoom, changedFields, choiceField, dateField, idField, nameField, sent, textField, versionField, type Body } from './fields';
import { bump, deleteItem, getItem, getRecord, listRecords, newBase, notFound, updateItem, updateItems } from './repo';
import type { LinkKind, Task } from './types';

const LINKS: LinkKind[] = ['grant', 'pursuit', 'application', 'project', 'correspondence', 'award', 'report'];

/** The task fields in a body, checked. Shared with restore. `done_at` follows `status`. */
export function taskFields(body: Body): Partial<Task> {
  const kind = body.link_kind === null || body.link_kind === '' ? null : choiceField(body, 'link_kind', LINKS);
  const link = idField(body, 'link_id');
  if ((kind ?? null) === null !== ((link ?? null) === null)) {
    throw new HttpError(422, '"link_kind" and "link_id" go together: send both to link the task, or null for both to unlink it.');
  }
  return sent({
    title: nameField(body, 'title', 300),
    detail: textField(body, 'detail', 5000),
    due_date: dateField(body, 'due_date'),
    owner_role: textField(body, 'owner_role', 100),
    status: choiceField(body, 'status', ['open', 'done', 'dropped'] as const),
    link_kind: kind,
    link_id: link,
  });
}

export const TASK_DEFAULTS: Omit<Task, keyof ReturnType<typeof newBase> | 'title'> = {
  detail: null, due_date: null, owner_role: null, status: 'open', done_at: null, link_kind: null, link_id: null, origin_key: null,
};

async function assertLink(userId: string, kind: LinkKind | null | undefined, id: string | null | undefined): Promise<void> {
  if (!kind || !id) return;
  const found = await {
    grant: () => getGrantOrFoundation(userId, id),
    pursuit: () => getItem(userId, 'pursuits', id),
    application: () => getApplication(userId, id),
    project: () => getItem(userId, 'projects', id),
    correspondence: () => getRecord(userId, 'correspondence', id),
    award: () => getRecord(userId, 'awards', id),
    report: async () => (await listRecords(userId, 'awards')).some((award) => (award.reports ?? []).some((report) => report.id === id)) || null,
  }[kind]();
  if (!found) throw new HttpError(404, `The ${kind === 'correspondence' ? 'message' : kind} this task points at was not found.`);
}

/**
 * Create a task. With an origin_key the first one wins: asking again returns it, whatever became of
 * it, so reading a message twice never brings back a task someone finished.
 */
export async function createTask(userId: string, body: Body): Promise<Task> {
  const fields = taskFields(body);
  const origin = textField(body, 'origin_key', 300) ?? null;
  if (!fields.title) throw new HttpError(422, '"title" is required: what needs doing.');
  await assertLink(userId, fields.link_kind, fields.link_id);
  const status = fields.status ?? 'open';
  const task: Task = { ...TASK_DEFAULTS, ...fields, title: fields.title, status, done_at: status === 'done' ? new Date().toISOString() : null, origin_key: origin, ...newBase('tasks') };
  let result = task;
  await updateItems(userId, 'tasks', (items) => {
    const first = origin ? items.find((item) => item.origin_key === origin) : undefined;
    result = first ?? task;
    if (first) return undefined;
    assertRoom(items, 'tasks');
    return [...items, task];
  });
  if (result === task) logger.info('task_created', { user_id: userId, task_id: task.id, link_kind: task.link_kind, from_app: Boolean(origin) });
  return result;
}

export async function updateTask(userId: string, id: string, body: Body): Promise<Task> {
  const fields = taskFields(body);
  const version = versionField(body);
  const current = await getItem(userId, 'tasks', id);
  if (!current) throw notFound('tasks');
  if (fields.link_id && (fields.link_id !== current.link_id || fields.link_kind !== current.link_kind)) await assertLink(userId, fields.link_kind, fields.link_id);
  const saved = await updateItem(userId, 'tasks', id, (before) => {
    const after = { ...before, ...fields };
    if (after.status !== before.status) after.done_at = after.status === 'done' ? new Date().toISOString() : null;
    const changed = changedFields(before, after).filter((field) => field !== 'done at' && field !== 'status');
    const lines = [
      ...(after.status !== before.status ? [`Status changed from ${before.status} to ${after.status} on ${todayIso()}`] : []),
      ...(changed.length ? [`Changed ${changed.join(', ')}`] : []),
    ];
    const next = bump(before, after, lines, version);
    return lines.length ? next : before;
  });
  logger.info('task_updated', { user_id: userId, task_id: id, status: saved.status, version: saved.version });
  return saved;
}

export async function removeTask(userId: string, id: string): Promise<void> {
  await deleteItem(userId, 'tasks', id);
  logger.info('task_deleted', { user_id: userId, task_id: id });
}
