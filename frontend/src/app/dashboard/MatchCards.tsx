'use client';

/** The pieces of the results screen that say where a grant stands, what to confirm, and how well it fits. */
import { Loader2, RefreshCw } from 'lucide-react';
import type { useStore } from '@/lib/store';

type MatchResultsData = NonNullable<ReturnType<typeof useStore.getState>['matchResults']>;

/**
 * A match as the engine sends it when results are read: with its next due
 * date, days left and whether it has passed, worked out for today. (A
 * matching run's own result doesn't have them until the results are read back.)
 */
export type MatchItem = MatchResultsData['matches'][number] & {
  next_deadline?: string | null;
  /** "estimated": only the usual yearly date, not posted for this cycle. */
  deadline_kind?: 'fixed' | 'estimated' | 'rolling' | 'unknown' | 'passed';
  days_left?: number | null;
  deadline_passed?: boolean;
};

export type Lane = NonNullable<MatchItem['eligibility']>['lane'];
export type LaneFilter = Lane | 'all';

const LANES: Array<{ id: Lane; label: string; hint: string; tone: string }> = [
  { id: 'pursue', label: 'Pursue now', hint: 'You can apply and it is open.', tone: 'good' },
  { id: 'verify', label: 'Verify first', hint: 'Something is not confirmed yet. Each grant says what.', tone: 'caution' },
  { id: 'watch', label: 'Watch', hint: 'You may be able to apply, but nothing says it is taking applications now.', tone: 'muted' },
  { id: 'not_eligible', label: 'Not eligible', hint: 'A rule stops you. Each grant says which.', tone: 'bad' },
];

export const isLaneFilter = (value: unknown): value is LaneFilter => value === 'all' || LANES.some((lane) => lane.id === value);

/** Older engines sent no decision; a tier of "not eligible" still says where it belongs. */
export const laneOf = (match: MatchItem): Lane | null =>
  match.eligibility?.lane ?? (match.score_tier === 'not_eligible' ? 'not_eligible' : null);

/** "Fit 92", "Not assessed" or "Not eligible": never a percent, which reads as odds. */
export function FitBadge({ match }: { match: MatchItem }) {
  const text = match.score_tier === 'not_eligible' ? 'Not eligible' : typeof match.score === 'number' ? `Fit ${match.score}` : 'Not assessed';
  return (
    <span className={`score-badge shrink-0 ${match.score_tier}`} title={typeof match.score === 'number' ? 'Out of 100. How well it lines up, not your odds of winning.' : undefined}>
      {text}
    </span>
  );
}

/** Buttons that show one lane at a time, with how many grants each holds. */
export function LaneTabs({ matches, lane, onChange }: { matches: MatchItem[]; lane: LaneFilter; onChange: (lane: LaneFilter) => void }) {
  const count = (id: Lane) => matches.filter((match) => !match.grant_removed && laneOf(match) === id).length;
  const hint = LANES.find((entry) => entry.id === lane)?.hint;
  const tabs: Array<{ id: LaneFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: matches.length },
    ...LANES.map((entry) => ({ id: entry.id, label: entry.label, count: count(entry.id) })),
  ];
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Show grants by where they stand" className="flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={lane === tab.id}
            onClick={() => onChange(tab.id)}
            className={`btn text-sm ${lane === tab.id ? 'btn-primary' : 'btn-secondary'}`}
          >
            {tab.label} ({tab.count})
          </button>
        ))}
      </div>
      {hint && <p className="text-sm text-gray-400">{hint}</p>}
    </div>
  );
}

/** Results that no longer match today's grants or profile, and what one more run would fix. */
export function MatchingNotices({ results, busy, onRun }: { results: MatchResultsData; busy: boolean; onRun: () => void }) {
  const grants = (n: number, one: string, many: string) => `${n} ${n === 1 ? `grant ${one}` : `grants ${many}`}`;
  const added = results.grants_added_since ?? 0;
  const stale = results.stale_matches ?? 0;
  const unscored = results.unscored_matches ?? 0;
  const lines = [
    ...(added ? [`${grants(added, 'was', 'were')} added since you last ran matching.`] : []),
    ...(stale ? [`${grants(stale, 'has', 'have')} a fit that is out of date, because the grant, your profile or your projects changed.`] : []),
    ...(unscored ? [`${grants(unscored, 'is', 'are')} not assessed yet.`] : []),
  ];
  if (!lines.length) return null;
  return (
    <div role="status" data-matching-notices className="mb-6 rounded-xl border border-[var(--card-border)] px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3">
      <ul className="min-w-0 space-y-1 break-words">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
      <button type="button" className="btn btn-secondary text-sm" onClick={onRun} disabled={busy}>
        {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
        Run matching again
      </button>
    </div>
  );
}

const FIT_PARTS: Array<[string, string]> = [
  ['project_priorities', "Matches the funder's priorities"],
  ['comparable_awards', 'Similar past awards'],
  ['evidence_outcomes', 'Evidence and results'],
  ['readiness', 'Ready to carry out'],
  ['timeline_effort', 'Time and effort'],
];

/** The five ratings behind the number, closed until asked for. */
function FitParts({ match }: { match: MatchItem }) {
  if (!match.fit || typeof match.score !== 'number') return null;
  const { criteria, coverage } = match.fit;
  return (
    <details className="text-sm" data-fit-parts>
      <summary className="cursor-pointer text-gray-400">What the fit is made of (each out of 100)</summary>
      <ul className="mt-2 space-y-1">
        {FIT_PARTS.map(([key, label]) => (
          <li key={key}>
            <span className="text-gray-400">{label}:</span> {criteria[key] ?? "couldn't tell"}
          </li>
        ))}
      </ul>
      {coverage < 100 && <p className="mt-2 text-gray-400">Some parts couldn&apos;t be judged, so they don&apos;t count. Add more to your profile to fill them in.</p>}
    </details>
  );
}

const OUTCOME_WORDS: Record<string, string> = { pass: 'OK', conditional: 'OK, with a step', unknown: 'Not confirmed', fail: 'Stops you' };

/** Where the grant stands: the lane, who submits, why it is ruled out or what to confirm, and every rule on request. */
export function WhereItStands({ match }: { match: MatchItem }) {
  const decision = match.eligibility;
  if (!decision) return <FitParts match={match} />;
  const lane = LANES.find((entry) => entry.id === decision.lane);
  const failed = decision.rules.filter((rule) => rule.outcome === 'fail');
  const open = failed.length ? [] : decision.rules.filter((rule) => rule.outcome !== 'pass' && rule.task);
  return (
    <div className="mb-4 space-y-3 text-sm" data-where-it-stands={decision.lane}>
      <div className="flex flex-wrap items-center gap-2">
        {lane && <span className={`info-chip ${lane.tone}`} title={lane.hint}>{lane.label}</span>}
        <span className="text-gray-400 min-w-0 break-words">{decision.route}</span>
      </div>
      {open.length > 0 && (
        <div>
          <p className="font-medium">Before you apply:</p>
          <ul className="list-disc pl-5 space-y-1">
            {open.map((rule) => (
              <li key={rule.rule} className="break-words">
                {rule.task} <span className="text-gray-400">{rule.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FitParts match={match} />
      <details data-all-rules>
        <summary className="cursor-pointer text-gray-400">Every rule we checked</summary>
        <ul className="mt-2 space-y-1">
          {decision.rules.map((rule) => (
            <li key={rule.rule} className="break-words">
              <span className="font-medium">{OUTCOME_WORDS[rule.outcome] ?? rule.outcome}:</span> <span className="text-gray-400">{rule.reason}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
