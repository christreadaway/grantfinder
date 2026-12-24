/**
 * Bringing existing awards in from a spreadsheet (.xlsx or .csv). Every row is read into a preview
 * first: ready, already here, or with a problem to fix. Only ready rows are added; an award that is
 * already here is never touched, so corrections made in GrantFinder survive the file being imported
 * again.
 *
 * Route side only: exceljs is loaded here, and job handlers must not import it.
 */
import type { CellValue } from 'exceljs';

import type { ImportPreview } from '../../lib/workspaceApi';
import { parseDate } from '../deadlines';
import { HttpError } from '../errors';
import { deadlineValue } from '../grantDetails';
import { logger } from '../log';
import { decodeText } from '../services/documents';
import { primitiveOf, XLS_MESSAGE } from '../services/excel';
import { assertZipWithinLimits } from '../zipguard';
import { blankAward, saveIfNew, stableAwardId } from './awardActions';
import { type Body, readReport, readTerms } from './awardFields';
import { assertSound } from './awardRules';
import { dollarsToCents } from './money';
import { listRecords } from './repo';
import type { Award, AwardStatus } from './types';

export const MAX_IMPORT_ROWS = 1000;
const MAX_COLUMNS = 100;

type Cell = string | number | Date | null;
/** A formula whose saved value is missing or an error. */
const UNREADABLE = Symbol('unreadable');
type RawCell = Cell | typeof UNREADABLE;
interface Sheet {
  name: string;
  rows: Array<{ number: number; cells: RawCell[] }>;
}

// --- Reading the file ------------------------------------------------------------

/** RFC 4180 CSV: quoted cells may hold commas, line breaks and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\ufeff/, '');
  const firstLine = source.slice(0, source.search(/[\r\n]|$/));
  const outside = firstLine.replace(/"[^"]*"/g, '');
  const delimiter = [',', ';', '\t'].sort((a, b) => outside.split(b).length - outside.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && (cell === '' || cell === '=')) {
      quoted = true;
      cell = ''; // ="2024-001" is Excel's way of keeping a value as text
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (quoted) throw new HttpError(400, 'This CSV file has a quotation mark that never closes, so its rows run together. Open it in Excel or Google Sheets, save it again as CSV or .xlsx, and upload that copy.');
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

function cellOf(value: CellValue): RawCell {
  const read = primitiveOf(value);
  if (read === null && value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value || 'error' in value)) return UNREADABLE;
  return typeof read === 'boolean' ? String(read) : read;
}

async function readWorkbook(content: Uint8Array): Promise<Sheet[]> {
  if (content[0] === 0xd0 && content[1] === 0xcf && content[2] === 0x11 && content[3] === 0xe0) throw new HttpError(400, XLS_MESSAGE);
  assertZipWithinLimits(content);
  const exceljs = await import('exceljs');
  const Workbook = exceljs.Workbook ?? (exceljs as unknown as { default: typeof exceljs }).default.Workbook;
  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(content.buffer, content.byteOffset, content.byteLength) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new HttpError(400, "This file isn't a readable .xlsx workbook. Open it in Excel, choose File > Save As > Excel Workbook (.xlsx), and upload that copy.");
  }
  return workbook.worksheets.map((sheet) => {
    const rows: Sheet['rows'] = [];
    sheet.eachRow({ includeEmpty: false }, (row, number) => {
      const cells: RawCell[] = [];
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        const covered = cell.isMerged && cell.master && cell.master.address !== cell.address;
        if (column <= MAX_COLUMNS && !covered) cells[column - 1] = cellOf(cell.value);
      });
      rows.push({ number, cells: Array.from(cells, (cell) => cell ?? null) });
    });
    return { name: sheet.name, rows };
  });
}

// --- Columns -----------------------------------------------------------------------

type Column =
  | 'title' | 'funder' | 'external_id' | 'amount' | 'awarded' | 'requested' | 'match' | 'status' | 'decision_on' | 'term_start' | 'term_end' | 'term' | 'report_due' | 'purpose' | 'notes' | 'renewal_on';

const HEADERS: Record<Column, string[]> = {
  title: ['grant', 'grant name', 'grant title', 'award', 'award name', 'award title', 'name', 'title', 'program', 'program name', 'grant program', 'project', 'project name', 'project title'],
  funder: ['funder', 'funder name', 'grantor', 'foundation', 'foundation name', 'funding source', 'funding agency', 'funding organization', 'funding org', 'source', 'agency', 'granting authority', 'awarding agency', 'donor', 'sponsor', 'organization'],
  external_id: ['award number', 'award no', 'award id', 'award', 'grant number', 'grant no', 'grant id', 'agreement number', 'agreement no', 'contract number', 'contract no', 'reference', 'reference number', 'ref', 'fain', 'id number'],
  amount: ['amount', 'grant amount', 'total', 'total amount', 'value'],
  awarded: ['award amount', 'amount awarded', 'awarded', 'awarded amount', 'amount approved', 'approved amount', 'amount granted'],
  requested: ['amount requested', 'requested', 'requested amount', 'request amount', 'ask', 'ask amount'],
  match: ['match', 'match required', 'required match', 'matching funds', 'matching funds required', 'cost share'],
  status: ['status', 'grant status', 'award status', 'stage', 'outcome'],
  decision_on: ['decision date', 'award date', 'date awarded', 'awarded on', 'awarded date', 'notification date'],
  term_start: ['start', 'start date', 'term start', 'grant start', 'grant start date', 'period start', 'begin date', 'begins', 'begin', 'project start', 'from'],
  term_end: ['end', 'end date', 'term end', 'grant end', 'grant end date', 'period end', 'ends', 'expires', 'expiration', 'expiration date', 'project end', 'to'],
  term: ['term', 'grant term', 'period', 'grant period', 'award period', 'period of performance', 'dates'],
  report_due: ['report due', 'report due date', 'reports due', 'report date', 'next report', 'next report due', 'final report due', 'reporting deadline', 'reporting due'],
  purpose: ['purpose', 'use', 'use of funds', 'restriction', 'restrictions', 'restricted to', 'restricted purpose', 'description', 'designation'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks'],
  renewal_on: ['renewal', 'renewal date', 'renews', 'renew by'],
};

const headerKey = (value: RawCell) => (typeof value === 'string' ? value : '').normalize('NFKC').toLowerCase().replace(/#/g, ' number ').replace(/\(.*?\)|\$/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Which column holds what, or null when this row isn't a header. */
function readHeader(cells: RawCell[]): Partial<Record<Column, number>> | null {
  const keys = cells.map(headerKey);
  const found: Partial<Record<Column, number>> = {};
  const used = new Set<number>();
  // Preferred names first, so "Grant" wins over "Project" when a sheet has both.
  for (const column of Object.keys(HEADERS) as Column[]) {
    for (const name of HEADERS[column]) {
      const at = keys.findIndex((key, index) => key === name && !used.has(index));
      if (at === -1) continue;
      found[column] = at;
      used.add(at);
      break;
    }
  }
  return found.title !== undefined && Object.keys(found).length >= 2 ? found : null;
}

const KNOWN_HEADERS = new Set(Object.values(HEADERS).flat());

/**
 * A second header row under merged cells ("Amount" over "Requested" and "Awarded"), folded into the
 * first. Null when the next row is data.
 */
function foldHeader(top: RawCell[], next: RawCell[] | undefined, columns: Partial<Record<Column, number>>): RawCell[] | null {
  if (!next || textOf(next[columns.title!] ?? null) || (columns.funder !== undefined && textOf(next[columns.funder] ?? null))) return null;
  const below = next.map(headerKey);
  if (!below.some(Boolean) || next.some((cell, at) => textOf(cell) !== '' && !KNOWN_HEADERS.has(below[at]))) return null;
  let above = '';
  return Array.from({ length: Math.max(top.length, next.length) }, (_, at) => {
    above = headerKey(top[at] ?? null) || above;
    if (!below[at]) return top[at] ?? null;
    return KNOWN_HEADERS.has(`${above} ${below[at]}`) ? `${above} ${below[at]}` : below[at];
  });
}

const TOTAL = /^(?:grand |sub ?-?)?totals?(?:\s+(?:awarded|received|requested|amount|(?:fy ?)?\d{2,4}))?:?$/i;

// --- Cells ---------------------------------------------------------------------------

const BLANK = /^(?:|-+|\?+|n\/?a|none|tbd|tba|unknown|not (?:known|recorded|available)|pending)$/i;
const textOf = (cell: RawCell): string => {
  if (cell === null || cell === UNREADABLE) return '';
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? '' : cell.toISOString().slice(0, 10);
  return String(cell).replace(/\u00a0/g, ' ').trim();
};

function money(cell: RawCell): number | null | undefined {
  // A formula's result can carry floating-point dust (0.1 + 0.2); real fractions of a cent don't pass.
  if (typeof cell === 'number') {
    const cents = Math.round(cell * 100);
    return cell >= 0 && Math.abs(cell * 100 - cents) < 1e-4 ? (dollarsToCents((cents / 100).toFixed(2)) ?? undefined) : undefined;
  }
  const text = textOf(cell).replace(/^(?:us|usd)\s*(?=\$|\d)/i, '').replace(/\s*(?:usd|dollars)$/i, '');
  if (BLANK.test(text)) return null;
  const cents = dollarsToCents(text);
  return cents === null || cents < 0 ? undefined : cents;
}

function date(cell: RawCell): string | null | undefined {
  const text = textOf(cell);
  // Excel's day number, as a number or as text in a CSV (45678 is January 21, 2025).
  if (typeof cell === 'number' || /^\d{5}$/.test(text)) return parseDate(deadlineValue(Number(text)).deadline) ?? undefined;
  return BLANK.test(text) ? null : (parseDate(text) ?? undefined);
}

const STATUS_WORDS: Array<[RegExp, AwardStatus]> = [
  [/^(?:not awarded|not funded|declined|denied|rejected|unsuccessful|turned down|no)$/, 'declined'],
  [/^(?:conditional|conditionally awarded|awarded with conditions|contingent)$/, 'conditional'],
  [/^(?:pending|submitted|applied|under review|in review|waiting|awaiting decision|requested)$/, 'pending'],
  [/^(?:reporting|report due|in reporting)$/, 'reporting'],
  [/^(?:closed|closed out|complete|completed|finished|done|ended|expired)$/, 'closed'],
  [/^(?:terminated|cancelled|canceled|ended early|withdrawn)$/, 'terminated'],
  [/^(?:active|awarded|open|current|in progress|approved|funded|received|ongoing|yes)$/, 'active'],
];

// --- Rows ------------------------------------------------------------------------------

interface ImportRow {
  preview: ImportPreview['rows'][number];
  award: Award | null;
}

const LABEL: Record<Column, string> = {
  title: 'grant name', funder: 'funder', external_id: 'award number', amount: 'amount', awarded: 'award amount', requested: 'amount requested', match: 'matching funds',
  status: 'status', decision_on: 'decision date', term_start: 'start date', term_end: 'end date', term: 'grant term', report_due: 'report due date', purpose: 'purpose', notes: 'notes', renewal_on: 'renewal date',
};

function readRow(cells: RawCell[], columns: Partial<Record<Column, number>>, number: number, source: string): ImportRow {
  const cell = (column: Column): RawCell => (columns[column] === undefined ? null : (cells[columns[column]!] ?? null));
  const problems: string[] = [];
  for (const column of Object.keys(columns) as Column[]) {
    if (cell(column) === UNREADABLE) problems.push(`The ${LABEL[column]} is a formula without a saved value, or an error. Open the file in Excel, save it, and try again.`);
  }
  const cannotRead = (column: Column) => {
    if (cell(column) !== UNREADABLE) problems.push(`Couldn't read the ${LABEL[column]} "${textOf(cell(column)).slice(0, 60)}".`);
    return null;
  };
  const cents = (column: Column) => {
    const value = money(cell(column));
    return value === undefined ? cannotRead(column) : value;
  };
  const day = (column: Column) => {
    const value = date(cell(column));
    return value === undefined ? cannotRead(column) : value;
  };

  const title = textOf(cell('title'));
  const funder = textOf(cell('funder'));
  if (!title) problems.push('No grant name in this row.');
  if (!funder) problems.push('No funder in this row.');

  const statusText = headerKey(textOf(cell('status')));
  const status = BLANK.test(statusText) && statusText !== 'pending' ? 'active' : STATUS_WORDS.find(([words]) => words.test(statusText))?.[1];
  if (!status) cannotRead('status');
  const assumed = BLANK.test(statusText) && statusText !== 'pending';

  // A bare "Amount" on an application still waiting, or turned down, is what was asked for.
  const amount = cents('amount');
  const notAwarded = status === 'pending' || status === 'declined';
  const awarded = columns.awarded !== undefined ? cents('awarded') : null;
  const requested = columns.requested !== undefined ? cents('requested') : null;

  let start = day('term_start');
  let end = day('term_end');
  const term = textOf(cell('term'));
  if (!BLANK.test(term)) {
    const range = /^(.+?)(?:\s+(?:to|through|until)\s+|\s*[\u2013\u2014]\s*|\s+-\s+|(?<=\/\d{2,4})-)(.+)$/i.exec(term);
    const [from, to] = [parseDate(range?.[1]), parseDate(range?.[2])];
    if (from && to) [start, end] = [start ?? from, end ?? to];
    else cannotRead('term');
  }
  const dues = cell('report_due') instanceof Date || typeof cell('report_due') === 'number' ? [day('report_due')] : textOf(cell('report_due')).split(/[;\n]/).map((part) => {
    const due = date(part.trim());
    if (due === undefined) problems.push(`Couldn't read the report due date "${part.trim().slice(0, 60)}".`);
    return due ?? null;
  });

  const kept = (column: Column) => (BLANK.test(textOf(cell(column))) ? null : textOf(cell(column)));
  const body: Body = {
    title, funder, external_id: kept('external_id'), requested_cents: requested ?? (notAwarded ? amount : null), awarded_cents: awarded ?? (notAwarded ? null : amount), match_required_cents: cents('match'),
    decision_on: day('decision_on'), term_start: start, term_end: end, purpose: kept('purpose'), notes: kept('notes'), renewal_on: day('renewal_on'), source_note: `spreadsheet: ${source} row ${number}`.slice(-500),
  };
  let award: Award | null = null;
  if (title && funder) {
    try {
      award = { ...blankAward(`Imported from ${body.source_note}`), ...readTerms(body, null), status: status ?? 'pending' };
      if (assumed) award.history[0].what += '. The file gave no status, so it was set to active. Check it.';
      award.reports = dues.filter((due): due is string => due !== null).map((due) => readReport({ kind: 'other', title: 'Report', due_date: due }, null));
      assertSound(award);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      problems.push(error.detail);
    }
  }
  return {
    preview: { row: number, title: title.slice(0, 300), funder: funder.slice(0, 300), awarded_cents: award?.awarded_cents ?? null, status: status ?? textOf(cell('status')).slice(0, 60), problems, duplicate_of: null },
    award: problems.length ? null : award,
  };
}

// --- Is it already here? -------------------------------------------------------------------

const simple = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const numberKey = (text: string | null) => (text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const COMMON = new Set(['the', 'of', 'for', 'and', 'a', 'in', 'foundation', 'fdn', 'fund', 'trust', 'inc', 'grant', 'grants', 'program', 'charitable', 'family', 'department', 'office', 'corporation', 'company']);
const telling = (funder: string) => simple(funder).split(' ').filter((word) => word && !COMMON.has(word));

/** "Example Fdn." and "The Example Foundation" are the same funder; two funders may both number an award "2024-001". */
function sameFunder(a: string, b: string): boolean {
  if (simple(a) === simple(b)) return true;
  const words = new Set(telling(a));
  return telling(b).some((word) => words.has(word));
}

const amountOf = (award: Award) => award.awarded_cents ?? award.requested_cents;

export function sameAward(a: Award, b: Award): boolean {
  if (a.external_id && b.external_id) return numberKey(a.external_id) === numberKey(b.external_id) && sameFunder(a.funder, b.funder);
  return simple(a.funder) === simple(b.funder) && simple(a.title) === simple(b.title) && a.term_start === b.term_start && a.term_end === b.term_end && amountOf(a) === amountOf(b);
}

/** What the file says about an award, as an id: importing the same row again finds the first, even after it was corrected here. */
function importId(award: Award): string {
  const facts = award.external_id
    ? ['number', numberKey(award.external_id), simple(award.funder)]
    : ['facts', simple(award.funder), simple(award.title), award.term_start, award.term_end, amountOf(award)];
  return stableAwardId(`import|${JSON.stringify(facts)}`);
}

// --- The import ---------------------------------------------------------------------------------

export async function importAwards(userId: string, filename: string, content: Uint8Array, dryRun: boolean): Promise<ImportPreview & { added?: number }> {
  const sheets: Sheet[] = /\.csv$/i.test(filename)
    ? [{ name: '', rows: parseCsv(decodeText(content)).map((cells, index) => ({ number: index + 1, cells: cells.slice(0, MAX_COLUMNS) })) }]
    : await readWorkbook(content);

  const rows: ImportRow[] = [];
  let usable = 0;
  for (const sheet of sheets) {
    const filled = sheet.rows.filter((row) => row.cells.some((cell) => cell === UNREADABLE || textOf(cell) !== ''));
    const headerAt = filled.slice(0, 15).findIndex((row) => readHeader(row.cells));
    if (headerAt === -1) continue;
    usable += 1;
    let columns = readHeader(filled[headerAt].cells)!;
    const folded = foldHeader(filled[headerAt].cells, filled[headerAt + 1]?.cells, columns);
    if (folded) columns = readHeader(folded) ?? columns;
    const source = `${filename}${sheets.length > 1 ? ` (${sheet.name})` : ''}`;
    for (const row of filled.slice(headerAt + (folded ? 2 : 1))) {
      const known = Object.values(columns).some((at) => row.cells[at] === UNREADABLE || textOf(row.cells[at] ?? null) !== '');
      const title = textOf(row.cells[columns.title!] ?? null);
      const funder = textOf(columns.funder === undefined ? null : (row.cells[columns.funder] ?? null));
      const total = (TOTAL.test(title) && !funder) || (TOTAL.test(funder) && !title);
      if (!known || total) continue;
      if (rows.length >= MAX_IMPORT_ROWS) throw new HttpError(400, `This file has more than ${MAX_IMPORT_ROWS.toLocaleString('en-US')} rows. Split it into smaller files and import them one at a time.`);
      rows.push(readRow(row.cells, columns, row.number, source));
    }
  }
  if (!usable) throw new HttpError(400, 'No table of grants found in this file. The first row needs column names, with at least "Grant" and "Funder". Others it reads: Award Number, Amount, Status, Start Date, End Date, Report Due, Purpose, Notes.');
  if (!rows.length) throw new HttpError(400, 'This file has column names but no rows under them.');

  const saved = await listRecords(userId, 'awards');
  const fresh: Award[] = [];
  const firstRow = new Map<string, number>();
  for (const row of rows) {
    if (!row.award) continue;
    row.award.id = importId(row.award);
    const award = row.award;
    const here = saved.find((item) => item.id === award.id) ?? saved.find((item) => sameAward(item, award));
    const above = here ? undefined : fresh.find((item) => item.id === award.id || sameAward(item, award));
    if (here || above) {
      row.preview.duplicate_of = here ? `"${here.title}", already in your awards` : `row ${firstRow.get(above!.id)} of this file`;
      row.award = null;
    } else {
      fresh.push(award);
      firstRow.set(award.id, row.preview.row);
    }
  }

  const preview: ImportPreview = {
    rows: rows.map((row) => row.preview),
    ready: fresh.length,
    duplicates: rows.filter((row) => row.preview.duplicate_of !== null).length,
    problems: rows.filter((row) => row.preview.problems.length).length,
  };
  if (dryRun) return preview;

  let added = 0;
  for (let at = 0; at < fresh.length; at += 10) {
    const batch = await Promise.all(fresh.slice(at, at + 10).map((award) => saveIfNew(userId, award)));
    added += batch.filter(Boolean).length;
  }
  logger.info('awards_imported', { user_id: userId, rows: rows.length, added, duplicates: preview.duplicates, problems: preview.problems });
  return { ...preview, added };
}
