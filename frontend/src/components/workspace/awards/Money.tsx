'use client';

/** The money side of an award: labeled totals, the budget by line, payments and expenses. Every number says what it is. */
import { useState } from 'react';

import { awards, type AwardBudgetLine, type AwardExpense, type AwardPayment, type AwardView } from '@/lib/workspaceApi';
import { Button, Chip, MoneyInput, Select, TextInput, formatCents, formatDate } from '../ui';
import { ConfirmDialog, Due, FormModal, Section, localToday, useSave } from '../correspondence/common';
import { DataTable } from './DataTable';
import { byDate, owed } from './labels';

export interface PartProps {
  award: AwardView;
  /** Closed awards are read only until reopened. */
  locked: boolean;
  onChanged: (award: AwardView) => void;
  onReload: () => Promise<unknown>;
}

/** Send the version on screen with an edit, so a stale tab hears about it instead of overwriting newer work. */
export const versioned = <T extends object>(award: AwardView, body: T): T => ({ ...body, version: award.version });

const small = '!py-1.5 !px-3';
const Edit = ({ what, onClick }: { what: string; onClick: () => void }) => <Button className={small} aria-label={`Edit ${what}`} onClick={onClick}>Edit</Button>;
const red = 'text-red-700 [html:not(.light)_&]:text-red-300';

export function MoneySummary({ award }: { award: AwardView }) {
  const { totals } = award;
  // Nothing entered yet is not the same as zero dollars.
  const paid = award.payments.length > 0;
  const spent = award.expenses.length > 0;
  const rows: Array<[label: string, value: string, meaning: string, bad?: boolean]> = [
    ['Awarded', formatCents(totals.awarded_cents), totals.awarded_cents === null ? 'Add it when you know it' : 'What the funder agreed to give'],
    ['Received', paid ? formatCents(totals.received_cents) : 'None recorded', totals.overdue_cents > 0 ? `${formatCents(totals.overdue_cents)} is past due` : 'Cash that has arrived'],
    ['Spent', spent ? formatCents(totals.spent_cents) : 'None recorded', 'Paid from grant funds'],
    ['Remaining', formatCents(totals.remaining_cents), totals.remaining_cents === null ? 'Needs the amount awarded' : 'Awarded minus spent', (totals.remaining_cents ?? 0) < 0],
    ['Cash on hand', paid || spent ? formatCents(totals.cash_on_hand_cents) : 'Unknown', totals.cash_on_hand_cents < 0 ? 'Spending is ahead of the cash received' : 'Received minus spent', totals.cash_on_hand_cents < 0],
    ['Match recorded', award.expenses.some((expense) => expense.fund === 'match') ? formatCents(totals.match_recorded_cents) : 'None recorded', totals.match_required_cents === null ? 'Required match: Unknown' : totals.match_required_cents === 0 ? 'No match required' : `of ${formatCents(totals.match_required_cents)} required`],
  ];
  return (
    <Section id="money" title="Money">
      <dl className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-x-6 gap-y-4">
        {rows.map(([label, value, meaning, bad]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-[var(--muted)]">{label}</dt>
            <dd className={`text-base font-semibold tabular-nums break-words ${bad ? red : ''}`}>{value}</dd>
            <dd className="text-xs text-[var(--muted)]">{meaning}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-[var(--muted)]">This is a record for managing the grant. Your accounting system stays the official one.</p>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

function BudgetLineForm({ award, line, onChanged, onReload, onClose }: PartProps & { line: AwardBudgetLine | null; onClose: () => void }) {
  const [category, setCategory] = useState(line?.category ?? '');
  const [cents, setCents] = useState<number | null | undefined>(line?.approved_cents ?? null);
  const [reason, setReason] = useState(line?.variance_reason ?? '');
  const save = useSave();
  const put = (budget: AwardBudgetLine[]) => save.run('budget', async () => onChanged(await awards.update(award.id, { budget, version: award.version })));
  const submit = () => {
    if (cents === null || cents === undefined) return save.setError('Enter the amount the funder approved for this line.');
    // Built from the award as it stands now, so another person's lines are never undone.
    const next = { ...(line ?? {}), category: category.trim(), approved_cents: cents, variance_reason: reason.trim() || null } as AwardBudgetLine;
    void put(line ? award.budget.map((item) => (item.id === line.id ? next : item)) : [...award.budget, next]).then((ok) => ok && onClose());
  };
  return (
    <FormModal title={line ? 'Edit budget line' : 'Add a budget line'} submitLabel="Save" save={save} onReload={onReload} disabled={!category.trim()}
      dirty={category !== (line?.category ?? '') || cents !== (line?.approved_cents ?? null) || reason !== (line?.variance_reason ?? '')} onClose={onClose} onSubmit={submit}
      extra={line && <Button variant="danger" disabled={save.busy !== null} onClick={() => void put(award.budget.filter((item) => item.id !== line.id)).then((ok) => ok && onClose())}>Delete</Button>}>
      <TextInput label="Category" placeholder="Supplies" maxLength={200} value={category} onChange={(event) => setCategory(event.target.value)} />
      <MoneyInput label="Approved by the funder" cents={line?.approved_cents ?? null} onCents={setCents} />
      <TextInput label="Why spending differs (optional)" hint="Reports explain a difference only from what you write here" maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
    </FormModal>
  );
}

export function Budget(props: PartProps) {
  const { award, locked } = props;
  const [editing, setEditing] = useState<AwardBudgetLine | 'new' | null>(null);
  const variance = (cents: number | null) => (cents === null ? '' : cents < 0 ? <span className={red}>{formatCents(-cents)} over</span> : cents === 0 ? 'On budget' : `${formatCents(cents)} left`);
  return (
    <Section id="budget" title="Budget by line" actions={!locked && <Button className={small} onClick={() => setEditing('new')}>Add a line</Button>}>
      {award.totals.by_line.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No budget lines yet. Add the categories and amounts the funder approved to see spending against each one.</p>
      ) : (
        <DataTable label="Budget by line"
          columns={[{ label: 'Category', width: 'minmax(0,2fr)' }, { label: 'Approved', width: 'minmax(0,1fr)', right: true }, { label: 'Spent', width: 'minmax(0,1fr)', right: true }, { label: 'Left or over', width: 'minmax(0,1.1fr)', right: true }, { label: 'Edit', width: '4.5rem', right: true, hideLabel: true }]}
          rows={award.totals.by_line.map((row) => {
            const line = award.budget.find((item) => item.id === row.budget_line_id);
            return {
              key: row.budget_line_id ?? 'none',
              cells: [
                <span key="name" className="font-medium">{row.category}{line?.variance_reason && <span className="block font-normal text-xs text-[var(--muted)]">{line.variance_reason}</span>}</span>,
                row.approved_cents === null ? 'Not in the budget' : formatCents(row.approved_cents),
                formatCents(row.spent_cents),
                variance(row.variance_cents),
                line && !locked ? <Edit what={line.category} onClick={() => setEditing(line)} /> : null,
              ],
            };
          })} />
      )}
      {editing && <BudgetLineForm {...props} line={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

function PaymentForm({ award, payment, received, onChanged, onReload, onClose, onDelete }: PartProps & { payment: AwardPayment | null; received: boolean; onClose: () => void; onDelete: () => void }) {
  const [label, setLabel] = useState(payment?.label ?? '');
  const [expected, setExpected] = useState<number | null | undefined>(payment?.expected_cents ?? null);
  const [expectedOn, setExpectedOn] = useState(payment?.expected_on ?? '');
  const [got, setGot] = useState<number | null | undefined>(payment?.received_cents ?? (received ? payment?.expected_cents : null) ?? null);
  const [gotOn, setGotOn] = useState(payment?.received_on ?? (received ? localToday() : ''));
  const [condition, setCondition] = useState(payment?.condition ?? '');
  const save = useSave();
  const submit = () => {
    if (expected === undefined || got === undefined) return save.setError('One of the amounts is not a dollar amount. Fix it, or clear it.');
    if (expected === null && got === null) return save.setError('Enter the amount you expect.');
    const body: Partial<AwardPayment> = { label: label.trim() || 'Payment', ...(expected === null ? {} : { expected_cents: expected }), expected_on: expectedOn || null, received_cents: got, received_on: gotOn || null, condition: condition.trim() || null };
    void save.run('payment', async () => onChanged(payment ? await awards.payments.update(award.id, payment.id, versioned(award, body)) : await awards.payments.add(award.id, body))).then((ok) => ok && onClose());
  };
  return (
    <FormModal title={received ? 'Record money received' : payment ? 'Edit payment' : 'Add a payment'} submitLabel="Save" save={save} onReload={onReload} onClose={onClose} onSubmit={submit}
      dirty={label !== (payment?.label ?? '') || expectedOn !== (payment?.expected_on ?? '') || condition !== (payment?.condition ?? '') || expected !== (payment?.expected_cents ?? null) || (!received && (got !== (payment?.received_cents ?? null) || gotOn !== (payment?.received_on ?? '')))}
      extra={payment && !received && <Button variant="danger" onClick={onDelete}>Delete</Button>}>
      <TextInput label="Payment" placeholder="First installment" maxLength={200} value={label} onChange={(event) => setLabel(event.target.value)} />
      <div className="grid sm:grid-cols-2 gap-4">
        <MoneyInput label="Amount expected" cents={expected ?? null} onCents={setExpected} />
        <TextInput label="Expected on" type="date" value={expectedOn} onChange={(event) => setExpectedOn(event.target.value)} />
        <MoneyInput label="Amount received" hint="Leave empty until it arrives" cents={got ?? null} onCents={setGot} />
        <TextInput label="Received on" type="date" max={localToday()} value={gotOn} onChange={(event) => setGotOn(event.target.value)} />
      </div>
      <TextInput label="What has to happen first (optional)" placeholder="Paid after the interim report" maxLength={2000} value={condition} onChange={(event) => setCondition(event.target.value)} />
    </FormModal>
  );
}

export function Payments(props: PartProps) {
  const { award, locked, onChanged } = props;
  const [editing, setEditing] = useState<{ payment: AwardPayment | null; received: boolean } | null>(null);
  const [deleting, setDeleting] = useState<AwardPayment | null>(null);
  return (
    <Section id="payments" title="Payments from the funder" actions={!locked && <Button className={small} onClick={() => setEditing({ payment: null, received: false })}>Add a payment</Button>}>
      {award.payments.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No payments yet. Add each one you expect, so a late check shows up here and on Today.</p>
      ) : (
        <DataTable label="Payments"
          columns={[{ label: 'Payment', width: 'minmax(0,1.6fr)' }, { label: 'Expected', width: 'minmax(0,1fr)', right: true }, { label: 'Expected on', width: 'minmax(0,1.3fr)' }, { label: 'Received', width: 'minmax(0,1.2fr)', right: true }, { label: 'Actions', width: '12.5rem', right: true, hideLabel: true }]}
          rows={[...award.payments].sort(byDate((payment) => payment.expected_on)).map((payment) => ({
            key: payment.id,
            id: `payment-${payment.id}`,
            cells: [
              <span key="label" className="font-medium">{payment.label}{payment.condition && <span className="block font-normal text-xs text-[var(--muted)]">{payment.condition}</span>}</span>,
              formatCents(payment.expected_cents),
              <Due key="due" date={payment.expected_on} quiet={owed(payment) === 0 || locked} />,
              payment.received_cents === null ? <span key="none" className="text-[var(--muted)]">Not yet</span> : <span key="got">{formatCents(payment.received_cents)}<span className="block text-xs text-[var(--muted)]">{payment.received_on ? formatDate(payment.received_on) : 'No date recorded'}{owed(payment) > 0 ? `, ${formatCents(owed(payment))} still to come` : ''}</span></span>,
              locked ? null : (
                <span key="actions" className="inline-flex flex-wrap md:justify-end gap-2">
                  {payment.received_cents === null && <Button className={small} aria-label={`Record ${payment.label} as received`} onClick={() => setEditing({ payment, received: true })}>It arrived</Button>}
                  <Edit what={payment.label} onClick={() => setEditing({ payment, received: false })} />
                </span>
              ),
            ],
          }))} />
      )}
      {editing && <PaymentForm {...props} {...editing} onClose={() => setEditing(null)} onDelete={() => { setDeleting(editing.payment); setEditing(null); }} />}
      {deleting && (
        <ConfirmDialog title="Delete this payment?" confirmLabel="Delete the payment" onClose={() => setDeleting(null)} onConfirm={async () => onChanged(await awards.payments.remove(award.id, deleting.id))}>
          <p>{deleting.label}, {formatCents(deleting.expected_cents)}{deleting.received_cents ? `, with ${formatCents(deleting.received_cents)} recorded as received` : ''}. The totals change to match.</p>
        </ConfirmDialog>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

function ExpenseForm({ award, expense, onChanged, onReload, onClose, onDelete }: PartProps & { expense: AwardExpense | null; onClose: () => void; onDelete: () => void }) {
  const [start] = useState(() => ({
    spent_on: expense?.spent_on ?? localToday(), description: expense?.description ?? '', budget_line_id: expense?.budget_line_id ?? '', fund: expense?.fund ?? ('grant' as AwardExpense['fund']), proof: expense?.proof ?? '', reconciled: expense?.reconciled ?? false,
  }));
  const [values, setValues] = useState(start);
  const [cents, setCents] = useState<number | null | undefined>(expense?.amount_cents ?? null);
  const save = useSave();
  const set = (patch: Partial<typeof start>) => setValues((current) => ({ ...current, ...patch }));
  const submit = () => {
    if (!cents) return save.setError('Enter the amount spent, above zero.');
    const body: Partial<AwardExpense> = { ...values, description: values.description.trim(), budget_line_id: values.budget_line_id || null, proof: values.proof.trim() || null, amount_cents: cents };
    void save.run('expense', async () => onChanged(expense ? await awards.expenses.update(award.id, expense.id, versioned(award, body)) : await awards.expenses.add(award.id, body))).then((ok) => ok && onClose());
  };
  return (
    <FormModal title={expense ? 'Edit expense' : 'Add an expense'} submitLabel="Save" save={save} onReload={onReload} onClose={onClose} onSubmit={submit} disabled={!values.description.trim() || !values.spent_on}
      dirty={cents !== (expense?.amount_cents ?? null) || (Object.keys(start) as Array<keyof typeof start>).some((key) => values[key] !== start[key])}
      extra={expense && <Button variant="danger" onClick={onDelete}>Delete</Button>}>
      <TextInput label="What it was for" hint="Totals only. Leave out names of students, donors and staff." placeholder="Classroom books" maxLength={500} value={values.description} onChange={(event) => set({ description: event.target.value })} />
      <div className="grid sm:grid-cols-2 gap-4">
        <MoneyInput label="Amount" cents={cents ?? null} onCents={setCents} />
        <TextInput label="Date spent" type="date" required max={localToday()} value={values.spent_on} onChange={(event) => set({ spent_on: event.target.value })} />
        <Select label="Paid from" value={values.fund} options={[{ value: 'grant', label: 'Grant funds' }, { value: 'match', label: 'Our matching funds' }]} onChange={(event) => set({ fund: event.target.value as AwardExpense['fund'] })} />
        <Select label="Budget line" value={values.budget_line_id} options={[{ value: '', label: 'Not tied to a line' }, ...award.budget.map((line) => ({ value: line.id, label: line.category }))]} onChange={(event) => set({ budget_line_id: event.target.value })} />
      </div>
      <TextInput label="Where the proof is kept (optional)" placeholder="Finance folder, invoice 1042" maxLength={500} value={values.proof} onChange={(event) => set({ proof: event.target.value })} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 accent-[var(--primary)]" checked={values.reconciled} onChange={(event) => set({ reconciled: event.target.checked })} />
        <span>Checked against our accounting records</span>
      </label>
    </FormModal>
  );
}

const PAGE = 25;

export function Expenses(props: PartProps) {
  const { award, locked, onChanged } = props;
  const [editing, setEditing] = useState<AwardExpense | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AwardExpense | null>(null);
  const [shown, setShown] = useState(PAGE);
  const sorted = [...award.expenses].sort((a, b) => b.spent_on.localeCompare(a.spent_on));
  const lineName = (id: string | null) => award.budget.find((line) => line.id === id)?.category ?? 'No budget line';
  return (
    <Section id="expenses" title="Expenses" actions={!locked && <Button className={small} onClick={() => setEditing('new')}>Add an expense</Button>}>
      {sorted.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No expenses yet. Add totals from your accounting records, for the grant and for matching funds.</p>
      ) : (
        <>
          <DataTable label="Expenses" foldAt="lg"
            columns={[{ label: 'Expense', width: 'minmax(0,2fr)' }, { label: 'Date', width: '7rem' }, { label: 'Paid from', width: 'minmax(0,1.1fr)' }, { label: 'Amount', width: 'minmax(0,1fr)', right: true }, { label: 'Accounting', width: 'minmax(0,1fr)' }, { label: 'Edit', width: '4.5rem', right: true, hideLabel: true }]}
            rows={sorted.slice(0, shown).map((expense) => ({
              key: expense.id,
              cells: [
                <span key="what" className="font-medium">{expense.description}{expense.proof && <span className="block font-normal text-xs text-[var(--muted)]">Proof: {expense.proof}</span>}</span>,
                formatDate(expense.spent_on),
                <span key="fund">{expense.fund === 'match' ? 'Matching funds' : 'Grant funds'}<span className="block text-xs text-[var(--muted)]">{lineName(expense.budget_line_id)}</span></span>,
                formatCents(expense.amount_cents),
                expense.reconciled ? 'Checked' : <Chip key="open" tone="caution">Not checked</Chip>,
                locked ? null : <Edit key="edit" what={expense.description} onClick={() => setEditing(expense)} />,
              ],
            }))} />
          {sorted.length > shown && <Button className="mt-3" onClick={() => setShown(shown + 100)}>Show more ({sorted.length - shown} left)</Button>}
        </>
      )}
      {editing && <ExpenseForm {...props} expense={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDelete={() => { setDeleting(editing === 'new' ? null : editing); setEditing(null); }} />}
      {deleting && (
        <ConfirmDialog title="Delete this expense?" confirmLabel="Delete the expense" onClose={() => setDeleting(null)} onConfirm={async () => onChanged(await awards.expenses.remove(award.id, deleting.id))}>
          <p>{deleting.description}, {formatCents(deleting.amount_cents)}, {formatDate(deleting.spent_on)}. The totals change to match.</p>
        </ConfirmDialog>
      )}
    </Section>
  );
}
