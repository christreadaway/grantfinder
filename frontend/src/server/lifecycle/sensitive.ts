/**
 * Numbers that never belong in a grant record: Social Security numbers, tax ids (EINs) and bank
 * account or routing numbers. Records holding one are refused; letters have them blanked before
 * anything else reads the text.
 */
import { HttpError } from '../errors';

interface Pattern {
  what: string;
  regex: RegExp;
  /** False when the match is something harmless that only looks alike. */
  real?: (match: RegExpExecArray, text: string) => boolean;
}

const yearRange = (digits: string) => /^(?:19|20)\d{2}[ -](?:19|20)\d{2}$/.test(digits.trim());
/** "GL account 61002025": a ledger code, not a bank account. */
const ledger = (match: RegExpExecArray, text: string) =>
  /(?:\bgl|\bg\/l|ledger|expense|budget|quickbooks|cost)\s*$/i.test(text.slice(Math.max(0, match.index - 20), match.index));

// Bounded gaps ({0,4}) on purpose: open-ended ones take seconds on a long run of spaces.
const PATTERNS: Pattern[] = [
  { what: 'a Social Security number', regex: /(?<![\w-])\d{3}([- ])\d{2}\1\d{4}(?![\w-])/g },
  { what: 'a Social Security number', regex: /\b(?:ssn|social security(?: number| no\.?| #)?)\s{0,4}(?:is|:|#|=)?\s{0,4}\d(?:[ -]?\d){8}(?!\d)/gi },
  { what: 'a tax ID (EIN)', regex: /(?<![\w-])\d{2}-\d{7}(?![\w-])/g },
  { what: 'a tax ID (EIN)', regex: /\b(?:ein|fein|tin|tax ?(?:payer)? ?id(?:entification)?(?: number| no\.?| #)?)\s{0,4}(?:is|:|#|=)?\s{0,4}\d(?:[ -]?\d){8}(?!\d)/gi },
  { what: 'a bank routing number', regex: /\b(?:routing|aba|transit)(?: number| no\.?| num| #)?\s{0,4}(?:is|:|#|=)?\s{0,4}\d(?:[ -]?\d){8}(?!\d)/gi },
  {
    what: 'a bank account number',
    regex: /\b(?:bank|checking|savings)\s{1,4}(?:account|acct\.?|a\/c)(?:\s{0,4}(?:number|no\.?|num|#))?\s{0,4}(?:is|:|#|=|-)?\s{0,4}(\d(?:[ -]?\d){6,16})(?!\d)/gi,
    real: (match) => !yearRange(match[1]),
  },
  {
    what: 'a bank account number',
    regex: /\b(?:account|acct\.?|a\/c)(?:\s{0,4}(?:number|no\.?|num|#))?\s{0,4}(?:is|:|#|=)?\s{0,4}(\d(?: ?\d){7,16})(?!\d)/gi,
    real: (match, text) => !yearRange(match[1]) && !ledger(match, text),
  },
];

/** Full-width digits and typographic dashes read as plain ones. Same length in, same length out. */
const plain = (text: string) =>
  text.replace(/[\uff10-\uff19]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[\u2010-\u2015\u2212\uff0d]/g, '-').replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ');

function matches(text: string): Array<{ start: number; end: number; what: string }> {
  const source = plain(text);
  const found: Array<{ start: number; end: number; what: string }> = [];
  for (const { what, regex, real } of PATTERNS) {
    for (const match of source.matchAll(regex)) {
      if (!real || real(match as RegExpExecArray, source)) found.push({ start: match.index, end: match.index + match[0].length, what });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** "a tax ID (EIN)" when the text holds something that looks like one, else null. */
export function sensitiveNumber(text: string): string | null {
  return matches(text)[0]?.what ?? null;
}

export const REMOVED = '[number removed]';

/** The text with those numbers blanked, and how many were. */
export function blankSensitive(text: string): { text: string; removed: number } {
  let out = '';
  let at = 0;
  let removed = 0;
  for (const { start, end } of matches(text)) {
    if (start < at) continue;
    out += text.slice(at, start) + REMOVED;
    at = end;
    removed += 1;
  }
  return { text: out + text.slice(at), removed };
}

export function sensitiveMessage(field: string, what: string): string {
  const award = field === 'external_id' ? " If it really is the funder's award number, type it without the dashes." : '';
  return `"${field}" looks like it holds ${what}. GrantFinder doesn't keep those, so nothing was saved. Take the number out and save again.${award}`;
}

/** Throws a 422 naming the field when any text in the value (at any depth) holds one. */
export function refuseSensitive(value: unknown, field = 'record'): void {
  if (typeof value === 'string') {
    const what = sensitiveNumber(value);
    if (what) throw new HttpError(422, sensitiveMessage(field, what));
  } else if (Array.isArray(value)) {
    for (const item of value) refuseSensitive(item, field);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) refuseSensitive(item, key);
  }
}
