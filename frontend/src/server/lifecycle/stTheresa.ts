/**
 * Which starter grants suit St. Theresa: one judgment per grant, made by reading each record against
 * the parish and school's public facts (data/st_theresa.ts). It is advice about where to spend time.
 * It never changes eligibility, which the rules decide, and it says nothing about anyone else.
 */
import judgments from '../data/st_theresa_grants.json';
import { usStateCode } from '../services/places';
import type { Grant, OrganizationProfile } from '../types';
import { programKey } from './grantFacts';
import type { GrantAdvice } from './views';

/** The person's organization is St. Theresa in Austin, whoever typed it and however they wrote it. */
export function isStTheresa(profile: Pick<OrganizationProfile, 'organization_name' | 'city' | 'state'> | null): boolean {
  return Boolean(
    profile &&
      /\b(?:st|saint)\b\.?\s+theresa(?:['’]?s)?\b/i.test(profile.organization_name) &&
      profile.city.trim().toLowerCase() === 'austin' &&
      usStateCode(profile.state) === 'TX',
  );
}

type Judgment = Omit<GrantAdvice, 'reviewed' | 'outdated'> & { grant_name: string; funder: string; reviewed: string };
const byProgram = new Map((judgments as Judgment[]).map((item) => [programKey(item.grant_name, item.funder), item]));

export function adviceFor(grant: Grant): GrantAdvice | null {
  // Foundations join the list as "[name] (Foundation)" (withFoundations in services/ai.ts).
  const name = grant.grant_name.replace(/ \(Foundation\)$/, '');
  const found = byProgram.get(programKey(name, grant.funder)) ?? (name === grant.grant_name ? undefined : byProgram.get(programKey(name, name)));
  if (!found) return null;
  const { grant_name: _name, funder: _funder, ...advice } = found;
  void _name;
  void _funder;
  // The grant's facts were checked again after this judgment, so they may no longer agree.
  return { ...advice, outdated: Boolean(grant.last_verified && grant.last_verified > found.reviewed) };
}
