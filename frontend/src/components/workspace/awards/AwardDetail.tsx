'use client';

/** One award from letter to closeout. */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { awards, correspondence, type Award, type AwardView } from '@/lib/workspaceApi';
import { Button, Chip, ErrorNote, TextArea, TextInput, formatCents, formatDate, useLoad } from '../ui';
import { BackLink, ConfirmDialog, Due, Facts, FormModal, Section, Timeline, linkClass, localToday, useHasApiKey, useSave } from '../correspondence/common';
import { STATUSES as MESSAGE_STATUSES } from '../correspondence/labels';
import { AwardFields, changedFields, loadChoices, problemWith, valuesOf, type AwardValues, type FormChoices } from './AwardFields';
import { Budget, Expenses, MoneySummary, Payments } from './Money';
import { Reports } from './Reports';
import { Amendments, Conditions, Results } from './Terms';
import { STATUSES } from './labels';

const NAV: Array<[id: string, label: string]> = [
  ['money', 'Money'], ['terms', 'Terms'], ['conditions', 'Conditions'], ['reports', 'Reports'], ['payments', 'Payments'], ['budget', 'Budget'], ['expenses', 'Expenses'],
  ['results', 'Results'], ['amendments', 'Changes'], ['messages', 'Messages'], ['timeline', 'Timeline'],
];

function EditAward({ award, choices, onSaved, onReload, onClose }: { award: AwardView; choices: FormChoices | null; onSaved: (award: AwardView) => void; onReload: () => Promise<unknown>; onClose: () => void }) {
  const [edits, setEdits] = useState<Partial<AwardValues>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const saved = valuesOf(award);
  const values = { ...saved, ...edits };
  const changed = changedFields(values, saved);
  const dirty = Object.keys(changed).length > 0;
  const save = useSave();
  const submit = () => {
    const bad = problemWith(values);
    setProblem(bad);
    if (bad) return;
    if (!dirty) return onClose();
    void save.run('award', async () => onSaved(await awards.update(award.id, { ...changed, version: award.version }))).then((ok) => ok && onClose());
  };
  return (
    <FormModal wide title="Edit award" dirty={dirty} submitLabel="Save" save={save} onReload={onReload} onClose={onClose} onSubmit={submit}>
      <AwardFields values={values} saved={saved} onChange={(patch) => setEdits((current) => ({ ...current, ...patch }))} choices={choices} />
      {problem && <p role="alert" className="text-sm rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3">{problem}</p>}
    </FormModal>
  );
}

function CloseAward({ award, onSaved, onClose }: { award: AwardView; onSaved: (award: AwardView) => void; onClose: () => void }) {
  const [on, setOn] = useState(localToday);
  const [reason, setReason] = useState('');
  // The server decides what is still open; the reason box appears once it has refused.
  const [refused, setRefused] = useState<string[] | null>(null);
  const save = useSave();
  if (save.reasons.length && refused !== save.reasons) setRefused(save.reasons);
  return (
    <FormModal title="Close this award" dirty={Boolean(reason)} submitLabel={refused ? 'Close it anyway' : 'Close the award'} save={{ ...save, error: save.reasons.length ? null : save.error }} disabled={!on || Boolean(refused && !reason.trim())} onClose={onClose}
      onSubmit={() => void save.run('close', async () => onSaved(await awards.close(award.id, { closed_on: on, ...(reason.trim() ? { override_reason: reason.trim() } : {}) }))).then((ok) => ok && onClose())}>
      <p className="text-sm text-[var(--muted)]">Closing locks the terms, money and reports. You can reopen it later.</p>
      <TextInput label="Closed on" type="date" required max={localToday()} value={on} onChange={(event) => setOn(event.target.value)} />
      {refused && (
        <>
          <div role="alert" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm">
            <p className="font-medium">Still open on this award</p>
            <ul className="mt-1 list-disc pl-5 space-y-1">{refused.map((line, index) => <li key={index} className="break-words">{line}</li>)}</ul>
            <p className="mt-2">Cancel to settle {refused.length === 1 ? 'it' : 'them'} first, or say why it can be closed as it is.</p>
          </div>
          <TextArea label="Why it can be closed now" hint="Kept in the timeline with the list above" rows={2} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
        </>
      )}
    </FormModal>
  );
}

function Messages({ awardId }: { awardId: string }) {
  const { data, error, reload } = useLoad(useCallback(() => correspondence.list().then((items) => items.filter((item) => item.award_id === awardId)), [awardId]));
  return (
    <Section id="messages" title="Messages about this award" actions={<Link href={`/correspondence?log=1&award=${encodeURIComponent(awardId)}`} className="btn btn-secondary text-sm !py-1.5 !px-3">Log a message</Link>}>
      <ErrorNote message={error} onRetry={reload} />
      {data?.length === 0 && <p className="text-sm text-[var(--muted)]">None yet. Log the award letter and anything the funder writes so it stays with this award.</p>}
      {data && data.length > 0 && (
        <ul className="text-sm">
          {data.map((message) => (
            <li key={message.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 border-t border-[var(--card-border)] first:border-t-0 first:pt-0 last:pb-0">
              <Link href={`/correspondence?id=${encodeURIComponent(message.id)}`} className={`${linkClass} min-w-0 break-words`}>{message.subject || 'No subject'}</Link>
              <span className="text-[var(--muted)]">{message.direction === 'incoming' ? 'From the funder' : 'From us'}{message.message_date ? `, ${formatDate(message.message_date)}` : ''}</span>
              <Chip tone={MESSAGE_STATUSES[message.status]?.tone}>{MESSAGE_STATUSES[message.status]?.label ?? message.status}</Chip>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

type Asking = 'edit' | 'close' | 'renew' | 'reopen' | 'delete';

export function AwardDetail({ id, siblings, onListChanged }: { id: string; siblings: AwardView[]; onListChanged: () => void }) {
  const router = useRouter();
  const { data: award, setData, error, loading, reload } = useLoad(useCallback(() => awards.get(id), [id]));
  const { data: choices } = useLoad(loadChoices);
  const hasKey = useHasApiKey();
  const [dialog, setDialog] = useState<Asking | null>(null);
  const changed = useCallback((next: AwardView) => {
    setData(next);
    onListChanged();
  }, [setData, onListChanged]);
  const loaded = award !== null;
  // A link from Today points at one part, like #report-abc: bring it into view once it exists.
  useEffect(() => {
    if (!loaded || !window.location.hash) return;
    document.getElementById(decodeURIComponent(window.location.hash.slice(1)))?.scrollIntoView();
  }, [loaded]);

  const back = <BackLink href="/awards">All awards</BackLink>;
  if (!award) return <>{back}{error ? <ErrorNote message={error} onRetry={reload} /> : loading && <p role="status" className="text-sm text-[var(--muted)]">Loading the award...</p>}</>;

  const locked = award.status === 'closed';
  const status = STATUSES[award.status];
  const name = (list: Array<{ id: string; name: string }> | undefined, key: string | null) => (key ? list?.find((item) => item.id === key)?.name ?? 'A linked record' : null);
  const renews = award.renews_id ? siblings.find((item) => item.id === award.renews_id) : null;
  const renewal = siblings.find((item) => item.renews_id === award.id);
  const canClose = award.status === 'active' || award.status === 'reporting' || award.status === 'terminated';
  const canRenew = award.status !== 'pending' && award.status !== 'declined' && !renewal;
  const part = { award, locked, onChanged: changed, onReload: reload };
  const none = <span className="text-[var(--muted)]">Not set</span>;

  return (
    <>
      {back}
      <ErrorNote message={error} onRetry={reload} />
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold break-words min-w-0">{award.title}</h2>
            <Chip tone={status?.tone}>{status?.label ?? award.status}</Chip>
          </div>
          <p className="mt-1 text-sm text-[var(--muted)] break-words">{award.funder}{locked && award.closed_on ? `. Closed ${formatDate(award.closed_on)}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button className="!py-2" onClick={() => setDialog('edit')}>Edit</Button>
          {locked && <Button className="!py-2" onClick={() => setDialog('reopen')}>Reopen</Button>}
          {canRenew && <Button className="!py-2" onClick={() => setDialog('renew')}>Start a renewal</Button>}
          {canClose && <Button className="!py-2" onClick={() => setDialog('close')}>Close</Button>}
          <Button className="!py-2" variant="danger" onClick={() => setDialog('delete')}>Delete</Button>
        </div>
      </div>

      {award.totals.warnings.length > 0 && (
        <section aria-label="Needs attention" className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm">
          <h3 className="font-semibold">Needs attention</h3>
          <ul className="mt-1 list-disc pl-5 space-y-1">{award.totals.warnings.map((line, index) => <li key={index} className="break-words">{line}</li>)}</ul>
        </section>
      )}

      <nav aria-label="Parts of this award" className="mb-4 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
        {NAV.map(([target, label]) => <a key={target} href={`#${target}`} className={linkClass}>{label}</a>)}
      </nav>

      <div className="space-y-4">
        <MoneySummary award={award} />
        <Section id="terms" title="Terms and purpose">
          <p className={`text-sm mb-4 max-w-4xl ${award.purpose ? 'whitespace-pre-wrap break-words' : 'text-[var(--muted)]'}`}>{award.purpose ?? 'What the money may be used for is not recorded. Use Edit to add it from the award letter.'}</p>
          <Facts className="grid-cols-2 md:grid-cols-3 xl:grid-cols-5" items={[
            ['Term starts', award.term_start ? formatDate(award.term_start) : null],
            ['Term ends', award.term_end ? <Due key="end" date={award.term_end} quiet={locked} past="Ended" /> : null],
            ['Decision', award.decision_on ? formatDate(award.decision_on) : null],
            ['Renewal', award.renewal_on ? <Due key="renewal" date={award.renewal_on} quiet={locked} /> : none],
            ['Award number', award.external_id],
            ['Requested', formatCents(award.requested_cents)],
            ['Owner', award.owner_role ?? <span className="text-[var(--muted)]">No owner yet</span>],
            ['Project', name(choices?.projects, award.project_id) ?? none],
            ['Held by', name(choices?.applicants, award.applicant_id) ?? none],
            ['Added from', award.source_note ?? null],
            ...(award.application_id ? [['Application', <Link key="app" className={linkClass} href={`/writer?id=${encodeURIComponent(award.application_id)}`}>Open the application</Link>] as [string, React.ReactNode]] : []),
            ...(award.renews_id ? [['Renews', <Link key="renews" className={linkClass} href={`/awards?id=${encodeURIComponent(award.renews_id)}`}>{renews?.title ?? 'The earlier award'}</Link>] as [string, React.ReactNode]] : []),
            ...(renewal ? [['Renewed by', <Link key="renewal" className={linkClass} href={`/awards?id=${encodeURIComponent(renewal.id)}`}>{renewal.title}</Link>] as [string, React.ReactNode]] : []),
          ]} />
          {award.notes && <div className="mt-4 text-sm"><h4 className="text-xs text-[var(--muted)]">Notes</h4><p className="whitespace-pre-wrap break-words">{award.notes}</p></div>}
        </Section>
        <Conditions {...part} />
        <Reports {...part} hasKey={hasKey} />
        <Payments {...part} />
        <Budget {...part} />
        <Expenses {...part} />
        <Results {...part} />
        <Amendments {...part} />
        <Messages awardId={award.id} />
        <Section id="timeline" title="Timeline"><Timeline history={award.history} /></Section>
      </div>

      {dialog === 'edit' && <EditAward award={award} choices={choices} onSaved={changed} onReload={reload} onClose={() => setDialog(null)} />}
      {dialog === 'close' && <CloseAward award={award} onSaved={changed} onClose={() => setDialog(null)} />}
      {dialog === 'reopen' && (
        <ConfirmDialog danger={false} title="Reopen this award?" confirmLabel="Reopen it" onClose={() => setDialog(null)} onConfirm={async () => changed(await awards.update(award.id, { status: 'reporting', version: award.version } as Partial<Award>))}>
          <p>Its status becomes Reporting and you can change its money, terms and reports again. The timeline keeps the date it was closed.</p>
        </ConfirmDialog>
      )}
      {dialog === 'renew' && (
        <ConfirmDialog danger={false} title="Start a renewal?" confirmLabel="Start the renewal" onClose={() => setDialog(null)}
          onConfirm={async () => {
            const next = await awards.renew(award.id);
            onListChanged();
            router.push(`/awards?id=${encodeURIComponent(next.id)}`);
          }}>
          <p>This makes a new award record for the next cycle, waiting for a decision. The funder, project, budget categories and measures carry over. Amounts, dates and reports start empty.</p>
          <p>Nothing is sent to the funder.</p>
        </ConfirmDialog>
      )}
      {dialog === 'delete' && (
        <ConfirmDialog title="Delete this award?" confirmLabel="Delete the award" onClose={() => setDialog(null)}
          onConfirm={async () => {
            await awards.remove(award.id);
            onListChanged();
            router.push('/awards');
          }}>
          <p>{award.title} from {award.funder} and everything recorded on it will be removed. This can&apos;t be undone.</p>
          <p>If the grant is finished, close it instead. That keeps the history.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
