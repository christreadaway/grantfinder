'use client';

/** Reports owed to the funder: what each must cover, a draft checked claim by claim, approval, and the record of submitting it. */
import { useState } from 'react';

import { copyText } from '@/lib/download';
import { awards, type AwardReport, type AwardView, type DraftEvidence } from '@/lib/workspaceApi';
import { Button, Chip, Select, TextArea, TextInput, formatCents, formatDate } from '../ui';
import { useUnsaved } from '../hooks';
import { useAiStep } from '../correspondence/aiSteps';
import { Claims, ConfirmDialog, Due, FormModal, NoKeyNote, SaveProblem, Section, StepProgress, claimsToConfirm, localToday, useKeptText, useSave } from '../correspondence/common';
import { versioned, type PartProps } from './Money';
import { REPORT_KINDS, REPORT_STATUSES, byDate } from './labels';

const small = '!py-1.5 !px-3';

/** The evidence ids a report's claims cite (server/lifecycle/awardReport.ts), as the person's own records in words. */
export function evidenceFor(award: AwardView, report: AwardReport, id: string): DraftEvidence {
  const colon = id.indexOf(':');
  const kind = colon < 0 ? id : id.slice(0, colon);
  const key = colon < 0 ? '' : id.slice(colon + 1);
  const { totals } = award;
  const at = (source: string, text: string): DraftEvidence => ({ id, source, text, ref: id });
  switch (kind) {
    case 'award': return at('Award', `${award.title}, ${award.funder}`);
    case 'awarded': return at('Amount awarded', formatCents(totals.awarded_cents));
    case 'requested': return at('Amount requested', formatCents(award.requested_cents));
    case 'term': return at('Grant term', `${formatDate(award.term_start, 'Unknown')} to ${formatDate(award.term_end, 'Unknown')}`);
    case 'purpose': return at('Purpose', award.purpose ?? 'Not recorded');
    case 'requirements': return at('Report requirements', report.requirements ?? 'Not recorded');
    case 'received': return at('Money received', formatCents(totals.received_cents));
    case 'spent': return at('Spent from the grant', formatCents(totals.spent_cents));
    case 'remaining': return at('Remaining', formatCents(totals.remaining_cents));
    case 'match': return at('Matching funds recorded', formatCents(totals.match_recorded_cents));
    case 'line': {
      const line = totals.by_line.find((item) => (item.budget_line_id ?? 'none') === key);
      return at('Budget line', line ? `${line.category}, ${formatCents(line.spent_cents)} spent${line.approved_cents === null ? '' : ` of ${formatCents(line.approved_cents)}`}` : 'No longer in the budget');
    }
    case 'reason': return at('Your reason for the difference', award.budget.find((item) => item.id === key)?.variance_reason ?? 'No longer recorded');
    case 'payment': {
      const payment = award.payments.find((item) => item.id === key);
      return at('Payment', payment ? `${payment.label}, ${formatCents(payment.received_cents)} received` : 'No longer recorded');
    }
    case 'expense': {
      const expense = award.expenses.find((item) => item.id === key);
      return at('Expense', expense ? `${expense.description}, ${formatCents(expense.amount_cents)} on ${formatDate(expense.spent_on)}` : 'No longer recorded');
    }
    case 'condition': return at('Condition', award.conditions.find((item) => item.id === key)?.text ?? 'No longer recorded');
    case 'target': case 'result': {
      const metric = award.metrics.find((item) => item.id === key);
      const text = kind === 'target' ? metric?.target : metric?.actual;
      return at(kind === 'target' ? 'Promised' : 'Measured', metric ? `${metric.name}: ${text ?? 'not recorded'}${kind === 'result' && metric.source ? ` (${metric.source})` : ''}` : 'No longer recorded');
    }
    case 'amendment': return at('Approved change', award.amendments.find((item) => item.id === key)?.description ?? 'No longer recorded');
    case 'task': return at('Task', 'From your task list');
    default: return at('Your records', id);
  }
}

function ReportForm({ award, report, onChanged, onReload, onClose, onDelete }: PartProps & { report: AwardReport | null; onClose: () => void; onDelete: () => void }) {
  const [start] = useState(() => ({ kind: report?.kind ?? ('progress' as AwardReport['kind']), title: report?.title ?? '', due_date: report?.due_date ?? '', requirements: report?.requirements ?? '' }));
  const [values, setValues] = useState(start);
  const save = useSave();
  const set = (patch: Partial<typeof start>) => setValues((current) => ({ ...current, ...patch }));
  return (
    <FormModal title={report ? 'Edit report' : 'Add a report'} submitLabel="Save" save={save} onReload={onReload} onClose={onClose} dirty={(Object.keys(start) as Array<keyof typeof start>).some((key) => values[key] !== start[key])}
      extra={report && report.status !== 'submitted' && <Button variant="danger" onClick={onDelete}>Delete</Button>}
      onSubmit={() => {
        const body: Partial<AwardReport> = { kind: values.kind, title: values.title.trim() || REPORT_KINDS[values.kind], due_date: values.due_date || null, requirements: values.requirements.trim() || null };
        void save.run('report', async () => onChanged(report ? await awards.reports.update(award.id, report.id, versioned(award, body)) : await awards.reports.add(award.id, body))).then((ok) => ok && onClose());
      }}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Select label="Type" value={values.kind} options={Object.entries(REPORT_KINDS).map(([value, label]) => ({ value, label }))} onChange={(event) => set({ kind: event.target.value as AwardReport['kind'] })} />
        <TextInput label="Due" type="date" value={values.due_date} onChange={(event) => set({ due_date: event.target.value })} />
      </div>
      <TextInput label="Title" placeholder={REPORT_KINDS[values.kind]} maxLength={200} value={values.title} onChange={(event) => set({ title: event.target.value })} />
      <TextArea label="What it must cover" hint={report?.status === 'approved' ? 'Changing this clears the approval.' : 'Paste the funder\'s instructions or form questions'} rows={5} maxLength={20000} value={values.requirements} onChange={(event) => set({ requirements: event.target.value })} />
    </FormModal>
  );
}

function SubmitForm({ award, report, onChanged }: PartProps & { report: AwardReport }) {
  const [on, setOn] = useState(localToday);
  const [receipt, setReceipt] = useState('');
  const save = useSave();
  return (
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      void save.run('submit', async () => onChanged(await awards.submitReport(award.id, report.id, { submitted_on: on, ...(receipt.trim() ? { receipt: receipt.trim() } : {}) })));
    }}>
      <div className="grid sm:grid-cols-[12rem_1fr] gap-3">
        <TextInput label="Date you submitted it" type="date" required max={localToday()} value={on} onChange={(event) => setOn(event.target.value)} />
        <TextInput label="Receipt (optional)" placeholder="Confirmation number, or who confirmed it" maxLength={1000} value={receipt} onChange={(event) => setReceipt(event.target.value)} />
      </div>
      <SaveProblem save={save} />
      <Button type="submit" variant="primary" busy={save.busy !== null} disabled={!on}>I submitted it</Button>
    </form>
  );
}

function ReportWork(props: PartProps & { report: AwardReport; hasKey: boolean | null }) {
  const { award, report, locked, hasKey, onChanged, onReload } = props;
  const [typed, setTyped] = useKeptText(`report:${award.id}:${report.id}`);
  const [writing, setWriting] = useState(false);
  const [elsewhere, setElsewhere] = useState(false);
  const [note, setNote] = useState('');
  const save = useSave();
  const ai = useAiStep(`report:${report.id}`, () => void onReload());
  const text = typed ?? report.draft ?? '';
  const dirty = typed !== null && typed !== (report.draft ?? '');
  const approved = report.status === 'approved' && !dirty && !writing;
  const waiting = claimsToConfirm(report.claims).length;
  const blanks = (report.draft?.match(/\[\s*needs input\b/gi) ?? []).length;
  useUnsaved(dirty);

  if (report.status === 'submitted' || locked) {
    return (
      <div className="text-sm space-y-3">
        {report.status === 'submitted' && <p>Submitted {formatDate(report.submitted_on)}. {report.receipt ? `Receipt: ${report.receipt}` : 'No receipt recorded.'}</p>}
        {report.draft ? <p className="rounded-lg border border-[var(--card-border)] bg-[var(--input-bg)] px-4 py-3 whitespace-pre-wrap break-words">{report.draft}</p> : <p className="text-[var(--muted)]">Written outside GrantFinder, so there is no text here.</p>}
      </div>
    );
  }

  const saveText = () => save.run('save', async () => {
    onChanged(await awards.reports.update(award.id, report.id, versioned(award, { draft: text.trim() ? text : null })));
    setTyped(null);
    setWriting(false);
    setNote('Draft saved. Its claims were checked again.');
  });
  const draftButton = hasKey !== false && (
    <Button variant={report.draft ? 'secondary' : 'primary'} busy={ai.running} disabled={dirty || save.busy !== null} onClick={() => { setNote(''); ai.run('report', () => awards.draftReport(award.id, report.id)); }}>
      {report.draft ? 'Draft again from the record' : 'Draft it from the record'}
    </Button>
  );
  const editing = Boolean(report.draft) || writing || dirty;
  return (
    <div>
      <StepProgress step={ai.step} label="Drafting the report from this award's record." onDismiss={ai.dismiss} />
      {!editing ? (
        <div className="space-y-3">
          {hasKey === false && <NoKeyNote what="Drafting a report for you" />}
          <div className="flex flex-wrap gap-2">
            {draftButton}
            <Button onClick={() => setWriting(true)} disabled={ai.running}>Write it myself</Button>
            {!elsewhere && <Button onClick={() => setElsewhere(true)}>I already submitted it</Button>}
          </div>
          {elsewhere && <SubmitForm {...props} report={report} />}
        </div>
      ) : (
        <div className={report.claims.length ? 'grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-6' : ''}>
          <div className="min-w-0">
            {approved ? (
              <div className="rounded-lg border border-[var(--card-border)] bg-[var(--input-bg)] px-4 py-3 text-sm whitespace-pre-wrap break-words">{report.draft}</div>
            ) : (
              <TextArea label="Report draft" rows={16} value={text} disabled={save.busy === 'save'} onChange={(event) => setTyped(event.target.value)} hint={report.status === 'approved' ? 'Saving a change clears the approval.' : 'Every figure is checked against this award\'s record when you save.'} />
            )}
            <SaveProblem save={save} onReload={onReload} refusal="This report can't be approved yet" />
            {!approved && !dirty && report.draft && (waiting > 0 || blanks > 0) && (
              <div className="mt-3 text-sm">
                <p className="font-medium">Before you approve</p>
                <ul className="list-disc pl-5 text-[var(--muted)]">
                  {blanks > 0 && <li>{blanks} {blanks === 1 ? 'blank' : 'blanks'} to fill in, marked [NEEDS INPUT]</li>}
                  {waiting > 0 && <li>{waiting} {waiting === 1 ? 'claim' : 'claims'} to confirm or take out</li>}
                </ul>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {approved ? (
                <>
                  <Button variant="primary" onClick={async () => setNote((await copyText(report.draft ?? '')) ? 'Copied. Paste it into the funder\'s form or your own document.' : 'The browser would not allow copying. Select the text and copy it yourself.')}>Copy the report</Button>
                  <Button onClick={() => setWriting(true)}>Edit it</Button>
                </>
              ) : (
                <>
                  {dirty && <Button variant="primary" busy={save.busy === 'save'} disabled={save.busy !== null} onClick={saveText}>Save the draft</Button>}
                  {(dirty || writing) && <Button disabled={save.busy !== null} onClick={() => { setTyped(null); setWriting(false); }}>{dirty ? 'Discard changes' : 'Cancel'}</Button>}
                  {report.draft && !dirty && !writing && (
                    <Button variant="primary" busy={save.busy === 'approve'} disabled={save.busy !== null}
                      onClick={() => void save.run('approve', async () => { onChanged(await awards.approveReport(award.id, report.id)); setNote('Approved. Nothing has been submitted.'); }).then((ok) => { if (!ok) void onReload(); })}>
                      Approve this report
                    </Button>
                  )}
                  {report.draft && !dirty && !writing && draftButton}
                </>
              )}
            </div>
            <p role="status" className="mt-2 text-sm text-[var(--muted)]">{note}</p>
            {approved && (
              <div className="mt-3 pt-4 border-t border-[var(--card-border)]">
                <h4 className="text-sm font-semibold">After you have submitted it yourself</h4>
                <p className="text-sm text-[var(--muted)] mb-2">GrantFinder never submits anything.</p>
                <SubmitForm {...props} report={report} />
              </div>
            )}
          </div>
          {report.claims.length > 0 && (
            <div className="min-w-0">
              <h4 className="text-sm font-semibold">What this report claims</h4>
              <p className="text-sm text-[var(--muted)] mb-2">{dirty ? 'Listed for the saved draft. Save to check your changes.' : 'Check each one before you approve.'}</p>
              <Claims claims={report.claims} evidence={[...new Set(report.claims.flatMap((claim) => claim.evidence_ids))].map((id) => evidenceFor(award, report, id))} disabled={save.busy !== null || approved || dirty}
                onConfirm={(claim, confirmed) => void save.run(`claim:${claim.id}`, async () =>
                  onChanged(await awards.reports.update(award.id, report.id, versioned(award, { claims: report.claims.map((item) => (item.id === claim.id ? { ...item, confirmed } : item)) }))))} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Reports(props: PartProps & { hasKey: boolean | null }) {
  const { award, locked, onChanged } = props;
  const [editing, setEditing] = useState<AwardReport | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AwardReport | null>(null);
  const sorted = [...award.reports].sort((a, b) => Number(a.status === 'submitted') - Number(b.status === 'submitted') || byDate<AwardReport>((report) => report.due_date)(a, b));
  const [open, setOpen] = useState<string[]>([]);
  return (
    <Section id="reports" title="Reports to the funder" actions={!locked && <Button className={small} onClick={() => setEditing('new')}>Add a report</Button>}>
      {sorted.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No reports yet. Add each one the funder asks for, with its due date, so none is missed.</p>
      ) : (
        <ul>
          {sorted.map((report) => {
            const expanded = open.includes(report.id);
            const status = REPORT_STATUSES[report.status];
            return (
              <li key={report.id} id={`report-${report.id}`} className="border-t border-[var(--card-border)] first:border-t-0 py-3 first:pt-0 last:pb-0 scroll-mt-16">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1 basis-48 text-sm">
                    <p className="font-medium break-words">{report.title}</p>
                    <p className="text-[var(--muted)]">
                      {REPORT_KINDS[report.kind]}, {report.status === 'submitted' ? `submitted ${formatDate(report.submitted_on)}` : <>due <Due date={report.due_date} none="date not set" quiet={locked} /></>}
                    </p>
                  </div>
                  <Chip tone={status?.tone}>{status?.label ?? report.status}</Chip>
                  <div className="flex gap-2">
                    {report.status !== 'submitted' && !locked && <Button className={small} aria-label={`Edit ${report.title}`} onClick={() => setEditing(report)}>Edit</Button>}
                    <Button className={small} aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Open'} ${report.title}`} onClick={() => setOpen((current) => (expanded ? current.filter((id) => id !== report.id) : [...current, report.id]))}>{expanded ? 'Hide' : 'Open'}</Button>
                  </div>
                </div>
                {expanded && (
                  <div className="mt-3 pt-3 border-t border-dashed border-[var(--card-border)]">
                    <div className="mb-4 text-sm">
                      <h4 className="font-semibold">What it must cover</h4>
                      <p className={report.requirements ? 'whitespace-pre-wrap break-words' : 'text-[var(--muted)]'}>{report.requirements ?? 'Not recorded. Use Edit to paste the funder\'s instructions.'}</p>
                    </div>
                    <ReportWork {...props} report={report} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && <ReportForm {...props} report={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDelete={() => { setDeleting(editing === 'new' ? null : editing); setEditing(null); }} />}
      {deleting && (
        <ConfirmDialog title="Delete this report?" confirmLabel="Delete the report" onClose={() => setDeleting(null)} onConfirm={async () => onChanged(await awards.reports.remove(award.id, deleting.id))}>
          <p>{deleting.title}{deleting.draft ? ' and its draft' : ''} will be removed. This can&apos;t be undone.</p>
        </ConfirmDialog>
      )}
    </Section>
  );
}
