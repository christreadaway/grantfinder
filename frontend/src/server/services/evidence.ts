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

import { parseDate, todayIso } from '../deadlines';
import { clip, parseApplicants, parseReligiousEligibility } from '../grantDetails';
import { asRecord } from '../json';
import { fetchPage } from '../net';
import type { FieldEvidence, Grant, ReligiousEligibility, UnconfirmedClaim } from '../types';
import { makeGrant, textOf } from './grantRecord';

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

const plain = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-');

/**
 * Words, whole numbers ("5,000,000" is one) and punctuation, single-spaced. Compared this way,
 * line breaks and bold text inside a sentence don't matter, but "$5,000" never matches inside
 * "$5,000,000" and "eligible" never matches inside "ineligible".
 */
export function wordsOf(text: string): string {
  return (plain(text).match(/\d+(?:,\d{3})*(?:\.\d+)?|[\p{L}\p{M}]+|[^\s\p{L}\p{M}\d]/gu) ?? []).join(' ');
}

/** wordsOf() text put back close to how it was written ("don ' t" -> "don't"), so phrase rules can read it. */
const asWritten = (words: string) =>
  words.replace(/ ' (?=[a-z])/g, "'").replace(/ - /g, '-').replace(/ ([,.:;!?)])/g, '$1').replace(/([($]) /g, '$1');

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

/** Where a quote sits on the page, with a few words either side; null when it isn't there word for word. */
function locate(page: PageRead, quote: string): { context: string } | null {
  const words = wordsOf(quote);
  if (words.replace(/[^\p{L}\p{N}]/gu, '').length < 6) return null;
  const text = ` ${page.words} `;
  for (let at = text.indexOf(` ${words} `); at !== -1; at = text.indexOf(` ${words} `, at + 1)) {
    // "religious schools" out of "non-religious schools" is not the page's word.
    if (/[\p{L}\d] -$/u.test(text.slice(0, at))) continue;
    // Stop at the end of a sentence. A "." inside an address or "501(c)(3)" only shortens the context.
    const before = text.slice(0, at).split(' ').filter(Boolean).slice(-14).join(' ').split(/ [.!?;] /).pop() ?? '';
    const after = text.slice(at + words.length + 2).split(' ').filter(Boolean).slice(0, 14).join(' ').split(/(?:^| )[.!?;](?: |$)/)[0];
    return { context: asWritten(`${before} ${words} ${after}`.trim()) };
  }
  return null;
}

export const quoteOnPage = (page: PageRead, quote: string): boolean => locate(page, quote) !== null;

// =============================================================================
// Does the quote support the value?
// =============================================================================

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_FORMS = new RegExp(
  String.raw`\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}/\d{1,2}/\d{2,4}\b|\b${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\.?,?\s+\d{4}\b`,
  'gi',
);
const ROLLING = /\brolling\b|\byear[-\s]round\b|\bany\s+time\b|\banytime\b|\bongoing\b|\bcontinuous(?:ly)?\b|\bno\s+(?:set\s+|fixed\s+)?deadlines?\b|\bthroughout\s+the\s+year\b/i;
const EVERY_YEAR = /\bannual(?:ly)?\b|\b(?:each|every)\s+(?:calendar\s+|school\s+)?year\b|\byearly\b/i;
const DUE = /\bdue\b|\bdeadlines?\b|\bclos(?:e|es|ed|ing)\b|\bsubmit(?:ted)?\b|\bby\b|\buntil\b|\bthrough\b|\bbefore\b|\bno\s+later\b|\breceived\b|\bpostmarked\b|\bends?\b|\bresponsedate\b/i;

/** Every full date (with its year) written in the text, as YYYY-MM-DD. */
export function datesIn(text: string): string[] {
  return Array.from(plain(text).matchAll(DATE_FORMS), (match) => parseDate(match[0])).filter((date): date is string => date !== null);
}

/** Dollar figures in the text: "$25,000", "$25K", "1.5 million". */
function moneyIn(text: string): number[] {
  return Array.from(plain(text).matchAll(/\$?\s?(\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|m|thousand|million|billion)?\b/g), (match) => {
    const scale = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, billion: 1e9 }[match[2] as 'k'] ?? 1;
    return Math.round(Number(match[1].replace(/,/g, '')) * scale * 100);
  });
}

type Verdict = { ok: true; value: unknown } | { ok: false; reason: string };
const no = (reason: string): Verdict => ({ ok: false, reason });

function checkDeadline(value: string, quote: string, context: string): Verdict {
  if (/rolling/i.test(value)) return ROLLING.test(plain(quote)) ? { ok: true, value: 'Rolling' } : no("the quoted words don't say applications are taken all year");
  const annual = /^annual(?:ly)?\s*[:,-]?\s*([a-z]+)\.?\s+(\d{1,2})$/i.exec(value);
  if (annual) {
    const day = new RegExp(String.raw`\b${annual[1].slice(0, 3)}[a-z]*\.?\s+${annual[2]}(?:st|nd|rd|th)?\b`, 'i');
    if (!day.test(plain(quote))) return no("the date isn't in the quoted words");
    return EVERY_YEAR.test(plain(quote)) ? { ok: true, value } : no("the page gives the date but doesn't say it repeats every year");
  }
  const date = parseDate(value);
  if (!date) return no("it isn't a date GrantFinder can check");
  if (!datesIn(quote).includes(date)) return no("the full date, with its year, isn't in the quoted words");
  return DUE.test(plain(context)) ? { ok: true, value } : no("the quoted words don't say this date is a deadline");
}

function checkMoney(value: string, quote: string): Verdict {
  const wanted = moneyIn(value);
  if (!wanted.length) {
    const words = wordsOf(value);
    if (/^var(?:y|ies)/.test(words)) return /\bvar(?:y|ies)\b/.test(plain(quote)) ? { ok: true, value } : no("the quoted words don't say the amount varies");
    return ` ${wordsOf(quote)} `.includes(` ${words} `) ? { ok: true, value } : no("the amount isn't in the quoted words");
  }
  const given = moneyIn(quote);
  if (!/\$|\bdollars?\b|\busd\b/.test(plain(quote))) return no("the quoted words don't give a dollar amount");
  return wanted.every((amount) => given.includes(amount)) ? { ok: true, value } : no("the amount isn't in the quoted words");
}

const RELIGIOUS_WORDS = /\b(?:religious|faith[-\s]based|sectarian|parochial|catholic|christian|private|non-?public|church(?:es)?|parish(?:es)?|dioces(?:e|es|an)|houses?\s+of\s+worship|congregations?)\b/;
const NEGATIVE = /\bnot\b|n't\b|\bno\b|\bnever\b|\bcannot\b|\bexcept\b|\bexclud|\bineligible\b|\bunless\b|\bonly\b/;

function checkReligious(value: string, quote: string, context: string): Verdict {
  const claimed = parseReligiousEligibility(value);
  const says = parseReligiousEligibility(quote);
  const around = parseReligiousEligibility(context);
  const mentions = RELIGIOUS_WORDS.test(plain(quote));
  if (says === 'excluded' && (mentions || /\bpublic\b/.test(plain(quote)))) return { ok: true, value: 'excluded' satisfies ReligiousEligibility };
  // The words just around the quote turn it around ("we do not fund" + "religious schools").
  if (says !== around && (around === 'excluded' || (around === null && NEGATIVE.test(plain(context)) && !NEGATIVE.test(plain(quote))))) {
    return no('the words around the quote may say the opposite');
  }
  if (says === 'eligible' && around === 'secular_purpose_only') return no('the words around the quote limit what the money may pay for');
  if (says === 'secular_purpose_only') return { ok: true, value: says };
  if (claimed === 'eligible' && mentions && (says === 'eligible' || (says === null && !NEGATIVE.test(plain(quote))))) return { ok: true, value: claimed };
  return no("the quoted words don't say whether religious organizations or schools may apply");
}

function checkApplicants(value: unknown, quote: string): Verdict {
  const named = parseApplicants(quote);
  const kept = parseApplicants(value).filter((type) => named.includes(type));
  return kept.length ? { ok: true, value: kept } : no("the quoted words don't say who applies");
}

const COMMON = new Set(['and', 'the', 'of', 'in', 'area', 'areas', 'region', 'county', 'counties', 'only', 'state', 'city', 'greater']);
function checkGeography(value: string, quote: string): Verdict {
  const text = plain(quote);
  if (/^\s*(?:national|nationwide|united states)/i.test(value)) {
    return /\bnational(?:ly)?\b|\bnationwide\b|\bunited states\b|\bu\.\s?s\.?(?=\W|$)|\ball\s+(?:50|fifty)\s+states\b|\bacross\s+the\s+(?:country|nation)\b/.test(text)
      ? { ok: true, value }
      : no("the quoted words don't say it is national");
  }
  const places = wordsOf(value).split(' ').filter((word) => /^\p{L}{3,}$/u.test(word) && !COMMON.has(word));
  const said = ` ${wordsOf(quote)} `;
  return places.length > 0 && places.every((place) => said.includes(` ${place} `)) ? { ok: true, value } : no("the place isn't in the quoted words");
}

function checkStatus(value: string, quote: string): Verdict {
  const text = plain(quote);
  if (/clos/i.test(value)) {
    return /\bclosed\b|\bno\s+longer\b|\bnot\s+(?:currently\s+)?accept|\bended\b|\bdiscontinued\b|\bsuspended\b|\bpaused\b|\bhas\s+passed\b/.test(text) ? { ok: true, value: 'CLOSED' } : no("the quoted words don't say it is closed");
  }
  if (/open/i.test(value)) {
    return /\bnow\s+open\b|\b(?:is|are)\s+(?:now\s+|currently\s+)?open\b|\b(?:now|currently)\s+accepting\b|\bapply\s+now\b/.test(text) && !/\bnot\b|\bopens\b/.test(text) ? { ok: true, value: 'OPEN' } : no("the quoted words don't say it is open now");
  }
  return no('nothing to check');
}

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

/** The first sentence that plainly rules out religious organizations or private schools, whatever anyone claimed. */
export function exclusionOnPage(page: PageRead): string | null {
  for (const sentence of sentencesOf(page.text)) {
    const text = plain(sentence);
    if (!RELIGIOUS_APPLICANT.test(text) && !PUBLIC_ONLY.test(text)) continue;
    if (parseReligiousEligibility(sentence) === 'excluded') return sentence;
  }
  return null;
}

// =============================================================================
// Checking one lead against its page
// =============================================================================

export interface CheckedLead {
  grant: Grant;
  /** The page loads and names the program or its funder. */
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

function checkClaim(claim: { field: string; raw: unknown; value: string }, quote: string, page: PageRead): Verdict {
  if (!quote) return no('no quote from the page came with it');
  const found = locate(page, quote);
  if (!found) return no("the quoted words aren't on the page");
  switch (claim.field) {
    case 'deadline':
      return checkDeadline(claim.value, quote, found.context);
    case 'religious_eligibility':
      return checkReligious(claim.value, quote, found.context);
    case 'applicants':
      return checkApplicants(claim.raw, quote);
    case 'geography':
      return checkGeography(claim.value, quote);
    case 'status':
      return checkStatus(claim.value, quote);
    default:
      return checkMoney(claim.value, quote);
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
  if (!namedOnPage(page, made.grant_name, made.funder)) return unconfirmed("the page opened but doesn't name this program or its funder");

  const grant = withoutClaims(made);
  grant.lead_status = 'confirmed';
  const evidence: FieldEvidence[] = [];
  const dropped: UnconfirmedClaim[] = [];
  const proof = (field: string, quote: string) => evidence.push({ field, url: page.url, quote, checked_at: page.checked_at, content_hash: page.hash });

  for (const claim of claimsIn(entry)) {
    const quote = quoteFor(entry, claim.field);
    const verdict = checkClaim(claim, quote, page);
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
  const exclusion = exclusionOnPage(page);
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

  const proven = new Set(evidence.map((item) => item.field));
  grant.sources = [page.url];
  grant.evidence = evidence;
  grant.unconfirmed = dropped;
  grant.confidence = KEY_CLAIMS.every((field) => proven.has(field)) ? 'verified' : 'partial';
  grant.last_verified = KEY_CLAIMS.some((field) => proven.has(field)) ? todayIso() : null;
  return { grant, confirmed: true, excluded: grant.religious_eligibility === 'excluded', claimedExcluded };
}
