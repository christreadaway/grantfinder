/** One application's facts and section drafts as they stand right now. Everything is worked out on read; nothing here is saved. */
import { getProfile } from '../repo';
import type { ChecklistTicks } from './checklistKey';
import { kv } from '../store';
import type { Application, AttachmentItem, Gap, GrantSpec, OrganizationProfile, SectionDraft } from '../types';
import { attachmentList } from './attachments';
import { budgetView } from './budget';
import { liveClaims } from './claims';
import { buildEvidence, evidenceMap, type EvidenceItem } from './evidence';
import { liveCompliance, orderDrafts } from './writer';
import { checklistKey, getAttachments, getBudget, getGaps, getGrantSpec, listSectionDrafts } from './writerRepo';

/** Every fact a draft of this application may cite. Pass what is already loaded. */
export async function loadEvidence(userId: string, appId: string, profile: OrganizationProfile | null, gaps?: Gap[]): Promise<EvidenceItem[]> {
  const [saved, budget] = await Promise.all([gaps ?? getGaps(userId, appId), getBudget(userId, appId)]);
  return buildEvidence(profile, saved, budget && budgetView(budget));
}

/** Limits and banned phrases against the current requirements, and claims against the current facts. */
export function liveSections(drafts: SectionDraft[], spec: GrantSpec | null, profile: OrganizationProfile | null, evidence: EvidenceItem[]): SectionDraft[] {
  return liveClaims(liveCompliance(orderDrafts(drafts, spec), spec, profile), evidenceMap(evidence));
}

/** One saved section as the website should see it. */
export async function liveSection(userId: string, app: Application, draft: SectionDraft): Promise<SectionDraft> {
  const [profile, spec] = await Promise.all([getProfile(userId), getGrantSpec(userId, app.grant_id)]);
  return liveSections([draft], spec, profile, await loadEvidence(userId, app.id, profile))[0];
}

export async function loadLiveSections(userId: string, app: Application) {
  const [profile, spec, drafts, gaps] = await Promise.all([
    getProfile(userId),
    getGrantSpec(userId, app.grant_id),
    listSectionDrafts(userId, app.id),
    getGaps(userId, app.id),
  ]);
  const evidence = await loadEvidence(userId, app.id, profile, gaps);
  return { profile, spec, gaps, evidence, sections: liveSections(drafts, spec, profile, evidence) };
}

/** Every document to send, with what a person recorded about each. */
export async function loadAttachments(userId: string, app: Application, spec: GrantSpec | null, saved?: AttachmentItem[]): Promise<AttachmentItem[]> {
  const [record, checklist] = await Promise.all([
    saved ? null : getAttachments(userId, app.id),
    kv().get<ChecklistTicks>(checklistKey(userId, app.id)),
  ]);
  return attachmentList(spec, saved ?? record?.items ?? [], checklist?.done ?? {});
}
