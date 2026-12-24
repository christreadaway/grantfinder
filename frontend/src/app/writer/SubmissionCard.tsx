'use client';

/** The last step: every final check, a person's approval, the submission package, and the record of sending it. */
import { useState } from 'react';
import { CheckCircle, Circle, Loader2, ShieldCheck } from 'lucide-react';

import { Button, formatCents, formatDate, MoneyInput, TextInput } from '@/components/workspace/ui';
import type { Application, Preflight, WriterExportFormat as ExportFormat } from '@/server/types';
import type { StepRunner } from './steps';

/** Named apart from the working drafts in step 6, so nobody sends the wrong one. */
const FINAL_FILES: Array<[ExportFormat, string]> = [
  ['docx', 'Final Word file'],
  ['md', 'Final Markdown file'],
  ['txt', 'Final portal text'],
  ['form_map', 'Final form map'],
];

export interface SubmissionCardProps {
  app: Application;
  preflight: Preflight;
  requestedCents: number;
  busy: string | null;
  /** Unsaved text in an open edit box: nothing here would include it. */
  unsaved: string;
  download: (format: ExportFormat) => void;
  goTo: (anchor: string) => void;
  step: StepRunner;
}

export default function SubmissionCard({ app, preflight, requestedCents, busy, unsaved, download, goTo, step }: SubmissionCardProps) {
  const path = `/api/writer/applications/${app.id}`;
  const disabled = busy !== null || Boolean(unsaved);
  const [role, setRole] = useState('');
  const [read, setRead] = useState(false);
  const [sentOn, setSentOn] = useState('');
  const [amount, setAmount] = useState<number | null | undefined>(requestedCents || null);
  const [receipt, setReceipt] = useState('');
  const failing = preflight.checks.filter((check) => !check.passed).length;
  const { approval } = preflight;
  return (
    <>
      <h2 className="mb-1 flex items-center gap-2 text-xl font-bold"><ShieldCheck className="h-5 w-5" aria-hidden="true" /> 7 · Final Checks and Submission</h2>
      <p className="mb-3 text-sm text-gray-400">
        {failing === 0 ? 'Every check passes.' : `${failing} of ${preflight.checks.length} checks still to pass.`} GrantFinder never sends anything: you submit it yourself.
      </p>
      <ul className="space-y-2">
        {preflight.checks.map((check) => (
          <li key={check.id} data-check={check.id} className="flex items-start gap-2 text-sm">
            {check.passed ? <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-green-400" aria-hidden="true" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />}
            <div className="min-w-0 flex-1">
              <p className="break-words"><span className="sr-only">{check.passed ? 'Passed: ' : 'Not passed: '}</span>{check.title}</p>
              <p className="text-xs text-gray-400 break-words">{check.message}</p>
              {!check.passed && check.details.length > 0 && !check.details.every((detail) => check.message.includes(detail) || /^Not (approved|confirmed)\.$/.test(detail)) && (
                <ul className="ml-4 mt-1 list-disc text-xs text-gray-400">{check.details.slice(0, 20).map((detail, index) => <li key={index} className="break-words">{detail}</li>)}</ul>
              )}
              {check.fix && check.id !== 'approved' && (
                <button type="button" className="mt-1 text-xs text-[var(--primary)] hover:underline" onClick={() => check.fix && goTo(check.fix.anchor)}>{check.fix.label}</button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {unsaved && <p role="alert" className="mt-3 text-sm text-red-300">{unsaved}</p>}

      <div id="writer-approval" tabIndex={-1} className="mt-4 scroll-mt-24 rounded border border-gray-800 p-3 focus:outline-none">
        <h3 className="mb-2 font-semibold">Approve the final version</h3>
        {approval?.current ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-green-300">Approved {formatDate(approval.approved_at)}{approval.approved_by_role ? ` by ${approval.approved_by_role}` : ''}. Any change voids it.</span>
            <Button disabled={disabled} onClick={() => step('approve', 'DELETE', `${path}/approval`)}>Withdraw approval</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-gray-400">{preflight.checks.find((check) => check.id === 'approved')?.message}</p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={read} disabled={disabled || !preflight.can_approve} onChange={(event) => setRead(event.target.checked)} />
              <span>I read the whole application, the budget and the attachment list, and they are true.</span>
            </label>
            <div className="max-w-sm">
              <TextInput label="Your role" hint="A role, not a name" value={role} maxLength={100} placeholder="Principal" disabled={disabled || !preflight.can_approve} onChange={(event) => setRole(event.target.value)} />
            </div>
            <Button variant="primary" disabled={disabled || !preflight.can_approve || !read}
              onClick={() => { void step('approve', 'POST', `${path}/approval`, { fingerprint: preflight.fingerprint, role: role.trim() || null }).then(() => setRead(false)); }}>
              Approve this version
            </Button>
          </div>
        )}
      </div>

      <div className="mt-4 rounded border border-gray-800 p-3">
        <h3 className="mb-1 font-semibold">Download the submission package</h3>
        <p className="mb-2 text-xs text-gray-400">{preflight.ready ? 'This is the version to send.' : 'Available once every check above passes. Until then, download a working draft in step 6.'}</p>
        <div className="flex flex-wrap gap-2">
          {FINAL_FILES.map(([format, label]) => (
            <Button key={format} disabled={disabled || !preflight.ready} onClick={() => download(format)}>
              {busy === `export-submission-${format}` ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : label}
            </Button>
          ))}
        </div>
      </div>

      <div className="mt-4 rounded border border-gray-800 p-3">
        <h3 className="mb-1 font-semibold">After you send it</h3>
        {app.submission ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="min-w-0 break-words">
              Submitted {formatDate(app.submission.submitted_on)}
              {app.submission.amount_cents !== null && `, ${formatCents(app.submission.amount_cents)} requested`}
              {app.submission.receipt && `. Receipt: ${app.submission.receipt}`}
              {!app.submission.package_approved && '. The final version was not approved here when this was recorded'}.
            </span>
            <Button disabled={busy !== null} onClick={() => step('submission', 'DELETE', `${path}/submission`)}>Remove this record</Button>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            if (amount !== undefined) void step('submission', 'POST', `${path}/submission`, { submitted_on: sentOn, amount_cents: amount, receipt: receipt.trim() || null });
          }}>
            <div className="grid gap-3 sm:grid-cols-3">
              <TextInput label="Date you sent it" type="date" required value={sentOn} disabled={busy !== null} onChange={(event) => setSentOn(event.target.value)} />
              <MoneyInput label="Amount requested" cents={amount ?? null} onCents={setAmount} />
              <TextInput label="Receipt or confirmation number" value={receipt} maxLength={500} disabled={busy !== null} onChange={(event) => setReceipt(event.target.value)} />
            </div>
            <Button type="submit" disabled={busy !== null || !sentOn || amount === undefined}>Record that it was submitted</Button>
          </form>
        )}
      </div>
    </>
  );
}
