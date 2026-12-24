'use client';

import { Search, SlidersHorizontal } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { linkClass } from '@/components/workspace/extras';
import { AWARD_TYPES, tagLabel } from '@/components/workspace/labels';
import type { OpportunityRow, ProjectView } from '@/lib/workspaceApi';
import { SORTS, WINDOWS, choices, type Filters } from './filters';

const TYPING_PAUSE_MS = 200;

export function FilterBar({ rows, filters, sort, projects, onChange, onClear }: {
  rows: OpportunityRow[];
  filters: Filters;
  sort: string;
  projects: ProjectView[];
  onChange: (changes: Record<string, string | null>) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => choices(rows), [rows]);
  const picks = [filters.tag, filters.funder, filters.route, filters.window, filters.type, filters.project].filter(Boolean).length;
  const list = (values: string[], label = (value: string) => value) => values.map((value) => ({ value, label: label(value) }));

  return (
    <div className="mb-3">
      <div className="flex gap-2">
        <SearchBox value={filters.q} onChange={(q) => onChange({ q })} />
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="opportunity-filters" className="btn btn-secondary text-sm !px-3 !py-2 md:!hidden">
          <SlidersHorizontal className="w-4 h-4" aria-hidden="true" /> Filters{picks ? ` (${picks})` : ''}
        </button>
      </div>
      <div id="opportunity-filters" className={`${open ? 'grid' : 'hidden'} md:grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-2 mt-2`}>
        <Pick label="Project" any="Any project" value={filters.project} onPick={(project) => onChange({ project })} options={projects.filter((project) => project.status !== 'archived' || project.id === filters.project).map((project) => ({ value: project.id, label: project.name }))} />
        <Pick label="Who applies" any="Anyone" value={filters.route} onPick={(route) => onChange({ route })} options={list(options.routes)} />
        <Pick label="Deadline" any="Any time" value={filters.window} onPick={(window) => onChange({ window })} options={WINDOWS} />
        <Pick label="What it funds" any="Anything" value={filters.tag} onPick={(tag) => onChange({ tag })} options={list(options.tags, tagLabel)} />
        <Pick label="Kind of award" any="Any kind" value={filters.type} onPick={(type) => onChange({ type })} options={list(Object.keys(AWARD_TYPES), (type) => AWARD_TYPES[type as keyof typeof AWARD_TYPES].label)} />
        <Pick label="Funder" any="Any funder" value={filters.funder} onPick={(funder) => onChange({ funder })} options={list(options.funders)} />
        <Pick label="Order" any={SORTS[0].label} value={sort} onPick={(value) => onChange({ sort: value })} options={sortOptions(sort)} />
      </div>
      {(picks > 0 || filters.q) && <button type="button" className={`mt-2 text-sm ${linkClass}`} onClick={onClear}>Clear filters</button>}
    </div>
  );
}

/** The table's headings can also sort the other way round; keep the menu showing what is on screen. */
function sortOptions(sort: string) {
  const known = SORTS.slice(1);
  if (!sort || known.some((option) => option.value === sort)) return known;
  const base = SORTS.find((option) => option.value.replace('-', '') === sort.replace('-', ''));
  return base ? [...known, { value: sort, label: `${base.label}, reversed` }] : known;
}

/** Typed text shows at once and reaches the address a moment later. */
function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  const [sent, setSent] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (value !== seen) {
    setSeen(value);
    if (value !== sent) setText(value); // changed from outside ("Clear filters"), not by typing here
  }
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <div className="relative flex-1 min-w-0">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)]" aria-hidden="true" />
      <input
        type="search"
        aria-label="Search grants by name, funder or topic"
        placeholder="Search name, funder or topic"
        className="input !pl-9 !py-2"
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            setSent(next.trim());
            onChange(next.trim());
          }, TYPING_PAUSE_MS);
        }}
      />
    </div>
  );
}

function Pick({ label, any, value, options, onPick }: { label: string; any: string; value: string; options: Array<{ value: string; label: string }>; onPick: (value: string) => void }) {
  const id = useId();
  const missing = value && !options.some((option) => option.value === value);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-xs text-[var(--muted)] mb-0.5">{label}</label>
      <select id={id} value={value} onChange={(event) => onPick(event.target.value)} className={`results-select w-full !px-2 truncate ${value ? '!border-[var(--primary)]' : ''}`}>
        <option value="">{any}</option>
        {missing && <option value={value}>No longer in the list</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
}
