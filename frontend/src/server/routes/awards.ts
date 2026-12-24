/**
 * /api/awards: grants the person already has, from decision to closeout. Works with no grant list,
 * matching, profile or API key; only the two AI helpers (reading a letter, drafting a report) need a key.
 *
 *   GET, POST            /api/awards                          list; create
 *   GET, PUT, DELETE     /api/awards/:awardId                 one award
 *   POST, PUT, DELETE    /api/awards/:awardId/{payments|expenses|reports|amendments}[/:partId]
 *   POST                 /api/awards/:awardId/reports/:partId/{draft|approve|submitted}
 *   POST                 /api/awards/:awardId/{close|renew}
 *   POST                 /api/awards/import                   .xlsx or .csv, dry_run=true to preview
 *   POST                 /api/awards/read-letter[/upload]     proposed fields; saves nothing
 */
import { requireApiKey } from '../auth';
import { maxUploadBytes } from '../config';
import { HttpError } from '../errors';
import type { RequestContext } from '../http';
import { startJob } from '../jobs';
import {
  addPart, approveReport, closeAward, createAward, deleteAward, editAward, editPart, FROZEN, removePart, renewAward, submitReport,
} from '../lifecycle/awardActions';
import type { Body } from '../lifecycle/awardFields';
import { importAwards } from '../lifecycle/awardImport';
import { MAX_LETTER_CHARS } from '../lifecycle/awardLetter';
import { assertNotClosed } from '../lifecycle/awardRules';
import { awardView } from '../lifecycle/awardTotals';
import { listRecords, requireRecord } from '../lifecycle/repo';
import { blankSensitive } from '../lifecycle/sensitive';
import type { Router } from '../router';
import { extractDocumentText, INVALID_DOCUMENT_TYPE, isAllowedDocument } from '../services/documents';

const base = '/api/awards';

async function uploaded(ctx: RequestContext, allowed: (name: string) => boolean, wrongType: string): Promise<{ filename: string; bytes: Uint8Array; form: FormData }> {
  const limit = maxUploadBytes();
  const tooLarge = () => new HttpError(413, `The file is too large. The limit is ${Math.floor(limit / (1024 * 1024))} MB.`);
  if (Number(ctx.req.headers.get('content-length') || 0) > limit + 64 * 1024) throw tooLarge();
  const form = await ctx.formData();
  const file = form.get('file');
  if (!file || typeof file === 'string') throw new HttpError(422, 'No file was uploaded. Choose a file and try again.');
  const filename = (file.name || '').split(/[\\/]/).pop()!.trim().slice(-200);
  if (!allowed(filename)) throw new HttpError(400, wrongType);
  if (file.size > limit) throw tooLarge();
  if (file.size === 0) throw new HttpError(400, `"${filename}" is empty (0 bytes). Check that you picked the right file.`);
  return { filename, bytes: new Uint8Array(await file.arrayBuffer()), form };
}

async function startLetter(ctx: RequestContext, raw: string): Promise<Response> {
  if (!raw.trim()) throw new HttpError(422, 'Paste the text of the award letter or agreement first.');
  if (raw.length > MAX_LETTER_CHARS) {
    throw new HttpError(422, `This is too long to read at once (${raw.length.toLocaleString('en-US')} characters; the limit is ${MAX_LETTER_CHARS.toLocaleString('en-US')}). Paste the pages with the amount, dates, conditions and reports.`);
  }
  // Tax ids and account numbers never leave the site, or reach the job record.
  const { text, removed } = blankSensitive(raw);
  return startJob(ctx, 'awards.read_letter', { text, removed });
}

export function registerAwardRoutes(router: Router): void {
  router.get(base, async (ctx) => {
    const awards = await listRecords((await ctx.user()).id, 'awards');
    return { items: awards.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)).map((award) => awardView(award)) };
  });
  router.post(base, async (ctx) => createAward((await ctx.user()).id, await ctx.json<Body>()));

  router.post(`${base}/import`, async (ctx) => {
    const user = await ctx.user();
    const { filename, bytes, form } = await uploaded(ctx, (name) => /\.(?:xlsx|csv|xls)$/i.test(name), 'Choose an Excel (.xlsx) or CSV (.csv) file.');
    const dryRun = form.get('dry_run');
    // Anything but a clear "false" is a preview, so a missing field can never add records.
    return importAwards(user.id, filename, bytes, dryRun !== 'false');
  });
  router.post(`${base}/read-letter`, async (ctx) => {
    const user = await ctx.user();
    const { text } = await ctx.json<Body>();
    if (text !== undefined && text !== null && typeof text !== 'string') throw new HttpError(422, '"text" must be text.');
    await requireApiKey(user.id);
    return startLetter(ctx, text ?? '');
  });
  router.post(`${base}/read-letter/upload`, async (ctx) => {
    const user = await ctx.user();
    await requireApiKey(user.id);
    const { filename, bytes } = await uploaded(ctx, isAllowedDocument, INVALID_DOCUMENT_TYPE);
    return startLetter(ctx, await extractDocumentText(bytes, filename));
  });

  router.get(`${base}/:awardId`, async (ctx) => awardView(await requireRecord((await ctx.user()).id, 'awards', ctx.params.awardId)));
  router.put(`${base}/:awardId`, async (ctx) => editAward((await ctx.user()).id, ctx.params.awardId, await ctx.json<Body>()));
  router.delete(`${base}/:awardId`, async (ctx) => {
    await deleteAward((await ctx.user()).id, ctx.params.awardId);
    return { deleted: true };
  });
  router.post(`${base}/:awardId/close`, async (ctx) => closeAward((await ctx.user()).id, ctx.params.awardId, await ctx.json<Body>()));
  router.post(`${base}/:awardId/renew`, async (ctx) => renewAward((await ctx.user()).id, ctx.params.awardId));

  for (const kind of ['payments', 'expenses', 'reports', 'amendments'] as const) {
    router.post(`${base}/:awardId/${kind}`, async (ctx) => addPart((await ctx.user()).id, ctx.params.awardId, kind, await ctx.json<Body>()));
    router.put(`${base}/:awardId/${kind}/:partId`, async (ctx) => editPart((await ctx.user()).id, ctx.params.awardId, kind, ctx.params.partId, await ctx.json<Body>()));
    router.delete(`${base}/:awardId/${kind}/:partId`, async (ctx) => removePart((await ctx.user()).id, ctx.params.awardId, kind, ctx.params.partId));
  }

  router.post(`${base}/:awardId/reports/:partId/draft`, async (ctx) => {
    const user = await ctx.user();
    const award = await requireRecord(user.id, 'awards', ctx.params.awardId);
    const report = award.reports.find((item) => item.id === ctx.params.partId);
    if (!report) throw new HttpError(404, 'Report not found');
    if (report.status === 'submitted') throw new HttpError(409, FROZEN);
    assertNotClosed(award);
    await requireApiKey(user.id);
    return startJob(ctx, 'awards.draft_report', { award_id: award.id, report_id: report.id }, { exclusiveKey: `awards.report:${award.id}:${report.id}` });
  });
  router.post(`${base}/:awardId/reports/:partId/approve`, async (ctx) => approveReport((await ctx.user()).id, ctx.params.awardId, ctx.params.partId, await ctx.json<Body>()));
  router.post(`${base}/:awardId/reports/:partId/submitted`, async (ctx) => submitReport((await ctx.user()).id, ctx.params.awardId, ctx.params.partId, await ctx.json<Body>()));
}
