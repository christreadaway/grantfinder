/**
 * /api/writer: the GrantWriter (Application Writer PRD). Port of backend/routers/writer.py.
 *
 * Linear pipeline with human approval gates:
 *   handoff -> grant spec -> fit/gap analysis -> [GATE: confirm strategy]
 *   -> stakeholder intake -> drafting -> self-scoring -> refinement -> [GATE: export]
 *
 * Routes do every synchronous check first (sign-in, ownership, API key,
 * profile, spec, the gates) and answer 400/404/409 at once with the Python
 * wording. Claude work then starts as a background job (handlers/writer.ts)
 * and the route answers 202 {job_id}; the job's result is the body the Python
 * endpoint returned. Nothing is ever sent or submitted automatically:
 * stakeholder emails are copy-paste only and export is an explicit download.
 *
 * Single source of truth: the writer reads and extends the shared grant
 * record and org profile; an application is just {user, grant_id} plus
 * writer artifacts (services/writerRepo.ts).
 */
import crypto from 'node:crypto';

import { requireApiKey } from '../auth';
import { maxUploadBytes } from '../config';
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { fileResponse, optionalString, requireString, type RequestContext } from '../http';
import { findActiveJob, listJobs, newCorrelationId, startJob, type Job } from '../jobs';
import { clamp } from '../json';
import { logger } from '../log';
import { privateTerms } from '../privateTerms';
import { redactReport } from '../redact';
import { getApplication, getProfile, listApplications, updateProfile } from '../repo';
import { textHash } from '../services/claims';
import { cutText, getGrantOrFoundation } from '../services/ai';
import { documentExtension, extractDocumentText, INVALID_DOCUMENT_TYPE, isAllowedDocument } from '../services/documents';
import type { Router } from '../router';
import {
  applyHandEdit,
  assertDraftAllowed,
  blockingGaps,
  complianceResults,
  countChars,
  emptyFunderRecord,
  findPlaceholders,
  FUNDER_FILE_TEXT_LIMIT,
  FUNDER_MAX_FILES,
  FUNDER_MESSAGES,
  FUNDER_NOTES_LIMIT,
  funderProfileOutdated,
  funderRecordView,
  hasFunderMaterial,
  limitsFor,
  liveApplication,
  loadApplication,
  loadWriterProfile,
  MAX_SECTION_CHARS,
  newId,
  normalizeLineBreaks,
  draftFitsSection,
  openGapsByCoverage,
  overLimitLabel,
  replacedQuestionMessage,
  sectionsJobKey,
  orderDrafts,
  withUrgency,
  WRITER_MESSAGES,
} from '../services/writer';
import { buildExport, EXPORT_FORMATS } from '../services/writerExport';
import { liveSection, liveSections, loadEvidence } from '../services/writerState';
import { buildPreflight, loadPackage, refusal, unfinishedList } from '../services/submission';
import { registerSubmissionRoutes } from './writerSubmission';
import {
  createApplicationIfNew,
  getAttachments,
  getBudget,
  getFitAnalysis,
  getFunderRecord,
  getGaps,
  getGrantSpec,
  getIntakeRequests,
  getScorecard,
  getSectionDraft,
  listSectionDrafts,
  touchApplication,
  updateFunderRecord,
  updateGaps,
  updateIntakeRequests,
  updateSectionDraft,
} from '../services/writerRepo';
import type {
  AICallLog,
  Application,
  FitAnalysis,
  FunderRecord,
  FunderRecordView,
  Gap,
  IntakeRequest,
  SectionDraft,
  WriterExportFormat,
  WriterExportKind,
} from '../types';

/** Every job for one application shares its correlation id, so the debug bundle can trace it. */
function jobOptions(app: Application) {
  return { applicationId: app.id, correlationId: app.correlation_id };
}

/** One application per grant per user: the id is derived from both, so a double click can't make two. */
function applicationIdFor(userId: string, grantId: string): string {
  return `app_${crypto.createHash('sha256').update(`${userId}:${grantId}`).digest('hex').slice(0, 12)}`;
}

/** Pydantic-style bool: true/false, "true"/"false", "yes"/"no", 1/0. */
function parseBool(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on', 't', 'y'].includes(text)) return true;
    if (['false', '0', 'no', 'off', 'f', 'n'].includes(text)) return false;
  }
  throw new HttpError(422, `Field "${field}" must be true or false.`);
}

function exportFormat(value: unknown): WriterExportFormat {
  if (typeof value === 'string' && (EXPORT_FORMATS as string[]).includes(value)) return value as WriterExportFormat;
  throw new HttpError(422, `Field "format" must be one of: ${EXPORT_FORMATS.join(', ')}.`);
}

function exportKind(value: unknown): WriterExportKind {
  if (value === undefined || value === null || value === 'draft') return 'draft';
  if (value === 'submission') return value;
  throw new HttpError(422, 'Field "kind" must be "draft" or "submission".');
}

// =============================================================================
// 4.0 Handoff: "Write Application"
// =============================================================================

/** Entry point from grantfinder: reuse the grant record and org profile, create only an application record. */
async function createApplication(ctx: RequestContext): Promise<Application> {
  const user = await ctx.user();
  const body = await ctx.json();
  const grantId = requireString(body, 'grant_id');
  const grant = await getGrantOrFoundation(user.id, grantId);
  if (!grant) throw new HttpError(404, WRITER_MESSAGES.grantNotFound);
  await loadWriterProfile(user.id); // must exist; the writer never creates a parallel one

  // One application per grant per user - reopen if it exists.
  const appId = applicationIdFor(user.id, grant.id);
  const existing =
    (await getApplication(user.id, appId)) ?? (await listApplications(user.id)).find((app) => app.grant_id === grant.id) ?? null;
  if (existing) return liveApplication(user.id, existing);

  const now = new Date().toISOString();
  const app: Application = withUrgency({
    id: appId,
    user_id: user.id,
    grant_id: grant.id,
    grant_name: grant.grant_name,
    funder: grant.funder,
    status: 'analysis',
    strategy: null,
    strategy_confirmed: false,
    deadline: grant.deadline ?? null,
    urgent: false,
    correlation_id: newCorrelationId(),
    created_at: now,
    updated_at: now,
  });
  if (!(await createApplicationIfNew(app))) {
    // Someone (a double click) created it a moment ago: reopen theirs.
    const winner = await getApplication(user.id, appId);
    if (winner) return liveApplication(user.id, winner);
    logger.error('application_create_conflict', { app_id: appId, user_id: user.id, grant_id: grant.id });
    throw new HttpError(503, "Couldn't save the new application just now. Please try again.");
  }
  logger.info('application_created', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    user_id: user.id,
    grant: grant.grant_name,
    urgent: app.urgent,
  });
  return app;
}

async function listUserApplications(ctx: RequestContext): Promise<Application[]> {
  const user = await ctx.user();
  const apps = await listApplications(user.id);
  const sorted = apps.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return Promise.all(sorted.map((app) => liveApplication(user.id, app)));
}

/** Full application state: everything the writer page needs in one call. */
async function getApplicationState(ctx: RequestContext): Promise<Record<string, unknown>> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  // Sections are re-checked on every read against the CURRENT requirements, banned phrases and
  // facts, and so are the final checks (nothing is saved).
  const [data, analysis, intake, scorecard, funder] = await Promise.all([
    loadPackage(user.id, app, todayIso()),
    getFitAnalysis(user.id, app.id),
    getIntakeRequests(user.id, app.id),
    getScorecard(user.id, app.id),
    getFunderRecord(user.id, app.grant_id),
  ]);
  const { gaps, profile, spec, sections } = data;
  const voice = profile?.voice_profile ?? null;
  return {
    application: app,
    has_voice_profile: Boolean(voice && voice.style_guidelines),
    voice_style_guidelines: voice ? voice.style_guidelines ?? null : null,
    grant_spec: spec,
    fit_analysis: analysis,
    gaps,
    open_blocking_gaps: blockingGaps(gaps),
    intake_requests: intake,
    sections,
    // Required sections with no draft yet, and drafts the current requirements no longer ask for.
    missing_sections: data.missing.map((section) => ({ id: section.id, title: section.title })),
    stale_section_ids: spec ? data.stale.map((draft) => draft.section_id) : [],
    budget: data.budget,
    attachments: data.attachments,
    preflight: buildPreflight(data),
    // The pass/fail checklist describes the text as it is now (a hand edit after scoring
    // can go over a limit), from the same live check export uses. The score itself is kept.
    scorecard: scorecard
      ? { ...scorecard, compliance_results: complianceResults(spec ? data.current : sections) }
      : null,
    // What this funder has actually funded (notes, files, web research and the profile built from them).
    funder_profile: funderRecordView(funder),
    // The fit analysis (and the strategy from it) came before this funder profile: re-run it to use the profile.
    funder_profile_newer_than_fit: funderNewerThanFit(funder, analysis),
  };
}

function funderNewerThanFit(funder: FunderRecord | null, analysis: FitAnalysis | null): boolean {
  return Boolean(analysis && funder?.profile && funder.profile.generated_at > analysis.generated_at);
}

// =============================================================================
// 4.1 Voice profile (writer extension of the shared org profile)
// =============================================================================

/** Extract a voice profile from writing samples; the job saves it onto the shared profile. */
async function analyzeVoiceRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const body = await ctx.json();
  const samples = body.samples;
  if (!Array.isArray(samples) || samples.some((sample) => typeof sample !== 'string')) {
    throw new HttpError(422, 'Field "samples" must be a list of text.');
  }
  if (!samples.some((sample: string) => sample.trim())) throw new HttpError(400, WRITER_MESSAGES.noSamples);
  await loadWriterProfile(user.id);
  await requireApiKey(user.id);
  return startJob(ctx, 'writer.voice_analyze', { samples });
}

// =============================================================================
// 4.2 Grant Spec enrichment
// =============================================================================

/** Enrich grantfinder's grant record into a full Grant Spec (the job fetches the grant URL when nothing is pasted). */
async function enrichGrantSpecRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const body = await ctx.json();
  const guidelines = optionalString(body, 'guidelines_text');
  const app = await loadApplication(user.id, ctx.params.appId);
  const grant = await getGrantOrFoundation(user.id, app.grant_id);
  if (!grant) throw new HttpError(404, WRITER_MESSAGES.underlyingGrantMissing);
  await requireApiKey(user.id);
  return startJob(ctx, 'writer.grant_spec', { app_id: app.id, guidelines_text: guidelines }, jobOptions(app));
}

/** Guidelines text kept for one grant spec (Claude reads the first 60,000 characters). */
const GUIDELINES_TEXT_LIMIT = 60_000;

/**
 * The guidelines as a file (PDF, Word or text; the same rules as profile
 * documents) instead of pasted text. A form field guidelines_text, when sent,
 * goes first and the file's text is added after it. Starts the same
 * grant-spec step as the pasted text does.
 */
async function enrichGrantSpecUploadRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  if (!(await getGrantOrFoundation(user.id, app.grant_id))) throw new HttpError(404, WRITER_MESSAGES.underlyingGrantMissing);
  await requireApiKey(user.id);
  const { filename, bytes, size, form } = await uploadedFile(ctx);
  const pastedField = form.get('guidelines_text');
  if (pastedField !== null && typeof pastedField !== 'string') throw new HttpError(422, 'Field "guidelines_text" must be text.');
  // Text is extracted here, so an unreadable document fails now, before any job.
  const text = await extractDocumentText(bytes, filename);
  const pasted = normalizeLineBreaks(pastedField ?? '').trim();
  const combined = pasted ? `${pasted}\n\n${text}` : text;
  const kept = cutText(combined, GUIDELINES_TEXT_LIMIT);
  logger.info('guidelines_file_uploaded', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    type: documentExtension(filename),
    bytes: size,
    chars: text.length,
    pasted_chars: pasted.length,
  });
  const notice =
    combined.length > GUIDELINES_TEXT_LIMIT
      ? `Only the first ${GUIDELINES_TEXT_LIMIT.toLocaleString('en-US')} characters of the guidelines were read (there are ${combined.length.toLocaleString('en-US')}). ` +
        'If a section or scoring rule is missing, paste that part and re-analyze.'
      : null;
  return startJob(ctx, 'writer.grant_spec', { app_id: app.id, guidelines_text: kept, source_file: filename, notice }, jobOptions(app));
}

// =============================================================================
// 4.2b Funder history (what the grantor has actually funded)
// =============================================================================

/** Room for the multipart wrapping around an upload (the file itself is checked separately). */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** Research and profile builds for one grant read and write the same funder record: one at a time. */
function funderJobKey(grantId: string): string {
  return `writer.funder:${grantId}`;
}

/** Pasted notes as saved: line breaks normalized, cut to the limit (with a notice when cut). */
function funderNotes(raw: string): { text: string; notice: string | null } {
  const text = normalizeLineBreaks(raw);
  if (text.length <= FUNDER_NOTES_LIMIT) return { text, notice: null };
  return { text: cutText(text, FUNDER_NOTES_LIMIT), notice: FUNDER_MESSAGES.notesCut };
}

/** Short fingerprint of the notes, so the same click twice is recognized as the same request. */
function notesDigest(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function joinNotices(...notices: Array<string | null | undefined>): string | null {
  const text = notices
    .map((notice) => (notice ?? '').trim())
    .filter(Boolean)
    .join(' ');
  return text || null;
}

/** File size for messages, rounded up, so a file just over the limit never reads "4 MB (the limit is 4 MB)". */
function megabytes(bytes: number): string {
  return (Math.ceil(bytes / 104857.6) / 10).toFixed(1).replace(/\.0$/, '');
}

function fileTooLarge(bytes: number, limit: number): HttpError {
  return new HttpError(
    413,
    `File is too large (${megabytes(bytes)} MB). The limit is ${megabytes(limit)} MB. Upload a smaller file, or save just the pages that matter as a new PDF.`,
  );
}

/**
 * The uploaded file of a multipart request (field "file"), checked like
 * profile documents: PDF, Word (.docx) or text, not empty, within the upload
 * limit (4 MB on Netlify). The form comes back too, for its other fields.
 */
async function uploadedFile(ctx: RequestContext): Promise<{ filename: string; bytes: Uint8Array; size: number; form: FormData }> {
  const limit = maxUploadBytes();
  const declared = Number(ctx.req.headers.get('content-length') || 0);
  if (declared > limit + MULTIPART_OVERHEAD_BYTES) throw fileTooLarge(declared, limit);
  const form = await ctx.formData();
  const entry = form.get('file');
  if (!entry || typeof entry === 'string') {
    throw new HttpError(422, 'No file was uploaded. Choose a PDF, Word (.docx), or text (.txt) file and try again.');
  }
  // Some browsers send a path; only the name is kept.
  const filename = (entry.name || '').split(/[\\/]/).pop()?.trim().slice(0, 200) || '';
  if (!isAllowedDocument(filename)) throw new HttpError(400, INVALID_DOCUMENT_TYPE);
  if (entry.size > limit) throw fileTooLarge(entry.size, limit);
  if (entry.size === 0) throw new HttpError(400, `"${filename}" is empty (0 bytes). Check that you picked the right file.`);
  return { filename, bytes: new Uint8Array(await entry.arrayBuffer()), size: entry.size, form };
}

/** Check the application, its grant, the org profile and the API key; returns the application. */
async function funderContext(ctx: RequestContext, userId: string): Promise<Application> {
  const app = await loadApplication(userId, ctx.params.appId);
  if (!(await getGrantOrFoundation(userId, app.grant_id))) throw new HttpError(404, WRITER_MESSAGES.underlyingGrantMissing);
  await loadWriterProfile(userId);
  await requireApiKey(userId);
  return app;
}

/**
 * Build the funder profile ({research_web: true}: research the web first,
 * then build). notes_text, when sent, replaces the pasted notes; files and
 * earlier research are kept. research_note is the research part's message,
 * passed on so the website shows it when the build finishes.
 */
async function funderProfileRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const body = await ctx.json();
  const rawNotes = optionalString(body, 'notes_text');
  const researchWeb = parseBool(body.research_web, 'research_web', false);
  const researchNote = optionalString(body, 'research_note');
  const app = await funderContext(ctx, user.id);

  const kind = researchWeb ? 'writer.funder_research' : 'writer.funder_profile';
  const notes = rawNotes === null ? null : funderNotes(rawNotes);
  const jobInput = {
    app_id: app.id,
    notes_digest: notes ? notesDigest(notes.text) : null,
    notice: joinNotices(notes?.notice, researchNote?.slice(0, 1000)),
  };
  const options = { ...jobOptions(app), exclusiveKey: funderJobKey(app.grant_id) };
  const active = await findActiveJob(user.id, funderJobKey(app.grant_id));
  if (active) {
    // The same click again waits for the running step (startJob answers 409 running); nothing is saved meanwhile.
    if (active.kind !== kind) throw new HttpError(409, FUNDER_MESSAGES.busy);
    return startJob(ctx, kind, jobInput, options);
  }

  if (notes) {
    const now = new Date().toISOString();
    await updateFunderRecord(user.id, app.grant_id, (current) => {
      if (current ? current.notes_text === notes.text : !notes.text.trim()) return undefined; // nothing changed
      return { ...(current ?? emptyFunderRecord(app.grant_id, now)), notes_text: notes.text, material_updated_at: now, updated_at: now };
    });
  }
  if (!researchWeb && !hasFunderMaterial(await getFunderRecord(user.id, app.grant_id))) {
    throw new HttpError(400, FUNDER_MESSAGES.noMaterial);
  }
  logger.info('funder_profile_requested', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    research_web: researchWeb,
    notes_chars: notes ? notes.text.length : null,
  });
  return startJob(ctx, kind, jobInput, options);
}

/**
 * Add a file to the funder history (PDF, Word or text; same rules as
 * profile documents) and build the profile again. A form field notes_text,
 * when sent, also replaces the pasted notes. A file with the same name
 * replaces the earlier one.
 */
async function funderUploadRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const app = await funderContext(ctx, user.id);
  const { filename, bytes, size, form } = await uploadedFile(ctx);
  const notesField = form.get('notes_text');
  if (notesField !== null && typeof notesField !== 'string') throw new HttpError(422, 'Field "notes_text" must be text.');
  // A build running now would not see this file (and would save over the change it makes to the profile).
  if (await findActiveJob(user.id, funderJobKey(app.grant_id))) throw new HttpError(409, FUNDER_MESSAGES.busy);
  const existing = await getFunderRecord(user.id, app.grant_id);
  const isFull = (record: FunderRecord | null) =>
    Boolean(record && record.source_files.filter((file) => file.name !== filename).length >= FUNDER_MAX_FILES);
  if (isFull(existing)) throw new HttpError(400, FUNDER_MESSAGES.tooManyFiles);

  // Text is extracted here, so an unreadable document fails now, before any job.
  const text = await extractDocumentText(bytes, filename);
  const notes = notesField === null ? null : funderNotes(notesField);
  const now = new Date().toISOString();
  let full = false as boolean;
  await updateFunderRecord(user.id, app.grant_id, (current) => {
    full = isFull(current);
    if (full) return undefined;
    const base = current ?? emptyFunderRecord(app.grant_id, now);
    return {
      ...base,
      ...(notes ? { notes_text: notes.text } : {}),
      source_files: [
        ...base.source_files.filter((file) => file.name !== filename),
        { name: filename, chars: text.length, text: cutText(text, FUNDER_FILE_TEXT_LIMIT), added_at: now },
      ],
      material_updated_at: now,
      updated_at: now,
    };
  });
  if (full) throw new HttpError(400, FUNDER_MESSAGES.tooManyFiles);
  logger.info('funder_file_added', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    type: documentExtension(filename),
    bytes: size,
    chars: text.length,
  });
  const cutNotice =
    text.length > FUNDER_FILE_TEXT_LIMIT
      ? `Only the first ${FUNDER_FILE_TEXT_LIMIT.toLocaleString('en-US')} characters of "${filename}" are kept (it has ${text.length.toLocaleString('en-US')}).`
      : null;
  const jobInput = {
    app_id: app.id,
    notes_digest: notes ? notesDigest(notes.text) : null,
    file: filename,
    notice: joinNotices(notes?.notice, cutNotice),
  };
  return startJob(ctx, 'writer.funder_profile', jobInput, { ...jobOptions(app), exclusiveKey: funderJobKey(app.grant_id) });
}

/** Remove one file from the funder history (the profile is then out of date until it is built again). */
async function removeFunderFileRoute(ctx: RequestContext): Promise<FunderRecordView | null> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  const name = ctx.params.name;
  let found = false as boolean;
  const saved = await updateFunderRecord(user.id, app.grant_id, (current) => {
    found = Boolean(current?.source_files.some((file) => file.name === name));
    if (!current || !found) return undefined;
    const now = new Date().toISOString();
    return { ...current, source_files: current.source_files.filter((file) => file.name !== name), material_updated_at: now, updated_at: now };
  });
  if (!found) throw new HttpError(404, FUNDER_MESSAGES.fileNotFound);
  logger.info('funder_file_removed', { correlation_id: app.correlation_id, app_id: app.id, files_left: saved?.source_files.length ?? 0 });
  return funderRecordView(saved);
}

// =============================================================================
// 4.3 Fit / Gap analysis
// =============================================================================

async function analyzeFitRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  await loadWriterProfile(user.id);
  if (!(await getGrantSpec(user.id, app.grant_id))) throw new HttpError(400, WRITER_MESSAGES.specFirst);
  await requireApiKey(user.id);
  return startJob(ctx, 'writer.analyze', { app_id: app.id }, jobOptions(app));
}

/** GATE 1 (mandatory): the Grant Lead confirms the narrative strategy. */
async function confirmStrategy(ctx: RequestContext): Promise<Application> {
  const user = await ctx.user();
  const body = await ctx.json();
  const strategy = optionalString(body, 'strategy');
  const app = await loadApplication(user.id, ctx.params.appId);
  const analysis = await getFitAnalysis(user.id, app.id);
  if (!analysis) throw new HttpError(400, WRITER_MESSAGES.fitFirst);
  // "previous" is the strategy the page showed: another tab's words are never replaced unseen.
  if (body.previous !== undefined && (body.previous || null) !== (app.strategy || null) && strategy?.trim() !== app.strategy?.trim()) {
    throw new HttpError(409, 'The strategy was changed somewhere else, so yours was not saved yet. Read the saved one below, then save again to replace it.');
  }
  const updated = await touchApplication(user.id, app.id, {
    strategy: strategy && strategy.trim() ? strategy : analysis.recommended_strategy,
    strategy_confirmed: true,
    status: 'intake',
  });
  if (!updated) throw new HttpError(404, WRITER_MESSAGES.appNotFound);
  logger.info('strategy_confirmed', { correlation_id: app.correlation_id, app_id: app.id });
  return liveApplication(user.id, updated);
}

// =============================================================================
// 4.4 Stakeholder intake
// =============================================================================

/**
 * Generate per-stakeholder request packets for the open gaps that no request
 * covers yet (a second click after re-analysis or a partial run never asks
 * about the same gap twice). Sending is human work: copy-paste emails.
 */
async function generateIntakeRoute(ctx: RequestContext): Promise<unknown> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  await loadWriterProfile(user.id);
  const gaps = await getGaps(user.id, app.id);
  if (!gaps.length) return { intake_requests: [], note: WRITER_MESSAGES.noGaps };
  await requireApiKey(user.id);
  if (!gaps.some((gap) => gap.status === 'open')) {
    // Every gap is already routed or resolved: nothing for Claude to write (the Python returned the same).
    await touchApplication(user.id, app.id);
    return { intake_requests: [] };
  }
  const { uncovered, covered } = openGapsByCoverage(gaps, await getIntakeRequests(user.id, app.id));
  if (!uncovered.length) {
    // Each open gap was asked about already (an earlier run stopped before marking it): mark it asked.
    const asked = new Set(covered.map((gap) => gap.id));
    await updateGaps(user.id, app.id, (current) =>
      current.map((gap): Gap => (asked.has(gap.id) && gap.status === 'open' ? { ...gap, status: 'routed' } : gap)),
    );
    await touchApplication(user.id, app.id);
    return { intake_requests: [], note: WRITER_MESSAGES.allGapsAsked };
  }
  return startJob(ctx, 'writer.intake_generate', { app_id: app.id }, jobOptions(app));
}

/** Record a stakeholder's answer. It flows back into the SHARED org profile (reused next time and by matching). */
async function recordIntakeAnswer(ctx: RequestContext): Promise<Record<string, unknown>> {
  const user = await ctx.user();
  const body = await ctx.json();
  const response = body.response;
  if (typeof response !== 'string') throw new HttpError(422, 'Field "response" is required.');
  const confirmedGap = parseBool(body.is_confirmed_gap, 'is_confirmed_gap', false);
  // An empty "answer" would add an empty evidence item to the shared profile.
  if (!confirmedGap && !response.trim()) throw new HttpError(422, 'Field "response" is required.');
  const app = await loadApplication(user.id, ctx.params.appId);
  await loadWriterProfile(user.id);

  let answered = null as IntakeRequest | null;
  let earlier = null as IntakeRequest | null;
  await updateIntakeRequests(user.id, app.id, (requests) => {
    answered = null;
    const index = requests.findIndex((request) => request.id === ctx.params.requestId);
    if (index < 0) return undefined;
    earlier = requests[index];
    // Two tabs: the second answer never replaces the first one unseen. Correcting it on purpose says so.
    if (['answered', 'confirmed_gap'].includes(earlier.status) && earlier.response !== response && body.replace !== true) {
      throw new HttpError(409, 'This request already has an answer. Reload the page to read it, then use "Change this answer" to replace it.');
    }
    const next: IntakeRequest = { ...requests[index], response, status: confirmedGap ? 'confirmed_gap' : 'answered' };
    requests[index] = next;
    answered = next;
    return requests;
  });
  if (!answered) throw new HttpError(404, WRITER_MESSAGES.intakeNotFound);
  const request: IntakeRequest = answered;

  // "We don't have that" is a valid, useful outcome -> honest framing path.
  const gapIds = new Set(request.gap_ids);
  const gaps = await updateGaps(user.id, app.id, (current) =>
    current.map((gap): Gap => (gapIds.has(gap.id) ? { ...gap, status: confirmedGap ? 'confirmed_gap' : 'answered', answer: response } : gap)),
  );

  // Compounding asset: the answer enriches the shared profile. A corrected answer replaces the
  // earlier one there, so a figure the person took back can't go on backing claims.
  const sourceRef = `${request.stakeholder_role} via intake for ${app.grant_name}`;
  const before = earlier?.status === 'answered' ? earlier.response : null;
  const isEarlier = (item: Record<string, unknown>) =>
    item.type === 'stakeholder_answer' && (item.request_id === request.id || (before !== null && item.request_id === undefined && item.summary === before && String(item.source_ref).startsWith(`${request.stakeholder_role} via intake`)));
  await updateProfile(user.id, (profile) => {
    if (!profile || (confirmedGap && !profile.evidence.some(isEarlier))) return undefined;
    const evidence = profile.evidence.filter((item) => !isEarlier(item));
    if (confirmedGap) return { ...profile, evidence };
    return {
      ...profile,
      evidence: [...evidence, { id: newId('ev'), type: 'stakeholder_answer', summary: response, source_ref: sourceRef, linked_programs: [], request_id: request.id }],
      sources: Array.from(new Set([...profile.sources, `Stakeholder answer: ${request.stakeholder_role}`])),
    };
  });
  await touchApplication(user.id, app.id);
  logger.info('intake_answered', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    request_id: request.id,
    confirmed_gap: confirmedGap,
    gaps: request.gap_ids.length,
  });
  return { intake_request: request, gaps };
}

/** Explicitly waive a gap (unblocks drafting for high-severity gaps). */
async function waiveGap(ctx: RequestContext): Promise<Gap> {
  const user = await ctx.user();
  const body = await ctx.json();
  const reason = optionalString(body, 'reason');
  const app = await loadApplication(user.id, ctx.params.appId);
  let waived = null as Gap | null;
  await updateGaps(user.id, app.id, (gaps) => {
    waived = null;
    const index = gaps.findIndex((gap) => gap.id === ctx.params.gapId);
    if (index < 0) return undefined;
    const next: Gap = { ...gaps[index], status: 'waived', answer: `Waived by Grant Lead: ${reason || 'no reason given'}` };
    gaps[index] = next;
    waived = next;
    return gaps;
  });
  if (!waived) throw new HttpError(404, WRITER_MESSAGES.gapNotFound);
  await touchApplication(user.id, app.id);
  logger.info('gap_waived', { correlation_id: app.correlation_id, app_id: app.id, gap_id: ctx.params.gapId });
  return waived;
}

// =============================================================================
// 4.5 Drafting
// =============================================================================

/**
 * Draft all sections (or one). Blocked until the strategy is confirmed and
 * every high-severity gap is resolved, confirmed, or waived (PRD 5.2).
 */
async function draftSectionsRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const body = await ctx.json();
  const sectionId = optionalString(body, 'section_id');
  const onlyMissing = body.only_missing === true;
  // The next part of a run that did not fit in one step sends the sections still to draft,
  // and where the "Drafting section N of TOTAL" numbering stands.
  const sectionIds = sectionIdList(body.section_ids);
  const progressOffset = optionalCount(body.progress_offset, 'progress_offset');
  const progressTotal = optionalCount(body.progress_total, 'progress_total');
  const app = await loadApplication(user.id, ctx.params.appId);
  await loadWriterProfile(user.id);
  const spec = await getGrantSpec(user.id, app.grant_id);
  if (!spec) throw new HttpError(400, WRITER_MESSAGES.specFirst);
  assertDraftAllowed(app, await getGaps(user.id, app.id));
  const inSpec = (id: string) => spec.required_sections.some((section) => section.id === id);
  if (sectionId && !inSpec(sectionId)) throw new HttpError(404, WRITER_MESSAGES.draftSectionNotInSpec);
  if (sectionIds && !sectionIds.every(inSpec)) throw new HttpError(404, WRITER_MESSAGES.draftSectionNotInSpec);
  await requireApiKey(user.id);
  const jobInput = {
    app_id: app.id,
    section_id: sectionId || null,
    only_missing: onlyMissing,
    ...(sectionIds ? { section_ids: sectionIds } : {}),
    ...(progressOffset !== null ? { progress_offset: progressOffset } : {}),
    ...(progressTotal !== null ? { progress_total: progressTotal } : {}),
  };
  return startJob(ctx, 'writer.draft', jobInput, {
    ...jobOptions(app),
    exclusiveKey: sectionsJobKey(app.id),
  });
}

/** An optional list of section ids (text), trimmed and without repeats; null when absent. */
function sectionIdList(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new HttpError(422, 'Field "section_ids" must be a list of section ids.');
  }
  const ids = Array.from(new Set((value as string[]).map((id) => id.trim()).filter(Boolean)));
  if (!ids.length) throw new HttpError(422, 'Field "section_ids" must list at least one section.');
  return ids;
}

/** An optional whole number from 0 to 1000; null when absent. */
function optionalCount(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1000) {
    throw new HttpError(422, `Field "${field}" must be a whole number from 0 to 1000.`);
  }
  return value;
}

// =============================================================================
// 4.6 Self-scoring
// =============================================================================

async function scoreApplicationRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  const [spec, drafts] = await Promise.all([getGrantSpec(user.id, app.grant_id), listSectionDrafts(user.id, app.id)]);
  if (!spec || !drafts.length) throw new HttpError(400, WRITER_MESSAGES.draftFirst);
  await requireApiKey(user.id);
  return startJob(ctx, 'writer.score', { app_id: app.id }, jobOptions(app));
}

// =============================================================================
// 4.7 Refinement
// =============================================================================

async function refineSectionRoute(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const body = await ctx.json();
  const instruction = requireString(body, 'instruction');
  const app = await loadApplication(user.id, ctx.params.appId);
  await loadWriterProfile(user.id);
  const sectionId = ctx.params.sectionId;
  const [spec, draft] = await Promise.all([getGrantSpec(user.id, app.grant_id), getSectionDraft(user.id, app.id, sectionId)]);
  if (!spec || !draft) throw new HttpError(404, WRITER_MESSAGES.sectionDraftNotFound);
  const section = spec.required_sections.find((item) => item.id === sectionId);
  if (!section) throw new HttpError(404, WRITER_MESSAGES.sectionNotInSpec);
  if (!draftFitsSection(draft, section)) throw new HttpError(409, replacedQuestionMessage(draft.title, section.title));
  await requireApiKey(user.id);
  // Drafting and refining write the same section records, so they never run at once.
  return startJob(ctx, 'writer.refine', { app_id: app.id, section_id: sectionId, instruction }, {
    ...jobOptions(app),
    exclusiveKey: sectionsJobKey(app.id),
  });
}

/**
 * Save the person's own edit of one section (no AI). The replaced text goes
 * into the section's history; counts, limits and banned phrases are checked
 * against the CURRENT requirements, exactly as after drafting.
 */
async function editSectionRoute(ctx: RequestContext): Promise<SectionDraft> {
  const user = await ctx.user();
  const body = await ctx.json();
  const raw = body.text;
  if (raw !== undefined && raw !== null && typeof raw !== 'string') throw new HttpError(422, 'Field "text" must be text.');
  const text = normalizeLineBreaks(typeof raw === 'string' ? raw : '');
  if (!text.trim()) throw new HttpError(400, WRITER_MESSAGES.sectionTextEmpty);
  const seen = optionalString(body, 'text_hash');
  const chars = countChars(text);
  if (chars > MAX_SECTION_CHARS) {
    throw new HttpError(
      400,
      `Section text is too long (${chars.toLocaleString('en-US')} characters). ` +
        `A section can hold at most ${MAX_SECTION_CHARS.toLocaleString('en-US')} characters.`,
    );
  }
  const app = await loadApplication(user.id, ctx.params.appId);
  const sectionId = ctx.params.sectionId;
  if (!(await getSectionDraft(user.id, app.id, sectionId))) throw new HttpError(404, WRITER_MESSAGES.sectionDraftNotFound);
  // A running draft or refine saves whole sections and would overwrite this edit (or this edit its result).
  // No `running` flag here: the website would wait for that job and show its result as if it were the edit.
  if (await findActiveJob(user.id, sectionsJobKey(app.id))) throw new HttpError(409, WRITER_MESSAGES.sectionsBusy);

  const [spec, profile] = await Promise.all([getGrantSpec(user.id, app.grant_id), getProfile(user.id)]);
  let changed = false as boolean;
  const saved = await updateSectionDraft(user.id, app.id, sectionId, (draft) => {
    // Saved from a page that never saw the text it would replace (another tab, or a redraft).
    if (seen !== null && seen !== textHash(draft.current_draft)) {
      throw new HttpError(409, `"${draft.title}" was changed somewhere else after this page showed it, so nothing was saved yet. The newer text is shown now, and anything you typed is still here. Compare the two, then save again.`);
    }
    changed = normalizeLineBreaks(draft.current_draft) !== text;
    return changed ? applyHandEdit(draft, text, limitsFor(draft, spec), profile) : undefined;
  });
  if (!saved) throw new HttpError(404, WRITER_MESSAGES.sectionDraftNotFound);
  if (!changed) return liveSection(user.id, app, saved); // the same text: nothing to save
  await touchApplication(user.id, app.id);
  logger.info('writer_section_edited', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    section_id: saved.section_id,
    words: saved.word_count,
    over_limit: saved.over_limit,
    banned_hits: saved.banned_phrase_hits.length,
  });
  return liveSection(user.id, app, saved);
}

// =============================================================================
// 4.8 Export (GATE 2: explicit human action; nothing auto-submitted)
// =============================================================================

async function exportApplication(ctx: RequestContext): Promise<Response> {
  const user = await ctx.user();
  const body = await ctx.json();
  const format = exportFormat(body.format);
  const kind = exportKind(body.kind);
  const app = await loadApplication(user.id, ctx.params.appId);
  const data = await loadPackage(user.id, app, todayIso());
  // Only sections the CURRENT requirements ask for are exported (re-analyzing
  // the grant can drop or add sections). Undrafted ones get a visible placeholder.
  // Limits, banned phrases and claims were all re-checked just now (never trust a stale flag).
  const { spec, current: checkedDrafts, stale, missing } = data;
  if (!spec || !checkedDrafts.length) throw new HttpError(400, WRITER_MESSAGES.nothingToExport);
  const preflight = buildPreflight(data);
  if (kind === 'submission' && !preflight.ready) {
    logger.info('submission_package_refused', { correlation_id: app.correlation_id, app_id: app.id, failed: preflight.checks.filter((item) => !item.passed).map((item) => item.id) });
    throw new HttpError(409, refusal(preflight));
  }

  // Hard rule: never export over-limit content. Say by how much, and both ways to fix it.
  const overLimit = checkedDrafts.filter((draft) => draft.over_limit);
  if (overLimit.length) {
    const them = overLimit.length === 1 ? 'it' : 'them';
    throw new HttpError(
      409,
      `Cannot export: section(s) over their hard limit: ${overLimit.map((draft) => overLimitLabel(draft, limitsFor(draft, spec))).join(', ')}. ` +
        `Refine ${them} (for example "tighten to the limit") or edit ${them} by hand first.`,
    );
  }
  // Hard rule: no banned phrases. Name each phrase so the person can find it.
  const dirty = checkedDrafts.filter((draft) => draft.banned_phrase_hits.length);
  if (dirty.length) {
    const one = dirty.length === 1;
    throw new HttpError(
      409,
      `Cannot export: banned phrases remain in: ${dirty
        .map((draft) => `${draft.title} (${draft.banned_phrase_hits.map((phrase) => `"${phrase}"`).join(', ')})`)
        .join(', ')}. ` +
        `Refine ${one ? 'that section' : 'those sections'} (for example "remove these phrases") or edit ${one ? 'it' : 'them'} by hand first.`,
    );
  }

  const placeholders: SectionDraft[] = missing.map((section) => ({
    id: `missing_${section.id}`,
    application_id: app.id,
    section_id: section.id,
    title: section.title,
    current_draft: '[NOT DRAFTED YET: draft this section in GrantFinder before you submit.]',
    versions: [],
    claims: [],
    word_count: 0,
    char_count: 0,
    over_limit: false,
    banned_phrase_hits: [],
    compliance_notes: ['Not drafted yet'],
  }));
  const drafts = orderDrafts([...checkedDrafts, ...placeholders], spec);

  const unfinished = kind === 'draft' ? unfinishedList(preflight) : [];
  const file = await buildExport(format, kind, app, spec, drafts, { unfinished, budget: data.budget, attachments: data.attachments });
  // A working draft changes nothing. The checked package moves the application to "Ready to submit".
  if (kind === 'submission') await touchApplication(user.id, app.id, { status: 'export', package_exported_at: new Date().toISOString() });
  // [NEEDS INPUT ...] placeholders never block an export, but the person is told where they are.
  const withPlaceholders = checkedDrafts
    .map((draft) => ({ title: draft.title, count: findPlaceholders(draft.current_draft).length }))
    .filter((item) => item.count > 0);
  const placeholderTotal = withPlaceholders.reduce((sum, item) => sum + item.count, 0);
  const notices = [
    missing.length ? `Not drafted yet (marked in the file): ${missing.map((section) => section.title).join(', ')}.` : '',
    stale.length ? `Left out because the current requirements no longer ask for them: ${stale.map((draft) => draft.title).join(', ')}.` : '',
    placeholderTotal
      ? `Still in the file: ${placeholderTotal} [NEEDS INPUT] placeholder(s), in ${withPlaceholders
          .map((item) => `${item.title} (${item.count})`)
          .join(', ')}. Fill them in before you submit.`
      : '',
  ].filter(Boolean);
  logger.info('application_exported', {
    correlation_id: app.correlation_id,
    app_id: app.id,
    format,
    kind,
    unfinished: unfinished.length,
    file: file.filename,
    missing_sections: missing.length,
    stale_sections: stale.length,
    placeholders: placeholderTotal,
  });
  const response = fileResponse(file.body, file.filename, file.contentType);
  if (notices.length) response.headers.set('x-grantfinder-notice', encodeURIComponent(notices.join(' ')));
  return response;
}

// =============================================================================
// Section 8: Debug bundle and recent AI calls
// =============================================================================

const pyBool = (value: boolean) => (value ? 'True' : 'False');
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|');

function describeJob(job: Job): string[] {
  const ms = job.started_at && job.finished_at ? Date.parse(job.finished_at) - Date.parse(job.started_at) : null;
  const lines = [
    `- ${job.created_at} \`${job.kind}\` ${job.status.toUpperCase()}${ms !== null ? ` in ${(ms / 1000).toFixed(1)}s` : ''} ` +
      `(job \`${job.id}\`, ${job.ai_calls.length} AI call(s))${job.progress ? ` | last status: ${job.progress}` : ''}`,
  ];
  if (job.error) lines.push(`  - Error shown (HTTP ${job.error.status}): ${job.error.detail}`);
  if (job.error_debug) {
    lines.push('  - Internal error:', '    ```', ...job.error_debug.replace(/```/g, "'''").split('\n').map((line) => `    ${line}`), '    ```');
  }
  for (const note of job.notes.slice(-20)) lines.push(`  - ${note}`);
  return lines;
}

/** The funder record in one line: sizes and counts only (never the notes themselves). */
function describeFunder(funder: FunderRecord | null): string {
  if (!funder) return 'none';
  const profile = funder.profile;
  const comparables = profile?.comparable_grants ?? [];
  return (
    `notes ${funder.notes_text.length} chars, ${funder.source_files.length} file(s), ` +
    `web research ${funder.research_notes.length} chars (${funder.research_sources.length} source URLs), ` +
    (profile
      ? `profile yes (${comparables.length} comparable grant(s), ${comparables.filter((grantMade) => grantMade.verified).length} found in the material, ` +
        `ask ${profile.ask_recommendation ? 'suggested' : 'none'})${funderProfileOutdated(funder) ? ' OUT OF DATE' : ''}`
      : 'profile not built')
  );
}

/** One paste-ready markdown bundle: correlation id, state, AI call timeline with costs, steps, errors. No names, keys or private words. */
async function debugBundle(ctx: RequestContext): Promise<{ bundle_markdown: string }> {
  const user = await ctx.user();
  const app = await loadApplication(user.id, ctx.params.appId);
  const [jobs, spec, analysis, gaps, intake, stored, scorecard, profile, funder] = await Promise.all([
    listJobs(user.id, 200),
    getGrantSpec(user.id, app.grant_id),
    getFitAnalysis(user.id, app.id),
    getGaps(user.id, app.id),
    getIntakeRequests(user.id, app.id),
    listSectionDrafts(user.id, app.id),
    getScorecard(user.id, app.id),
    getProfile(user.id),
    getFunderRecord(user.id, app.grant_id),
  ]);
  const appJobs = jobs.filter((job) => job.application_id === app.id).reverse(); // oldest first
  const calls: AICallLog[] = appJobs.flatMap((job) => job.ai_calls).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  // The same live flags the writer page shows.
  const drafts = liveSections(stored, spec, profile, await loadEvidence(user.id, app.id, profile, gaps));
  const limits = new Map((spec?.required_sections ?? []).map((section) => [section.id, section]));
  const statusCounts = Array.from(new Set(gaps.map((gap) => gap.status)))
    .map((status) => `${status} ${gaps.filter((gap) => gap.status === status).length}`)
    .join(', ');

  const lines = [
    '# GrantFinder Debug Bundle',
    `- **Correlation ID:** ${app.correlation_id}`,
    `- **Application:** ${app.id} - ${app.grant_name} (${app.funder})`,
    `- **Status:** ${app.status} | strategy_confirmed=${pyBool(app.strategy_confirmed)} | urgent=${pyBool(app.urgent)}`,
    `- **Created:** ${app.created_at} | Updated: ${app.updated_at}`,
    `- **Model:** ${calls.length ? calls[calls.length - 1].model : 'n/a'}`,
    `- **Deadline:** ${app.deadline || 'n/a'} | Bundle generated: ${new Date().toISOString()}`,
    '',
    '## State summary',
    `- Grant spec: ${
      spec
        ? `yes (${spec.required_sections.length} sections, rubric ${spec.rubric_source}, ` +
          `guidelines ${spec.guidelines_text ? `${spec.guidelines_text.length} chars` : 'none'})`
        : 'MISSING'
    }`,
    `- Funder history: ${describeFunder(funder)}${funderNewerThanFit(funder, analysis) ? ' | profile is newer than the fit analysis' : ''}`,
    `- Fit analysis: ${analysis ? 'yes' : 'MISSING'}`,
    `- Gaps: ${gaps.length} (${gaps.filter((gap) => gap.severity === 'high').length} high)${statusCounts ? ` [${statusCounts}]` : ''}`,
    `- Intake requests: ${intake.length}`,
    `- Sections drafted: ${drafts.length} (${drafts.filter((d) => d.over_limit).length} over limit, ` +
      `${drafts.filter((d) => d.banned_phrase_hits.length).length} with banned phrases)`,
    ...drafts.map((d) => {
      const section = limits.get(d.section_id);
      const limit = section?.word_limit ? `limit ${section.word_limit} words` : section?.char_limit ? `limit ${section.char_limit} chars` : 'no limit';
      return (
        `  - ${d.section_id} ${d.title}: ${d.word_count} words / ${d.char_count} chars (${limit})` +
        `${d.over_limit ? ' OVER LIMIT' : ''}${d.banned_phrase_hits.length ? ` banned: ${d.banned_phrase_hits.join(', ')}` : ''}` +
        ` | ${d.claims.filter((c) => c.flagged).length} unsupported claim(s), ${d.claim_check?.uncovered.length ?? 0} number(s) with no claim | ${findPlaceholders(d.current_draft).length} [NEEDS INPUT]` +
        ` | ${d.versions.length} earlier version(s)`
      );
    }),
    `- Scorecard: ${scorecard ? 'yes' : 'no'}`,
    '',
    '## AI call timeline',
    '| time | stage | prompt | in_tok | out_tok | ms | $est | status |',
    '|---|---|---|---|---|---|---|---|',
  ];
  let totalCost = 0;
  for (const c of calls) {
    totalCost += c.cost_estimate_usd;
    lines.push(
      `| ${c.timestamp.slice(11, 19)} | ${c.stage} | ${c.prompt_id} | ${c.input_tokens} | ${c.output_tokens} | ${c.latency_ms} ` +
        `| ${c.cost_estimate_usd.toFixed(4)} | ${c.status}${c.error ? ` - ${cell(c.error.slice(0, 80))}` : ''} |`,
    );
  }
  lines.push('', `**Total estimated AI cost for this application: $${totalCost.toFixed(4)}**`);

  lines.push('', '## Steps (background jobs, oldest first)');
  if (!appJobs.length) lines.push('_No steps yet._');
  for (const job of appJobs) lines.push(...describeJob(job));

  const errorCalls = calls.filter((c) => c.status === 'error');
  const failedJobs = appJobs.filter((job) => job.status === 'failed');
  if (errorCalls.length || failedJobs.length) {
    lines.push('', '## Errors');
    for (const c of errorCalls) lines.push(`- [${c.timestamp}] ${c.stage}/${c.prompt_id}: ${c.error}`);
    for (const job of failedJobs) {
      lines.push(`- [${job.finished_at || job.updated_at}] step ${job.kind} (${job.id}): HTTP ${job.error?.status ?? '?'} ${job.error?.detail ?? ''}`);
    }
  }
  // A failed step's message can quote this application's own words.
  const terms = await privateTerms(user);
  const [budget, attachments] = await Promise.all([getBudget(user.id, app.id), getAttachments(user.id, app.id)]);
  terms.content.push(
    ...[
      app.strategy, analysis?.recommended_strategy, app.submission?.receipt, funder?.notes_text,
      ...gaps.flatMap((gap) => [gap.description, gap.answer]),
      ...intake.flatMap((request) => [request.framing, request.response, request.email_packet]),
      ...drafts.flatMap((draft) => [draft.current_draft, ...draft.claims.map((claim) => claim.claim)]),
      ...(budget?.lines ?? []).flatMap((line) => [line.description, line.note]),
      ...(attachments?.items ?? []).flatMap((item) => [item.location, item.note]),
    ].filter((words): words is string => Boolean(words?.trim())),
  );
  return { bundle_markdown: redactReport(lines.join('\n'), terms) };
}

/** In-app log surface: this user's recent AI calls (newest first). */
async function recentAiLogs(ctx: RequestContext): Promise<AICallLog[]> {
  const user = await ctx.user();
  let limit = 50;
  const raw = ctx.query.get('limit');
  if (raw !== null && raw.trim() !== '') {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed)) throw new HttpError(422, 'Query parameter "limit" must be a whole number.');
    limit = clamp(parsed, 1, 500);
  }
  const jobs = await listJobs(user.id, 100);
  const calls = jobs.flatMap((job) => job.ai_calls);
  calls.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return calls.slice(0, limit);
}

export function registerWriterRoutes(router: Router): void {
  router.post('/api/writer/applications', createApplication);
  router.get('/api/writer/applications', listUserApplications);
  router.get('/api/writer/applications/:appId', getApplicationState);
  router.post('/api/writer/voice/analyze', analyzeVoiceRoute);
  router.post('/api/writer/applications/:appId/grant-spec', enrichGrantSpecRoute);
  router.post('/api/writer/applications/:appId/grant-spec/upload', enrichGrantSpecUploadRoute);
  router.post('/api/writer/applications/:appId/funder-profile', funderProfileRoute);
  router.post('/api/writer/applications/:appId/funder-profile/upload', funderUploadRoute);
  router.delete('/api/writer/applications/:appId/funder-profile/files/:name', removeFunderFileRoute);
  router.post('/api/writer/applications/:appId/analyze', analyzeFitRoute);
  router.post('/api/writer/applications/:appId/confirm-strategy', confirmStrategy);
  router.post('/api/writer/applications/:appId/intake/generate', generateIntakeRoute);
  router.put('/api/writer/applications/:appId/intake/:requestId/answer', recordIntakeAnswer);
  router.put('/api/writer/applications/:appId/gaps/:gapId/waive', waiveGap);
  router.post('/api/writer/applications/:appId/draft', draftSectionsRoute);
  router.post('/api/writer/applications/:appId/score', scoreApplicationRoute);
  router.post('/api/writer/applications/:appId/sections/:sectionId/refine', refineSectionRoute);
  router.put('/api/writer/applications/:appId/sections/:sectionId', editSectionRoute);
  router.post('/api/writer/applications/:appId/export', exportApplication);
  router.get('/api/writer/applications/:appId/debug-bundle', debugBundle);
  router.get('/api/writer/logs/recent', recentAiLogs);
  registerSubmissionRoutes(router);
}
