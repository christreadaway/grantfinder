/** Typed calls for the workspace screens. Contract: docs/lifecycle.md. */
import { api } from './api';
import type {
  Applicant, Award, AwardAmendment, AwardExpense, AwardPayment, AwardReport, AwardView, Correspondence, Project, Pursuit, Task,
} from '../server/lifecycle/types';
import type { OpportunitiesView, OrganizationView, ProjectTemplate, ProjectView, TodayView } from '../server/lifecycle/views';

export type * from '../server/lifecycle/types';
export type * from '../server/lifecycle/views';

const id = encodeURIComponent;
type Body<T> = Partial<Omit<T, 'id' | 'schema' | 'history' | 'created_at' | 'updated_at'>>;

function crud<T, View = T>(path: string) {
  return {
    list: () => api.request<{ items: View[] }>('GET', path).then((r) => r.items),
    create: (body: Body<T>) => api.request<View>('POST', path, body),
    update: (itemId: string, body: Body<T>) => api.request<View>('PUT', `${path}/${id(itemId)}`, body),
    remove: (itemId: string) => api.request<{ deleted: true }>('DELETE', `${path}/${id(itemId)}`),
  };
}

const awardPart = <T,>(part: string) => ({
  add: (awardId: string, body: Partial<T>) => api.request<AwardView>('POST', `/api/awards/${id(awardId)}/${part}`, body),
  update: (awardId: string, partId: string, body: Partial<T>) => api.request<AwardView>('PUT', `/api/awards/${id(awardId)}/${part}/${id(partId)}`, body),
  remove: (awardId: string, partId: string) => api.request<AwardView>('DELETE', `/api/awards/${id(awardId)}/${part}/${id(partId)}`),
});

export interface ImportPreview {
  rows: Array<{ row: number; title: string; funder: string; awarded_cents: number | null; status: string; problems: string[]; duplicate_of: string | null }>;
  ready: number;
  duplicates: number;
  problems: number;
}

export const workspace = {
  today: () => api.request<TodayView>('GET', '/api/workspace/today'),
  organization: {
    get: () => api.request<OrganizationView>('GET', '/api/workspace/organization'),
    save: (body: Record<string, unknown>) => api.request<OrganizationView>('POST', '/api/workspace/organization', body),
    stTheresa: (taxConfirmed: boolean) => api.request<OrganizationView>('POST', '/api/workspace/organization/st-theresa', { tax_confirmed: taxConfirmed }),
  },
  opportunities: (projectId?: string) =>
    api.request<OpportunitiesView>('GET', `/api/workspace/opportunities${projectId ? `?project_id=${id(projectId)}` : ''}`),
  dismiss: (grantId: string, reason: string | null) => api.request<{ ok: true }>('POST', `/api/workspace/opportunities/${id(grantId)}/dismiss`, { reason }),
  undismiss: (grantId: string) => api.request<{ ok: true }>('DELETE', `/api/workspace/opportunities/${id(grantId)}/dismiss`),
  addOpportunity: (body: { grant_name: string; funder: string; url?: string; deadline?: string; amount?: string; description?: string }) =>
    api.request<{ grant_id: string; existing: boolean }>('POST', '/api/workspace/opportunities', body),
  applicants: crud<Applicant>('/api/workspace/applicants'),
  projects: crud<Project, ProjectView>('/api/workspace/projects'),
  projectTemplates: () => api.request<{ items: ProjectTemplate[] }>('GET', '/api/workspace/project-templates').then((r) => r.items),
  pursuits: crud<Pursuit>('/api/workspace/pursuits'),
  tasks: crud<Task>('/api/workspace/tasks'),
  /** A 413 means it is too large for one file: ask for each part instead (restore takes them in any order). */
  backup: (part?: 'setup' | 'workspace' | 'correspondence' | 'writer') =>
    api.request<Record<string, unknown>>('GET', `/api/workspace/backup${part ? `?part=${part}` : ''}`),
  restore: (backup: unknown, dryRun: boolean) =>
    api.request<{ dry_run: boolean; added: Record<string, number>; kept: Record<string, number>; problems: string[] }>('POST', '/api/workspace/restore', { backup, dry_run: dryRun }),
};

const mail = '/api/correspondence';
export const correspondence = {
  ...crud<Correspondence>(mail),
  get: (itemId: string) => api.request<Correspondence>('GET', `${mail}/${id(itemId)}`),
  attach: (itemId: string, file: File) => api.uploadTo<Correspondence>(`${mail}/${id(itemId)}/attachments`, file),
  /** AI: category, due date, questions and obligations, each with its quote. */
  extract: (itemId: string) => api.request<Correspondence>('POST', `${mail}/${id(itemId)}/extract`),
  /** AI: a reply grounded in the record. */
  draft: (itemId: string, instruction?: string) => api.request<Correspondence>('POST', `${mail}/${id(itemId)}/draft`, { instruction: instruction || null }),
  /** Save a hand-written draft, or edits to one (which clears its approval). */
  saveDraft: (itemId: string, body: { draft_id?: string; body: string; version?: number }) => api.request<Correspondence>('POST', `${mail}/${id(itemId)}/drafts`, body),
  confirmClaim: (itemId: string, draftId: string, claimId: string, confirmed: boolean) =>
    api.request<Correspondence>('PUT', `${mail}/${id(itemId)}/drafts/${id(draftId)}/claims/${id(claimId)}`, { confirmed }),
  /** Add a question or request by hand (also makes its task). A quote, when given, must be word for word from the message. */
  addItem: (itemId: string, body: { kind?: string; text: string; quote?: string; due_date?: string | null; owner_role?: string | null }) =>
    api.request<Correspondence>('POST', `${mail}/${id(itemId)}/items`, body),
  answer: (itemId: string, questionId: string, body: { answer?: string | null; status?: string; owner_role?: string | null; due_date?: string | null }) =>
    api.request<Correspondence>('PUT', `${mail}/${id(itemId)}/items/${id(questionId)}`, body),
  /** Send the `version` on screen so a draft edited in another tab is never approved unseen (409). */
  approve: (itemId: string, draftId: string, version?: number) =>
    api.request<Correspondence>('POST', `${mail}/${id(itemId)}/drafts/${id(draftId)}/approve`, { version }),
  /** Records that the person sent it themselves, outside GrantFinder. */
  markSent: (itemId: string, body: { sent_on: string; note?: string }) => api.request<Correspondence>('POST', `${mail}/${id(itemId)}/sent`, body),
};

const award = '/api/awards';
export const awards = {
  ...crud<Award, AwardView>(award),
  get: (awardId: string) => api.request<AwardView>('GET', `${award}/${id(awardId)}`),
  payments: awardPart<AwardPayment>('payments'),
  expenses: awardPart<AwardExpense>('expenses'),
  reports: awardPart<AwardReport>('reports'),
  amendments: awardPart<AwardAmendment>('amendments'),
  /** AI: read an award letter or agreement into proposed fields (nothing is saved). */
  readLetter: (text: string) => api.request<{ proposed: Body<Award>; quotes: Record<string, string>; unclear: string[] }>('POST', `${award}/read-letter`, { text }),
  readLetterFile: (file: File) => api.uploadTo<{ proposed: Body<Award>; quotes: Record<string, string>; unclear: string[] }>(`${award}/read-letter/upload`, file),
  importPreview: (file: File) => api.uploadTo<ImportPreview>(`${award}/import`, file, { dry_run: 'true' }),
  importCommit: (file: File) => api.uploadTo<ImportPreview & { added: number }>(`${award}/import`, file, { dry_run: 'false' }),
  draftReport: (awardId: string, reportId: string) => api.request<AwardView>('POST', `${award}/${id(awardId)}/reports/${id(reportId)}/draft`),
  approveReport: (awardId: string, reportId: string) => api.request<AwardView>('POST', `${award}/${id(awardId)}/reports/${id(reportId)}/approve`),
  submitReport: (awardId: string, reportId: string, body: { submitted_on: string; receipt?: string }) =>
    api.request<AwardView>('POST', `${award}/${id(awardId)}/reports/${id(reportId)}/submitted`, body),
  close: (awardId: string, body: { closed_on: string; override_reason?: string }) => api.request<AwardView>('POST', `${award}/${id(awardId)}/close`, body),
  renew: (awardId: string) => api.request<AwardView>('POST', `${award}/${id(awardId)}/renew`),
};
