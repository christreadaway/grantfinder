'use client';

import clsx from 'clsx';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';

import { linkClass } from '@/components/workspace/extras';
import { TABLE_WIDTH, useMedia } from '@/components/workspace/hooks';
import { AWARD_TYPES, isClosedStage, stageLabel, stageTone } from '@/components/workspace/labels';
import { Chip, formatDate, plainDates } from '@/components/workspace/ui';
import type { OpportunityRow } from '@/lib/workspaceApi';
import { ADVICE } from './filters';

const PAGE = 60;

/** A table when there is room for one, cards when there isn't. Only one of them is on the page. */
export function OpportunityList({ rows, sort, onSort, onOpen }: { rows: OpportunityRow[]; sort: string; onSort: (sort: string) => void; onOpen: (row: OpportunityRow) => void }) {
  const wide = useMedia(TABLE_WIDTH);
  const [limit, setLimit] = useState(PAGE);
  const shown = rows.slice(0, limit);
  return (
    <>
      {wide ? <Table rows={shown} sort={sort} onSort={onSort} onOpen={onOpen} /> : <Cards rows={shown} onOpen={onOpen} />}
      {rows.length > limit && (
        <button type="button" className={`mt-3 text-sm ${linkClass}`} onClick={() => setLimit(limit + PAGE)}>
          Show {Math.min(PAGE, rows.length - limit)} more of {rows.length - limit}
        </button>
      )}
    </>
  );
}

/** heading, the sort it starts with (undefined: not sortable), width */
const COLUMNS: Array<{ label: string; sort?: string; width: string }> = [
  { label: 'Grant', sort: 'name', width: 'w-[30%]' },
  { label: 'Who applies', width: 'w-[15%]' },
  { label: 'Amount', width: 'w-[15%]' },
  { label: 'Deadline', sort: 'deadline', width: 'w-[14%]' },
  { label: 'Fit', sort: '-fit', width: 'w-[9%]' },
  { label: 'Next step', width: 'w-[17%]' },
];

function Table({ rows, sort, onSort, onOpen }: { rows: OpportunityRow[]; sort: string; onSort: (sort: string) => void; onOpen: (row: OpportunityRow) => void }) {
  return (
    <div className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] overflow-hidden">
      <table className="w-full table-fixed text-sm">
        <thead className="border-b border-[var(--card-border)] text-left text-xs text-[var(--muted)]">
          <tr>
            {COLUMNS.map((column) => {
              const key = column.sort?.replace('-', '');
              const active = Boolean(key) && sort.replace('-', '') === key;
              const down = sort.startsWith('-');
              return (
                <th key={column.label} scope="col" aria-sort={active ? (down ? 'descending' : 'ascending') : undefined} className={clsx('font-medium px-3 py-2 first:pl-4', column.width)}>
                  {column.sort ? (
                    <button
                      type="button"
                      onClick={() => onSort(!active ? column.sort! : sort === column.sort ? (down ? sort.slice(1) : `-${sort}`) : '')}
                      className={clsx('inline-flex items-center gap-1 rounded-sm hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]', active && 'text-[var(--foreground)] font-semibold')}
                    >
                      {column.label}
                      {active && (down ? <ArrowDown className="w-3 h-3" aria-hidden="true" /> : <ArrowUp className="w-3 h-3" aria-hidden="true" />)}
                    </button>
                  ) : column.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--card-border)]">
          {rows.map((row) => (
            <tr key={row.grant_id} onClick={() => onOpen(row)} className="align-top cursor-pointer hover:bg-[var(--secondary)]">
              <td className="px-3 py-2.5 pl-4 break-words"><Name row={row} onOpen={onOpen} /></td>
              <td className="px-3 py-2.5 break-words">{row.decision.route}</td>
              <td className="px-3 py-2.5 break-words"><Clamp text={row.amount || 'Not posted'} /></td>
              <td className="px-3 py-2.5"><Deadline row={row} /></td>
              <td className="px-3 py-2.5"><Fit row={row} /></td>
              <td className="px-3 py-2.5 break-words"><Clamp text={plainDates(row.next_action)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cards({ rows, onOpen }: { rows: OpportunityRow[]; onOpen: (row: OpportunityRow) => void }) {
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {rows.map((row) => (
        <li key={row.grant_id} onClick={() => onOpen(row)} className="min-w-0 cursor-pointer rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-4 text-sm hover:border-[var(--primary)]">
          <Name row={row} onOpen={onOpen} />
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
            <Cell label="Deadline"><Deadline row={row} /></Cell>
            <Cell label="Fit"><Fit row={row} /></Cell>
            <Cell label="Amount"><Clamp text={row.amount || 'Not posted'} /></Cell>
            <Cell label="Who applies">{row.decision.route}</Cell>
          </dl>
          <p className="mt-2 pt-2 border-t border-[var(--card-border)] break-words"><span className="text-[var(--muted)]">Next: </span>{plainDates(row.next_action)}</p>
        </li>
      ))}
    </ul>
  );
}

const Cell = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-xs text-[var(--muted)]">{label}</dt>
    <dd className="break-words">{children}</dd>
  </div>
);

/** Two lines in the list; the panel has the whole text. */
const Clamp = ({ text }: { text: string }) => <span className="line-clamp-2" title={text.length > 60 ? text : undefined}>{text}</span>;

function Name({ row, onOpen }: { row: OpportunityRow; onOpen: (row: OpportunityRow) => void }) {
  const pursuit = row.pursuits[0];
  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onOpen(row);
        }}
        className="text-left font-medium max-w-full wrap-anywhere hover:underline rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
      >
        {row.grant_name}
      </button>
      <span className="block text-[var(--muted)] truncate" title={row.funder}>{row.funder}</span>
      {(row.advice || row.award_type !== 'institution' || pursuit || row.application_id || row.freshness === 'stale') && (
        <span className="mt-1 flex flex-wrap gap-1">
          {row.advice && row.lane !== 'not_eligible' && <Chip tone={ADVICE[row.advice.level].tone} title={row.advice.why}>{ADVICE[row.advice.level].label}</Chip>}
          {row.award_type !== 'institution' && <Chip tone="caution" title={AWARD_TYPES[row.award_type].note}>{AWARD_TYPES[row.award_type].short}</Chip>}
          {pursuit && <Chip tone={isClosedStage(pursuit.stage) ? stageTone(pursuit.stage) : 'good'}>{stageLabel(pursuit.stage)}{row.pursuits.length > 1 ? ` +${row.pursuits.length - 1}` : ''}</Chip>}
          {!pursuit && row.application_id && <Chip tone="good">Application started</Chip>}
          {row.freshness === 'stale' && <Chip title={`Last checked ${formatDate(row.last_verified, 'never')}`}>Needs a fresh check</Chip>}
        </span>
      )}
    </>
  );
}

function Deadline({ row }: { row: OpportunityRow }) {
  if (row.deadline_kind === 'rolling') return <>Rolling</>;
  if (row.deadline_kind === 'unknown') return <span className="text-[var(--muted)]">No date posted</span>;
  const days = row.days_left;
  const past = row.deadline_kind === 'passed' || (days !== null && days < 0);
  return (
    <>
      <span className="block whitespace-nowrap">{formatDate(row.next_deadline, 'No date posted')}</span>
      <span className="block text-xs text-[var(--muted)]">
        {past ? 'Passed' : days !== null && <span className={clsx('due-text', days <= 14 ? 'soon' : days <= 45 ? 'near' : 'later')}>{days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`}</span>}
        {!past && (row.deadline_kind === 'estimated' ? ' · estimated' : row.confidence === 'verified' ? ' · confirmed' : ' · not confirmed')}
      </span>
    </>
  );
}

function Fit({ row }: { row: OpportunityRow }) {
  if (row.fit === null) return <span className="text-[var(--muted)]">Not assessed</span>;
  return (
    <span title="How well it lines up with you, out of 100. Not your odds of winning.">
      <span className="font-semibold tabular-nums">{row.fit}</span>
      <span className="text-xs text-[var(--muted)]"> of 100</span>
    </span>
  );
}
