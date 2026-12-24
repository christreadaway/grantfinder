/** The questions and requests in a message: adding one by hand, answering, and keeping its task in step. */
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { LIMITS, ITEM_KINDS, ITEM_STATUSES, choiceField, dateField, isOver, textField } from './correspondence';
import { withoutEvidence } from './correspondenceClaims';
import { newItem, quoteSources, taskOrigin } from './correspondenceExtract';
import { findQuote } from './correspondenceText';
import { bump, updateItems } from './repo';
import type { Correspondence, MessageItem, Task } from './types';

type Body = Record<string, unknown>;

const short = (text: string) => (text.length > 80 ? `${text.slice(0, 80).trimEnd()}...` : text);
const looked = (record: Correspondence) => (record.status === 'new' ? 'triaged' : record.status);

export function addItem(record: Correspondence, body: Body): Correspondence | undefined {
  const text = textField(body, 'text', LIMITS.itemText);
  if (!text) throw new HttpError(422, 'Write what the message asks ("text").');
  const quote = textField(body, 'quote', LIMITS.quote, true) ?? '';
  if (quote && !findQuote(quote, quoteSources(record))) {
    throw new HttpError(422, 'That quote isn\'t in the message word for word. Copy it straight from the message, or leave it empty.');
  }
  const item = newItem({
    kind: choiceField(body, 'kind', ITEM_KINDS) ?? 'question', text, quote,
    due_date: dateField(body, 'due_date'), owner_role: textField(body, 'owner_role', LIMITS.short),
  });
  // A second click adds nothing.
  if (record.items.some((other) => other.text === text && other.kind === item.kind)) return undefined;
  if (record.items.length >= LIMITS.items) throw new HttpError(422, `A message can hold ${LIMITS.items} items. Log a separate message for the rest.`);
  return bump(record, { ...record, status: looked(record), items: [...record.items, item] }, `Added: "${short(text)}"`, body.version);
}

/** Changes one item. An answer that changes takes its backing away from any draft that relied on it. */
export function changeItem(record: Correspondence, itemId: string, body: Body): Correspondence | undefined {
  const item = record.items.find((entry) => entry.id === itemId);
  if (!item) throw new HttpError(404, 'Question not found');
  const next: MessageItem = { ...item };
  const status = choiceField(body, 'status', ITEM_STATUSES);
  if ('answer' in body) {
    next.answer = textField(body, 'answer', LIMITS.answer, true);
    next.status = next.answer ? 'answered' : item.status === 'answered' ? 'open' : item.status;
  }
  if (status === 'answered' && !next.answer) throw new HttpError(422, 'Type the answer first, then mark it answered.');
  if (status === 'open') {
    if (typeof body.answer === 'string' && next.answer) throw new HttpError(422, 'An item with an answer is answered. Clear the answer to reopen it.');
    next.answer = null;
  }
  if (status) next.status = status;
  if ('due_date' in body) next.due_date = dateField(body, 'due_date');
  if ('owner_role' in body) next.owner_role = textField(body, 'owner_role', LIMITS.short);
  if (JSON.stringify(next) === JSON.stringify(item)) return undefined;

  const lines: string[] = [];
  if (next.status !== item.status) lines.push(`${{ open: 'Reopened', answered: 'Answered', not_applicable: 'Marked not applicable' }[next.status]}: "${short(item.text)}"`);
  else if (next.answer !== item.answer) lines.push(`Answer changed: "${short(item.text)}"`);
  if (next.due_date !== item.due_date || next.owner_role !== item.owner_role) lines.push(`Date or owner changed: "${short(item.text)}"`);
  const changed = { ...record, status: looked(record), items: record.items.map((entry) => (entry.id === itemId ? next : entry)) };
  const answerMoved = next.answer !== item.answer || next.status !== item.status;
  if (!answerMoved || isOver(record)) return bump(record, changed, lines, body.version);
  return bump(record, rechecked(changed, [item.id], lines), lines, body.version);
}

/** Drafts citing these answers lose that support; an approval resting on one is withdrawn. */
function rechecked(record: Correspondence, itemIds: string[], lines: string[]): Correspondence {
  let withdrawn = false;
  const drafts = record.drafts.map((draft) => {
    const checked = itemIds.reduce((current, id) => withoutEvidence(current, `answer:${id}`), draft);
    if (checked === draft || !draft.approved_at) return checked;
    withdrawn = true;
    return { ...checked, approved_at: null };
  });
  if (withdrawn) lines.push('Approval withdrawn because an answer the reply uses changed');
  return { ...record, drafts, status: withdrawn ? 'draft' : record.status };
}

/** After a draft that took a while to write: answers changed since `before` no longer back it. */
export function withCurrentAnswers(record: Correspondence, before: Correspondence): Correspondence {
  const moved = before.items.filter((item) => item.answer && record.items.find((entry) => entry.id === item.id)?.answer !== item.answer).map((item) => item.id);
  return moved.length ? rechecked(record, moved, []) : record;
}

/**
 * Keeps the item's task in step: answering a question or request finishes it, "not applicable" drops
 * it, reopening brings it back. A date or owner the person changed on the task itself stays.
 */
export async function syncTask(userId: string, recordId: string, before: MessageItem, after: MessageItem): Promise<void> {
  const origin = taskOrigin(recordId, after.id);
  await updateItems(userId, 'tasks', (tasks) => {
    const task = tasks.find((entry) => entry.origin_key === origin);
    if (!task) return undefined;
    const next: Task = { ...task };
    if (after.status !== before.status) {
      if (after.status === 'not_applicable') next.status = 'dropped';
      else if (after.status === 'open') next.status = 'open';
      // An obligation or a deadline isn't met by writing something down.
      else if (after.kind === 'question' || after.kind === 'request') next.status = 'done';
      else if (task.status === 'dropped') next.status = 'open';
      next.done_at = next.status === 'done' ? (task.done_at ?? todayIso()) : null;
    }
    if (after.due_date !== before.due_date && (task.due_date === before.due_date || before.due_date === null)) next.due_date = after.due_date;
    if (after.owner_role !== before.owner_role && (task.owner_role === before.owner_role || before.owner_role === null)) next.owner_role = after.owner_role;
    if (JSON.stringify(next) === JSON.stringify(task)) return undefined;
    return tasks.map((entry) => (entry.id === task.id ? bump(task, next, 'Updated from the message it belongs to') : entry));
  });
}
