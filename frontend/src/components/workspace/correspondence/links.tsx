'use client';

/** Choosing the grant, application or award a message belongs to. */
import { api } from '@/lib/api';
import { awards, workspace } from '@/lib/workspaceApi';
import { Select, formatDate, useLoad, words } from '../ui';

export interface LinkOptions {
  grants: Array<{ id: string; grant_name: string; funder: string }>;
  applications: Array<{ id: string; grant_id: string; grant_name: string; funder: string; created_at: string }>;
  pursuits: Array<{ id: string; grant_id: string; grant_name: string; funder: string; stage: string }>;
  awards: Array<{ id: string; grant_id: string | null; title: string; funder: string }>;
  /** Lists that could not be loaded, so an empty menu is never mistaken for an empty account. */
  missing: string[];
}

export async function loadLinkOptions(): Promise<LinkOptions> {
  const missing: string[] = [];
  const list = async <T,>(name: string, call: () => Promise<T[]>): Promise<T[]> => {
    try {
      const items = await call();
      return Array.isArray(items) ? items : [];
    } catch (error) {
      console.warn(`[GrantFinder] Could not load ${name} to link to:`, error);
      missing.push(name);
      return [];
    }
  };
  const [grants, applications, pursuits, awardList] = await Promise.all([
    list('grants', () => api.getGrants() as Promise<LinkOptions['grants']>),
    list('applications', () => api.listApplications() as Promise<LinkOptions['applications']>),
    list('opportunities you are working on', () => workspace.pursuits.list()),
    list('awards', () => awards.list()),
  ]);
  return { grants, applications, pursuits, awards: awardList, missing };
}

export function useLinkOptions() {
  return useLoad(loadLinkOptions);
}

export interface Links {
  grant_id: string | null;
  pursuit_id: string | null;
  application_id: string | null;
  award_id: string | null;
}

const label = (name: string, funder: string) => (funder && !name.includes(funder) ? `${name} (${funder})` : name);

export function LinkFields({ options, value, onChange }: { options: LinkOptions | null; value: Links; onChange: (links: Partial<Links>, funder: string) => void }) {
  if (!options) return <p className="text-sm text-[var(--muted)]" role="status">Loading your grants, applications and awards...</p>;
  // A linked record that is no longer in its list keeps its place in the menu instead of silently unlinking.
  const menu = <T extends { id: string }>(items: T[], current: string | null, name: (item: T) => string) => [
    { value: '', label: 'Not linked' },
    ...(current && !items.some((item) => item.id === current) ? [{ value: current, label: 'Linked record (not in the list right now)' }] : []),
    ...items.map((item) => ({ value: item.id, label: name(item) })),
  ];
  return (
    <div>
      <div className="grid sm:grid-cols-2 gap-4">
        <Select label="Award" value={value.award_id ?? ''} options={menu(options.awards, value.award_id, (item) => label(item.title, item.funder))}
          onChange={(event) => {
            const award = options.awards.find((item) => item.id === event.target.value);
            onChange({ award_id: event.target.value || null, ...(award?.grant_id ? { grant_id: award.grant_id } : {}) }, award?.funder ?? '');
          }} />
        <Select label="Application" value={value.application_id ?? ''} options={menu(options.applications, value.application_id, (item) => `${label(item.grant_name, item.funder)}, started ${formatDate(item.created_at)}`)}
          onChange={(event) => {
            const application = options.applications.find((item) => item.id === event.target.value);
            onChange({ application_id: event.target.value || null, ...(application ? { grant_id: application.grant_id } : {}) }, application?.funder ?? '');
          }} />
        <Select label="Opportunity you are working on" value={value.pursuit_id ?? ''} options={menu(options.pursuits, value.pursuit_id, (item) => `${label(item.grant_name, item.funder)}, ${words(item.stage).toLowerCase()}`)}
          onChange={(event) => {
            const pursuit = options.pursuits.find((item) => item.id === event.target.value);
            onChange({ pursuit_id: event.target.value || null, ...(pursuit ? { grant_id: pursuit.grant_id } : {}) }, pursuit?.funder ?? '');
          }} />
        <Select label="Grant" value={value.grant_id ?? ''} options={menu(options.grants, value.grant_id, (item) => label(item.grant_name, item.funder))}
          onChange={(event) => onChange({ grant_id: event.target.value || null }, options.grants.find((item) => item.id === event.target.value)?.funder ?? '')} />
      </div>
      {options.missing.length > 0 && <p className="mt-2 text-sm text-[var(--muted)]">Could not load your {options.missing.join(', ')}. You can save now and link the message later.</p>}
    </div>
  );
}
