/**
 * Reading award fields out of a request body. Every reader answers `undefined` for a field that
 * wasn't sent (leave it alone), null for one that was cleared, and throws a 422 naming the field
 * for anything it can't accept.
 */
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { centsField, formatCents } from './money';
import { newLifecycleId } from './repo';
import { refuseSensitive } from './sensitive';
import type { Award, AwardAmendment, AwardBudgetLine, AwardExpense, AwardMetric, AwardPayment, AwardReport, AwardStatus } from './types';

export type Body = Record<string, unknown>;

export const AWARD_STATUSES: AwardStatus[] = ['pending', 'conditional', 'active', 'reporting', 'closed', 'declined', 'terminated'];
export const REPORT_KINDS: AwardReport['kind'][] = ['progress', 'financial', 'final', 'other'];
/** Far more than any real award holds; keeps one record a sensible size. */
export const LIMITS = { conditions: 100, budget: 100, payments: 200, expenses: 5000, metrics: 100, reports: 200, amendments: 100 };

const bad = (detail: string, logDetail?: string) => new HttpError(422, detail, undefined, logDetail);

export function textField(body: Body, field: string, max = 300): string | null | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw bad(`"${field}" must be text.`);
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (text.length > max) throw bad(`"${field}" is too long (${text.length.toLocaleString('en-US')} characters). Keep it under ${max.toLocaleString('en-US')}.`);
  refuseSensitive(text, field);
  return text || null;
}

/** Text that must be there: refused when blank, and when missing unless it is an edit. */
function needed(body: Body, field: string, max: number, editing: boolean, say: string): string | undefined {
  const text = textField(body, field, max);
  if (text === undefined && editing) return undefined;
  if (!text) throw bad(say);
  return text;
}

export function dateField(body: Body, field: string, options: { past?: boolean } = {}): string | null | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const text = typeof value === 'string' ? value.trim() : '';
  const real = /^(?:19|20)\d{2}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;
  if (!real) throw bad(`"${field}" must be a real date, like 2027-01-15.`);
  if (options.past && text > todayIso()) throw bad(`"${field}" is in the future (${text}). Record it once it has happened.`);
  return text;
}

const cents = (body: Body, field: string) => (body[field] === undefined ? undefined : centsField(body[field], field));

function choice<T extends string>(body: Body, field: string, allowed: readonly T[]): T | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw bad(`"${field}" must be one of: ${allowed.join(', ')}.`);
  return value as T;
}

function flag(body: Body, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw bad(`"${field}" must be true or false.`);
  return value;
}

/** Drops the undefined fields, so a spread changes only what was sent. */
export function sent<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** The items of a list field, each an object, within the limit. Undefined when not sent. */
export function listField(body: Body, field: keyof typeof LIMITS): Body[] | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null) return [];
  if (!Array.isArray(value)) throw bad(`"${field}" must be a list.`);
  if (value.length > LIMITS[field]) throw tooMany(field);
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw bad(`Every item in "${field}" must be a record.`);
    return item as Body;
  });
}
export const tooMany = (field: keyof typeof LIMITS) => bad(`An award can hold up to ${LIMITS[field].toLocaleString('en-US')} ${field}.`);

/** Keeps a sent id when it is ours and not used twice, else makes one. */
function idMaker(prefix: string): (value: unknown) => string {
  const used = new Set<string>();
  return (value) => {
    const id = typeof value === 'string' && /^[a-z]{2,5}_[0-9a-f]{6,32}$/.test(value) && !used.has(value) ? value : newLifecycleId(prefix);
    used.add(id);
    return id;
  };
}

// --- Lists edited as a whole -------------------------------------------------

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Lines keep their id by id, or by category name when none was sent, so expenses stay tied to them. */
export function readBudget(items: Body[], current: AwardBudgetLine[]): AwardBudgetLine[] {
  const makeId = idMaker('bln');
  const lines = items.map((item) => {
    const category = needed(item, 'category', 200, false, 'Every budget line needs a category, like "Supplies".')!;
    const before = current.find((line) => line.id === item.id) ?? (item.id === undefined ? current.find((line) => sameName(line.category, category)) : undefined);
    const approved = cents(item, 'approved_cents');
    if (approved === undefined || approved === null) throw bad(`Budget line "${category}" needs its approved amount.`, 'a budget line has no amount');
    const reason = textField(item, 'variance_reason', 2000);
    const line: AwardBudgetLine = { id: makeId(before?.id ?? item.id), category, approved_cents: approved };
    const kept = reason === undefined ? before?.variance_reason : reason;
    return kept ? { ...line, variance_reason: kept } : line;
  });
  lines.forEach((line, index) => {
    if (lines.findIndex((other) => sameName(other.category, line.category)) !== index) throw bad(`The budget has two lines called "${line.category}". Give each its own name.`, 'two budget lines share a name');
  });
  return lines;
}

export function readConditions(items: Body[]): Award['conditions'] {
  const makeId = idMaker('cnd');
  return items.map((item) => ({ id: makeId(item.id), text: needed(item, 'text', 3000, false, 'Every condition needs its text.')!, met: flag(item, 'met') ?? false }));
}

export function readMetrics(items: Body[]): AwardMetric[] {
  const makeId = idMaker('met');
  return items.map((item) => ({
    id: makeId(item.id),
    name: needed(item, 'name', 300, false, 'Every measure needs a name, like "Students served".')!,
    target: textField(item, 'target', 1000) ?? null,
    actual: textField(item, 'actual', 2000) ?? null,
    source: textField(item, 'source', 500) ?? null,
  }));
}

// --- Parts -------------------------------------------------------------------

export function readPayment(body: Body, before: AwardPayment | null): AwardPayment {
  const fields = sent({
    label: needed(body, 'label', 200, true, 'Give the payment a name, like "First installment".'),
    expected_cents: cents(body, 'expected_cents') ?? undefined,
    expected_on: dateField(body, 'expected_on'),
    received_cents: cents(body, 'received_cents'),
    received_on: dateField(body, 'received_on', { past: true }),
    condition: textField(body, 'condition', 2000),
  });
  if (body.expected_cents === null && before) throw bad('A payment needs its expected amount.');
  const expected = fields.expected_cents ?? before?.expected_cents ?? fields.received_cents;
  if (expected === undefined || expected === null) throw bad('A payment needs its expected amount ("expected_cents").');
  const payment: AwardPayment = {
    id: newLifecycleId('pay'), label: 'Payment', expected_on: null, received_cents: null, received_on: null, condition: null,
    ...(before ?? {}), ...fields, expected_cents: expected,
  };
  if (payment.received_on && payment.received_cents === null) throw bad('Say how much arrived ("received_cents") along with the date.');
  return payment;
}

export function readExpense(body: Body, before: AwardExpense | null): AwardExpense {
  const editing = before !== null;
  const spentOn = dateField(body, 'spent_on', { past: true });
  if (spentOn === null || (spentOn === undefined && !editing)) throw bad('An expense needs the date it was spent ("spent_on").');
  const amount = cents(body, 'amount_cents');
  if (amount === null || (amount === undefined && !editing) || amount === 0) throw bad('An expense needs an amount above zero ("amount_cents").');
  const line = textField(body, 'budget_line_id', 100);
  const fields = sent({
    spent_on: spentOn,
    description: needed(body, 'description', 500, editing, 'An expense needs a short description, like "Classroom books". Leave out names of students, donors and staff.'),
    budget_line_id: line,
    amount_cents: amount,
    fund: choice(body, 'fund', ['grant', 'match'] as const),
    proof: textField(body, 'proof', 500),
    reconciled: flag(body, 'reconciled'),
  });
  return { ...(before ?? { id: newLifecycleId('exp'), budget_line_id: null, fund: 'grant', proof: null, reconciled: false }), ...fields } as AwardExpense;
}

/** Everything about a report except its draft, approval and submission. */
export function readReport(body: Body, before: AwardReport | null): AwardReport {
  const kind = choice(body, 'kind', REPORT_KINDS);
  const names = { progress: 'Progress report', financial: 'Financial report', final: 'Final report', other: 'Report' };
  const fields = sent({
    kind,
    title: before ? needed(body, 'title', 200, true, 'A report needs a title.') : (textField(body, 'title', 200) ?? names[kind ?? 'progress']),
    due_date: dateField(body, 'due_date'),
    requirements: textField(body, 'requirements', 20_000),
  });
  return {
    ...(before ?? {
      id: newLifecycleId('rpt'), kind: 'progress', title: '', due_date: null, requirements: null, status: 'not_started', draft: null, claims: [], approved_at: null, submitted_on: null, receipt: null,
    }),
    ...fields,
  } as AwardReport;
}

const CHANGEABLE = ['awarded_cents', 'term_start', 'term_end', 'purpose', 'budget'] as const;

export function readAmendment(body: Body, before: AwardAmendment | null, award: Award): AwardAmendment {
  let changes: AwardAmendment['changes'] | undefined;
  if (body.changes !== undefined) {
    if (body.changes !== null && (typeof body.changes !== 'object' || Array.isArray(body.changes))) throw bad('"changes" must be a record of the new terms.');
    const wanted = (body.changes ?? {}) as Body;
    const unknown = Object.keys(wanted).find((key) => !(CHANGEABLE as readonly string[]).includes(key));
    if (unknown) throw bad(`An amendment can't change "${unknown}". It can change the award amount, the term dates, the purpose and the budget.`);
    const budget = listField(wanted, 'budget');
    changes = sent({
      awarded_cents: cents(wanted, 'awarded_cents'),
      term_start: dateField(wanted, 'term_start'),
      term_end: dateField(wanted, 'term_end'),
      purpose: textField(wanted, 'purpose', 5000),
      budget: budget && readBudget(budget, award.budget),
    });
  }
  const fields = sent({
    requested_on: dateField(body, 'requested_on', { past: true }),
    description: needed(body, 'description', 5000, before !== null, 'Say what the amendment asks for, like "Extend the term by six months".'),
    changes,
  });
  return { ...(before ?? { id: newLifecycleId('amd'), requested_on: null, status: 'requested', decided_on: null, changes: {}, previous: null }), ...fields } as AwardAmendment;
}

// --- The award itself --------------------------------------------------------

/** The simple fields sent in the body (not status, links, lists of parts or closing). */
export function readTerms(body: Body, current: Award | null): Partial<Award> {
  const editing = current !== null;
  const budget = listField(body, 'budget');
  const conditions = listField(body, 'conditions');
  const metrics = listField(body, 'metrics');
  return sent({
    title: needed(body, 'title', 300, editing, 'Give the award a name ("title"), like "Reading Program Grant".'),
    funder: needed(body, 'funder', 300, editing, 'Say who the funder is ("funder").'),
    external_id: textField(body, 'external_id', 200),
    requested_cents: cents(body, 'requested_cents'),
    awarded_cents: cents(body, 'awarded_cents'),
    match_required_cents: cents(body, 'match_required_cents'),
    decision_on: dateField(body, 'decision_on'),
    term_start: dateField(body, 'term_start'),
    term_end: dateField(body, 'term_end'),
    purpose: textField(body, 'purpose', 5000),
    owner_role: textField(body, 'owner_role', 200),
    renewal_on: dateField(body, 'renewal_on'),
    source_note: textField(body, 'source_note', 500),
    notes: textField(body, 'notes', 20_000),
    budget: budget && readBudget(budget, current?.budget ?? []),
    conditions: conditions && readConditions(conditions),
    metrics: metrics && readMetrics(metrics),
  }) as Partial<Award>;
}

const NAMES: Partial<Record<keyof Award, string>> = {
  title: 'Name', funder: 'Funder', external_id: 'Award number', requested_cents: 'Amount requested', awarded_cents: 'Award amount',
  match_required_cents: 'Matching funds required', decision_on: 'Decision date', term_start: 'Term start', term_end: 'Term end', purpose: 'Purpose',
  owner_role: 'Owner', renewal_on: 'Renewal date', source_note: 'Source', notes: 'Notes', budget: 'Budget', conditions: 'Conditions', metrics: 'Measures',
  grant_id: 'Linked grant', pursuit_id: 'Linked pursuit', application_id: 'Linked application', applicant_id: 'Applicant', project_id: 'Project', renews_id: 'Renewed award',
};

export const budgetText = (lines: AwardBudgetLine[]) => lines.map((line) => `${line.category} ${formatCents(line.approved_cents)}`).join(', ') || 'none';

/** History lines for the fields that changed, with what each one said before. */
export function describeChanges(before: Award, after: Partial<Award>): string[] {
  const short = (value: unknown) => (value === null || value === '' ? 'blank' : `"${String(value).slice(0, 300)}"`);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(after) as Array<[keyof Award, unknown]>) {
    const was = before[key];
    const name = NAMES[key];
    if (!name || JSON.stringify(was) === JSON.stringify(value)) continue;
    if (key.endsWith('_cents')) lines.push(`${name} changed from ${formatCents(was as number | null)} to ${formatCents(value as number | null)}`);
    else if (key === 'budget') lines.push(`Budget changed from ${budgetText(was as AwardBudgetLine[])} to ${budgetText(value as AwardBudgetLine[])}`.slice(0, 2000));
    else if (key === 'conditions') lines.push(conditionChange(was as Award['conditions'], value as Award['conditions']));
    else if (key === 'metrics') lines.push(...metricChanges(was as AwardMetric[], value as AwardMetric[]));
    else if (key === 'notes' || key.endsWith('_id')) lines.push(key === 'external_id' ? `${name} changed from ${short(was)} to ${short(value)}` : `${name} updated`);
    else lines.push(`${name} changed from ${short(was)} to ${short(value)}`);
  }
  return lines;
}

function metricChanges(was: AwardMetric[], now: AwardMetric[]): string[] {
  const say = (metric: AwardMetric) => `"${metric.name}" (target: ${metric.target ?? 'none'}; result: ${metric.actual ?? 'not recorded'}; source: ${metric.source ?? 'none'})`.slice(0, 1000);
  const lines = now.flatMap((metric) => {
    const old = was.find((item) => item.id === metric.id);
    if (!old) return [`Measure added: ${say(metric)}`];
    return say(old) === say(metric) ? [] : [`Measure changed from ${say(old)} to ${say(metric)}`];
  });
  return [...lines, ...was.filter((old) => !now.some((metric) => metric.id === old.id)).map((old) => `Measure removed: ${say(old)}`)];
}

function conditionChange(was: Award['conditions'], now: Award['conditions']): string {
  const met = now.filter((condition) => condition.met && was.some((old) => old.id === condition.id && !old.met));
  return met.length ? `Marked met: ${met.map((condition) => condition.text.slice(0, 200)).join('; ')}` : 'Conditions updated';
}
