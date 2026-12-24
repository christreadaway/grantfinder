/**
 * An application's budget: line items in whole cents, with every total and check worked out here.
 * Claude never adds anything up. The lines and totals are also on the evidence list (facts.ts).
 */
import { HttpError } from '../errors';
import { centsField, formatCents, MAX_CENTS } from '../lifecycle/money';
import { asRecord, asString } from '../json';
import type { ApplicationBudget, BudgetLine, BudgetView } from '../types';

export const MAX_BUDGET_LINES = 100;
const MAX_TEXT = 300;

export function emptyBudget(appId: string): ApplicationBudget {
  return { application_id: appId, version: 0, lines: [], request_cap_cents: null, match_rate_bps: null, match_basis: 'request', stated_total_cents: null, updated_at: '' };
}

export function budgetView(budget: ApplicationBudget): BudgetView {
  const sum = (key: 'requested_cents' | 'match_cents' | 'other_cents') => budget.lines.reduce((total, line) => total + line[key], 0);
  const requested = sum('requested_cents');
  const match = sum('match_cents');
  const other = sum('other_cents');
  const total = requested + match + other;
  const basis = budget.match_basis === 'total' ? total : requested;
  // Rounded up to the cent: a match a fraction of a cent short is still short.
  const matchRequired = budget.match_rate_bps === null ? null : Number((BigInt(basis) * BigInt(budget.match_rate_bps) + BigInt(9999)) / BigInt(10_000));
  const problems: string[] = [];
  if (!budget.lines.length && budget.stated_total_cents) problems.push(`The project costs ${formatCents(budget.stated_total_cents)}, but the budget has no lines. Add them.`);
  if (budget.lines.length) {
    const cap = budget.request_cap_cents;
    if (!requested) problems.push('No line asks the funder for money. Enter the amount you are requesting.');
    if (cap !== null && requested > cap) {
      problems.push(`You are asking for ${formatCents(requested)}, which is ${formatCents(requested - cap)} over the funder's limit of ${formatCents(cap)}.`);
    }
    if (matchRequired !== null && match < matchRequired) {
      problems.push(`The funder requires a match of ${formatCents(matchRequired)} and the budget shows ${formatCents(match)}, so it is ${formatCents(matchRequired - match)} short.`);
    }
    const stated = budget.stated_total_cents;
    if (stated !== null && stated !== total) {
      problems.push(`The lines add up to ${formatCents(total)}, but the total project cost you entered is ${formatCents(stated)}. They are ${formatCents(Math.abs(stated - total))} apart.`);
    }
    for (const line of budget.lines) {
      if (!line.requested_cents && !line.match_cents && !line.other_cents) problems.push(`"${line.description}" has no amount.`);
    }
  }
  return {
    ...budget,
    totals: { requested_cents: requested, match_cents: match, other_cents: other, total_cents: total },
    match_required_cents: matchRequired,
    problems,
  };
}

function textField(value: unknown, what: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(422, `${what} must be text.`);
  const text = value.replace(/\s+/g, ' ').trim();
  if (Array.from(text).length > MAX_TEXT) throw new HttpError(422, `${what} can be at most ${MAX_TEXT} characters.`);
  return text || null;
}

/** The whole budget from a request body. Every line is checked; nothing is guessed. */
export function parseBudget(body: Record<string, unknown>, appId: string, version: number): ApplicationBudget {
  if (!Array.isArray(body.lines)) throw new HttpError(422, 'Field "lines" must be a list.');
  if (body.lines.length > MAX_BUDGET_LINES) throw new HttpError(422, `A budget can have at most ${MAX_BUDGET_LINES} lines.`);
  const ids = new Set<string>();
  const lines = body.lines.map((raw, index): BudgetLine => {
    const line = asRecord(raw);
    const where = `Budget line ${index + 1}`;
    const description = textField(line.description, `${where}: the description`);
    if (!description) throw new HttpError(422, `${where} needs a description, like "Reading lab books".`);
    let id = asString(line.id);
    if (!/^line_[\w-]{1,40}$/.test(id) || ids.has(id)) id = `line_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    ids.add(id);
    return {
      id,
      description,
      requested_cents: centsField(line.requested_cents, `lines[${index}].requested_cents`) ?? 0,
      match_cents: centsField(line.match_cents, `lines[${index}].match_cents`) ?? 0,
      other_cents: centsField(line.other_cents, `lines[${index}].other_cents`) ?? 0,
      note: textField(line.note, `${where}: the note`),
    };
  });
  const rate = body.match_rate_bps ?? null;
  if (rate !== null && (typeof rate !== 'number' || !Number.isInteger(rate) || rate < 0 || rate > 100_000)) {
    throw new HttpError(422, 'The match must be a percentage from 0 to 1,000 with at most two decimals.');
  }
  const basis = body.match_basis ?? 'request';
  if (basis !== 'request' && basis !== 'total') throw new HttpError(422, 'Field "match_basis" must be "request" or "total".');
  const budget: ApplicationBudget = {
    application_id: appId,
    version,
    lines,
    request_cap_cents: centsField(body.request_cap_cents, 'request_cap_cents'),
    match_rate_bps: rate,
    match_basis: basis,
    stated_total_cents: centsField(body.stated_total_cents, 'stated_total_cents'),
    updated_at: new Date().toISOString(),
  };
  if (budgetView(budget).totals.total_cents > MAX_CENTS) throw new HttpError(422, `The budget adds up to more than ${formatCents(MAX_CENTS)}. Check the amounts.`);
  return budget;
}
