/**
 * /api/writer/applications/:appId, from draft to submission:
 *
 *   claims       a person's decision on each claim, and "Check claims again" (a job)
 *   budget       line items in whole cents; totals and checks come back worked out
 *   attachments  what to send, where each one is kept (no files are stored)
 *   preflight    every final check, with where to fix each one
 *   approval     a person's sign-off on exactly this version
 *   submission   what the person recorded after sending it themselves
 *
 * Nothing here ever contacts a funder.
 */
import { requireApiKey } from '../auth';
import { todayIso } from '../deadlines';
import { HttpError } from '../errors';
import { requireString, type RequestContext } from '../http';
import { findActiveJob, startJob } from '../jobs';
import { centsField } from '../lifecycle/money';
import { SAVED_ELSEWHERE } from '../lifecycle/repo';
import { logger } from '../log';
import { getProfile } from '../repo';
import type { Router } from '../router';
import { attachmentList, changeAttachment, isIsoDate, MAX_ATTACHMENTS } from '../services/attachments';
import { budgetView, emptyBudget, parseBudget } from '../services/budget';
import { decide, liveClaims, locateSentence, personClaim, reviewOf, sentencesOf, textHash } from '../services/claims';
import { evidenceMap } from '../services/facts';
import { buildPreflight, loadPackage, packageFingerprint, refusal } from '../services/submission';
import { loadApplication, loadWriterProfile, sectionsJobKey, liveApplication, WRITER_MESSAGES } from '../services/writer';
import { getBudget, getGrantSpec, getSectionDraft, touchApplication, updateAttachments, updateBudget, updateSectionDraft } from '../services/writerRepo';
import { liveSection, loadAttachments, loadEvidence } from '../services/writerState';
import type { Application, AttachmentItem, BudgetView, ClaimFlag, Preflight, SectionDraft } from '../types';

async function context(ctx: RequestContext): Promise<{ userId: string; app: Application }> {
  const user = await ctx.user();
  return { userId: user.id, app: await loadApplication(user.id, ctx.params.appId) };
}

function roleField(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(422, 'Field "role" must be text.');
  const role = value.replace(/\s+/g, ' ').trim();
  if (Array.from(role).length > 100) throw new HttpError(422, 'The role can be at most 100 characters.');
  return role || null;
}

// --- Claims ----------------------------------------------------------------

type Decision = 'confirmed' | 'wrong' | null;

function decisionField(value: unknown): Decision {
  if (value === 'confirmed' || value === 'wrong' || value === null) return value;
  throw new HttpError(422, 'Field "decision" must be "confirmed", "wrong", or null to undo.');
}

/** Change one section's claims in place. The text is never touched. */
async function changeClaims(
  ctx: RequestContext,
  what: string,
  change: (draft: SectionDraft, live: ClaimFlag[], evidence: ReturnType<typeof evidenceMap>) => SectionDraft,
): Promise<SectionDraft> {
  const { userId, app } = await context(ctx);
  const sectionId = ctx.params.sectionId;
  if (!(await getSectionDraft(userId, app.id, sectionId))) throw new HttpError(404, WRITER_MESSAGES.sectionDraftNotFound);
  if (await findActiveJob(userId, sectionsJobKey(app.id))) throw new HttpError(409, 'Claude is still working on this application\'s sections. Wait for it to finish, then try again.');
  const evidence = evidenceMap(await loadEvidence(userId, app.id, await getProfile(userId)));
  const saved = await updateSectionDraft(userId, app.id, sectionId, (draft) => change(draft, liveClaims([draft], evidence)[0].claims, evidence));
  if (!saved) throw new HttpError(404, WRITER_MESSAGES.sectionDraftNotFound);
  await touchApplication(userId, app.id);
  const section = await liveSection(userId, app, saved);
  logger.info(what, { correlation_id: app.correlation_id, app_id: app.id, section_id: sectionId, open: section.claim_check?.open ?? 0 });
  return section;
}

async function decideClaim(ctx: RequestContext): Promise<SectionDraft> {
  await context(ctx); // sign-in and ownership before anything else
  const body = await ctx.json();
  const decision = decisionField(body.decision);
  return changeClaims(ctx, 'claim_decided', (draft, live, evidence) => {
    const claim = live.find((item) => item.id === ctx.params.claimId);
    if (!claim) throw new HttpError(404, 'That claim is no longer on the list. Reload the page to see the current ones.');
    if (typeof body.sentence === 'string' && body.sentence !== claim.sentence) throw new HttpError(409, SAVED_ELSEWHERE);
    // A claim saved by an older version was never tied to a sentence: find it now.
    const sentences = sentencesOf(draft.current_draft);
    const sentence = claim.sentence ?? locateSentence(claim.claim, null, sentences);
    if (!sentence || !sentences.includes(sentence)) {
      throw new HttpError(409, 'The words this claim is about are not in the section any more. Use "Check claims again" to get a fresh list.');
    }
    return { ...draft, claims: live.map((item) => (item === claim ? decide({ ...claim, sentence }, decision, evidence) : keepStored(draft, item))) };
  });
}

/** Leave every other claim exactly as stored. */
function keepStored(draft: SectionDraft, live: ClaimFlag): ClaimFlag {
  return draft.claims.find((item) => item.id !== undefined && item.id === live.id) ?? draft.claims.find((item) => item.id === undefined && item.claim === live.claim) ?? live;
}

/** Confirm (or mark wrong) a sentence whose numbers no claim covers. */
async function decideSentence(ctx: RequestContext): Promise<SectionDraft> {
  await context(ctx); // sign-in and ownership before anything else
  const body = await ctx.json();
  const wanted = requireString(body, 'sentence').replace(/\s+/g, ' ').trim();
  const decision = decisionField(body.decision);
  if (!decision) throw new HttpError(422, 'Field "decision" must be "confirmed" or "wrong".');
  return changeClaims(ctx, 'sentence_decided', (draft) => {
    if (!sentencesOf(draft.current_draft).includes(wanted)) throw new HttpError(409, SAVED_ELSEWHERE);
    const others = (draft.claims ?? []).filter((claim) => !(claim.sentence === wanted && claim.claim === wanted));
    return { ...draft, claims: [...others, personClaim(wanted, decision)] };
  });
}

/** "I read this section against our facts": the claims list is current again. Claims still open stay open. */
async function markReviewed(ctx: RequestContext): Promise<SectionDraft> {
  await context(ctx); // sign-in and ownership before anything else
  const body = await ctx.json();
  const hash = requireString(body, 'text_hash');
  return changeClaims(ctx, 'section_claims_read', (draft, live) => {
    if (textHash(draft.current_draft) !== hash) throw new HttpError(409, SAVED_ELSEWHERE);
    const sentences = sentencesOf(draft.current_draft);
    // Claims about words that are gone have nothing left to check. Older ones get tied to their sentence.
    const claims = live
      .map((claim) => ({ ...claim, stale: false, sentence: claim.sentence ?? locateSentence(claim.claim, null, sentences) }))
      .filter((claim) => claim.sentence && sentences.includes(claim.sentence));
    return { ...draft, claims, claims_review: reviewOf(draft.current_draft, 'person') };
  });
}

async function checkClaimsRoute(ctx: RequestContext): Promise<Response> {
  const { userId, app } = await context(ctx);
  const sectionId = ctx.params.sectionId;
  if (!(await getSectionDraft(userId, app.id, sectionId))) throw new HttpError(404, WRITER_MESSAGES.sectionDraftNotFound);
  await loadWriterProfile(userId);
  await requireApiKey(userId);
  return startJob(ctx, 'writer.claims_check', { app_id: app.id, section_id: sectionId }, {
    applicationId: app.id,
    correlationId: app.correlation_id,
    exclusiveKey: sectionsJobKey(app.id),
  });
}

// --- Budget ----------------------------------------------------------------

async function readBudget(ctx: RequestContext): Promise<BudgetView> {
  const { userId, app } = await context(ctx);
  return budgetView((await getBudget(userId, app.id)) ?? emptyBudget(app.id));
}

async function saveBudget(ctx: RequestContext): Promise<BudgetView> {
  const { userId, app } = await context(ctx);
  const body = await ctx.json();
  if (typeof body.version !== 'number') throw new HttpError(422, 'Field "version" is required. Reload the page and try again.');
  parseBudget(body, app.id, 0); // refuse a bad body before looking at versions
  const saved = await updateBudget(userId, app.id, (current) => {
    const version = current?.version ?? 0;
    if (body.version !== version) throw new HttpError(409, 'A newer budget was saved somewhere else, so nothing was saved yet. What you typed is still here: choose which one to keep.');
    return parseBudget(body, app.id, version + 1);
  });
  await touchApplication(userId, app.id);
  const view = budgetView(saved);
  logger.info('application_budget_saved', { correlation_id: app.correlation_id, app_id: app.id, lines: view.lines.length, problems: view.problems.length });
  return view;
}

// --- Attachments -----------------------------------------------------------

async function attachmentsNow(userId: string, app: Application, saved?: AttachmentItem[]): Promise<{ items: AttachmentItem[] }> {
  return { items: await loadAttachments(userId, app, await getGrantSpec(userId, app.grant_id), saved) };
}

async function readAttachments(ctx: RequestContext) {
  const { userId, app } = await context(ctx);
  return attachmentsNow(userId, app);
}

async function writeAttachments(userId: string, app: Application, what: string, fn: (items: AttachmentItem[]) => AttachmentItem[]) {
  const saved = await updateAttachments(userId, app.id, (current) => ({ application_id: app.id, items: fn(current?.items ?? []), updated_at: new Date().toISOString() }));
  await touchApplication(userId, app.id);
  logger.info(what, { correlation_id: app.correlation_id, app_id: app.id, saved_items: saved.items.length });
  return attachmentsNow(userId, app, saved.items);
}

async function addAttachment(ctx: RequestContext) {
  const { userId, app } = await context(ctx);
  const body = await ctx.json();
  requireString(body, 'name');
  const blank: AttachmentItem = {
    id: `att_own_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`, name: '', source: 'added', status: 'needed', location: null, expires_on: null, note: null, no_longer_required: false, version: 0,
  };
  const item = changeAttachment(blank, body);
  const shown = await attachmentsNow(userId, app);
  if (shown.items.some((other) => other.name.toLowerCase() === item.name.toLowerCase())) throw new HttpError(409, `"${item.name}" is already on the list.`);
  return writeAttachments(userId, app, 'attachment_added', (items) => {
    if (items.length >= MAX_ATTACHMENTS) throw new HttpError(422, `An application can have at most ${MAX_ATTACHMENTS} attachments.`);
    if (items.some((other) => other.name.toLowerCase() === item.name.toLowerCase())) throw new HttpError(409, `"${item.name}" is already on the list.`);
    return [...items, item];
  });
}

async function saveAttachment(ctx: RequestContext) {
  const { userId, app } = await context(ctx);
  const body = await ctx.json();
  // From the merged list, so a requirement nobody has touched yet can be saved for the first time.
  const shown = (await attachmentsNow(userId, app)).items.find((item) => item.id === ctx.params.attachmentId);
  return writeAttachments(userId, app, 'attachment_updated', (items) => {
    const item = items.find((other) => other.id === ctx.params.attachmentId) ?? (shown?.version === 0 ? shown : undefined);
    if (!item) throw new HttpError(404, 'That attachment is not on the list any more. Reload the page.');
    if (body.version !== undefined && body.version !== item.version) throw new HttpError(409, `"${item.name}" was changed somewhere else, so nothing was saved yet. What you typed is still here: save again to replace the newer one.`);
    const next = changeAttachment(item, body);
    return items.some((other) => other.id === item.id) ? items.map((other) => (other.id === item.id ? next : other)) : [...items, next];
  });
}

async function removeAttachment(ctx: RequestContext) {
  const { userId, app } = await context(ctx);
  const spec = await getGrantSpec(userId, app.grant_id);
  return writeAttachments(userId, app, 'attachment_removed', (items) => {
    const item = attachmentList(spec, items).find((other) => other.id === ctx.params.attachmentId);
    if (!item) throw new HttpError(404, 'That attachment is not on the list any more. Reload the page.');
    if (item.source === 'requirements' && !item.no_longer_required) {
      throw new HttpError(400, 'The grant requirements ask for this document, so it stays on the list. Mark it "Does not apply" if you do not need it.');
    }
    return items.filter((other) => other.id !== item.id);
  });
}

// --- Final checks, approval, submission ------------------------------------

async function readPreflight(ctx: RequestContext): Promise<Preflight> {
  const { userId, app } = await context(ctx);
  return buildPreflight(await loadPackage(userId, app, todayIso()));
}

async function approve(ctx: RequestContext): Promise<Preflight> {
  const { userId, app } = await context(ctx);
  const body = await ctx.json();
  const role = roleField(body.role);
  const seen = requireString(body, 'fingerprint');
  const data = await loadPackage(userId, app, todayIso());
  const preflight = buildPreflight(data);
  if (preflight.fingerprint !== seen) throw new HttpError(409, 'The application changed since you opened these checks. Read the latest version, then approve it.');
  if (!preflight.can_approve) throw new HttpError(409, refusal(preflight));
  const approval = { approved_at: new Date().toISOString(), approved_by_role: role, fingerprint: packageFingerprint(data) };
  const updated = await touchApplication(userId, app.id, { approval });
  if (!updated) throw new HttpError(404, WRITER_MESSAGES.appNotFound);
  logger.info('application_approved', { correlation_id: app.correlation_id, app_id: app.id });
  return buildPreflight(await loadPackage(userId, await liveApplication(userId, updated), todayIso()));
}

async function withdrawApproval(ctx: RequestContext): Promise<Preflight> {
  const { userId, app } = await context(ctx);
  const updated = await touchApplication(userId, app.id, { approval: null });
  if (!updated) throw new HttpError(404, WRITER_MESSAGES.appNotFound);
  logger.info('application_approval_withdrawn', { correlation_id: app.correlation_id, app_id: app.id });
  return buildPreflight(await loadPackage(userId, await liveApplication(userId, updated), todayIso()));
}

async function recordSubmission(ctx: RequestContext): Promise<Application> {
  const { userId, app } = await context(ctx);
  const body = await ctx.json();
  if (!isIsoDate(body.submitted_on)) throw new HttpError(422, 'Enter the date you sent it.');
  if (body.submitted_on > todayIso()) throw new HttpError(422, 'The date you sent it can\'t be in the future. Record it after you send the application.');
  const receipt = body.receipt ?? null;
  if (receipt !== null && typeof receipt !== 'string') throw new HttpError(422, 'Field "receipt" must be text.');
  if (receipt && Array.from(receipt).length > 500) throw new HttpError(422, 'The receipt can be at most 500 characters.');
  const amount = centsField(body.amount_cents, 'amount_cents');
  const preflight = buildPreflight(await loadPackage(userId, app, todayIso()));
  const updated = await touchApplication(userId, app.id, {
    submission: {
      submitted_on: body.submitted_on,
      amount_cents: amount,
      receipt: receipt?.trim() || null,
      recorded_at: new Date().toISOString(),
      package_approved: preflight.approval?.current === true,
    },
  });
  if (!updated) throw new HttpError(404, WRITER_MESSAGES.appNotFound);
  logger.info('application_submission_recorded', { correlation_id: app.correlation_id, app_id: app.id, package_approved: updated.submission?.package_approved ?? false });
  return liveApplication(userId, updated);
}

/** Undo a submission recorded by mistake. */
async function clearSubmission(ctx: RequestContext): Promise<Application> {
  const { userId, app } = await context(ctx);
  const updated = await touchApplication(userId, app.id, { submission: null });
  if (!updated) throw new HttpError(404, WRITER_MESSAGES.appNotFound);
  logger.info('application_submission_cleared', { correlation_id: app.correlation_id, app_id: app.id });
  return liveApplication(userId, updated);
}

export function registerSubmissionRoutes(router: Router): void {
  const app = '/api/writer/applications/:appId';
  router.post(`${app}/sections/:sectionId/claims/check`, checkClaimsRoute);
  router.post(`${app}/sections/:sectionId/claims`, decideSentence);
  router.put(`${app}/sections/:sectionId/claims/:claimId`, decideClaim);
  router.put(`${app}/sections/:sectionId/claims-review`, markReviewed);
  router.get(`${app}/budget`, readBudget);
  router.put(`${app}/budget`, saveBudget);
  router.get(`${app}/attachments`, readAttachments);
  router.post(`${app}/attachments`, addAttachment);
  router.put(`${app}/attachments/:attachmentId`, saveAttachment);
  router.delete(`${app}/attachments/:attachmentId`, removeAttachment);
  router.get(`${app}/preflight`, readPreflight);
  router.post(`${app}/approval`, approve);
  router.delete(`${app}/approval`, withdrawApproval);
  router.post(`${app}/submission`, recordSubmission);
  router.delete(`${app}/submission`, clearSubmission);
}
