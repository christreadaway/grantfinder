/**
 * Building one grant record from loose data (the starter file, Grants.gov, Claude's answers):
 * ids, link cleaning, and the lenient value parsers. No storage here.
 */
import crypto from 'node:crypto';

import { deadlineValue, moneyText, parseGrantDetails, withDueAt } from '../grantDetails';
import { asStringList } from '../json';
import {
  GEO_QUALIFIED_VALUES,
  GRANT_CATEGORIES,
  GRANT_STATUSES,
  type GeoQualified,
  type Grant,
  type GrantCategory,
  type GrantStatus,
} from '../types';

/** grant_ + 12 hex characters, like the Python uuid4().hex[:12]. */
export function newGrantId(): string {
  return `grant_${crypto.randomBytes(6).toString('hex')}`;
}

export function newFoundationId(): string {
  return `foundation_${crypto.randomBytes(6).toString('hex')}`;
}

/** A loose model/JSON value as trimmed text ('' for missing or non-text values). */
export function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return '';
}

/**
 * Tags like ["facilities", "security"]. A comma-separated string becomes a list
 * (the Python list("a, b") turned a string into single characters).
 */
export function tagList(value: unknown): string[] {
  if (Array.isArray(value)) return asStringList(value).map((tag) => tag.trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(/[,;\n]/)
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Only http(s) links are kept; "kenedy.org/grants" gains https://. Anything
 * else (javascript:, data:, "See website") becomes '' so the website never
 * renders an unsafe or broken link, even if a web page tricked the model.
 */
export function cleanUrl(value: unknown): string {
  const text = textOf(value);
  if (!text) return '';
  const link = /^https?:\/\/\S+/i.exec(text);
  if (link) return link[0];
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return '';
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(text)) return `https://${text}`;
  return '';
}

// =============================================================================
// Value parsers (lenient, for seed data, Grants.gov and model output)
// =============================================================================

const CATEGORY_ALIASES: Record<string, GrantCategory> = {
  mixed_church_school: 'mixed',
  church_school: 'mixed',
  non_catholic_qualifying: 'non_catholic',
  secular: 'non_catholic',
  catholic_foundations: 'foundations',
  foundation: 'foundations',
  church: 'church_parish',
  parish: 'church_parish',
  school: 'catholic_school',
  catholic_schools: 'catholic_school',
};

/** Exact enum value first, then a forgiving match ("Catholic School"); else non_catholic, like the Python. */
export function parseCategory(value: unknown): GrantCategory {
  const text = textOf(value);
  if ((GRANT_CATEGORIES as string[]).includes(text)) return text as GrantCategory;
  const normalized = text.toLowerCase().replace(/[\s/-]+/g, '_');
  if ((GRANT_CATEGORIES as string[]).includes(normalized)) return normalized as GrantCategory;
  return CATEGORY_ALIASES[normalized] ?? 'non_catholic';
}

export function parseGeo(value: unknown): GeoQualified {
  const text = textOf(value);
  if (!text) return 'Check eligibility';
  if ((GEO_QUALIFIED_VALUES as string[]).includes(text)) return text as GeoQualified;
  const upper = text.toUpperCase();
  if (upper.includes('TX') || upper.includes('TEXAS')) return 'Yes - TX Only';
  if (['YES', 'Y', 'TRUE'].includes(upper)) return 'Yes';
  if (['NO', 'N', 'FALSE'].includes(upper)) return 'No';
  return 'Check eligibility';
}

export function parseStatus(value: unknown): GrantStatus {
  const text = textOf(value);
  if (!text) return 'Check deadline';
  if ((GRANT_STATUSES as string[]).includes(text)) return text as GrantStatus;
  const upper = text.toUpperCase();
  if (upper.includes('OPEN') || upper.includes('POSTED')) return 'OPEN';
  if (upper.includes('ROLL')) return 'Rolling';
  if (upper.includes('CLOSE')) return 'CLOSED';
  return 'Check deadline';
}

/** Eligibility notes may come back as a list; keep them as one readable string. */
function notesText(value: unknown): string | null {
  if (Array.isArray(value)) return asStringList(value).map((item) => item.trim()).filter(Boolean).join('; ') || null;
  return textOf(value) || null;
}

/** The grant's name: grant_name, or name/title when a model used those keys. */
export function grantNameOf(data: Record<string, unknown>): string {
  return textOf(data.grant_name) || textOf(data.name) || textOf(data.title);
}

/**
 * Build a Grant from a loose dict, tolerating missing fields. Null when it has no name.
 * A numeric amount becomes money (5000 -> "$5,000"); a deadline given as an Excel serial number
 * (46387) becomes its YYYY-MM-DD (a time of day in it goes into the deadline notes).
 */
export function makeGrant(
  userId: string,
  source: string,
  data: Record<string, unknown>,
  defaultCategory: GrantCategory = 'non_catholic',
): Grant | null {
  const name = grantNameOf(data);
  if (!name) return null;
  const due = deadlineValue(data.deadline);
  const details = parseGrantDetails(data);
  return {
    grant_name: name,
    deadline: due.deadline || 'Check website',
    amount: moneyText(data.amount) || 'Varies',
    funder: textOf(data.funder) || 'Unknown',
    description: textOf(data.description),
    contact: textOf(data.contact) || 'See website',
    url: cleanUrl(data.url),
    status: parseStatus(data.status),
    geo_qualified: parseGeo(data.geo_qualified),
    funder_stats: textOf(data.funder_stats) || null,
    category: parseCategory(textOf(data.category) || defaultCategory),
    source,
    eligibility_notes: notesText(data.eligibility_notes),
    funds_for: tagList(data.funds_for),
    ...details,
    deadline_notes: withDueAt(due.time, details.deadline_notes),
    id: newGrantId(),
    user_id: userId,
    created_at: new Date().toISOString(),
  };
}
