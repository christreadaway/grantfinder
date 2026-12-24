'use client';

/** A table on wide screens and a stack of labeled cards on a phone, with table roles either way. */
import clsx from 'clsx';
import type { CSSProperties, ReactNode } from 'react';

export interface Column {
  label: string;
  /** A CSS grid track, like "minmax(0,2fr)" or "7rem". */
  width: string;
  right?: boolean;
  /** For a column of buttons: the header is read out but not shown. */
  hideLabel?: boolean;
}

export function DataTable({ label, columns, rows, footer, foldAt = 'md' }: { label: string; columns: Column[]; rows: Array<{ key: string; id?: string; cells: ReactNode[] }>; footer?: ReactNode[]; foldAt?: 'md' | 'lg' }) {
  const wide = foldAt === 'lg';
  const rowClass = clsx('gap-x-4', wide ? 'lg:grid lg:[grid-template-columns:var(--cols)] lg:items-center' : 'md:grid md:[grid-template-columns:var(--cols)] md:items-center');
  const style = { '--cols': columns.map((column) => column.width).join(' ') } as CSSProperties;
  const line = (cells: ReactNode[], strong = false) => cells.map((cell, index) => {
    const column = columns[index];
    const empty = cell === null || cell === undefined || cell === '';
    return (
      <div key={column.label} role="cell"
        className={clsx('min-w-0 break-words', wide ? 'lg:py-0' : 'md:py-0', index === 0 ? (wide ? 'col-span-full lg:col-span-1' : 'col-span-full md:col-span-1') : 'py-0.5', column.right && (wide ? 'lg:text-right' : 'md:text-right'), column.right && !column.hideLabel && 'tabular-nums whitespace-nowrap', strong && 'font-semibold', empty && (wide ? 'hidden lg:block' : 'hidden md:block'))}>
        {index > 0 && !column.hideLabel && <span aria-hidden="true" className={clsx('block text-xs font-normal text-[var(--muted)]', wide ? 'lg:hidden' : 'md:hidden')}>{column.label}</span>}
        {cell}
      </div>
    );
  });
  return (
    <div role="table" aria-label={label} style={style} className="text-sm">
      <div role="rowgroup" className={wide ? 'sr-only lg:not-sr-only' : 'sr-only md:not-sr-only'}>
        <div role="row" className={clsx(rowClass, 'px-3 py-2 text-xs text-[var(--muted)] border-b border-[var(--card-border)]')}>
          {columns.map((column) => (
            <div key={column.label} role="columnheader" className={clsx('min-w-0', column.right && 'text-right')}>{column.hideLabel ? <span className="sr-only">{column.label}</span> : column.label}</div>
          ))}
        </div>
      </div>
      <div role="rowgroup">
        {rows.map((row) => (
          <div key={row.key} id={row.id} role="row" className={clsx('grid grid-cols-2 sm:grid-cols-3 px-3 py-3 gap-y-1.5 border-b border-[var(--card-border)] last:border-b-0 scroll-mt-16', wide ? 'lg:py-2.5' : 'md:py-2.5', rowClass)}>{line(row.cells)}</div>
        ))}
        {footer && <div role="row" className={clsx('grid grid-cols-2 sm:grid-cols-3 px-3 py-3 gap-y-1.5 border-t border-[var(--card-border)]', rowClass)}>{line(footer, true)}</div>}
      </div>
    </div>
  );
}
