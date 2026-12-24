/**
 * The documents to send with an application: what the grant requirements ask for, plus what the
 * person adds. The app stores no files. It records each document's status, where it is kept and
 * when it expires.
 */
import crypto from 'node:crypto';

import { HttpError } from '../errors';
import { itemKey } from './checklistKey';
import type { AttachmentItem, AttachmentStatus, GrantSpec } from '../types';

export const MAX_ATTACHMENTS = 100;
const STATUSES: AttachmentStatus[] = ['needed', 'ready', 'not_applicable'];

/** The same requirement keeps its id when the requirements are read again. */
export function requirementId(name: string): string {
  const key = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return `att_${crypto.createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}

/**
 * The full list: requirements first, in their order, then what the person added, then saved work on
 * requirements that went away. `ticked` holds the checklist's own ticks from before this list existed.
 */
export function attachmentList(spec: GrantSpec | null, saved: AttachmentItem[], ticked: Record<string, boolean> = {}): AttachmentItem[] {
  const byId = new Map(saved.map((item) => [item.id, item]));
  const required = new Map<string, AttachmentItem>();
  for (const name of spec?.deliverables ?? []) {
    if (!name.trim()) continue;
    const id = requirementId(name);
    const known = byId.get(id);
    required.set(id, {
      ...(known ?? { status: ticked[itemKey('deliverable', name)] === true ? ('ready' as const) : ('needed' as const), location: null, expires_on: null, note: null, version: 0 }),
      id,
      name: name.trim(),
      source: 'requirements',
      no_longer_required: false,
    });
  }
  const others = saved.filter((item) => !required.has(item.id));
  return [
    ...required.values(),
    ...others.filter((item) => item.source === 'added'),
    ...others.filter((item) => item.source === 'requirements').map((item) => ({ ...item, no_longer_required: true })),
  ];
}

/** "2027-01-15" -> "January 15, 2027" */
export const longDate = (iso: string): string =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });

/** What still stops this document from going out, as one sentence; null when it is accounted for. */
export function attachmentProblem(item: AttachmentItem, today: string): string | null {
  if (item.no_longer_required || item.status === 'not_applicable') return null;
  if (item.status === 'needed') return `"${item.name}" is still needed.`;
  if (!item.location) return `"${item.name}" is marked ready but does not say where it is kept.`;
  if (item.expires_on && item.expires_on < today) return `"${item.name}" expired on ${longDate(item.expires_on)}. Get a current one.`;
  return null;
}

function text(body: Record<string, unknown>, field: string, label: string, max: number): string | null | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new HttpError(422, `${label} must be text.`);
  const clean = value.replace(/\s+/g, ' ').trim();
  if (Array.from(clean).length > max) throw new HttpError(422, `${label} can be at most ${max} characters.`);
  return clean || null;
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Apply the fields present in a request body. A requirement's name can't be changed. */
export function changeAttachment(item: AttachmentItem, body: Record<string, unknown>): AttachmentItem {
  const next = { ...item, version: item.version + 1 };
  const name = text(body, 'name', 'The name', 300);
  if (name !== undefined && item.source === 'added') {
    if (!name) throw new HttpError(422, 'Name the document, like "Letter of support".');
    next.name = name;
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status as AttachmentStatus)) throw new HttpError(422, `Field "status" must be one of: ${STATUSES.join(', ')}.`);
    next.status = body.status as AttachmentStatus;
  }
  if (body.expires_on !== undefined) {
    if (body.expires_on !== null && body.expires_on !== '' && !isIsoDate(body.expires_on)) throw new HttpError(422, 'Enter the expiry date as a real date.');
    next.expires_on = (body.expires_on as string) || null;
  }
  const location = text(body, 'location', 'Where it is kept', 500);
  if (location !== undefined) next.location = location;
  const note = text(body, 'note', 'The note', 500);
  if (note !== undefined) next.note = note;
  return next;
}
