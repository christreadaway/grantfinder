/**
 * Who the grants are checked for. St. Theresa is built in; everyone else answers a few questions first.
 * Both ways end the same: a profile, real applicants with a place, and the starter grants loaded.
 *
 *   GET  /api/workspace/organization               what is known and what is still missing
 *   POST /api/workspace/organization               another parish or school, in its own words
 *   POST /api/workspace/organization/st-theresa    the built-in facts
 */
import * as preset from '../data/st_theresa';
import { HttpError } from '../errors';
import { logger } from '../log';
import { getProfile, updateProfile } from '../repo';
import { minimalProfile, usStateCode } from '../services/ai';
import { countyKey, isTexasCounty } from '../services/places';
import { loadStarterDatabase } from '../services/starterDatabase';
import { normalizeProfile, type OrganizationProfile } from '../types';
import { applicantsFor, applicantsFromProfile } from './applicants';
import { choiceField, nameField, numberField, textField, textListField, type Body } from './fields';
import { bump, listItems, listRecords, newBase, updateItems } from './repo';
import { isStTheresa } from './stTheresa';
import type { Applicant, ApplicantKind, TaxStatus } from './types';
import type { OrganizationFact, OrganizationView } from './views';
import { APPLICANT_DEFAULTS, asSaved } from './workspaceApplicants';

const blank = (value: string | null | undefined) => !value?.trim();

/** What is known about the organization, from the profile and whoever can apply. */
export function organizationView(profile: OrganizationProfile | null, applicants: Applicant[]): OrganizationView {
  const missing: OrganizationFact[] = [];
  const everyone = (field: 'city' | 'state' | 'county' | 'diocese') => applicants.length > 0 && applicants.every((item) => !blank(item[field]));
  if (blank(profile?.organization_name)) missing.push('name');
  for (const field of ['city', 'state', 'county', 'diocese'] as const) if (!everyone(field)) missing.push(field);
  const from = (field: 'city' | 'state' | 'county' | 'diocese') => applicants.find((item) => !blank(item[field]))?.[field] ?? null;
  return {
    name: profile?.organization_name ?? '',
    kind: profile ? (profile.organization_type === 'both' || (profile.organization_type === 'parish' && profile.has_school) ? 'both' : profile.organization_type === 'school' ? 'school' : 'parish') : null,
    city: from('city') ?? '',
    state: from('state') ?? '',
    county: from('county') ?? '',
    diocese: from('diocese') ?? '',
    student_count: profile?.student_count ?? null,
    st_theresa: isStTheresa(profile),
    missing,
    // Without these nothing can be checked at all. County, diocese and tax status only leave some grants open.
    ready: !missing.some((fact) => fact === 'name' || fact === 'city' || fact === 'state'),
    tax_known: applicants.length > 0 && applicants.every((item) => item.tax_status !== 'unknown'),
  };
}

export async function getOrganization(userId: string): Promise<OrganizationView> {
  const profile = await getProfile(userId);
  return organizationView(profile, await applicantsFor(userId, profile));
}

interface Known {
  place: Pick<Applicant, 'city' | 'state' | 'county' | 'diocese'>;
  /** The legal names, when they are known apart from the profile's name. */
  names: Partial<Record<ApplicantKind, string>>;
  tax: Pick<Applicant, 'tax_status' | 'tax_status_basis'> | null;
  /** Facts the person has just typed win over what is saved; built-in facts only fill blanks. */
  typed: boolean;
}

/** Write the place, names and tax status onto everyone who can apply, adding a parish or school that is missing. */
async function saveApplicants(userId: string, profile: OrganizationProfile, before: OrganizationProfile | null, known: Known): Promise<void> {
  const [projects, pursuits, awards] = await Promise.all([listItems(userId, 'projects'), listItems(userId, 'pursuits'), listRecords(userId, 'awards')]);
  const used = new Set([...projects, ...pursuits, ...awards].map((item) => item.applicant_id));
  // Names setup itself wrote. Any other name is the person's own and stays.
  const ourNames = new Set([...(before ? applicantsFromProfile(before) : []), ...applicantsFromProfile(profile)].map((item) => item.name));
  await updateItems(userId, 'applicants', (saved) => {
    const standIns = applicantsFromProfile(profile);
    // Answered "a school" after "a parish and its school": the parish that setup made no longer applies.
    const kept = saved.filter((item) => !item.id.startsWith('profile_') || used.has(item.id) || standIns.some((standIn) => standIn.kind === item.kind));
    const items = kept.length ? kept : standIns.map(asSaved);
    for (const standIn of standIns) {
      if (!items.some((item) => item.kind === standIn.kind)) items.push({ ...APPLICANT_DEFAULTS, ...newBase('applicants'), name: standIn.name, kind: standIn.kind });
    }
    const ours = new Set(standIns.map((item) => item.kind));
    return items.map((before) => {
      // The diocese or a separate nonprofit has its own address and papers.
      if (!ours.has(before.kind)) return before;
      const after = { ...before };
      for (const field of ['city', 'state', 'county', 'diocese'] as const) if (known.typed || blank(before[field])) after[field] = known.place[field];
      const name = known.names[before.kind] ?? standIns.find((item) => item.kind === before.kind)?.name;
      if (name && ourNames.has(before.name)) after.name = name;
      if (known.tax && (known.typed || before.tax_status === 'unknown')) Object.assign(after, known.tax);
      const changed = (Object.keys(after) as Array<keyof Applicant>).some((field) => after[field] !== before[field]);
      return changed || before.version === 0 ? bump(before, after, 'Filled in when the organization was set up') : before;
    });
  });
}

/** Whose account this already is, when it isn't the organization being set up. */
function assertSameOrganization(profile: OrganizationProfile | null): void {
  if (!profile || blank(profile.organization_name) || isStTheresa(profile)) return;
  throw new HttpError(409, `This account is already set up for ${profile.organization_name}. To work on St. Theresa, sign in with a different account, or change the organization's name first.`);
}

export async function setUpStTheresa(userId: string, body: Body): Promise<OrganizationView> {
  if (body.tax_confirmed !== undefined && typeof body.tax_confirmed !== 'boolean') throw new HttpError(422, '"tax_confirmed" must be true or false.');
  const confirmed = body.tax_confirmed === true;
  const before = await getProfile(userId);
  assertSameOrganization(before);
  const profile = (await updateProfile(userId, (existing) => {
    assertSameOrganization(existing);
    const base = existing ?? minimalProfile(userId);
    const next: Record<string, unknown> = { ...base };
    for (const [field, value] of Object.entries(preset.PROFILE)) {
      const now = next[field];
      if (!existing || now === null || now === undefined || now === '' || now === false || (Array.isArray(now) && !now.length)) next[field] = value;
    }
    if (blank(base.organization_name)) next.organization_type = 'both';
    if (confirmed) next.is_501c3 = true;
    next.sources = Array.from(new Set([...(base.sources ?? []), ...preset.SOURCES]));
    return normalizeProfile(next as unknown as OrganizationProfile);
  }))!;
  await saveApplicants(userId, profile, before, {
    place: preset.PLACE,
    names: Object.fromEntries(preset.APPLICANTS.map((item) => [item.kind, item.name])),
    tax: confirmed ? { tax_status: '501c3_group_exemption', tax_status_basis: "Confirmed at setup: covered by the U.S. bishops' group ruling" } : null,
    typed: false,
  });
  await loadStarterDatabase(userId);
  logger.info('organization_set_up', { user_id: userId, preset: 'st_theresa', tax_confirmed: confirmed });
  return getOrganization(userId);
}

const TAX: TaxStatus[] = ['unknown', '501c3_group_exemption', '501c3_own', 'not_exempt'];

/** Another parish or school. Everything the place rules read is required, because a blank one leaves grants undecided. */
export async function setUpOrganization(userId: string, body: Body): Promise<OrganizationView> {
  const name = nameField(body, 'name', 200);
  const kind = choiceField(body, 'kind', ['both', 'parish', 'school'] as const);
  const text = { city: textField(body, 'city', 100), state: textField(body, 'state', 60), county: textField(body, 'county', 100), diocese: textField(body, 'diocese', 200) };
  const absent = [!name && 'name', !kind && 'kind', ...Object.entries(text).map(([field, value]) => !value && field)].filter(Boolean);
  if (absent.length) throw new HttpError(422, `Still needed before grants can be checked: ${absent.join(', ')}.`);
  const state = usStateCode(text.state!);
  if (!state) throw new HttpError(422, '"state" must be a US state, like TX.');
  const county = countyKey(text.county);
  if (!county || (state === 'TX' && !isTexasCounty(county))) throw new HttpError(422, `"county" isn't a county we know in ${state}. Check the spelling: enter just the name, like Travis.`);
  const students = numberField(body, 'student_count', 100_000);
  const tax = choiceField(body, 'tax_status', TAX);
  const needs = textListField(body, 'needs', 20, 200);

  const before = await getProfile(userId);
  const place = { city: text.city!, state, county: text.county!, diocese: text.diocese! };
  const profile = (await updateProfile(userId, (existing) => {
    const base = existing ?? minimalProfile(userId);
    return normalizeProfile({
      ...base,
      organization_name: name!,
      organization_type: kind!,
      has_school: kind !== 'parish',
      city: place.city,
      state,
      diocese: place.diocese,
      ...(students !== undefined && { student_count: students === null ? null : Math.round(students) }),
      ...(tax !== undefined && { is_501c3: tax === 'unknown' ? base.is_501c3 : tax !== 'not_exempt' }),
      ...(needs !== undefined && { program_needs: Array.from(new Set([...base.program_needs, ...needs])) }),
      sources: Array.from(new Set([...base.sources, 'Organization setup'])),
    });
  }))!;
  await saveApplicants(userId, profile, before, {
    place,
    names: {},
    tax: tax && tax !== 'unknown' ? { tax_status: tax, tax_status_basis: 'Answered at setup' } : null,
    typed: true,
  });
  await loadStarterDatabase(userId);
  logger.info('organization_set_up', { user_id: userId, preset: null, kind, state, tax_status: tax ?? 'unknown', needs: needs?.length ?? 0 });
  return getOrganization(userId);
}
