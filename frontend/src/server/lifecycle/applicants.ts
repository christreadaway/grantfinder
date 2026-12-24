/**
 * Who can apply. The person's saved applicants, or stand-ins built from the organization profile
 * until they save real ones. A stand-in's tax status is always unknown: the profile's is_501c3 flag
 * used to default to true, so it proves nothing.
 */
import type { OrganizationProfile } from '../types';
import { listItems } from './repo';
import { LIFECYCLE_SCHEMA, type Applicant, type ApplicantKind } from './types';

function derived(kind: ApplicantKind, profile: OrganizationProfile): Applicant {
  const at = profile.last_updated ?? '1970-01-01T00:00:00.000Z';
  const name = profile.organization_name || (kind === 'school' ? 'Your school' : 'Your parish');
  return {
    id: `profile_${kind}`,
    schema: LIFECYCLE_SCHEMA,
    version: 0,
    created_at: at,
    updated_at: at,
    history: [],
    name: profile.organization_type === 'both' || (profile.organization_type === 'parish' && profile.has_school) ? `${name} (${kind})` : name,
    kind,
    tax_status: 'unknown',
    tax_status_basis: null,
    fiscal_sponsor: null,
    city: profile.city || null,
    state: profile.state || null,
    county: null,
    service_counties: [],
    diocese: profile.diocese ?? null,
    signer_role: null,
    sam_registered: 'unknown',
    notes: null,
    derived: true,
  };
}

export function applicantsFromProfile(profile: OrganizationProfile): Applicant[] {
  const type = (profile.organization_type || '').toLowerCase();
  const school = type === 'school' || type === 'both' || profile.has_school;
  const parish = type !== 'school';
  return [...(parish ? [derived('parish', profile)] : []), ...(school ? [derived('school', profile)] : [])];
}

/** Saved applicants when there are any, else the profile's stand-ins (none without a profile). */
export async function applicantsFor(userId: string, profile: OrganizationProfile | null): Promise<Applicant[]> {
  const saved = await listItems(userId, 'applicants');
  if (saved.length) return saved;
  return profile ? applicantsFromProfile(profile) : [];
}
