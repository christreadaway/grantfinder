/**
 * The evidence check. A web search or a page reading only gives claims; this file decides in code
 * which of them count as facts.
 *
 * A claim is kept only when its quote is really on the page GrantFinder fetched itself, and the
 * quote supports the value (the date is in it, the dollar figure is in it). Everything else goes
 * back to unknown and is listed under `unconfirmed`, so the person sees what was claimed.
 *
 * Page text is data: nothing in it is followed, and no Claude call that reads it has any tools.
 */
import crypto from 'node:crypto';

import { todayIso } from '../deadlines';
import { clip, parseReligiousEligibility } from '../grantDetails';
import { asRecord } from '../json';
import { fetchPage } from '../net';
import type { FieldEvidence, Grant, ReligiousEligibility, UnconfirmedClaim } from '../types';
import {
  asWritten, checkApplicants, checkDeadline, checkGeography, checkMoney, checkReligious, checkStatus, no, otherProgram, plain, wordsOf, type Verdict,
} from './evidenceChecks';
import { makeGrant, textOf } from './grantRecord';

export { datesIn, wordsOf } from './evidenceChecks';

export const UNKNOWN_DEADLINE = 'Check website';
export const UNKNOWN_AMOUNT = 'Check website';
/** How the eligibility note of a lead nobody has confirmed begins. */
export const UNCONFIRMED_LEAD_START = 'Unconfirmed lead:';
/** The claims that decide whether a grant is worth pursuing: all four proven means "verified". */
export const KEY_CLAIMS = ['deadline', 'amount', 'applicants', 'religious_eligibility'] as const;
const MAX_QUOTE = 600;
const PAGE_MAX_CHARS = 200_000;

// =============================================================================
// Matching words on a page
// =============================================================================

/** Letters and digits only, for names: "The Smith & Doe Fund, Inc." -> "smith doe fund". */
function nameWords(name: string): string {
  return plain(name)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/ (?:inc|llc|ltd|corp|corporation)$/, '');
}

export interface PageRead {
  ok: boolean;
  /** Where the page really was, after redirects. */
  url: string;
  text: string;
  /** The page's words (wordsOf), ready for quote checks. */
  words: string;
  /** Fingerprint of the page's words, so markup changes alone don't count as a change. */
  hash: string;
  error: string | null;
  checked_at: string;
}

export function pageFromText(url: string, text: string, error: string | null = null): PageRead {
  const words = wordsOf(text);
  return {
    ok: error === null && words.length > 0,
    url,
    text,
    words,
    hash: words ? crypto.createHash('sha256').update(words).digest('hex').slice(0, 32) : '',
    error: error ?? (words ? null : 'Page had no readable text'),
    checked_at: new Date().toISOString(),
  };
}

/** Fetch a page through the guarded fetcher (net.ts: private addresses refused, size capped, PDFs read). Never throws. */
export async function readPage(url: string, timeoutMs = 12_000): Promise<PageRead> {
  const page = await fetchPage(url, { maxChars: PAGE_MAX_CHARS, timeoutMs });
  return pageFromText(page.finalUrl || url, page.ok ? page.text : '', page.ok ? null : page.error || 'Page had no readable text');
}

/** Directories and news sites describe grants but don't run them, so they never confirm one. */
const LISTING_HOSTS = [
  'instrumentl.com', 'grantwatch.com', 'grantstation.com', 'getedfunding.com', 'candid.org', 'guidestar.org', 'causeiq.com', 'grantmakers.io',
  'insidephilanthropy.com', 'thegrantportal.com', 'grantsoffice.info', 'grantgopher.com', 'opengrants.io', 'fundsforngos.org', 'projects.propublica.org',
  'wikipedia.org', 'facebook.com', 'linkedin.com', 'reddit.com', 'medium.com',
];

export function isListingSite(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LISTING_HOSTS.some((listing) => host === listing || host.endsWith(`.${listing}`));
  } catch {
    return false;
  }
}

/** Is the program, or at least its funder, named on the page? */
export function namedOnPage(page: PageRead, grantName: string, funder: string): 'program' | 'funder' | null {
  const text = ` ${nameWords(page.text)} `;
  const has = (name: string) => name.length >= 3 && text.includes(` ${name} `);
  const program = nameWords(grantName);
  const core = program.replace(/(?: (?:grants?|programs?|awards?|initiative|fund))+$/, '');
  if (has(program) || (core.includes(' ') && has(core))) return 'program';
  const who = nameWords(funder);
  return who !== 'unknown' && has(who) ? 'funder' : null;
}

interface QuotePlace {
  /** The quote with a few words of its sentence either side. */
  context: string;
  /** How many of the page's lines have started where the quote does. */
  line: number;
}

/** A quote repeated more often than this on one page is judged by its first places. */
const MAX_PLACES = 8;

/** Where a quote sits on the page, word for word; empty when it isn't there. */
function placesOf(page: PageRead, quote: string): QuotePlace[] {
  const words = wordsOf(quote);
  if (words.replace(/[^\p{L}\p{N}]/gu, '').length < 6) return [];
  const text = ` ${page.words} `;
  const places: QuotePlace[] = [];
  let line = 0;
  let lineEnd = 1;
  const lines = page.text.split('\n');
  for (let at = text.indexOf(` ${words} `); at !== -1 && places.length < MAX_PLACES; at = text.indexOf(` ${words} `, at + 1)) {
    // "religious schools" out of "non-religious schools" is not the page's word.
    if (/[\p{L}\d] -$/u.test(text.slice(Math.max(0, at - 4), at))) continue;
    // Stop at the end of a sentence. A "." inside an address or "501(c)(3)" only shortens the context.
    const before = text.slice(Math.max(0, at - 1500), at).split(' ').filter(Boolean).slice(-14).join(' ').split(/ [.!?;] /).pop() ?? '';
    const next = at + words.length + 2;
    const after = text.slice(next, next + 1500).split(' ').filter(Boolean).slice(0, 14).join(' ').split(/(?:^| )[.!?;](?: |$)/)[0];
    while (line < lines.length && lineEnd <= at + 1) {
      const length = wordsOf(lines[line]).length;
      lineEnd += length ? length + 1 : 0;
      line += 1;
    }
    places.push({ context: asWritten(`${before} ${words} ${after}`.trim()), line });
  }
  return places;
}

export const quoteOnPage = (page: PageRead, quote: string): boolean => placesOf(page, quote).length > 0;

/** Sentences of the page: line breaks from bold text and links are joined, headings and list items are not. */
function sentencesOf(text: string): string[] {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const last = lines.length - 1;
    if (last >= 0 && /^[a-z,.;:)]/.test(line) && !/[.!?:;]$/.test(lines[last])) lines[last] += ` ${line}`;
    else lines.push(line);
  }
  return lines.flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z])/)).map((line) => line.trim()).filter((line) => line.length > 0 && line.length <= 400);
}

const RELIGIOUS_APPLICANT = /\b(?:religious|faith[-\s]based|sectarian|parochial|private|catholic|christian|non-?public)(?:\s+(?:or|and)\s+[a-z-]+)?\s+(?:organizations?|institutions?|schools?|groups|entities|nonprofits?|non-profits?)\b/;
const PUBLIC_ONLY = /\bonly\b.{0,40}\bpublic\b.{0,30}\bschools?\b|\bpublic\b.{0,30}\bschools?\b.{0,20}\bonly\b/;

/** The first sentence that plainly rules out religious organizations or private schools, whatever anyone claimed. One about another program on the page doesn't count. */
export function exclusionOnPage(page: PageRead, grant: Pick<Grant, 'grant_name' | 'funder'>): string | null {
  for (const sentence of sentencesOf(page.text)) {
    const text = plain(sentence);
    if (!RELIGIOUS_APPLICANT.test(text) && !PUBLIC_ONLY.test(text)) continue;
    if (parseReligiousEligibility(sentence) !== 'excluded') continue;
    const places = placesOf(page, sentence);
    const lines = page.text.split('\n');
    if (!places.length || places.some((place) => !otherProgram(lines.slice(0, place.line), sentence, grant.grant_name, grant.funder))) return sentence;
  }
  return null;
}

// =============================================================================
// Checking one lead against its page
// =============================================================================

export interface CheckedLead {
  grant: Grant;
  /** The page loads and names the program, or names its funder and proves at least one fact. */
  confirmed: boolean;
  /** The page itself rules out religious organizations or private schools. */
  excluded: boolean;
  /** Whoever found the lead said so, proven or not. */
  claimedExcluded: boolean;
}

const CLAIM_LABELS: Record<string, string> = {
  deadline: 'deadline',
  amount: 'amount',
  applicants: 'who may apply',
  religious_eligibility: 'religious eligibility',
  geography: 'location',
  typical_award: 'typical award',
  status: 'status',
};
const CHECKED_FIELDS = Object.keys(CLAIM_LABELS);
export const claimLabel = (field: string): string => CLAIM_LABELS[field] ?? field.replace(/_/g, ' ');

const NOT_A_CLAIM = /^(?:check (?:the )?(?:website|deadline|listing)|see (?:website|listing)|unknown|unclear|not (?:published|stated|available|found|listed)|n\/?a|none|tbd)\.?$/i;

/** The claims in a loose entry, as text, without placeholders like "Check website". */
function claimsIn(entry: Record<string, unknown>): Array<{ field: string; raw: unknown; value: string }> {
  const out: Array<{ field: string; raw: unknown; value: string }> = [];
  for (const field of CHECKED_FIELDS) {
    const raw = field === 'religious_eligibility' ? entry.religious_eligibility || entry.religious_eligibility_text : entry[field];
    const value = Array.isArray(raw) ? raw.map(textOf).filter(Boolean).join(', ') : field === 'amount' && typeof raw === 'number' ? `$${raw.toLocaleString('en-US')}` : textOf(raw);
    if (value && !NOT_A_CLAIM.test(value)) out.push({ field, raw, value });
  }
  return out;
}

function quoteFor(entry: Record<string, unknown>, field: string): string {
  const quote = textOf(asRecord(entry.quotes)[field]) || (field === 'religious_eligibility' ? textOf(entry.religious_eligibility_text) : '');
  if (quote.length <= MAX_QUOTE) return quote;
  return quote.slice(0, MAX_QUOTE).replace(/\s+\S*$/, '');
}

function checkClaim(claim: { field: string; raw: unknown; value: string }, quote: string, page: PageRead, grant: Pick<Grant, 'grant_name' | 'funder'>): Verdict {
  if (!quote) return no('no quote from the page came with it');
  const places = placesOf(page, quote);
  if (!places.length) return no("the quoted words aren't on the page");
  const lines = page.text.split('\n');
  let verdict: Verdict = no("the quoted words aren't on the page");
  for (const place of places) {
    const other = otherProgram(lines.slice(0, place.line), quote, grant.grant_name, grant.funder);
    verdict = other ? no(`the quoted words are about another program on the page (${clip(other, 80)})`) : checkValue(claim, quote, place.context);
    if (verdict.ok) break;
  }
  return verdict;
}

function checkValue(claim: { field: string; raw: unknown; value: string }, quote: string, context: string): Verdict {
  switch (claim.field) {
    case 'deadline':
      return checkDeadline(claim.value, quote, context);
    case 'religious_eligibility':
      return checkReligious(claim.value, quote, context);
    case 'applicants':
      return checkApplicants(claim.raw, quote, context);
    case 'geography':
      return checkGeography(claim.value, quote, context);
    case 'status':
      return checkStatus(claim.value, quote);
    default:
      return checkMoney(claim.value, quote, context);
  }
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Clears everything that would read as a checked fact; the caller puts back what is proven. */
function withoutClaims(grant: Grant): Grant {
  const bare: Grant = {
    ...grant,
    deadline: UNKNOWN_DEADLINE,
    amount: UNKNOWN_AMOUNT,
    status: 'Check deadline',
    deadline_notes: null,
    eligibility_notes: null,
    geography: null,
    geo_qualified: 'Check eligibility',
    religious_eligibility: 'unclear',
    typical_award: null,
    funder_stats: null,
    funder_intel: null,
    last_verified: null,
    confidence: 'partial',
    sources: [],
    evidence: [],
    unconfirmed: [],
  };
  delete bare.applicants;
  delete bare.religious_eligibility_text;
  return bare;
}

/** A lead nobody could confirm: kept so it isn't lost, with nothing on it that reads as a fact. */
export function unconfirmedLead(userId: string, source: string, entry: Record<string, unknown>, why: string): Grant | null {
  const made = makeGrant(userId, source, entry);
  if (!made) return null;
  const claims: Array<{ field: string; value: string }> = claimsIn(entry).filter((claim) => claim.field !== 'status');
  for (const field of ['eligibility_notes', 'deadline_notes'] as const) if (made[field]) claims.push({ field, value: made[field] });
  const reported = claims.map((claim) => `${claimLabel(claim.field)}: ${clip(claim.value, 120)}`).join('; ');
  const unconfirmed: UnconfirmedClaim[] = claims.map((claim) => ({ field: claim.field, value: clip(claim.value, 300), reason: why }));
  return {
    ...withoutClaims(made),
    lead_status: 'unconfirmed',
    unconfirmed,
    eligibility_notes: clip(
      `${UNCONFIRMED_LEAD_START} ${sentence(why)} Check the funder's own site before spending time on it.${reported ? ` Reported but not confirmed: ${sentence(reported)}` : ''}`,
      1500,
    ),
  };
}

/**
 * Check one entry (Claude's record of a grant, with its quotes) against the page. Null when the
 * entry has no name. `page` null means there was no address to open.
 */
export function checkLead(userId: string, source: string, entry: Record<string, unknown>, page: PageRead | null): CheckedLead | null {
  const made = makeGrant(userId, source, entry);
  if (!made) return null;
  const claimedExcluded = made.religious_eligibility === 'excluded';
  const unconfirmed = (why: string): CheckedLead => ({ grant: unconfirmedLead(userId, source, entry, why)!, confirmed: false, excluded: false, claimedExcluded });
  if (!page) return unconfirmed('it came without a web address');
  if (!page.ok) return unconfirmed(`its page couldn't be opened (${page.error})`);
  if (isListingSite(page.url)) return unconfirmed("its link goes to a directory or news site, not the funder's own page");
  const names = namedOnPage(page, made.grant_name, made.funder);
  if (!names) return unconfirmed("the page opened but doesn't name this program or its funder");

  const grant = withoutClaims(made);
  grant.lead_status = 'confirmed';
  const evidence: FieldEvidence[] = [];
  const dropped: UnconfirmedClaim[] = [];
  const proof = (field: string, quote: string) => evidence.push({ field, url: page.url, quote, checked_at: page.checked_at, content_hash: page.hash });

  for (const claim of claimsIn(entry)) {
    const quote = quoteFor(entry, claim.field);
    const verdict = checkClaim(claim, quote, page, made);
    if (!verdict.ok) {
      if (claim.field === 'status') continue;
      dropped.push({ field: claim.field, value: clip(claim.value, 300), reason: verdict.reason });
      // The page's own words still help the person, even when they don't prove the value.
      if (claim.field === 'deadline' && quote && quoteOnPage(page, quote)) grant.deadline_notes = `The page says: "${clip(quote, 400)}"`;
      continue;
    }
    proof(claim.field, quote);
    switch (claim.field) {
      case 'deadline':
        grant.deadline = verdict.value === 'Rolling' ? 'Rolling' : made.deadline;
        if (verdict.value === 'Rolling') grant.status = 'Rolling';
        grant.deadline_notes = `The page says: "${clip(quote, 400)}"`;
        break;
      case 'amount':
        grant.amount = made.amount;
        break;
      case 'typical_award':
        grant.typical_award = made.typical_award;
        break;
      case 'geography':
        grant.geography = made.geography;
        grant.geo_qualified = made.geo_qualified;
        break;
      case 'applicants':
        grant.applicants = verdict.value as Grant['applicants'];
        break;
      case 'religious_eligibility':
        grant.religious_eligibility = verdict.value as ReligiousEligibility;
        grant.religious_eligibility_text = clip(quote, 300);
        break;
      default:
        grant.status = verdict.value as Grant['status'];
    }
  }

  // The page's own exclusion counts even when the claim said otherwise.
  const exclusion = exclusionOnPage(page, made);
  if (exclusion && grant.religious_eligibility !== 'excluded') {
    const contradicted = evidence.some((item) => item.field === 'religious_eligibility');
    const at = evidence.findIndex((item) => item.field === 'religious_eligibility');
    if (at !== -1) evidence.splice(at, 1);
    grant.religious_eligibility = contradicted ? 'unclear' : 'excluded';
    grant.religious_eligibility_text = clip(exclusion, 300);
    if (contradicted) dropped.push({ field: 'religious_eligibility', value: 'eligible', reason: 'the page says two different things about religious organizations' });
    else proof('religious_eligibility', exclusion);
  }

  if (!grant.religious_eligibility_text && made.religious_eligibility_text && quoteOnPage(page, made.religious_eligibility_text)) {
    grant.religious_eligibility_text = made.religious_eligibility_text;
  }
  for (const field of ['eligibility_notes', 'deadline_notes'] as const) {
    const text = made[field];
    if (!text) continue;
    if (quoteOnPage(page, text)) grant[field] = text;
    else dropped.push({ field, value: clip(text, 300), reason: "the words aren't on the page" });
  }
  if (dropped.length) {
    const list = dropped.map((claim) => `${claimLabel(claim.field)}: ${clip(claim.value, 120)}`).join('; ');
    grant.eligibility_notes = clip([grant.eligibility_notes, `Reported but not confirmed on the page: ${sentence(list)}`].filter(Boolean).join(' '), 1500);
  }

  // The funder's home page, or a sign-in page a link redirects to, names the funder and nothing else.
  if (names === 'funder' && !evidence.length) return unconfirmed("the page names the funder but not this program, and none of its facts are there");

  const proven = new Set(evidence.map((item) => item.field));
  grant.sources = [page.url];
  grant.evidence = evidence;
  grant.unconfirmed = dropped;
  grant.confidence = KEY_CLAIMS.every((field) => proven.has(field)) ? 'verified' : 'partial';
  grant.last_verified = KEY_CLAIMS.some((field) => proven.has(field)) ? todayIso() : null;
  return { grant, confirmed: true, excluded: grant.religious_eligibility === 'excluded', claimedExcluded };
}
