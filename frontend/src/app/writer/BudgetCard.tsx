'use client';

/** The application's budget. The person types amounts; the engine does all the adding and checking. */
import { useState } from 'react';
import { Plus, Table2, Trash2 } from 'lucide-react';

import { Button, formatCents, MoneyInput, Select, TextInput } from '@/components/workspace/ui';
import type { BudgetLine, BudgetView } from '@/server/types';
import type { StepRunner } from './steps';

/** undefined while the typed text isn't an amount yet. */
type Cents = number | null | undefined;
interface Row { id: string; description: string; requested_cents: Cents; match_cents: Cents; other_cents: Cents; note: string | null }

const rowOf = (line: BudgetLine): Row => ({ ...line, requested_cents: line.requested_cents || null, match_cents: line.match_cents || null, other_cents: line.other_cents || null });
const newRow = (): Row => ({ id: `line_${crypto.randomUUID().slice(0, 12)}`, description: '', requested_cents: null, match_cents: null, other_cents: null, note: null });

/** "25" or "33.33" percent -> hundredths of a percent; undefined when it isn't one. */
function rateOf(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const match = /^(\d{1,4})(?:\.(\d{1,2}))?\s*%?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : undefined;
}

function Editor({ appId, budget, disabled, step }: { appId: string; budget: BudgetView; disabled: boolean; step: StepRunner }) {
  const [rows, setRows] = useState<Row[]>(budget.lines.map(rowOf));
  const [cap, setCap] = useState<Cents>(budget.request_cap_cents);
  const [stated, setStated] = useState<Cents>(budget.stated_total_cents);
  const [rate, setRate] = useState(budget.match_rate_bps === null ? '' : String(budget.match_rate_bps / 100));
  const [basis, setBasis] = useState(budget.match_basis);
  const [changed, setChanged] = useState(false);
  const change = (id: string, part: Partial<Row>) => {
    setChanged(true);
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...part } : row)));
  };
  const amounts = [cap, stated, ...rows.flatMap((row) => [row.requested_cents, row.match_cents, row.other_cents])];
  const bps = rateOf(rate);
  const problem = rows.some((row) => !row.description.trim()) ? 'Describe every line, or remove the empty ones.'
    : amounts.includes(undefined) ? 'Fix the amount that is not a dollar amount.'
      : bps === undefined ? 'Enter the match as a percentage, like 25.' : null;
  const save = () => step('budget', 'PUT', `/api/writer/applications/${appId}/budget`, {
    version: budget.version,
    lines: rows.map((row) => ({ ...row, requested_cents: row.requested_cents ?? 0, match_cents: row.match_cents ?? 0, other_cents: row.other_cents ?? 0 })),
    request_cap_cents: cap ?? null, match_rate_bps: bps ?? null, match_basis: basis, stated_total_cents: stated ?? null,
  });
  const { totals } = budget;
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="sr-only">Budget</legend>
      <ul className="space-y-3">
        {rows.map((row, index) => (
          <li key={row.id} className="rounded border border-gray-800 p-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="sm:col-span-2">
                <TextInput label={`Line ${index + 1}: what it pays for`} value={row.description} maxLength={300} placeholder="Reading lab books" onChange={(event) => change(row.id, { description: event.target.value })} />
              </div>
              <MoneyInput label="Requested" cents={row.requested_cents ?? null} onCents={(cents) => change(row.id, { requested_cents: cents })} />
              <MoneyInput label="Match" cents={row.match_cents ?? null} onCents={(cents) => change(row.id, { match_cents: cents })} />
              <MoneyInput label="Other committed" cents={row.other_cents ?? null} onCents={(cents) => change(row.id, { other_cents: cents })} />
            </div>
            <div className="mt-2">
              <Button aria-label={`Remove line ${index + 1}`} onClick={() => { setChanged(true); setRows((current) => current.filter((item) => item.id !== row.id)); }}>
                <Trash2 className="h-3 w-3" aria-hidden="true" /> Remove
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <Button onClick={() => { setChanged(true); setRows((current) => [...current, newRow()]); }}><Plus className="h-3 w-3" aria-hidden="true" /> Add a line</Button>
      {(rows.length > 0 || budget.lines.length > 0) && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MoneyInput label="Most the funder gives" hint="Leave blank if it does not say" cents={cap ?? null} onCents={(cents) => { setChanged(true); setCap(cents); }} />
            <TextInput label="Match the funder requires (%)" inputMode="decimal" value={rate} placeholder="25" onChange={(event) => { setChanged(true); setRate(event.target.value); }} />
            <Select label="Match is a percent of" value={basis} options={[{ value: 'request', label: 'The amount requested' }, { value: 'total', label: 'The whole project cost' }]}
              onChange={(event) => { setChanged(true); setBasis(event.target.value as 'request' | 'total'); }} />
            <MoneyInput label="Total project cost" hint="As you state it elsewhere" cents={stated ?? null} onCents={(cents) => { setChanged(true); setStated(cents); }} />
          </div>
          {changed && problem && <p className="text-xs text-amber-300">{problem}</p>}
          {changed && <Button variant="primary" disabled={problem !== null} onClick={() => void save()}>Save the budget</Button>}
        </>
      )}
      {budget.lines.length > 0 && (
        <div className="rounded border border-gray-800 p-3 text-sm">
          <p className="break-words">
            {changed ? 'Last saved: ' : ''}<strong>{formatCents(totals.total_cents)}</strong> in all: {formatCents(totals.requested_cents)} requested, {formatCents(totals.match_cents)} match, {formatCents(totals.other_cents)} other committed.
            {budget.match_required_cents !== null && ` Match required: ${formatCents(budget.match_required_cents)}.`}
          </p>
          {budget.problems.length === 0
            ? <p className="mt-1 text-xs text-green-300">The budget adds up.</p>
            : <ul className="mt-1 ml-4 list-disc text-xs text-amber-300">{budget.problems.map((text) => <li key={text} className="break-words">{text}</li>)}</ul>}
        </div>
      )}
    </fieldset>
  );
}

export default function BudgetCard({ appId, budget, disabled, step }: { appId: string; budget: BudgetView; disabled: boolean; step: StepRunner }) {
  return (
    <>
      <h2 className="mb-1 flex items-center gap-2 text-xl font-bold"><Table2 className="h-5 w-5" aria-hidden="true" /> Budget</h2>
      <p className="mb-3 text-sm text-gray-400">Enter it once here. It goes into your files, and your sections can cite its amounts.</p>
      {/* A saved budget starts a fresh form. */}
      <Editor key={budget.version} appId={appId} budget={budget} disabled={disabled} step={step} />
    </>
  );
}
