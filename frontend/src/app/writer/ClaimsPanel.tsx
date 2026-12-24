'use client';

/** One section's claims: what backs each one, what is left to settle, and a person's decisions. The states come from the engine. */
import { CheckCircle, Loader2, RefreshCw } from 'lucide-react';

import { Button, Chip, type Tone } from '@/components/workspace/ui';
import type { ClaimFlag, ClaimState, SectionDraft } from '@/server/types';

const STATE: Record<ClaimState, { label: string; tone: Tone }> = {
  supported: { label: 'Backed by a fact', tone: 'good' },
  confirmed_by_person: { label: 'Confirmed by you', tone: 'good' },
  needs_review: { label: 'Needs review', tone: 'caution' },
  unsupported: { label: 'Not backed', tone: 'bad' },
};

export interface ClaimActions {
  decide: (claim: ClaimFlag, decision: 'confirmed' | 'wrong' | null) => void;
  decideSentence: (sentence: string, decision: 'confirmed' | 'wrong') => void;
  checkAgain: () => void;
  markRead: () => void;
}

function Claim({ claim, busy, actions }: { claim: ClaimFlag; busy: boolean; actions: ClaimActions }) {
  const state = STATE[claim.state ?? 'needs_review'];
  const facts = claim.evidence ?? [];
  return (
    <li className="rounded border border-gray-800 p-2 text-sm">
      <div className="flex flex-wrap items-start gap-2">
        <Chip tone={state.tone}>{state.label}</Chip>
        <span className="min-w-0 flex-1 basis-56 break-words text-gray-200">{claim.claim}</span>
      </div>
      {claim.reason && <p className="mt-1 text-xs text-amber-300 break-words">{claim.reason}</p>}
      {claim.flagged && claim.sentence && claim.sentence !== claim.claim && <p className="mt-1 text-xs text-gray-400 break-words">In the text: &quot;{claim.sentence}&quot;</p>}
      {facts.length > 0 && <p className="mt-1 text-xs text-gray-500 break-words">Fact cited: {facts.map((fact) => `${fact.label}: ${fact.text}`).join('; ')}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {claim.decision ? (
          <Button disabled={busy} onClick={() => actions.decide(claim, null)}>Undo your decision</Button>
        ) : claim.sentence !== null && claim.flagged ? (
          <>
            <Button disabled={busy} onClick={() => actions.decide(claim, 'confirmed')}>This is true</Button>
            <Button disabled={busy} onClick={() => actions.decide(claim, 'wrong')}>This is wrong</Button>
          </>
        ) : null}
      </div>
    </li>
  );
}

export default function ClaimsPanel({ section, busy, checking, actions }: { section: SectionDraft; busy: boolean; checking: boolean; actions: ClaimActions }) {
  const check = section.claim_check;
  if (!check) return null;
  const open = section.claims.filter((claim) => claim.flagged);
  const settled = section.claims.filter((claim) => !claim.flagged);
  // Two numbers in one sentence are one decision.
  const sentences = Array.from(new Set(check.uncovered.map((item) => item.sentence)));
  const done = check.current && !open.length && !sentences.length;
  return (
    <div className="mb-3 rounded border border-gray-800 p-3" data-claims-for={section.section_id}>
      <h4 className="text-sm font-semibold">Claims to back up</h4>
      <p className={`mt-1 text-xs break-words ${done ? 'text-green-300' : 'text-amber-300'}`}>
        {done && <CheckCircle className="mr-1 inline h-3 w-3" aria-hidden="true" />}{check.message}
      </p>
      {open.length > 0 && <ul className="mt-2 space-y-2">{open.map((claim) => <Claim key={claim.id} claim={claim} busy={busy} actions={actions} />)}</ul>}
      {sentences.length > 0 && (
        <ul className="mt-2 space-y-2">
          {sentences.map((sentence) => (
            <li key={sentence} className="rounded border border-gray-800 p-2 text-sm">
              <p className="break-words text-gray-200">&quot;{sentence}&quot;</p>
              <p className="mt-1 text-xs text-amber-300">
                No fact covers: {check.uncovered.filter((item) => item.sentence === sentence).map((item) => item.figure).join(', ')}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => actions.decideSentence(sentence, 'confirmed')}>This is true</Button>
                <Button disabled={busy} onClick={() => actions.decideSentence(sentence, 'wrong')}>This is wrong</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={actions.checkAgain}>
          {checking ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3 w-3" aria-hidden="true" />} Check claims again
        </Button>
        {!check.current && <Button disabled={busy} onClick={actions.markRead}>I read this section and checked it</Button>}
      </div>
      {settled.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-gray-400">Settled claims ({settled.length})</summary>
          <ul className="mt-2 space-y-2">{settled.map((claim) => <Claim key={claim.id} claim={claim} busy={busy} actions={actions} />)}</ul>
        </details>
      )}
    </div>
  );
}
