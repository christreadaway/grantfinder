/**
 * This person's own names and words, collected so redactReport() can take them out of a debug
 * report. A record that can't be read is skipped: the report matters most when something is broken.
 */
import { listItems, listRecords } from './lifecycle/repo';
import type { PrivateTerms } from './redact';
import { getProfile } from './repo';
import type { User } from './types';

/** Every string inside a value, with the field it was under. */
function strings(value: unknown, key = '', out: Array<[string, string]> = [], depth = 0): Array<[string, string]> {
  if (depth > 6) return out;
  if (typeof value === 'string') out.push([key, value]);
  else if (Array.isArray(value)) value.forEach((item) => strings(item, key, out, depth + 1));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => strings(v, k, out, depth + 1));
  return out;
}

/** Bookkeeping fields: ids, dates and fixed choices, never somebody's words. */
const PLAIN_FIELD = /(^|_)(id|ids|at|on|date|due|status|kind|stage|category|type|origin|schema|state|currency|cycle|key)$/;

/** The records that can be read; a damaged list or entry counts as nothing. */
async function readable<T>(load: Promise<T[]>): Promise<T[]> {
  const items = await load.catch(() => []);
  return Array.isArray(items) ? items.filter((item) => item && typeof item === 'object') : [];
}

export async function privateTerms(user: User): Promise<PrivateTerms> {
  const [profile, applicants, projects, pursuits, tasks, messages, awards] = await Promise.all([
    getProfile(user.id).catch(() => null),
    readable(listItems(user.id, 'applicants')),
    readable(listItems(user.id, 'projects')),
    readable(listItems(user.id, 'pursuits')),
    readable(listItems(user.id, 'tasks')),
    readable(listRecords(user.id, 'correspondence')),
    readable(listRecords(user.id, 'awards')),
  ]);
  const named = (value: unknown) => strings(value).filter(([key]) => /(^|_)(name|partner|organization|org)$/.test(key)).map(([, text]) => text);
  const words = (value: unknown) => strings(value).filter(([key]) => !PLAIN_FIELD.test(key)).map(([, text]) => text);
  const text = (...values: Array<string | null | undefined>) => values.filter((value): value is string => Boolean(value?.trim()));

  return {
    organizations: text(profile?.organization_name, ...applicants.map((a) => a.name), ...applicants.map((a) => a.fiscal_sponsor), ...named(profile?.collaborations)),
    people: text(
      user.id.startsWith('guest_') ? null : user.name,
      profile?.pastor_name,
      profile?.principal_name,
      ...named(profile?.team_members),
      ...named(profile?.validators),
      ...messages.map((message) => message.counterpart?.replace(/[<(].*$/, '')),
    ),
    content: [
      ...words(profile && {
        evidence: profile.evidence, answers: profile.questionnaire_answers, free: profile.free_form_notes, facility: profile.facility_needs,
        program: profile.program_needs, security: profile.security_concerns, initiatives: profile.current_initiatives, previous: profile.previous_grants,
        prior: profile.prior_grants_detail, in_kind: profile.in_kind_resources, capacity: profile.financial_capacity, voice: profile.voice_profile,
      }),
      // Funder and grant names are public and stay readable, so only the person's own fields are listed.
      ...words(applicants.map((a) => [a.notes, a.tax_status_basis])),
      ...words(projects.map((p) => [p.name, p.description, p.beneficiaries, p.need, p.outcomes, p.notes])),
      ...words(pursuits.map((p) => [p.reason, p.next_step, p.notes])),
      ...words(tasks.map((t) => [t.title, t.detail])),
      ...words(messages.map((m) => [m.subject, m.body, m.attachments, m.items, m.drafts, m.sent_note])),
      ...words(awards.map((a) => [a.title, a.purpose, a.notes, a.conditions, a.payments, a.expenses, a.metrics, a.reports, a.amendments])),
    ],
  };
}
