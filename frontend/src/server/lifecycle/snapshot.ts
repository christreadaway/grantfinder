/**
 * Everything one workspace read needs, loaded once and in parallel: each storage key is fetched at
 * most once per request, however many places on the screen use it.
 */
import { todayIso } from '../deadlines';
import { getFoundations, getGrants, getMatchResults, getProfile, listApplications } from '../repo';
import { latestMatchSessionId, withFoundations } from '../services/ai';
import { keyPart, kv } from '../store';
import type { Application, Grant, MatchResults, OrganizationProfile } from '../types';
import { applicantsFor } from './applicants';
import { loadDismissals, type Dismissals } from './dismissals';
import { withApplications } from './pursuits';
import { listItems, listRecords } from './repo';
import type { Applicant, Award, Correspondence, Project, Pursuit, Task } from './types';

export interface GrantSide {
  today: string;
  profile: OrganizationProfile | null;
  /** The grant list plus foundations that take applications, as matching reads them. */
  grants: Grant[];
  /** Records in the grant list itself. */
  own_grants: number;
  applicants: Applicant[];
  projects: Project[];
  /** With the writer's application filled in where there is one. */
  pursuits: Pursuit[];
  applications: Application[];
}

export interface OpportunitySnapshot extends GrantSide {
  matches: MatchResults | null;
  dismissals: Dismissals;
}

export interface TodaySnapshot extends GrantSide {
  tasks: Task[];
  awards: Award[];
  messages: Correspondence[];
  /** Research date of the starter database this person last loaded. */
  starter_version: string | null;
}

async function grantSide(userId: string): Promise<GrantSide> {
  const [profile, list, foundations, projects, pursuits, applications] = await Promise.all([
    getProfile(userId).then(async (found) => ({ found, applicants: await applicantsFor(userId, found) })),
    getGrants(userId),
    getFoundations(userId),
    listItems(userId, 'projects'),
    listItems(userId, 'pursuits'),
    listApplications(userId),
  ]);
  return {
    today: todayIso(),
    profile: profile.found,
    applicants: profile.applicants,
    grants: withFoundations(list, foundations, userId),
    own_grants: list.length,
    projects,
    pursuits: withApplications(pursuits, applications),
    applications,
  };
}

export async function opportunitySnapshot(userId: string): Promise<OpportunitySnapshot> {
  const [side, matches, dismissals] = await Promise.all([
    grantSide(userId),
    latestMatchSessionId(userId).then((id) => (id ? getMatchResults(userId, id) : null)),
    loadDismissals(userId),
  ]);
  return { ...side, matches, dismissals };
}

export async function todaySnapshot(userId: string): Promise<TodaySnapshot> {
  const [side, tasks, awards, messages, starter] = await Promise.all([
    grantSide(userId),
    listItems(userId, 'tasks'),
    listRecords(userId, 'awards'),
    listRecords(userId, 'correspondence'),
    kv().get<{ version?: string }>(`seedloaded/${keyPart(userId)}`), // written by routes/discovery.ts
  ]);
  return { ...side, tasks, awards, messages, starter_version: starter?.version ?? null };
}
