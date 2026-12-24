/**
 * GrantWriter export builders: a port of backend/services/writer_export.py (PRD 4.8).
 *
 * Formats: Word (.docx), Markdown, plain text with per-field word/char counts
 * (for portal paste-in), and a JSON form-field map. PDF is intentionally not
 * generated; Word and Markdown print cleanly to PDF.
 *
 * Two kinds. A working draft can always be downloaded and says what it is, and what is unfinished,
 * before anything else in every format. A submission package carries no such label, and the caller
 * builds one only when every final check passes (submission.ts).
 *
 * Hard rule enforced by the caller (routes/writer.ts): nothing over a
 * section's word/char limit, and nothing with a banned phrase, is exported.
 *
 * Only the web route imports this module: it pulls in the `docx` package,
 * which the background worker must not bundle (see jobHandlers.ts).
 */
import type { Paragraph, Table, TextRun } from 'docx';

import { todayIso } from '../deadlines';
import { formatCents, readableDay } from '../lifecycle/money';
import type { Application, AttachmentItem, BudgetView, GrantSpec, RequiredSection, SectionDraft, WriterExportFormat, WriterExportKind } from '../types';

export const EXPORT_FORMATS: WriterExportFormat[] = ['docx', 'md', 'txt', 'form_map'];

export interface ExportFile {
  body: Uint8Array | string;
  filename: string;
  contentType: string;
}

export interface ExportExtras {
  /** Plain lines, one per thing still unfinished (working drafts only). */
  unfinished: string[];
  budget: BudgetView;
  attachments: AttachmentItem[];
}

export const DRAFT_LABEL = 'WORKING DRAFT - NOT READY TO SUBMIT';
const DRAFT_NOTICE = 'This copy is for review. It has not passed the final checks and approval, so do not send it to the funder.';

const isDraft = (kind: WriterExportKind) => kind === 'draft';

function budgetRows(budget: BudgetView): string[][] {
  const row = (name: string, requested: number, match: number, other: number, total: number) => [name, ...[requested, match, other, total].map(formatCents)];
  const { totals } = budget;
  return [
    ...budget.lines.map((line) => row(line.description, line.requested_cents, line.match_cents, line.other_cents, line.requested_cents + line.match_cents + line.other_cents)),
    row('Total', totals.requested_cents, totals.match_cents, totals.other_cents, totals.total_cents),
  ];
}
const BUDGET_HEAD = ['Budget line', 'Requested', 'Match', 'Other committed', 'Total'];

/** Order drafts to match the grant spec's section order (unknown sections last). */
function ordered(drafts: SectionDraft[], spec: GrantSpec): SectionDraft[] {
  const order = new Map(spec.required_sections.map((section, index) => [section.id, index]));
  return [...drafts].sort((a, b) => (order.get(a.section_id) ?? 999) - (order.get(b.section_id) ?? 999));
}

const STATUS_WORDS = { needed: 'still needed', ready: 'ready', not_applicable: 'does not apply' } as const;

/** What to have in hand when sending it: the format rules, then every document with its status. */
function submissionChecklist(spec: GrantSpec, attachments: AttachmentItem[]): string[] {
  const listed = attachments.filter((item) => !item.no_longer_required && item.status !== 'not_applicable');
  return [
    ...spec.format_constraints.map((c) => `Format: ${c}`),
    ...listed.map((item) => `${item.source === 'added' ? 'Attachment' : 'Deliverable'}: ${item.name} (${STATUS_WORDS[item.status]})`),
  ];
}

function sectionsById(spec: GrantSpec): Map<string, RequiredSection> {
  return new Map(spec.required_sections.map((section) => [section.id, section]));
}

export function buildMarkdown(kind: WriterExportKind, app: Application, spec: GrantSpec, drafts: SectionDraft[], extras: ExportExtras, exportedOn = todayIso()): string {
  const lines = isDraft(kind)
    ? [`> **${DRAFT_LABEL}**  `, `> ${DRAFT_NOTICE}`, ...(extras.unfinished.length ? ['>', '> Still unfinished:', '>', ...extras.unfinished.map((item) => `> - ${item}`)] : []), '']
    : [];
  lines.push(
    `# ${app.grant_name}`,
    `**Funder:** ${app.funder}  `,
    `**Deadline:** ${readableDay(app.deadline ?? null) || 'Check guidelines'}  `,
    `**Exported:** ${exportedOn}`,
    '',
  );
  for (const d of ordered(drafts, spec)) {
    lines.push(`## ${d.title}`, '', d.current_draft, '');
  }
  if (extras.budget.lines.length) {
    const cells = (row: string[]) => `| ${row.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`;
    lines.push('## Budget', '', cells(BUDGET_HEAD), '|---|---:|---:|---:|---:|', ...budgetRows(extras.budget).map(cells), '');
  }
  const checklist = isDraft(kind) ? submissionChecklist(spec, extras.attachments) : []; // our own list, not for the funder
  if (checklist.length) {
    lines.push('---', '## Submission Checklist', ...checklist.map((item) => `- [ ] ${item}`));
  }
  return lines.join('\n');
}

/** Portal paste-in format: each field labeled with its counts. */
export function buildPlainText(kind: WriterExportKind, app: Application, spec: GrantSpec, drafts: SectionDraft[], extras: ExportExtras): string {
  const blocks = isDraft(kind)
    ? [DRAFT_LABEL, DRAFT_NOTICE, ...(extras.unfinished.length ? ['Still unfinished:', ...extras.unfinished.map((item) => `- ${item}`)] : []), '='.repeat(60)]
    : [];
  blocks.push(`${app.grant_name} - ${app.funder}`, `Deadline: ${readableDay(app.deadline ?? null) || 'Check guidelines'}`, '='.repeat(60));
  const limits = sectionsById(spec);
  for (const d of ordered(drafts, spec)) {
    const section = limits.get(d.section_id);
    const limitBits: string[] = [];
    if (section?.word_limit) limitBits.push(`limit ${section.word_limit} words`);
    if (section?.char_limit) limitBits.push(`limit ${section.char_limit} chars`);
    const limitNote = limitBits.length ? ` (${limitBits.join('; ')})` : '';
    blocks.push('', `FIELD: ${d.title}${limitNote}`, `[${d.word_count} words / ${d.char_count} characters]`, '-'.repeat(60), d.current_draft);
  }
  if (extras.budget.lines.length) {
    blocks.push('', 'BUDGET', '-'.repeat(60));
    for (const [name, requested, match, other, total] of budgetRows(extras.budget)) {
      blocks.push(`${name}: ${total} (requested ${requested}, match ${match}, other committed ${other})`);
    }
  }
  return blocks.join('\n');
}

/** Field-by-field JSON map for form-based portals (transcribe now, auto-populate later). */
export function buildFormMap(kind: WriterExportKind, app: Application, spec: GrantSpec, drafts: SectionDraft[], extras: ExportExtras): string {
  const limits = sectionsById(spec);
  const fields = ordered(drafts, spec).map((d) => {
    const section = limits.get(d.section_id);
    return {
      field: d.title,
      prompt: section ? section.prompt : '',
      word_limit: section ? section.word_limit ?? null : null,
      char_limit: section ? section.char_limit ?? null : null,
      word_count: d.word_count,
      char_count: d.char_count,
      content: d.current_draft,
    };
  });
  const { lines, totals } = extras.budget;
  return JSON.stringify(
    {
      ...(isDraft(kind) ? { document: DRAFT_LABEL, notice: DRAFT_NOTICE, unfinished: extras.unfinished } : { document: 'SUBMISSION PACKAGE' }),
      grant: app.grant_name,
      funder: app.funder,
      deadline: app.deadline ?? null,
      exported_at: new Date().toISOString(),
      fields,
      budget: lines.length ? { lines: lines.map(({ description, requested_cents, match_cents, other_cents }) => ({ description, requested_cents, match_cents, other_cents })), totals } : null,
      submission_checklist: submissionChecklist(spec, extras.attachments),
    },
    null,
    2,
  );
}

/** One paragraph's runs; single newlines become line breaks, as python-docx's run.text does. */
/** Control characters (and U+FFFE/U+FFFF) make Word refuse to open the file. */
const WORD_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Cs}/gu;

export function wordSafe(text: string): string {
  return text.replace(WORD_INVALID, '');
}

function bodyRuns(docx: typeof import('docx'), text: string): TextRun[] {
  return wordSafe(text).split('\n').flatMap((raw, index) => {
    // Markdown marks become what they mean: Word would show the symbols to the funder.
    const heading = /^#{1,6}\s+(.*)$/.exec(raw);
    const line = heading ? heading[1] : raw.replace(/^(\s*)[-*]\s+/, '$1\u2022 ');
    return line.split(/(\*\*[^*]+\*\*)/).filter((part, i) => part || i === 0).map((part, i) => {
      const bold = /^\*\*([^*]+)\*\*$/.exec(part);
      return new docx.TextRun({ text: bold ? bold[1] : part, size: 22, bold: Boolean(bold || heading) || undefined, break: index > 0 && i === 0 ? 1 : undefined });
    });
  });
}

/** Clean, formatted Word document ready to attach (mirrors the python-docx layout). */
export async function buildDocx(kind: WriterExportKind, app: Application, spec: GrantSpec, drafts: SectionDraft[], extras: ExportExtras): Promise<Uint8Array> {
  // Loaded on first use, so requests that never export a .docx start faster.
  const docx = await import('docx');
  const { AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, Packer, PageBreak, PageNumber, Paragraph, Table: DocTable, TableCell, TableRow, TextRun, WidthType } = docx;
  const draft = isDraft(kind);
  const border = { style: BorderStyle.SINGLE, size: 12, color: 'B00020', space: 6 };
  const boxed = { border: { top: border, bottom: border, left: border, right: border }, alignment: AlignmentType.CENTER };
  const children: Array<Paragraph | Table> = draft
    ? [
        new Paragraph({ ...boxed, children: [new TextRun({ text: DRAFT_LABEL, bold: true, size: 32, color: 'B00020' })] }),
        new Paragraph({ children: [new TextRun({ text: DRAFT_NOTICE, bold: true })] }),
        ...(extras.unfinished.length ? [new Paragraph({ children: [new TextRun({ text: 'Still unfinished:', bold: true })] })] : []),
        ...extras.unfinished.map((item) => new Paragraph({ text: wordSafe(item), bullet: { level: 0 } })),
      ]
    : [];
  children.push(
    new Paragraph({ text: wordSafe(app.grant_name), heading: HeadingLevel.TITLE }),
    new Paragraph({
      children: [new TextRun({ text: wordSafe(`Funder: ${app.funder}    Deadline: ${readableDay(app.deadline ?? null) || 'Check guidelines'}`), italics: true })],
    }),
  );
  for (const d of ordered(drafts, spec)) {
    children.push(new Paragraph({ text: wordSafe(d.title), heading: HeadingLevel.HEADING_1 }));
    for (const para of d.current_draft.split('\n\n')) {
      if (para.trim()) children.push(new Paragraph({ children: bodyRuns(docx, para.trim()) }));
    }
  }
  if (extras.budget.lines.length) {
    children.push(new Paragraph({ text: 'Budget', heading: HeadingLevel.HEADING_1 }));
    const cell = (text: string, column: number, bold: boolean) =>
      new TableCell({
        width: { size: column ? 15 : 40, type: WidthType.PERCENTAGE },
        margins: { top: 40, bottom: 40, left: 80, right: 80 },
        children: [new Paragraph({ alignment: column ? AlignmentType.RIGHT : AlignmentType.LEFT, children: [new TextRun({ text: wordSafe(text), bold, size: 20 })] })],
      });
    const rows = [BUDGET_HEAD, ...budgetRows(extras.budget)];
    children.push(
      new DocTable({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: rows.map((row, index) => new TableRow({ tableHeader: index === 0, children: row.map((text, column) => cell(text, column, index === 0 || index === rows.length - 1)) })),
      }),
    );
  }
  const checklist = isDraft(kind) ? submissionChecklist(spec, extras.attachments) : []; // our own list, not for the funder
  if (checklist.length) {
    children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(new Paragraph({ text: 'Submission Checklist', heading: HeadingLevel.HEADING_1 }));
    for (const item of checklist) children.push(new Paragraph({ text: wordSafe(item), bullet: { level: 0 } }));
  }
  const doc = new Document({
    creator: 'GrantFinder',
    title: wordSafe(app.grant_name),
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    sections: [
      {
        ...(draft ? { headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: DRAFT_LABEL, bold: true, color: 'B00020' })] })] }) } } : {}),
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES] })] })] }) },
        children,
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

/** The Python's safe_name: letters, digits, "-", "_" and spaces (first 50), spaces as underscores. */
export function safeFileStem(grantName: string): string {
  return Array.from(grantName)
    .filter((ch) => /[\p{L}\p{N}_\- ]/u.test(ch))
    .slice(0, 50)
    .join('')
    .trim()
    .replace(/ /g, '_');
}

/** The file for one export format: body, download name, and content type. The name says which kind it is. */
export async function buildExport(
  format: WriterExportFormat,
  kind: WriterExportKind,
  app: Application,
  spec: GrantSpec,
  drafts: SectionDraft[],
  extras: ExportExtras,
): Promise<ExportFile> {
  const today = todayIso();
  const stem = `${safeFileStem(app.grant_name)}_${isDraft(kind) ? 'WORKING_DRAFT' : 'submission'}`;
  const stamp = today.replace(/-/g, '');
  if (format === 'docx') {
    return {
      body: await buildDocx(kind, app, spec, drafts, extras),
      filename: `${stem}_${stamp}.docx`,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (format === 'md') {
    return { body: buildMarkdown(kind, app, spec, drafts, extras, today), filename: `${stem}_${stamp}.md`, contentType: 'text/markdown; charset=utf-8' };
  }
  if (format === 'txt') {
    return { body: buildPlainText(kind, app, spec, drafts, extras), filename: `${stem}_${stamp}.txt`, contentType: 'text/plain; charset=utf-8' };
  }
  return { body: buildFormMap(kind, app, spec, drafts, extras), filename: `${stem}_form_map_${stamp}.json`, contentType: 'application/json' };
}
