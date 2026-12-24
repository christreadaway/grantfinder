/**
 * Storage for the GrantWriter's own artifacts.
 *
 * The writer never copies the shared grant record or org profile (repo.ts
 * owns those). Applications live at applications/{userId}/{appId} (repo.ts);
 * everything the writer produces lives here:
 *
 *   writer/{userId}/specs/{grantId}                     GrantSpec (enriches the grant record)
 *   writer/{userId}/apps/{appId}/fit                    FitAnalysis
 *   writer/{userId}/apps/{appId}/gaps                   Gap[]
 *   writer/{userId}/apps/{appId}/intake                 IntakeRequest[]
 *   writer/{userId}/apps/{appId}/sections/{sectionId}   SectionDraft (one key per section, so
 *                                                       parallel drafting saves each one at once)
 *   writer/{userId}/apps/{appId}/scorecard              Scorecard
 *   writer/{userId}/apps/{appId}/budget                 ApplicationBudget
 *   writer/{userId}/apps/{appId}/attachments            AttachmentsRecord
 *   writer/{userId}/funder/{grantId}                    FunderRecord (funder history: notes, files,
 *                                                       web research and the profile built from them;
 *                                                       shared by every application to that grant)
 *
 * Every read-modify-write goes through store.update() (compare-and-swap),
 * because routes and background jobs touch the same records concurrently.
 */
import { applicationKey } from '../repo';
import { getMany, keyPart, kv, update } from '../store';
import type { Application, ApplicationBudget, AttachmentsRecord, FitAnalysis, FunderRecord, Gap, GrantSpec, IntakeRequest, Scorecard, SectionDraft } from '../types';

const userBase = (userId: string) => `writer/${keyPart(userId)}`;
const appBase = (userId: string, appId: string) => `${userBase(userId)}/apps/${keyPart(appId)}`;

export const grantSpecKey = (userId: string, grantId: string) => `${userBase(userId)}/specs/${keyPart(grantId)}`;
export const fitAnalysisKey = (userId: string, appId: string) => `${appBase(userId, appId)}/fit`;
export const gapsKey = (userId: string, appId: string) => `${appBase(userId, appId)}/gaps`;
export const intakeKey = (userId: string, appId: string) => `${appBase(userId, appId)}/intake`;
export const sectionsPrefix = (userId: string, appId: string) => `${appBase(userId, appId)}/sections/`;
export const sectionDraftKey = (userId: string, appId: string, sectionId: string) =>
  `${sectionsPrefix(userId, appId)}${keyPart(sectionId)}`;
export const scorecardKey = (userId: string, appId: string) => `${appBase(userId, appId)}/scorecard`;
export const budgetKey = (userId: string, appId: string) => `${appBase(userId, appId)}/budget`;
export const attachmentsKey = (userId: string, appId: string) => `${appBase(userId, appId)}/attachments`;
/** The Application Checklist's ticks (routes/checklist.ts). */
export const checklistKey = (userId: string, appId: string) => `${userBase(userId)}/checklist/${keyPart(appId)}`;
export const funderKey = (userId: string, grantId: string) => `${userBase(userId)}/funder/${keyPart(grantId)}`;

// =============================================================================
// Applications (records live in repo.ts's layout; these are the writes)
// =============================================================================

/** Store a new application only if none exists under its id. False when one already does. */
export async function createApplicationIfNew(app: Application): Promise<boolean> {
  return kv().setIf(applicationKey(app.user_id, app.id), app, null);
}

/**
 * Merge changes into the application and bump updated_at (Python's _touch). Null when it is gone.
 * Every change to the package comes through here, so the status never overstates: work after the
 * final package was downloaded takes it back to review, and a recorded submission stays submitted.
 */
export async function touchApplication(
  userId: string,
  appId: string,
  changes: Partial<Application> = {},
): Promise<Application | null> {
  return update<Application>(applicationKey(userId, appId), (current) => {
    if (!current) return undefined;
    const next = { ...current, ...changes, updated_at: new Date().toISOString() };
    if (next.submission) next.status = 'submitted';
    else if (next.status === 'submitted' || (next.status === 'export' && changes.status === undefined)) next.status = 'review';
    return next;
  });
}

// =============================================================================
// Grant specs (keyed by grant, like the Python grant_specs_db, but per user)
// =============================================================================

export async function getGrantSpec(userId: string, grantId: string): Promise<GrantSpec | null> {
  return kv().get<GrantSpec>(grantSpecKey(userId, grantId));
}

export async function saveGrantSpec(userId: string, spec: GrantSpec): Promise<void> {
  await kv().set(grantSpecKey(userId, spec.grant_id), spec);
}

// =============================================================================
// Fit analysis and gaps
// =============================================================================

export async function getFitAnalysis(userId: string, appId: string): Promise<FitAnalysis | null> {
  return kv().get<FitAnalysis>(fitAnalysisKey(userId, appId));
}

export async function saveFitAnalysis(userId: string, analysis: FitAnalysis): Promise<void> {
  await kv().set(fitAnalysisKey(userId, analysis.application_id), analysis);
}

export async function getGaps(userId: string, appId: string): Promise<Gap[]> {
  return (await kv().get<Gap[]>(gapsKey(userId, appId))) ?? [];
}

/** Replace the whole gap list (a new fit analysis starts a fresh one, as in the Python). */
export async function saveGaps(userId: string, appId: string, gaps: Gap[]): Promise<void> {
  await kv().set(gapsKey(userId, appId), gaps);
}

/** Read-modify-write the gap list. `fn` returns the new list, or undefined to leave it unchanged. */
export async function updateGaps(userId: string, appId: string, fn: (gaps: Gap[]) => Gap[] | undefined): Promise<Gap[]> {
  const result = await update<Gap[]>(gapsKey(userId, appId), (current) => fn(current ?? []));
  return result ?? [];
}

// =============================================================================
// Stakeholder intake
// =============================================================================

export async function getIntakeRequests(userId: string, appId: string): Promise<IntakeRequest[]> {
  return (await kv().get<IntakeRequest[]>(intakeKey(userId, appId))) ?? [];
}

export async function updateIntakeRequests(
  userId: string,
  appId: string,
  fn: (requests: IntakeRequest[]) => IntakeRequest[] | undefined,
): Promise<IntakeRequest[]> {
  const result = await update<IntakeRequest[]>(intakeKey(userId, appId), (current) => fn(current ?? []));
  return result ?? [];
}

// =============================================================================
// Section drafts
// =============================================================================

export async function getSectionDraft(userId: string, appId: string, sectionId: string): Promise<SectionDraft | null> {
  return kv().get<SectionDraft>(sectionDraftKey(userId, appId, sectionId));
}

/** Every saved section draft for the application (storage order; callers sort by the spec). */
export async function listSectionDrafts(userId: string, appId: string): Promise<SectionDraft[]> {
  const keys = await kv().list(sectionsPrefix(userId, appId));
  return getMany<SectionDraft>(keys);
}

/** Save one section's draft (replaces that section's previous draft). */
export async function saveSectionDraft(userId: string, draft: SectionDraft): Promise<void> {
  await kv().set(sectionDraftKey(userId, draft.application_id, draft.section_id), draft);
}

/**
 * Read-modify-write one section's draft (compare-and-swap, so a save that
 * lands in between is never silently lost). `fn` gets a copy and returns the
 * new draft, or undefined to leave it unchanged. Returns the stored draft
 * afterwards (the unchanged one when `fn` returned undefined), or null when
 * the section has no draft.
 */
export async function updateSectionDraft(
  userId: string,
  appId: string,
  sectionId: string,
  fn: (draft: SectionDraft) => SectionDraft | undefined,
): Promise<SectionDraft | null> {
  return update<SectionDraft>(sectionDraftKey(userId, appId, sectionId), (current) => (current ? fn(current) : undefined));
}

/**
 * Like updateSectionDraft, but may also create the draft: `fn` gets what is
 * stored now (null when nothing is) and returns what to store, or undefined to
 * leave it. Background jobs save through this, so a hand edit that lands while
 * Claude is writing is seen (compare-and-swap) instead of silently overwritten.
 */
export async function writeSectionDraft(
  userId: string,
  appId: string,
  sectionId: string,
  fn: (current: SectionDraft | null) => SectionDraft | undefined,
): Promise<SectionDraft | null> {
  return update<SectionDraft>(sectionDraftKey(userId, appId, sectionId), fn);
}

// =============================================================================
// Scorecard (latest only)
// =============================================================================

export async function getScorecard(userId: string, appId: string): Promise<Scorecard | null> {
  return kv().get<Scorecard>(scorecardKey(userId, appId));
}

export async function saveScorecard(userId: string, scorecard: Scorecard): Promise<void> {
  await kv().set(scorecardKey(userId, scorecard.application_id), scorecard);
}

// =============================================================================
// Budget and attachments (one record each per application)
// =============================================================================

export async function getBudget(userId: string, appId: string): Promise<ApplicationBudget | null> {
  return kv().get<ApplicationBudget>(budgetKey(userId, appId));
}

export async function updateBudget(userId: string, appId: string, fn: (current: ApplicationBudget | null) => ApplicationBudget): Promise<ApplicationBudget> {
  return (await update<ApplicationBudget>(budgetKey(userId, appId), fn)) as ApplicationBudget;
}

export async function getAttachments(userId: string, appId: string): Promise<AttachmentsRecord | null> {
  return kv().get<AttachmentsRecord>(attachmentsKey(userId, appId));
}

export async function updateAttachments(userId: string, appId: string, fn: (current: AttachmentsRecord | null) => AttachmentsRecord): Promise<AttachmentsRecord> {
  return (await update<AttachmentsRecord>(attachmentsKey(userId, appId), fn)) as AttachmentsRecord;
}

// =============================================================================
// Funder history (one record per grant, shared by every application to it)
// =============================================================================

export async function getFunderRecord(userId: string, grantId: string): Promise<FunderRecord | null> {
  return kv().get<FunderRecord>(funderKey(userId, grantId));
}

/**
 * Read-modify-write the grant's funder record (compare-and-swap; may create
 * it). `fn` gets what is stored now (null when nothing is) and returns what to
 * store, or undefined to leave it. Returns the stored record afterwards.
 */
export async function updateFunderRecord(
  userId: string,
  grantId: string,
  fn: (current: FunderRecord | null) => FunderRecord | undefined,
): Promise<FunderRecord | null> {
  return update<FunderRecord>(funderKey(userId, grantId), fn);
}
