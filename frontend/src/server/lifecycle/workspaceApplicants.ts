/**
 * Saving who can apply. Until someone saves one, the applicants are stand-ins built from the
 * organization profile (applicants.ts). The first save writes every stand-in as a real record under
 * the id it already has, so none disappears and projects and pursuits pointing at one keep working.
 */
import { HttpError } from '../errors';
import { logger } from '../log';
import { getProfile } from '../repo';
import { usStateCode } from '../services/ai';
import { applicantsFor, applicantsFromProfile } from './applicants';
import { assertRoom, changedFields, choiceField, countWords, nameField, sent, textField, textListField, versionField, type Body } from './fields';
import { bump, listItems, listRecords, newBase, notFound, updateItems } from './repo';
import type { Applicant, ApplicantKind, TaxStatus } from './types';

const KINDS: ApplicantKind[] = ['parish', 'school', 'diocese', 'nonprofit'];
const TAX: TaxStatus[] = ['unknown', '501c3_own', '501c3_group_exemption', 'fiscal_sponsor', 'not_exempt'];

/** Nine digits written as an EIN (12-3456789), with any dash or space, or run together. */
const EIN_RE = /(?<!\d)\d{2}[\s\-\u2010-\u2015\u2212]*\d{7}(?!\d)/;
const EIN_MESSAGE =
  "looks like it holds a tax ID (EIN). GrantFinder doesn't keep tax IDs, so your records stay safe to share with colleagues. Say how you know instead, for example \"IRS letter in the parish office files\".";

export function assertNoEin(fields: Partial<Applicant>, labels: Record<string, string> = {}): void {
  for (const [field, value] of Object.entries(fields)) {
    for (const text of Array.isArray(value) ? value : [value]) {
      if (typeof text === 'string' && EIN_RE.test(text)) throw new HttpError(422, `"${labels[field] ?? field}" ${EIN_MESSAGE}`);
    }
  }
}

/** The applicant fields in a body, checked. Shared with restore. */
export function applicantFields(body: Body): Partial<Applicant> {
  const state = textField(body, 'state', 60);
  const code = state ? usStateCode(state) : state;
  if (state && !code) throw new HttpError(422, '"state" must be a US state, like TX.');
  const fields = sent({
    name: nameField(body, 'name', 200),
    kind: choiceField(body, 'kind', KINDS),
    tax_status: choiceField(body, 'tax_status', TAX),
    tax_status_basis: textField(body, 'tax_status_basis', 500),
    fiscal_sponsor: textField(body, 'fiscal_sponsor', 200),
    city: textField(body, 'city', 100),
    state: code,
    county: textField(body, 'county', 100),
    service_counties: textListField(body, 'service_counties', 50, 100),
    diocese: textField(body, 'diocese', 200),
    signer_role: textField(body, 'signer_role', 100),
    sam_registered: choiceField(body, 'sam_registered', ['yes', 'no', 'unknown'] as const),
    notes: textField(body, 'notes', 5000),
  });
  assertNoEin(fields);
  return fields;
}

export const APPLICANT_DEFAULTS: Omit<Applicant, keyof ReturnType<typeof newBase> | 'name' | 'kind' | 'derived'> = {
  tax_status: 'unknown', tax_status_basis: null, fiscal_sponsor: null, city: null, state: null, county: null, service_counties: [],
  diocese: null, signer_role: null, sam_registered: 'unknown', notes: null,
};

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A stand-in as a real record: same id, version still 0 so a form opened on it can save. */
export function asSaved(standIn: Applicant): Applicant {
  const { derived: _derived, ...record } = standIn;
  void _derived;
  return { ...record, history: [{ at: new Date().toISOString(), what: 'Saved from your organization profile' }] };
}

/** The list a change starts from: what is saved, else the stand-ins as real records. */
const startingList = (saved: Applicant[], standIns: Applicant[]) => (saved.length ? saved : standIns.map(asSaved));

const standInsFor = async (userId: string) => {
  const profile = await getProfile(userId);
  return profile ? applicantsFromProfile(profile) : [];
};

export async function listApplicants(userId: string): Promise<Applicant[]> {
  return applicantsFor(userId, await getProfile(userId));
}

export async function createApplicant(userId: string, body: Body): Promise<Applicant> {
  const fields = applicantFields(body);
  if (!fields.name) throw new HttpError(422, '"name" is required: the legal name of the parish, school or organization that would apply.');
  if (!fields.kind) throw new HttpError(422, `"kind" is required. Use one of: ${KINDS.join(', ')}.`);
  const record: Applicant = { ...APPLICANT_DEFAULTS, ...fields, name: fields.name, kind: fields.kind, ...newBase('applicants') };
  const standIns = await standInsFor(userId);
  await updateItems(userId, 'applicants', (saved) => {
    const items = startingList(saved, standIns);
    assertRoom(items, 'applicants');
    if (items.some((item) => item.kind === record.kind && sameName(item.name, record.name))) {
      throw new HttpError(409, 'An applicant with that name and type is already on your list. Edit that one instead.');
    }
    return [...items, record];
  });
  logger.info('applicant_created', { user_id: userId, applicant_id: record.id, kind: record.kind });
  return record;
}

export async function updateApplicant(userId: string, id: string, body: Body): Promise<Applicant> {
  const fields = applicantFields(body);
  const version = versionField(body);
  const standIns = await standInsFor(userId);
  let result: Applicant | null = null;
  await updateItems(userId, 'applicants', (saved) => {
    const items = startingList(saved, standIns);
    const before = items.find((item) => item.id === id);
    if (!before) throw notFound('applicants');
    const after = { ...before, ...fields };
    const changed = changedFields(before, after);
    result = bump(before, after, changed.length ? `Changed ${changed.join(', ')}` : before.version === 0 ? 'Confirmed as it was' : null, version);
    if (!changed.length && before.version > 0) {
      result = before;
      return undefined;
    }
    return items.map((item) => (item.id === id ? result! : item));
  });
  logger.info('applicant_updated', { user_id: userId, applicant_id: id, version: result!.version, fields: Object.keys(fields) });
  return result!;
}

export async function removeApplicant(userId: string, id: string): Promise<void> {
  const standIns = await standInsFor(userId);
  const [projects, pursuits, awards] = await Promise.all([listItems(userId, 'projects'), listItems(userId, 'pursuits'), listRecords(userId, 'awards')]);
  const uses = <T extends { applicant_id: string | null }>(items: T[]) => items.filter((item) => item.applicant_id === id).length;
  const used = countWords([[uses(projects), 'project'], [uses(pursuits), 'pursuit'], [uses(awards), 'award']]);
  await updateItems(userId, 'applicants', (saved) => {
    const items = startingList(saved, standIns);
    if (!items.some((item) => item.id === id)) throw notFound('applicants');
    if (used) {
      throw new HttpError(409, `This applicant is used by ${used}, so it can't be deleted. Choose a different applicant on those first, or keep it: archived projects and closed awards still need to say who applied.`);
    }
    if (items.length === 1 && !saved.length) {
      throw new HttpError(409, 'This applicant comes from your organization profile. Change its details here, or add the applicant you want first and then delete this one.');
    }
    return items.filter((item) => item.id !== id);
  });
  logger.info('applicant_deleted', { user_id: userId, applicant_id: id });
}
