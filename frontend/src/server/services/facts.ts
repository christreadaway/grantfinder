/**
 * The numbered evidence list: every fact about the organization a draft may use, each with an id
 * made from its own words and source. The same fact keeps its id across reads and re-orderings; a
 * fact that is changed or removed takes its id with it, so claims that cited it stop being supported.
 *
 * Built only from the organization's own material: the profile, answers people gave, documents and
 * the application's budget. Funder history and the grant record are never on it.
 */
import crypto from 'node:crypto';

import { formatCents } from '../lifecycle/money';
import type { BudgetView, Gap, OrganizationProfile } from '../types';

export interface EvidenceItem {
  id: string;
  label: string;
  text: string;
  source: string;
  /** Core items (the basics, answers, the budget) are the last to be left out of a prompt. */
  core: boolean;
}

/** The most evidence sent with one section, in characters. What doesn't fit is reported, never dropped silently. */
export const EVIDENCE_PROMPT_LIMIT = 60_000;
/** A long note is split into passages of about this size, so a claim can cite the passage it came from. */
const PASSAGE_CHARS = 700;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export function evidenceId(label: string, text: string, source: string): string {
  const key = [source, label, text].map((part) => oneLine(part).toLowerCase()).join('\n');
  return `fact_${crypto.createHash('sha256').update(key).digest('hex').slice(0, 10)}`;
}

/** A value of any shape as readable text ("name: Reading lab; year: 2024"). Ids are left out. */
function flatten(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value !== 'object') return oneLine(String(value));
  if (Array.isArray(value)) return value.map(flatten).filter(Boolean).join(', ');
  return Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== 'id' && !key.endsWith('_id'))
    .map(([key, item]) => [key.replace(/_/g, ' '), flatten(item)] as const)
    .filter(([, text]) => text)
    .map(([key, text]) => `${key}: ${text}`)
    .join('; ');
}

/** Long text cut into passages at paragraph and sentence ends. */
export function passages(text: string, size = PASSAGE_CHARS): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    let current = '';
    for (const piece of oneLine(paragraph).split(/(?<=[.!?;])\s+/)) {
      if (current && current.length + piece.length + 1 > size) {
        out.push(current);
        current = '';
      }
      current = current ? `${current} ${piece}` : piece;
      while (current.length > size * 2) {
        const at = current.lastIndexOf(' ', size);
        const cut = at > 0 ? at : size;
        out.push(current.slice(0, cut).trim());
        current = current.slice(cut).trim();
      }
    }
    if (current) out.push(current);
  }
  return out;
}

export function buildEvidence(profile: OrganizationProfile | null, gaps: Gap[] = [], budget: BudgetView | null = null): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  const ids = new Set<string>();
  const add = (label: string, value: unknown, source: string, core = false) => {
    for (const text of passages(typeof value === 'string' ? value : flatten(value))) {
      const id = evidenceId(label, text, source);
      if (ids.has(id)) continue;
      ids.add(id);
      items.push({ id, label: oneLine(label), text, source, core });
    }
  };
  const list = (label: string, values: unknown, source: string) => {
    for (const value of Array.isArray(values) ? values : []) add(label, value, source);
  };

  if (profile) {
    const from = 'Organization profile';
    add('Organization name', profile.organization_name, from, true);
    add('Organization type', profile.organization_type === 'both' ? 'parish and school' : profile.organization_type, from, true);
    add('Location', [profile.city, profile.state].filter(Boolean).join(', '), from, true);
    add('Diocese', profile.diocese, from, true);
    if (profile.has_school) add('Has a school', true, from, true);
    if (typeof profile.student_count === 'number') add('Students enrolled', `${profile.student_count} students`, from, true);
    if (typeof profile.staff_count === 'number') add('Staff', `${profile.staff_count} staff`, from, true);
    add('Parish size', profile.parish_size, from, true);
    add('Annual budget', profile.annual_budget, from, true);
    if (profile.has_food_pantry) add('Has a food pantry', true, from, true);
    if (profile.has_outreach_programs) add('Has outreach programs', true, from, true);
    list('Facility need', profile.facility_needs, from);
    list('Program need', profile.program_needs, from);
    list('Security concern', profile.security_concerns, from);
    list('Current initiative', profile.current_initiatives, from);
    list('Past grant', profile.previous_grants, from);
    add('Financial capacity', profile.financial_capacity, from, true);
    list('Team member', profile.team_members, from);
    list('Collaboration', profile.collaborations, from);
    list('Validator', profile.validators, from);
    list('In-kind resource', profile.in_kind_resources, from);
    list('Past grant detail', profile.prior_grants_detail, from);
    for (const answer of profile.questionnaire_answers) {
      const question = typeof answer?.question === 'string' && answer.question.trim() ? answer.question : `Question ${flatten(answer?.question_id)}`;
      add(question, answer?.answer, 'Questionnaire', true);
    }
    for (const entry of profile.evidence) {
      const { id: _id, type, summary, source_ref: ref, linked_programs: _programs, ...rest } = entry ?? {};
      void _id;
      void _programs;
      const answered = type === 'stakeholder_answer';
      add(answered ? 'Answer' : type === 'document' ? 'Fact from a document' : 'Fact', typeof summary === 'string' && summary.trim() ? summary : rest, flatten(ref) || from, answered);
    }
    add('Notes', profile.free_form_notes, 'Your notes');
  }

  // An answer is normally on the profile already; one whose text isn't there still counts.
  const known = new Set(items.map((item) => item.text.toLowerCase()));
  for (const gap of gaps) {
    if (gap.status !== 'answered' || !gap.answer?.trim()) continue;
    if (passages(gap.answer).every((text) => known.has(text.toLowerCase()))) continue;
    add(gap.description, gap.answer, 'Answer recorded for this application', true);
  }

  if (budget?.lines.length) {
    const from = 'Budget for this application';
    const amounts = (line: { requested_cents: number; match_cents: number; other_cents: number }, total: number) =>
      [
        `${formatCents(total)} in all`,
        `${formatCents(line.requested_cents)} requested`,
        ...(line.match_cents ? [`${formatCents(line.match_cents)} match`] : []),
        ...(line.other_cents ? [`${formatCents(line.other_cents)} other committed funds`] : []),
      ].join(', ');
    for (const line of budget.lines) {
      add(`Budget line, ${line.description}`, amounts(line, line.requested_cents + line.match_cents + line.other_cents), from, true);
    }
    add('Budget total, project cost and grant request', amounts(budget.totals, budget.totals.total_cents), from, true);
  }
  return items;
}

export const evidenceMap = (items: EvidenceItem[]) => new Map(items.map((item) => [item.id, item]));

/** One line per fact. Bracketed ids inside a fact's own text are defused, so a document can't pose as another fact. */
export function evidenceLines(items: EvidenceItem[]): string {
  const safe = (text: string) => text.replace(/\[(fact_)/gi, '($1');
  return items.map((item) => `[${item.id}] ${safe(item.label)}: ${safe(item.text)} (source: ${safe(oneLine(item.source))})`).join('\n');
}

const stems = (text: string) => new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((word) => word.slice(0, 5)));

/** The facts that fit in a prompt: core facts first, then those closest to `focus`. Everything left out is returned too. */
export function selectEvidence(items: EvidenceItem[], focus: string, limit = EVIDENCE_PROMPT_LIMIT): { included: EvidenceItem[]; omitted: EvidenceItem[] } {
  const size = (item: EvidenceItem) => item.label.length + item.text.length + item.source.length + 32;
  if (items.reduce((sum, item) => sum + size(item), 0) <= limit) return { included: items, omitted: [] };
  const wanted = stems(focus);
  const rank = (item: EvidenceItem) => (item.core ? 1000 : 0) + [...stems(`${item.label} ${item.text}`)].filter((stem) => wanted.has(stem)).length;
  const kept = new Set<EvidenceItem>();
  let room = limit;
  for (const item of [...items].sort((a, b) => rank(b) - rank(a))) {
    if (size(item) > room) continue;
    kept.add(item);
    room -= size(item);
  }
  return { included: items.filter((item) => kept.has(item)), omitted: items.filter((item) => !kept.has(item)) };
}

/** What the person reads when facts were left out. Empty when none were. */
export function omittedNote(omitted: number, total: number, what: string): string {
  if (!omitted) return '';
  const n = (count: number) => count.toLocaleString('en-US');
  return `${n(omitted)} of your ${n(total)} facts did not fit in the request for ${what}, so Claude did not see them. The ones least related to it were left out. They are all still saved.`;
}
