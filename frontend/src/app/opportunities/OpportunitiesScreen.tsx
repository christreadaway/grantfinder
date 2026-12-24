'use client';

import * as Tabs from '@radix-ui/react-tabs';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';

import { OrganizationSetup, missingWords } from '@/components/workspace/OrganizationSetup';
import { linkClass, useUndo } from '@/components/workspace/extras';
import { useRefreshOnReturn, useUrlParams } from '@/components/workspace/hooks';
import { Button, Empty, ErrorNote, formatDate, useLoad } from '@/components/workspace/ui';
import { workspace, type OpportunitiesView, type OpportunityRow } from '@/lib/workspaceApi';
import { AddOpportunity } from './AddOpportunity';
import { DetailPanel } from './DetailPanel';
import { FilterBar } from './FilterBar';
import { FILTER_KEYS, LANES, applyFilters, sortRows, suits, tabOf, LEVELS, type Filters, type Tab } from './filters';
import { OpportunityList } from './OpportunityList';

export function OpportunitiesScreen() {
  const url = useUrlParams();
  const filters = Object.fromEntries(FILTER_KEYS.map((key) => [key, url.get(key)])) as unknown as Filters;
  const sort = url.get('sort');
  const project = url.get('project');
  const load = useCallback(() => workspace.opportunities(project || undefined), [project]);
  const { data, setData, error, loading, reload } = useLoad(load);
  const projects = useLoad(workspace.projects.list);
  const applicants = useLoad(workspace.applicants.list);
  const pursuits = useLoad(workspace.pursuits.list);
  const undo = useUndo();
  const [adding, setAdding] = useState(false);
  useRefreshOnReturn(reload);

  const byTab = useMemo(() => {
    const groups: Record<Tab, OpportunityRow[]> = { best: [], pursue: [], verify: [], watch: [], not_eligible: [], dismissed: [] };
    for (const row of data?.rows ?? []) {
      groups[tabOf(row)].push(row);
      if (suits(row)) groups.best.push(row);
    }
    groups.best.sort((a, b) => LEVELS.indexOf(a.advice!.level) - LEVELS.indexOf(b.advice!.level));
    return groups;
  }, [data]);

  if (!data) {
    if (error) {
      return (
        <>
          <ErrorNote message={error} onRetry={reload} />
          {project && <Button className="mt-3" onClick={() => url.set({ project: null })}>Show grants for every project</Button>}
        </>
      );
    }
    return <p role="status" className="text-sm text-[var(--muted)]">Checking your grants against the rules...</p>;
  }

  if (!data.organization.ready) return <OrganizationSetup onDone={reload} />;

  const home: Tab = byTab.best.length ? 'best' : 'pursue';
  const openId = url.get('grant') || url.get('grant_id');
  const openRow = openId ? data.rows.find((row) => row.grant_id === openId) ?? null : null;
  const lane = url.get('lane') as Tab;
  // A link straight to a grant shows the tab that grant is in.
  const tab: Tab = Object.hasOwn(byTab, lane) ? lane : openRow && !suits(openRow) ? tabOf(openRow) : home;
  const inTab = byTab[tab];
  const shown = sortRows(applyFilters(inTab, filters), sort);
  const filtering = FILTER_KEYS.some((key) => filters[key]);
  const clear = () => url.set(Object.fromEntries(FILTER_KEYS.map((key) => [key, null])));

  const close = () => url.close({ grant: null, grant_id: null, lane: tab === home ? null : tab });
  const show = (row: OpportunityRow) => url.set({ grant: row.grant_id, grant_id: null }, true);

  const setDismissed = (grantId: string, dismissed: OpportunityRow['dismissed']) =>
    setData((view) => view && { ...view, rows: view.rows.map((row) => (row.grant_id === grantId ? { ...row, dismissed } : row)) });
  const dismiss = async (row: OpportunityRow, reason: string | null) => {
    await workspace.dismiss(row.grant_id, reason);
    close();
    setDismissed(row.grant_id, { reason, at: new Date().toISOString() });
    undo.show(`Dismissed: ${row.grant_name}`, () => restore(row, false));
  };
  const restore = async (row: OpportunityRow, say = true) => {
    await workspace.undismiss(row.grant_id);
    setDismissed(row.grant_id, null);
    if (say) {
      close();
      undo.show(`Back in ${LANES.find((entry) => entry.lane === row.lane)?.label}: ${row.grant_name}`);
    }
  };

  const tabs = [...(byTab.best.length || tab === 'best' ? [{ value: 'best' as Tab, label: 'Best for St. Theresa' }] : []), ...LANES.map((entry) => ({ value: entry.lane as Tab, label: entry.label })), ...(byTab.dismissed.length || tab === 'dismissed' ? [{ value: 'dismissed' as Tab, label: 'Dismissed' }] : [])];
  const about = tab === 'best' ? 'Worth your time first, judged by reading each grant against the parish and school. The other tabs sort every grant by whether you can apply.' : tab === 'dismissed' ? 'Grants you set aside. Open one to bring it back.' : LANES.find((entry) => entry.lane === tab)!.about;

  return (
    <div aria-busy={loading}>
      <ErrorNote message={error} onRetry={reload} />
      {openId && !openRow && !loading && (
        <div role="alert" className="mb-4 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm flex flex-wrap items-center gap-3">
          <span className="flex-1">That grant is no longer in your list. It may have been removed or closed.</span>
          <Button onClick={close}>OK</Button>
        </div>
      )}
      {data.rows.length === 0 ? (
        <Empty
          title="No grants yet"
          action={<><Link href="/dashboard" className="btn btn-primary text-sm !bg-[var(--primary-hover)]">Load the grant list</Link><Button onClick={() => setAdding(true)}>Add one by hand</Button></>}
        >
          Load the starter list on the Find &amp; set up page, or add a grant you already know about.
        </Empty>
      ) : (
        <>
          <CheckedFor organization={data.organization} />
          {tab !== 'best' && <Confirmations view={data} />}
          <Tabs.Root value={tab} onValueChange={(value) => url.set({ lane: value === home ? null : value })}>
            <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
              <Tabs.List aria-label="Opportunities by eligibility" className="grid grid-cols-2 sm:flex gap-1 w-full sm:w-auto rounded-lg bg-[var(--secondary)] p-1">
                {tabs.map(({ value, label }) => (
                  <Tabs.Trigger
                    key={value}
                    value={value}
                    className="px-3 py-1.5 rounded-md text-sm text-left sm:text-center whitespace-nowrap text-[var(--muted)] hover:text-[var(--foreground)] data-[state=active]:bg-[var(--card-bg)] data-[state=active]:text-[var(--foreground)] data-[state=active]:font-semibold data-[state=active]:shadow-sm focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                  >
                    {label} <span className="tabular-nums font-normal text-[var(--muted)]">{byTab[value].length}</span>
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              <Button onClick={() => setAdding(true)} className="!py-2"><Plus className="w-4 h-4" aria-hidden="true" /> Add by hand</Button>
            </div>
            <Tabs.Content value={tab} tabIndex={-1} className="focus:outline-none">
              <FilterBar rows={data.rows} filters={filters} sort={sort} projects={projects.data ?? []} onChange={url.set} onClear={clear} />
              <p className="text-sm text-[var(--muted)] mb-2">{about}</p>
              <p className="text-sm text-[var(--muted)] mb-2" role="status">
                {filtering ? `${shown.length} of ${inTab.length} shown` : `${inTab.length} ${inTab.length === 1 ? 'grant' : 'grants'}`}
                {' · '}
                {data.omitted > 0 && `${data.omitted} more did not fit and are left out · `}
                {data.matched ? `Fit assessed ${formatDate(data.matched_at, 'earlier')}` : <>Fit not assessed yet. <Link href="/dashboard" className={linkClass}>Run matching</Link></>}
              </p>
              {shown.length > 0 ? (
                <OpportunityList key={tab} rows={shown} sort={sort} onSort={(value) => url.set({ sort: value || null })} onOpen={show} />
              ) : filtering ? (
                <Empty title="No grants match these filters" action={<Button onClick={clear}>Clear the filters</Button>}>
                  {project ? "Grants line up with a project through its topics. Add topics to the project to see more." : 'Try fewer filters, or look in another tab.'}
                </Empty>
              ) : (
                <EmptyTab tab={tab} verify={byTab.verify.length} onVerify={() => url.set({ lane: 'verify' })} />
              )}
            </Tabs.Content>
          </Tabs.Root>
        </>
      )}

      {openRow && (
        <DetailPanel
          row={openRow}
          matched={data.matched}
          around={{ rows: shown, onOpen: show }}
          projects={projects}
          applicants={applicants}
          pursuits={pursuits.data ?? []}
          project={project}
          onClose={close}
          onDismiss={(reason) => dismiss(openRow, reason)}
          onRestore={() => restore(openRow)}
          onChanged={async () => {
            await Promise.all([reload(), pursuits.reload()]);
          }}
        />
      )}
      <AddOpportunity
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={async (grantId, existing, name) => {
          setAdding(false);
          await reload();
          undo.show(existing ? `${name} was already in your list. Here it is.` : `Added: ${name}`);
          url.set({ grant: grantId }, true);
        }}
      />
      {undo.bar}
    </div>
  );
}

/** Whose facts the rules used, and what is still missing. */
function CheckedFor({ organization }: { organization: OpportunitiesView['organization'] }) {
  const { name, city, state, county, missing, tax_known: taxKnown } = organization;
  return (
    <p className={`mb-4 text-sm ${missing.length ? 'rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3' : 'text-[var(--muted)]'}`}>
      Checked for {name} in {city}, {county ? `${county.replace(/ county$/i, '')} County, ` : ''}{state}.{' '}
      {missing.length > 0 ? (
        <>Your {missingWords(missing)} {missing.length > 1 ? 'are' : 'is'} missing, so some grants can&apos;t be decided. <Link href="/organization" className={linkClass}>Add {missing.length > 1 ? 'them' : 'it'}</Link></>
      ) : (
        <>{!taxKnown && 'Tax status is not confirmed yet. '}<Link href="/organization" className={linkClass}>{taxKnown ? 'Change' : 'Confirm it'}</Link></>
      )}
    </p>
  );
}

function EmptyTab({ tab, verify, onVerify }: { tab: Tab; verify: number; onVerify: () => void }) {
  if (tab === 'pursue') {
    return (
      <Empty title="Nothing is ready to pursue yet" action={verify > 0 && <Button variant="primary" onClick={onVerify}>See {verify} to verify</Button>}>
        A grant shows here once every rule is known and none says no. Confirming a few facts usually moves several over.
      </Empty>
    );
  }
  const text: Record<Exclude<Tab, 'pursue'>, string> = {
    best: 'Nothing here suits St. Theresa right now.',
    verify: 'Nothing is waiting on an unknown fact.',
    watch: 'Nothing is waiting for its window to open.',
    not_eligible: 'No grant has been ruled out.',
    dismissed: 'You have not set any grants aside.',
  };
  return <Empty title={text[tab]} />;
}

const FIRST_CONFIRMATIONS = 3;

function Confirmations({ view }: { view: OpportunitiesView }) {
  const [all, setAll] = useState(false);
  const items = view.confirmations;
  if (!items.length) return null;
  // One grant can wait on several facts, so count grants, not the sum of the per-fact counts.
  const tasks = new Set(items.map((item) => item.task));
  const waiting = view.rows.filter((row) => !row.dismissed && row.lane === 'verify' && row.decision.rules.some((rule) => rule.outcome === 'unknown' && rule.task && tasks.has(rule.task))).length;
  const aboutApplicant = (task: string) => view.rows.some((row) => row.decision.rules.some((rule) => rule.task === task && (rule.rule === 'tax_status' || rule.rule === 'applicant_type')));
  const total = waiting || Math.max(...items.map((item) => item.grants));
  return (
    <section aria-label="Facts to confirm" className="mb-5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] px-4 py-3">
      <h2 className="text-sm font-semibold">Confirm these to unlock up to {total} {total === 1 ? 'grant' : 'grants'}</h2>
      <ul className="mt-1 grid xl:grid-cols-3 gap-x-8">
        {(all ? items : items.slice(0, FIRST_CONFIRMATIONS)).map((item) => (
          <li key={item.task} className="flex items-baseline justify-between gap-4 py-1 text-sm">
            <Link href={item.href === '/projects' && aboutApplicant(item.task) ? '/projects#applicants' : item.href} className={`${linkClass} min-w-0 break-words`}>{item.task}</Link>
            <span className="shrink-0 tabular-nums text-[var(--muted)]">{item.grants} {item.grants === 1 ? 'grant' : 'grants'}{item.unblocks > 0 && item.unblocks < item.grants ? `, ${item.unblocks} need only this` : ''}</span>
          </li>
        ))}
      </ul>
      {!all && items.length > FIRST_CONFIRMATIONS && (
        <button type="button" className={`mt-1 text-sm ${linkClass}`} onClick={() => setAll(true)}>Show {items.length - FIRST_CONFIRMATIONS} more</button>
      )}
    </section>
  );
}
