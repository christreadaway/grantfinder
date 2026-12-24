'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ExternalLink, Facts, SidePanel, linkClass } from '@/components/workspace/extras';
import { useFocusBack, useMayLeave, useUnsaved } from '@/components/workspace/hooks';
import { AWARD_TYPES, tagLabel } from '@/components/workspace/labels';
import { PursuitItem } from '@/components/workspace/PursuitItem';
import { Button, Chip, ErrorNote, Select, TextInput, formatDate, plainDates, useAction } from '@/components/workspace/ui';
import { api } from '@/lib/api';
import type { Applicant, OpportunityRow, ProjectView, Pursuit } from '@/lib/workspaceApi';
import { ADVICE, APPLY_FOR, EFFORT, LANES } from './filters';
import { Rules } from './Rules';
import { StartPursuit, type Loaded } from './StartPursuit';

const SOURCES: Record<string, string> = {
  seed: "GrantFinder's researched list",
  grants_gov: 'Grants.gov',
  web_discovery: 'a web search by Claude',
  upload: 'your own spreadsheet',
  manual: 'you, by hand',
};

interface Props {
  row: OpportunityRow;
  matched: boolean;
  projects: Loaded<ProjectView>;
  applicants: Loaded<Applicant>;
  pursuits: Pursuit[];
  project: string;
  onDismiss: (reason: string | null) => Promise<void>;
  onRestore: () => Promise<void>;
  onChanged: () => Promise<void>;
}

export function DetailPanel({ around, onClose, ...props }: Props & { around: { rows: OpportunityRow[]; onOpen: (row: OpportunityRow) => void }; onClose: () => void }) {
  const { row } = props;
  const index = around.rows.findIndex((entry) => entry.grant_id === row.grant_id);
  const bar = index >= 0 && around.rows.length > 1 && <Step around={around} index={index} />;
  return (
    <SidePanel open onClose={onClose} title={row.grant_name} subtitle={row.funder} bar={bar} contentKey={row.grant_id}>
      <Body {...props} />
    </SidePanel>
  );
}

/** To the grant before or after this one in the list. */
function Step({ around, index }: { around: { rows: OpportunityRow[]; onOpen: (row: OpportunityRow) => void }; index: number }) {
  const mayLeave = useMayLeave();
  return (
    <div className="flex">
      {([['Previous grant', -1, ChevronLeft], ['Next grant', 1, ChevronRight]] as const).map(([label, step, Icon]) => {
        const target = around.rows[index + step];
        return (
          <button key={label} type="button" aria-label={label} title={label} aria-disabled={!target} onClick={() => target && mayLeave() && around.onOpen(target)}
            className="tap p-2 -mt-1 rounded-lg text-[var(--muted)] hover:text-[var(--foreground)] aria-disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-[var(--primary)]">
            <Icon className="w-5 h-5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function Body({ row, matched, projects, applicants, pursuits, project, onDismiss, onRestore, onChanged }: Props) {
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [form, setForm] = useState<'pursue' | 'dismiss' | null>(null);
  const award = AWARD_TYPES[row.award_type];
  const lane = LANES.find((entry) => entry.lane === row.lane)!;
  const failed = row.decision.rules.find((rule) => rule.outcome === 'fail');
  const openPursuits = row.pursuits;
  const mine = pursuits.filter((pursuit) => row.pursuits.some((entry) => entry.id === pursuit.id));

  /** A grant that a rule failed can still be worked on, but only knowingly. */
  const confirmAnyway = (what: string) =>
    row.lane !== 'not_eligible' || window.confirm(`${row.grant_name} is marked not eligible${failed ? `:\n\n${failed.reason}` : '.'}\n\n${what} anyway?`);

  const write = () => {
    if (!row.application_id && !confirmAnyway('Start an application')) return;
    void run('write', async () => {
      const id = row.application_id ?? ((await api.createApplication(row.grant_id)) as { id: string }).id;
      router.push(`/writer?id=${encodeURIComponent(id)}`);
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <Chip tone={row.lane === 'pursue' ? 'good' : row.lane === 'verify' ? 'caution' : row.lane === 'not_eligible' ? 'bad' : 'muted'}>{lane.label}</Chip>
        <Chip tone={row.award_type === 'institution' ? 'muted' : 'caution'}>{award.label}</Chip>
        {row.status === 'CLOSED' && <Chip tone="bad">Closed</Chip>}
      </div>
      {row.dismissed && (
        <div className="mb-4 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] px-4 py-3 text-sm flex flex-wrap items-center gap-3">
          <span className="flex-1 min-w-0 basis-52 break-words">You dismissed this {formatDate(row.dismissed.at, 'earlier')}{row.dismissed.reason ? `: ${row.dismissed.reason}` : '.'}</span>
          <Button busy={busy === 'restore'} onClick={() => run('restore', onRestore)}>Bring it back</Button>
        </div>
      )}
      <p className="text-sm"><span className="font-semibold">Next step: </span>{plainDates(row.next_action)}</p>
      {row.award_type !== 'institution' && <p className="mt-2 text-sm text-[var(--muted)]">{award.note}</p>}

      {mine.length > 0 && (
        <ul className="mt-4 rounded-lg border border-[var(--card-border)] divide-y divide-[var(--card-border)]" aria-label="Your pursuits of this grant">
          {mine.map((pursuit) => <PursuitItem key={pursuit.id} pursuit={pursuit} projects={projects.data ?? []} applicants={applicants.data ?? []} highlight={false} underGrant onSaved={() => void onChanged()} />)}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant={openPursuits.length ? 'secondary' : 'primary'} aria-expanded={form === 'pursue'} onClick={() => (form === 'pursue' ? setForm(null) : confirmAnyway('Start a pursuit') && setForm('pursue'))}>
          {openPursuits.length ? 'Pursue for another project' : 'Start a pursuit'}
        </Button>
        <Button variant={openPursuits.length ? 'primary' : 'secondary'} busy={busy === 'write'} onClick={write}>{row.application_id ? 'Open the application' : 'Start the application'}</Button>
        {!row.dismissed && <Button aria-expanded={form === 'dismiss'} onClick={() => setForm(form === 'dismiss' ? null : 'dismiss')}>Dismiss</Button>}
      </div>
      {row.url && <p className="mt-3 text-sm"><ExternalLink href={row.url}>Open the funder&apos;s page</ExternalLink></p>}
      <div className="mt-3"><ErrorNote message={error} /></div>
      {form === 'pursue' && <StartPursuit row={row} projects={projects} applicants={applicants} project={project} onCancel={() => setForm(null)} onStarted={async () => { await onChanged(); setForm(null); }} />}
      {form === 'dismiss' && <Dismiss onCancel={() => setForm(null)} onDismiss={onDismiss} />}

      {row.advice && (
        <Section title="Is it right for St. Theresa?">
          <p className="text-sm"><Chip tone={ADVICE[row.advice.level].tone}>{ADVICE[row.advice.level].label}</Chip></p>
          <p className="mt-2 text-sm break-words">{row.advice.why}</p>
          {(row.advice.idea || row.advice.first_step) && (
            <div className="mt-3">
              <Facts
                items={[
                  ['Who would ask', APPLY_FOR[row.advice.for]],
                  ...(row.advice.idea ? [['An idea to test', row.advice.idea] as [string, string]] : []),
                  ...(row.advice.first_step ? [['First step', row.advice.first_step] as [string, string]] : []),
                  ['Work involved', EFFORT[row.advice.effort]],
                ]}
              />
            </div>
          )}
          <p className="mt-3 text-sm text-[var(--muted)]">
            A judgment from {formatDate(row.advice.reviewed)}, based on public facts about the parish and school. It is not a prediction.
            {row.advice.outdated && ' The grant has been checked again since, so compare it with the dates and rules below.'}
          </p>
        </Section>
      )}

      <Section title="Can you apply?">
        <p className="text-sm mb-3">{row.decision.route}. <span className="text-[var(--muted)]">Checked for {row.decision.applicant_name}.</span></p>
        <Rules rules={row.decision.rules} />
      </Section>

      <Section title="Dates and money">
        <Facts
          items={[
            ['Next deadline', <Dates key="d" row={row} />],
            ...(row.deadline_text && row.deadline_text !== row.next_deadline ? [['Funder’s schedule', plainDates(row.deadline_text)] as [string, string]] : []),
            ['Amount', row.amount || 'Not posted'],
            ['Typical award', row.typical_award || 'Not known'],
            ...(row.tags.length ? [['Topics', row.tags.map(tagLabel).join(', ')] as [string, string]] : []),
          ]}
        />
      </Section>

      <Section title="Fit">
        {row.fit === null ? (
          <p className="text-sm">
            Not assessed. {row.lane === 'not_eligible' ? 'Grants a rule has ruled out are not rated.' : matched ? 'The last matching did not cover this grant.' : 'Matching has not been run yet.'}{' '}
            {row.lane !== 'not_eligible' && <Link href="/dashboard" className={linkClass}>Run matching</Link>}
          </p>
        ) : (
          <>
            <p className="text-sm"><span className="text-xl font-bold tabular-nums">{row.fit}</span> of 100</p>
            <div aria-hidden="true" className="mt-1.5 h-1.5 rounded-full bg-[var(--secondary)] overflow-hidden"><div className="h-full bg-[var(--primary)]" style={{ width: `${Math.min(100, Math.max(0, row.fit))}%` }} /></div>
            <p className="mt-2 text-sm text-[var(--muted)]">This is how well it lines up with you, not your odds of winning.</p>
          </>
        )}
        {row.fit_note && <p className="mt-2 text-sm break-words">{row.fit_note}</p>}
      </Section>

      <Section title="Where this comes from">
        <Facts
          items={[
            ['Last checked', <Checked key="c" row={row} />],
            ['Funder’s page', row.url ? <ExternalLink key="u" href={row.url}>{shortUrl(row.url)}</ExternalLink> : 'No page saved'],
            ...(row.sources.filter((source) => source !== row.url).length
              ? [['Also read', <ul key="s" className="space-y-1">{row.sources.filter((source) => source !== row.url).map((source) => <li key={source}><ExternalLink href={source}>{shortUrl(source)}</ExternalLink></li>)}</ul>] as [string, React.ReactNode]]
              : []),
          ]}
        />
      </Section>
    </>
  );
}

const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mt-6 pt-5 border-t border-[var(--card-border)]">
    <h3 className="font-semibold mb-3">{title}</h3>
    {children}
  </section>
);

function Dates({ row }: { row: OpportunityRow }) {
  if (row.deadline_kind === 'rolling') return <>Rolling. Apply any time.</>;
  if (row.deadline_kind === 'unknown') return <>No date posted</>;
  const date = formatDate(row.next_deadline, 'No date posted');
  if (row.deadline_kind === 'passed') return row.next_deadline ? <>{date}, which has passed. No later date is posted.</> : <>The program has closed.</>;
  return (
    <>
      {date}{' '}
      {row.deadline_kind === 'estimated' ? <Chip tone="caution">Estimated</Chip> : row.confidence === 'verified' ? <Chip tone="good">Confirmed</Chip> : <Chip tone="caution">Not confirmed</Chip>}
      {row.deadline_kind === 'estimated' && <span className="block mt-1 text-[var(--muted)]">Worked out from earlier years. Check the funder&apos;s page before you plan around it.</span>}
    </>
  );
}

function Checked({ row }: { row: OpportunityRow }) {
  const by = SOURCES[row.source] ?? row.source.replace(/_/g, ' ');
  return (
    <>
      {row.last_verified ? `${formatDate(row.last_verified)}, by ${by}` : `Never. Added by ${by}`}
      {(row.freshness === 'stale' || row.freshness === 'due') && <span className="block mt-1 text-[var(--muted)]">Due for a fresh look. Check the funder&apos;s page before you act.</span>}
      {row.confidence === 'partial' && <span className="block mt-1 text-[var(--muted)]">Some details could not be confirmed on the funder&apos;s site.</span>}
    </>
  );
}

const REASONS = ["It doesn't fit what we need", 'We are not eligible', 'The timing does not work', 'Too much work for the amount', 'We already asked this funder', 'Something else'];

function Dismiss({ onDismiss, onCancel }: { onDismiss: (reason: string | null) => Promise<void>; onCancel: () => void }) {
  const [pick, setPick] = useState(REASONS[0]);
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const other = pick === 'Something else';
  useUnsaved(note.trim() !== '');
  useFocusBack();
  return (
    <form
      className="mt-3 rounded-lg border border-[var(--card-border)] bg-[var(--secondary)] p-4 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void run('dismiss', () => onDismiss(other ? note.trim() || null : [pick, note.trim()].filter(Boolean).join('. ')));
      }}
    >
      <ErrorNote message={error} />
      <Select label="Why are you setting it aside?" value={pick} onChange={(event) => setPick(event.target.value)} options={REASONS.map((reason) => ({ value: reason, label: reason }))} />
      <TextInput label={other ? 'Reason' : 'Note (optional)'} value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={busy !== null}>Dismiss this grant</Button>
        <Button onClick={onCancel}>Keep it</Button>
      </div>
    </form>
  );
}
