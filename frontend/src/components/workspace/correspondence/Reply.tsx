'use client';

/** The reply: drafted by Claude or by hand, checked claim by claim, approved, copied out, and recorded once a person has sent it. */
import { useState } from 'react';

import { copyText } from '@/lib/download';
import { correspondence, type Correspondence, type DraftClaim, type ResponseDraft } from '@/lib/workspaceApi';
import { Button, Chip, TextArea, TextInput, formatDate } from '../ui';
import { useUnsaved } from '../hooks';
import type { useAiStep } from './aiSteps';
import { Claims, NoKeyNote, SaveProblem, Section, StepProgress, claimsToConfirm, localToday, useKeptText, useSave } from './common';
import { openItems } from './labels';

const originText = (draft: ResponseDraft) => (draft.origin === 'ai' ? 'Drafted by Claude' : 'Written by hand');

/** What still has to be settled before this draft can be approved, as far as this page can tell. */
function blockers(draft: ResponseDraft): string[] {
  const waiting = claimsToConfirm(draft.claims);
  const commitments = waiting.filter((claim) => claim.kind === 'commitment').length;
  const facts = waiting.length - commitments;
  return [
    draft.unanswered.length ? `${draft.unanswered.length} ${draft.unanswered.length === 1 ? 'blank is' : 'blanks are'} still to be filled in, marked with [brackets]` : '',
    commitments ? `${commitments} ${commitments === 1 ? 'commitment needs' : 'commitments need'} your agreement` : '',
    facts ? `${facts} ${facts === 1 ? 'claim has' : 'claims have'} nothing behind ${facts === 1 ? 'it' : 'them'}: check and confirm, or take ${facts === 1 ? 'it' : 'them'} out` : '',
  ].filter(Boolean);
}

function OlderDrafts({ drafts, onUse }: { drafts: ResponseDraft[]; onUse?: (body: string) => void }) {
  if (drafts.length === 0) return null;
  return (
    <details className="mt-4 text-sm">
      <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-[var(--primary)]">Earlier drafts ({drafts.length})</summary>
      <ul className="mt-2 space-y-3">
        {[...drafts].reverse().map((draft) => (
          <li key={draft.id} className="rounded-lg border border-[var(--card-border)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <span className="text-xs text-[var(--muted)]">{originText(draft)}, {formatDate(draft.created_at)}</span>
              {onUse && <Button className="!py-1 !px-3" onClick={() => onUse(draft.body)}>Start from this one</Button>}
            </div>
            <p className="whitespace-pre-wrap break-words max-h-48 overflow-y-auto" tabIndex={0}>{draft.body}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

function SentForm({ message, onChanged }: { message: Correspondence; onChanged: (message: Correspondence) => void }) {
  const save = useSave();
  const [sentOn, setSentOn] = useState(localToday);
  const [note, setNote] = useState('');
  return (
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      void save.run('sent', async () => onChanged(await correspondence.markSent(message.id, { sent_on: sentOn, ...(note.trim() ? { note: note.trim() } : {}) })));
    }}>
      <div className="grid sm:grid-cols-[12rem_1fr] gap-3">
        <TextInput label="Date you sent it" type="date" required min={message.message_date ?? undefined} max={localToday()} value={sentOn} onChange={(event) => setSentOn(event.target.value)} />
        <TextInput label="How (optional)" placeholder="By email, or through the funder's portal" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      <SaveProblem save={save} />
      <Button type="submit" variant="primary" busy={save.busy !== null} disabled={!sentOn}>I sent it</Button>
    </form>
  );
}

export function Reply({ message, ai, hasKey, onChanged, onReload, onReplied }: {
  message: Correspondence; ai: ReturnType<typeof useAiStep>; hasKey: boolean | null; onChanged: (message: Correspondence) => void; onReload: () => Promise<unknown>; onReplied: () => void;
}) {
  const draft = message.drafts.at(-1) ?? null;
  // Every earlier text: drafts written before this one, then this one before each edit.
  const older = [
    ...message.drafts.slice(0, -1),
    ...(draft?.versions ?? []).map((version, index): ResponseDraft => ({ ...draft!, id: `${draft!.id}:${index}`, created_at: version.saved_at, body: version.body })),
  ];
  // Typed text belongs to the draft it was typed over, or to a new one ("new") that isn't saved yet.
  const [typedNew, setTypedNew] = useKeptText(`draft:${message.id}:new`);
  const [typedDraft, setTypedDraft] = useKeptText(`draft:${message.id}:${draft?.id ?? 'none'}`);
  const [instruction, setInstruction] = useState('');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const save = useSave();
  const open = openItems(message).length;
  const drafting = ai.step?.name === 'draft' ? ai.step : null;

  const writingNew = typedNew !== null;
  const body = writingNew ? typedNew : typedDraft ?? draft?.body ?? '';
  const setBody = writingNew ? setTypedNew : setTypedDraft;
  const dirty = writingNew ? typedNew.trim() !== '' : typedDraft !== null && typedDraft !== draft?.body;
  useUnsaved(dirty);

  const saveDraft = () => save.run('save', async () => {
    const next = await correspondence.saveDraft(message.id, { ...(writingNew || !draft ? {} : { draft_id: draft.id, version: message.version }), body });
    setTypedNew(null);
    setTypedDraft(null);
    setEditing(false);
    setNote('Draft saved.');
    onChanged(next);
  });
  const confirm = (claim: DraftClaim, confirmed: boolean) => draft && void save.run(`claim:${claim.id}`, async () => onChanged(await correspondence.confirmClaim(message.id, draft.id, claim.id, confirmed)));
  const approve = () => draft && void save.run('approve', async () => {
    onChanged(await correspondence.approve(message.id, draft.id, message.version));
    setNote('Approved. Nothing has been sent.');
  });
  const copy = async () => setNote((await copyText(body)) ? 'Copied. Paste it into your own email or the funder\'s portal.' : 'The browser would not allow copying. Select the text and copy it yourself.');

  if (message.status === 'sent' || (message.direction === 'outgoing' && !draft)) {
    if (message.direction === 'outgoing' && !draft) return null;
    return (
      <Section title="Reply sent" intro={`Recorded as sent ${message.sent_on ? `on ${formatDate(message.sent_on)}` : ''}${message.sent_note ? `: ${message.sent_note}` : '.'}`}>
        {draft && <p className="rounded-lg border border-[var(--card-border)] bg-[var(--input-bg)] px-4 py-3 text-sm whitespace-pre-wrap break-words">{(message.drafts.findLast((item) => item.approved_at) ?? draft).body}</p>}
        <OlderDrafts drafts={older} />
      </Section>
    );
  }

  const locked = Boolean(draft?.approved_at) && !writingNew && !editing && !dirty;
  const blocking = draft && !locked && !writingNew ? blockers(draft) : [];
  const drafter = hasKey === false ? <NoKeyNote what="Drafting a reply for you" /> : (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex-1 min-w-[12rem]">
        <TextInput label={draft ? 'Ask for a new draft' : 'Anything the reply should do (optional)'} placeholder="For example, ask for two more weeks" maxLength={2000} value={instruction} onChange={(event) => setInstruction(event.target.value)} />
      </div>
      <Button variant={draft || writingNew ? 'secondary' : 'primary'} busy={drafting?.status === 'running'} disabled={ai.running || dirty}
        onClick={() => { setNote(''); ai.run('draft', () => correspondence.draft(message.id, instruction.trim() || undefined)); }}>
        {draft ? 'Draft again' : 'Draft a reply'}
      </Button>
    </div>
  );

  return (
    <Section title="Your reply" intro="GrantFinder never sends anything. You approve the reply, copy it, and send it yourself.">
      <StepProgress step={drafting} label="Writing a draft from your answers and records." onDismiss={ai.dismiss} />
      {!draft && !writingNew ? (
        <div className="space-y-4">
          {drafter}
          <div className="flex flex-wrap gap-2">
            <Button variant={hasKey === false ? 'primary' : 'secondary'} onClick={() => setTypedNew('')}>Write it myself</Button>
            <Button onClick={onReplied}>I already replied</Button>
          </div>
        </div>
      ) : (
        <div className={draft && !writingNew && (draft.claims.length > 0 || draft.origin === 'ai' || draft.unanswered.length > 0) ? 'grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-6' : ''}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-2 text-xs text-[var(--muted)]">
              {writingNew ? <span>New draft, not saved yet</span> : draft && <span>{originText(draft)}, {formatDate(draft.created_at)}</span>}
              {locked && draft && <Chip tone="good">Approved {formatDate(draft.approved_at)}</Chip>}
              {dirty && !writingNew && <Chip tone="caution">Unsaved changes</Chip>}
            </div>
            {locked ? (
              <div className="rounded-lg border border-[var(--card-border)] bg-[var(--input-bg)] px-4 py-3 text-sm whitespace-pre-wrap break-words" data-testid="approved-reply">{body}</div>
            ) : (
              <TextArea label="Reply" rows={14} value={body} disabled={save.busy === 'save'} onChange={(event) => setBody(event.target.value)}
                hint={draft?.approved_at && dirty ? 'Saving a change clears the approval.' : undefined} />
            )}
            <SaveProblem save={save} onReload={onReload} refusal="This reply can't be approved yet" />
            {!locked && !dirty && !writingNew && open > 0 && <p className="mt-3 text-sm text-[var(--muted)]">{open} {open === 1 ? 'question is' : 'questions are'} still open above. Make sure the reply covers {open === 1 ? 'it' : 'them'}.</p>}
            {blocking.length > 0 && !dirty && (
              <div className="mt-3 text-sm">
                <p className="font-medium">Before you approve</p>
                <ul className="list-disc pl-5 text-[var(--muted)]">{blocking.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {locked ? (
                <>
                  <Button variant="primary" onClick={copy}>Copy the reply</Button>
                  <Button onClick={() => setEditing(true)}>Edit it</Button>
                </>
              ) : (
                <>
                  {(dirty || writingNew) && <Button variant="primary" busy={save.busy === 'save'} disabled={!body.trim() || save.busy !== null} onClick={saveDraft}>Save the draft</Button>}
                  {(dirty || writingNew || editing) && <Button disabled={save.busy !== null} onClick={() => { setTypedNew(null); setTypedDraft(null); setEditing(false); }}>{dirty ? 'Discard changes' : 'Cancel'}</Button>}
                  {draft && !dirty && !writingNew && !editing && <Button variant="primary" busy={save.busy === 'approve'} disabled={save.busy !== null} onClick={approve}>Approve this reply</Button>}
                  {draft && !writingNew && !dirty && !editing && <Button onClick={() => setTypedNew('')}>Start a new one by hand</Button>}
                </>
              )}
            </div>
            <p role="status" className="mt-2 text-sm text-[var(--muted)]">{note}</p>
            {locked && (
              <div className="mt-3 pt-4 border-t border-[var(--card-border)]">
                <h4 className="text-sm font-semibold mb-2">After you have sent it yourself</h4>
                <SentForm message={message} onChanged={onChanged} />
              </div>
            )}
            {!locked && <div className="mt-4 pt-4 border-t border-[var(--card-border)]">{drafter}</div>}
            <OlderDrafts drafts={older} onUse={setTypedNew} />
          </div>
          {draft && !writingNew && (draft.claims.length > 0 || draft.origin === 'ai' || draft.unanswered.length > 0) && (
            <div className="min-w-0">
              {draft.unanswered.length > 0 && (
                <div className="mb-4 text-sm">
                  <h4 className="font-semibold mb-1">Not answered in this draft</h4>
                  <p className="text-[var(--muted)]">Your records did not have these. Fill in each [bracketed] blank, or take it out.</p>
                  <ul className="mt-1 list-disc pl-5 space-y-1">{draft.unanswered.map((question, index) => <li key={index} className="break-words">{question}</li>)}</ul>
                </div>
              )}
              <h4 className="text-sm font-semibold">What this reply claims</h4>
              <p className="text-sm text-[var(--muted)] mb-2">{dirty ? 'Listed for the saved draft. Save to check your changes.' : 'Check each one before you approve.'}</p>
              <Claims claims={draft.claims} evidence={draft.evidence} disabled={save.busy !== null || locked || dirty} onConfirm={confirm} />
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
