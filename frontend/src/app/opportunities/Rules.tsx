'use client';

import { CircleAlert, CircleCheck, CircleHelp, CircleX } from 'lucide-react';

import { ExternalLink } from '@/components/workspace/extras';
import { plainDates } from '@/components/workspace/ui';
import type { OpportunityRow } from '@/lib/workspaceApi';

type Rule = OpportunityRow['decision']['rules'][number];

const NAMES: Record<Rule['rule'], string> = {
  religious_eligibility: 'Religious organizations',
  applicant_type: 'Who may apply',
  geography: 'Location',
  tax_status: 'Tax status',
  program_status: 'Program is running',
  deadline: 'Deadline',
  invitation: 'Invitation',
  use_of_funds: 'What the money may pay for',
  match_funds: 'Matching funds',
  source_freshness: 'How current our information is',
};

const OUTCOMES = {
  fail: { order: 0, label: 'No', icon: CircleX, color: 'text-red-400 [.light_&]:text-red-700' },
  unknown: { order: 1, label: 'Not known', icon: CircleHelp, color: 'text-amber-400 [.light_&]:text-amber-700' },
  conditional: { order: 2, label: 'Yes, if', icon: CircleAlert, color: 'text-amber-400 [.light_&]:text-amber-700' },
  pass: { order: 3, label: 'Yes', icon: CircleCheck, color: 'text-green-400 [.light_&]:text-green-700' },
} as const;

/** Every rule and what it decided, problems first. */
export function Rules({ rules }: { rules: Rule[] }) {
  if (!rules.length) return <p className="text-sm text-[var(--muted)]">No rules could be checked for this grant. Read the funder&apos;s page before you decide.</p>;
  const sorted = [...rules].sort((a, b) => OUTCOMES[a.outcome].order - OUTCOMES[b.outcome].order);
  return (
    <ul className="divide-y divide-[var(--card-border)] border-y border-[var(--card-border)]">
      {sorted.map((rule) => {
        const { label, icon: Icon, color } = OUTCOMES[rule.outcome];
        return (
          <li key={rule.rule} className="py-3 text-sm flex gap-3">
            <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${color}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p><span className="font-medium">{NAMES[rule.rule] ?? String(rule.rule).replace(/_/g, ' ')}</span> <span className={`font-medium ${color}`}>{label}</span></p>
              <p className="break-words">{plainDates(rule.reason)}</p>
              {rule.evidence?.text && (
                <p className="mt-1 text-[var(--muted)] break-words">
                  &ldquo;{rule.evidence.text}&rdquo;{' '}
                  {rule.evidence.source_url && <ExternalLink href={rule.evidence.source_url} className="whitespace-nowrap">Source</ExternalLink>}
                </p>
              )}
              {rule.task && <p className="mt-1 break-words"><span className="font-medium">To do: </span>{plainDates(rule.task)}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
