/** Plain names for a message's category, status and place in the inbox. */
import { type Correspondence, type CorrespondenceCategory, type CorrespondenceStatus } from '@/lib/workspaceApi';
import type { Tone } from '../ui';

export const CATEGORIES: Record<CorrespondenceCategory, string> = {
  inquiry: 'Inquiry',
  invitation: 'Invitation to apply',
  loi_feedback: 'Letter of inquiry feedback',
  clarification: 'Clarification request',
  budget_revision: 'Budget revision',
  interview_or_visit: 'Interview or site visit',
  award_notice: 'Award notice',
  denial: 'Denial',
  payment_issue: 'Payment issue',
  amendment: 'Amendment',
  progress_report: 'Progress report',
  final_report: 'Final report',
  renewal: 'Renewal',
  other: 'Other',
};

export const STATUSES: Record<CorrespondenceStatus, { label: string; tone: Tone }> = {
  new: { label: 'New', tone: 'caution' },
  triaged: { label: 'Reviewed', tone: 'muted' },
  draft: { label: 'Reply started', tone: 'muted' },
  awaiting_information: { label: 'Waiting on us', tone: 'caution' },
  approved: { label: 'Approved to send', tone: 'good' },
  sent: { label: 'Sent', tone: 'muted' },
  closed: { label: 'Closed', tone: 'muted' },
};

/** Status changes a person makes by hand (server/lifecycle/correspondence.ts has the last word). Approving and sending have their own steps. */
export const NEXT_STATUSES: Record<CorrespondenceStatus, CorrespondenceStatus[]> = {
  new: ['triaged', 'awaiting_information', 'closed'],
  triaged: ['new', 'draft', 'awaiting_information', 'closed'],
  draft: ['triaged', 'awaiting_information', 'closed'],
  awaiting_information: ['triaged', 'draft', 'closed'],
  approved: ['triaged', 'draft', 'awaiting_information', 'closed'],
  sent: ['closed'],
  closed: ['triaged', 'sent'],
};

export type Folder = 'reply' | 'waiting' | 'approved' | 'done';

export const FOLDERS: Array<{ id: Folder; title: string; intro: string; empty: string }> = [
  { id: 'reply', title: 'Needs a reply', intro: 'Read each one, answer its questions and draft a reply.', empty: 'Nothing needs a reply.' },
  { id: 'waiting', title: 'Waiting on us', intro: 'Someone here owes an answer before the reply can go out.', empty: 'Nobody here owes an answer.' },
  { id: 'approved', title: 'Approved to send', intro: 'Copy the reply, send it yourself, then record the date.', empty: 'No approved replies are waiting to be sent.' },
  { id: 'done', title: 'Sent and closed', intro: 'Finished. Kept for the record.', empty: 'Nothing has been sent or closed yet.' },
];

export function folderOf(message: Correspondence): Folder {
  if (message.status === 'sent' || message.status === 'closed') return 'done';
  if (message.status === 'approved') return 'approved';
  if (message.status === 'awaiting_information') return 'waiting';
  return 'reply';
}

export const openItems = (message: Correspondence) => message.items.filter((item) => item.status === 'open');

/** Soonest due first, undated last; then newest message first. */
export function byDue(a: Correspondence, b: Correspondence): number {
  if (a.response_due !== b.response_due) {
    if (!a.response_due) return 1;
    if (!b.response_due) return -1;
    return a.response_due.localeCompare(b.response_due);
  }
  return (b.message_date ?? b.created_at).localeCompare(a.message_date ?? a.created_at);
}

/** The next thing to do with this message, in one sentence. */
export function nextStep(message: Correspondence): string {
  const open = openItems(message).length;
  const draft = message.drafts.at(-1);
  if (message.status === 'closed') return 'Closed. Nothing left to do.';
  if (message.status === 'sent') return message.sent_on ? 'The reply was sent. Nothing left to do.' : 'Sent. Nothing left to do.';
  if (message.status === 'approved') return 'Copy the approved reply, send it yourself, then record the date you sent it.';
  if (open) return `Answer ${open === 1 ? 'the open question' : `the ${open} open questions`}, or mark ${open === 1 ? 'it' : 'any that do not apply'} as not needed.`;
  if (draft) return 'Read the draft, check its claims, then approve it.';
  return message.items.length ? 'Draft the reply.' : 'List what the funder is asking for, or go straight to writing the reply.';
}
