'use client';

/** The application's budget. The person types amounts; the engine does all the adding and checking. */
import { useEffect, useState } from 'react';
import { Plus, Table2, Trash2 } from 'lucide-react';

import { Button, formatCents, MoneyInput, Select, TextInput } from '@/components/workspace/ui';
import type { BudgetLine, BudgetView } from '@/server/types';
import type { StepRunner, UnsavedNote } from './steps';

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

interface EditorProps {
  appId: string;
  /** The saved budget this form started from. */
  start: BudgetView;
  /** The saved budget now. */
  budget: BudgetView;
  changed: boolean;
  setChanged: (changed: boolean) => void;
  disabled: boolean;
  step: StepRunner;
}

function Editor({ appId, start, budget, changed, setChanged, disabled, step }: EditorProps) {
  const [rows, setRows] = useState<Row[]>(start.lines.map(rowOf));
  const [cap, setCap] = useState<Cents>(start.request_cap_cents);
  const [stated, setStated] = useState<Cents>(start.stated_total_cents);
  const [rate, setRate] = useState(start.match_rate_bps === null ? '' : String(start.match_rate_bps / 100));
  const [basis, setBasis] = useState(start.match_basis);
  const change = (id: string, part: Partial<Row>) => {
    setChanged(true);
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...part } : row)));
  };
  const amounts = [cap, stated, ...rows.flatMap((row) => [row.requested_cents, row.match_cents, row.other_cents])];
  const bps = rateOf(rate);
  const problem = rows.some((row) => !row.description.trim()) ? 'Describe every line, or remove the empty ones.'
    : amounts.includes(undefined) ? 'Fix the amount that is not a dollar amount.'
      : bps === undefined ? 'Enter the match as a percentage, like 25.' : null;
  // Told that a newer budget is saved, the person can still choose theirs: it then replaces the version they were told about.
  const [told, setTold] = useState(start.version);
  const moved = budget.version !== start.version && !disabled;
  const save = async () => {
    const ok = await step('budget', 'PUT', `/api/writer/applications/${appId}/budget`, {
      version: told,
      lines: rows.map((row) => ({ ...row, requested_cents: row.requested_cents ?? 0, match_cents: row.match_cents ?? 0, other_cents: row.other_cents ?? 0 })),
      request_cap_cents: cap ?? null, match_rate_bps: bps ?? null, match_basis: basis, stated_total_cents: stated ?? null,
    });
    if (ok) setChanged(false);
  };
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
              <Button aria-label={`Remove line ${index + 1}`} onClick={() => {
                // The last line of a budget never saved: nothing is left to save.
                setChanged(rows.length > 1 || start.lines.length > 0);
                setRows((current) => current.filter((item) => item.id !== row.id));
              }}>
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
          {changed && moved && (
            <div role="alert" className="space-y-2 rounded border border-amber-800 p-3 text-sm text-amber-300">
              <p>A newer budget was saved somewhere else, so yours was not saved yet. The totals below are the saved ones.</p>
              <div className="flex flex-wrap gap-2">
                {told !== budget.version && <Button onClick={() => setTold(budget.version)}>Keep mine</Button>}
                <Button onClick={() => setChanged(false)}>Use the saved one</Button>
              </div>
            </div>
          )}
          {changed && problem && <p className="text-xs text-amber-300">{problem}</p>}
          {changed && <Button variant="primary" disabled={problem !== null || (moved && told !== budget.version)} onClick={() => void save()}>Save the budget</Button>}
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

export default function BudgetCard({ appId, budget, disabled, step, onUnsaved }: { appId: string; budget: BudgetView; disabled: boolean; step: StepRunner; onUnsaved: UnsavedNote }) {
  const [changed, setChanged] = useState(false);
  const [start, setStart] = useState(budget);
  // A saved budget starts a fresh form, but never on top of amounts still being typed.
  if (!changed && start.version !== budget.version) setStart(budget);
  useEffect(() => {
    onUnsaved('budget', changed ? 'the budget' : null);
    return () => onUnsaved('budget', null);
  }, [changed, onUnsaved]);
  return (
    <>
      <h2 className="mb-1 flex items-center gap-2 text-xl font-bold"><Table2 className="h-5 w-5" aria-hidden="true" /> Budget</h2>
      <p className="mb-3 text-sm text-gray-400">Enter it once here. It goes into your files, and your sections can cite its amounts.</p>
      <Editor key={start.version} appId={appId} start={start} budget={budget} changed={changed} setChanged={setChanged} disabled={disabled} step={step} />
    </>
  );
}
