/** What the opportunities table shows and in which order. Pure, so the address bar is the only state. */
import type { OpportunityRow } from '@/lib/workspaceApi';

export type Lane = OpportunityRow['lane'];
export type Tab = 'best' | Lane | 'dismissed';

/** How well a grant suits St. Theresa, in the order to look at them. Nobody else has this. */
type Level = NonNullable<OpportunityRow['advice']>['level'];
export const LEVELS: Level[] = ['strong', 'possible', 'unlikely', 'no'];
export const ADVICE: Record<Level, { label: string; tone: 'good' | 'muted' | 'caution' | 'bad' }> = {
  strong: { label: 'Start here', tone: 'good' },
  possible: { label: 'Worth a look', tone: 'muted' },
  unlikely: { label: 'Long shot', tone: 'caution' },
  no: { label: 'Skip it', tone: 'bad' },
};
export const APPLY_FOR = { school: 'The school', parish: 'The parish', teachers: 'Teachers', families: 'Families', diocese: 'The diocese', conference: "The parish's St. Vincent de Paul conference" };
export const EFFORT = { low: 'Light', medium: 'Moderate', high: 'Heavy' };
export const suits = (row: OpportunityRow) => !row.dismissed && row.lane !== 'not_eligible' && (row.advice?.level === 'strong' || row.advice?.level === 'possible');

export const LANES: Array<{ lane: Lane; label: string; about: string }> = [
  { lane: 'pursue', label: 'Pursue now', about: 'Every rule we can check says you may apply, and the window is open or coming.' },
  { lane: 'verify', label: 'Verify first', about: 'Something is not known yet. Open a grant to see exactly what to confirm.' },
  { lane: 'watch', label: 'Watch', about: 'You may be able to apply, but it is not open now or no date is posted.' },
  { lane: 'not_eligible', label: 'Not eligible', about: 'At least one rule says you cannot apply. Open a grant to see which one.' },
];

export const WINDOWS = [
  { value: '30', label: 'Next 30 days' },
  { value: '90', label: 'Next 90 days' },
  { value: '180', label: 'Next 6 months' },
  { value: 'rolling', label: 'Rolling, no deadline' },
  { value: 'undated', label: 'No date posted' },
];

export const SORTS = [
  { value: '', label: 'Recommended' },
  { value: 'deadline', label: 'Soonest deadline' },
  { value: '-fit', label: 'Best fit' },
  { value: 'name', label: 'Grant name' },
  { value: 'funder', label: 'Funder' },
  { value: 'checked', label: 'Checked longest ago' },
];

export interface Filters {
  q: string;
  tag: string;
  funder: string;
  route: string;
  window: string;
  type: string;
  project: string;
}
export const FILTER_KEYS: Array<keyof Filters> = ['q', 'tag', 'funder', 'route', 'window', 'type', 'project'];

export const tabOf = (row: OpportunityRow): Tab => (row.dismissed ? 'dismissed' : row.lane);

const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function inWindow(row: OpportunityRow, window: string): boolean {
  if (window === 'rolling') return row.deadline_kind === 'rolling';
  if (window === 'undated') return row.deadline_kind === 'unknown';
  return row.days_left !== null && row.days_left >= 0 && row.days_left <= Number(window);
}

export function applyFilters(rows: OpportunityRow[], filters: Filters): OpportunityRow[] {
  const wanted = plain(filters.q).split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (filters.tag && !row.tags.includes(filters.tag)) return false;
    if (filters.funder && row.funder !== filters.funder) return false;
    if (filters.route && row.decision.route !== filters.route) return false;
    if (filters.type && row.award_type !== filters.type) return false;
    if (filters.project && !row.project_ids.includes(filters.project)) return false;
    if (filters.window && !inWindow(row, filters.window)) return false;
    if (!wanted.length) return true;
    const text = plain([row.grant_name, row.funder, row.decision.route, row.amount, row.tags.join(' ').replace(/_/g, ' ')].join(' '));
    return wanted.every((word) => text.includes(word));
  });
}

type Key = string | number | null;
const KEYS: Record<string, (row: OpportunityRow) => Key> = {
  deadline: (row) => (row.deadline_kind === 'passed' ? null : row.next_deadline),
  fit: (row) => row.fit,
  name: (row) => row.grant_name.toLowerCase(),
  funder: (row) => row.funder.toLowerCase(),
  checked: (row) => row.last_verified ?? '',
};

/** '' keeps the order the engine recommends. Rows without a value always go last, whichever way it sorts. */
export function sortRows(rows: OpportunityRow[], sort: string): OpportunityRow[] {
  const name = sort.replace(/^-/, '');
  if (!Object.hasOwn(KEYS, name)) return rows;
  const key = KEYS[name];
  const direction = sort.startsWith('-') ? -1 : 1;
  return [...rows].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * direction;
  });
}

const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
export const choices = (rows: OpportunityRow[]) => ({
  tags: distinct(rows.flatMap((row) => row.tags)),
  funders: distinct(rows.map((row) => row.funder)),
  routes: distinct(rows.map((row) => row.decision.route)),
});
