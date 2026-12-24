/**
 * Grants.gov, the free federal API (no key):
 *   POST /v1/api/search2           finds opportunities, a page at a time
 *   POST /v1/api/fetchOpportunity  {"opportunityId": n}: the official record of one opportunity
 *
 * The shapes here were read from live answers on 2026-12-24. A posted opportunity carries
 * `data.synopsis`, a forecast carries `data.forecast` with est* dates; amounts are strings ("none"
 * when there is no limit); `synopsis.agencyName` can be a person, so the agency comes from
 * `agencyDetails`; an unknown id answers errorcode 0 with `errorMessages` and no opportunity.
 */
import crypto from 'node:crypto';

import * as cheerio from 'cheerio';

import { GRANTS_GOV_API_URL, GRANTS_GOV_MAX_RESULTS } from '../config';
import { addDaysIso, parseDate, todayIso } from '../deadlines';
import { clip, parseReligiousEligibility } from '../grantDetails';
import { asRecord } from '../json';
import { logger } from '../log';
import type { FederalDetail, FieldEvidence, Grant, OrganizationProfile } from '../types';
import { cleanUrl, newGrantId, parseStatus, textOf } from './grantRecord';

/** Default search terms for a Catholic parish/school when the profile gives nothing more specific. */
export const DEFAULT_GRANTS_GOV_KEYWORDS = ['nonprofit security', 'private school education', 'faith-based community'];

/** Titles arrive with HTML entities in them ("Job Fair &ndash; Third Edition"). */
const unescaped = (text: string) => text.replace(/&#?\w{1,10};/g, (entity) => cheerio.load(entity).root().text());

/** The Search2 endpoint. GRANTS_GOV_API_URL in the environment overrides it (tests use a local fake). */
export function grantsGovUrl(): string {
  return (process.env.GRANTS_GOV_API_URL || '').trim() || GRANTS_GOV_API_URL;
}

/** The detail endpoint, beside the search one. */
export function grantsGovDetailUrl(): string {
  return grantsGovUrl().replace(/search2\/?$/, 'fetchOpportunity');
}

export const grantsGovLink = (id: string) => `https://www.grants.gov/search-results-detail/${encodeURIComponent(id)}`;

/** Derive Grants.gov search keywords from the organization profile (at most 6). */
export function buildGrantsGovKeywords(profile: OrganizationProfile | null): string[] {
  const keywords = [...DEFAULT_GRANTS_GOV_KEYWORDS];
  if (profile) {
    if (profile.security_concerns.length) keywords.unshift('nonprofit security grant');
    if (profile.facility_needs.length) keywords.push('community facilities');
    if (profile.has_food_pantry) keywords.push('food assistance nonprofit');
    if (profile.has_school && profile.program_needs.length) keywords.push('K-12 education program');
  }
  return Array.from(new Set(keywords)).slice(0, 6);
}

// =============================================================================
// Requests
// =============================================================================

/** Time limits for one Grants.gov run (direct job mode must finish within about a minute). */
export interface GrantsGovTiming {
  /** Finish by this time (ms since epoch): nothing starts after it, and requests in progress end by it. */
  endBy?: number;
  /** Longest wait for one request (default 30 seconds). */
  requestTimeoutMs?: number;
  /** Requests at the same time (default 1: one after another). */
  concurrency?: number;
}

const GRANTS_GOV_TIMEOUT_MS = 30_000;
/** A request needs at least this long to be worth starting. */
const GRANTS_GOV_MIN_START_MS = 1_000;
/** Listings read per request; a longer search takes several. */
const PAGE_ROWS = 25;
/** After this many failed detail lookups in a row the service is down: stop asking. */
const DETAIL_GIVE_UP = 6;

/** Why a fetch failed, in words a person can act on. */
function describeFetchError(error: unknown, timeoutMs = GRANTS_GOV_TIMEOUT_MS): string {
  const err = error as { name?: string; message?: string; cause?: unknown };
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `no answer within ${Math.round(timeoutMs / 100) / 10} seconds`;
  const cause = err?.cause as { code?: string; message?: string; errors?: Array<{ code?: string }> } | undefined;
  const code = cause?.code || cause?.errors?.find((item) => item?.code)?.code;
  if (code) return `couldn't connect (${code})`;
  if (err?.message === 'fetch failed') return `couldn't connect${cause?.message ? ` (${cause.message})` : ''}`;
  return err?.message || String(error);
}

/** One request. Throws with a plain-English message on any failure. */
async function post(url: string, body: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(1, Math.round(timeoutMs))),
  });
  if (!response.ok) throw new Error(`Grants.gov answered HTTP ${response.status}`);
  let payload: Record<string, unknown>;
  try {
    payload = asRecord(await response.json());
  } catch (error) {
    if ((error as Error)?.name === 'TimeoutError') throw error;
    throw new Error('Grants.gov sent an answer that is not JSON');
  }
  const errorCode = payload.errorcode;
  if (typeof errorCode === 'number' && errorCode !== 0) {
    throw new Error(`Grants.gov reported an error: ${textOf(payload.msg) || `code ${errorCode}`}`);
  }
  return payload;
}

// =============================================================================
// Search
// =============================================================================

/**
 * Grants.gov matches any word of a search, so "nonprofit security" brings back embassy programs, lab
 * research, public health and defense projects by the dozen. None of these agencies fund a US parish or school directly.
 */
const NOT_FOR_SCHOOLS = /^(DOS|MCC|USAID|DOD|NSF|HHS-(?:NIH\d*|CDC|OPHS|HRSA)|USDOJ-BOP-NIC|USDA-FAS)(-|$)/;

export interface GrantsGovHit {
  id: string;
  number: string;
  title: string;
  agency: string;
  closeDate: string;
  oppStatus: string;
  keyword: string;
}

export interface GrantsGovSearchResult {
  hits: GrantsGovHit[];
  notes: string[];
  /** One plain-English reason per keyword search that failed. */
  failures: string[];
  /** Keyword searches attempted (skipped ones not counted). */
  searched: number;
  /** Keyword searches not started because the step's time ran out (GrantsGovTiming.endBy). */
  skipped: number;
}

type KeywordOutcome = { rows: unknown[]; matched: number; cut: string | null } | { failure: string } | { skipped: true };

/** All the pages one keyword needs, up to `wanted` listings. A later page that fails keeps the earlier ones. */
async function searchKeyword(url: string, keyword: string, wanted: number, timeLeft: () => number, requestTimeout: number): Promise<KeywordOutcome> {
  const rows: unknown[] = [];
  let matched = 0;
  for (;;) {
    const left = timeLeft();
    if (left < GRANTS_GOV_MIN_START_MS) return rows.length ? { rows, matched, cut: 'time ran out' } : { skipped: true };
    const timeoutMs = Math.min(requestTimeout, left);
    const size = Math.min(PAGE_ROWS, wanted - rows.length);
    try {
      const payload = await post(url, { keyword, oppStatuses: 'forecasted|posted', rows: size, startRecordNum: rows.length }, timeoutMs);
      const data = asRecord(payload.data);
      const page = Array.isArray(data.oppHits) ? data.oppHits : [];
      matched = Math.max(matched, Number(data.hitCount) || 0, rows.length + page.length);
      rows.push(...page);
      if (page.length < size || rows.length >= wanted || rows.length >= matched) return { rows, matched, cut: null };
    } catch (error) {
      const reason = describeFetchError(error, timeoutMs);
      logger.warn('grants_gov_search_failed', { url, start: rows.length, error: reason });
      return rows.length ? { rows, matched, cut: reason } : { failure: reason };
    }
  }
}

/**
 * Search for open and forecasted opportunities matching the keywords. A failed keyword is noted and
 * skipped. With `timing` (direct job mode) several keywords are searched at once with shorter waits,
 * and keywords that no longer fit are skipped; results are always read in keyword order.
 */
export async function searchGrantsGov(
  keywords: string[],
  maxResults: number | null,
  onProgress?: (message: string) => Promise<void>,
  timing: GrantsGovTiming = {},
): Promise<GrantsGovSearchResult> {
  const max = maxResults || GRANTS_GOV_MAX_RESULTS;
  const perKeyword = Math.max(10, Math.floor(max / Math.max(keywords.length, 1)));
  const url = grantsGovUrl();
  const timeLeft = () => (timing.endBy === undefined ? Number.POSITIVE_INFINITY : timing.endBy - Date.now());

  const outcomes: KeywordOutcome[] = keywords.map(() => ({ skipped: true }));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= keywords.length) return;
      if (timeLeft() < GRANTS_GOV_MIN_START_MS) continue; // stays "skipped"
      await onProgress?.(`Searching Grants.gov for "${keywords[index]}" (${index + 1} of ${keywords.length})...`);
      outcomes[index] = await searchKeyword(url, keywords[index], perKeyword, timeLeft, timing.requestTimeoutMs ?? GRANTS_GOV_TIMEOUT_MS);
    }
  };
  const workers = Math.min(Math.max(1, timing.concurrency ?? 1), keywords.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));

  const hits: GrantsGovHit[] = [];
  const notes: string[] = [];
  const failures: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let elsewhere = 0;
  for (const [index, keyword] of keywords.entries()) {
    const outcome = outcomes[index];
    if ('skipped' in outcome) {
      skipped += 1;
      notes.push(`Search '${keyword}' skipped: not enough time left in this step (each step on this site can run for about a minute)`);
      continue;
    }
    if ('failure' in outcome) {
      notes.push(`Search '${keyword}' failed: ${outcome.failure}`);
      failures.push(outcome.failure);
      continue;
    }
    const more = outcome.matched > outcome.rows.length ? ` (the first of ${outcome.matched})` : '';
    notes.push(`Search '${keyword}': ${outcome.rows.length} results${more}${outcome.cut ? `; the rest wasn't read: ${outcome.cut}` : ''}`);
    for (const raw of outcome.rows) {
      const hit = asRecord(raw);
      const id = textOf(hit.id);
      const title = unescaped(textOf(hit.title));
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      if (NOT_FOR_SCHOOLS.test(textOf(hit.agencyCode).toUpperCase())) {
        elsewhere += 1;
        continue;
      }
      hits.push({
        id,
        number: textOf(hit.number),
        title,
        agency: textOf(hit.agencyName) || textOf(hit.agency) || 'Federal Agency',
        closeDate: textOf(hit.closeDate),
        oppStatus: textOf(hit.oppStatus),
        keyword,
      });
    }
  }
  if (elsewhere) notes.push(`${elsewhere} listing${elsewhere === 1 ? '' : 's'} left out: overseas, military, medical or laboratory research programs`);
  logger.info('grants_gov_search_done', { keywords: keywords.length, failed: failures.length, skipped, found: hits.length, elsewhere });
  return { hits, notes, failures, searched: keywords.length - skipped, skipped };
}

// =============================================================================
// Reading one opportunity
// =============================================================================

/** Applicant types a parish, a private school or a parent nonprofit may fall under. 25 and 99 need the text read. */
const OPEN_CODES = new Set(['12', '13', '25', '99']);

/** "2027-03-04-00-00-00" or "Mar 04, 2027 12:00:00 AM EST" -> 2027-03-04 */
function apiDate(source: Record<string, unknown>, name: string): string | null {
  const stamp = /^(\d{4}-\d{2}-\d{2})/.exec(textOf(source[`${name}Str`]));
  return stamp ? parseDate(stamp[1]) : parseDate(/^[A-Z][a-z]{2} \d{1,2}, \d{4}/.exec(textOf(source[name]))?.[0]);
}

/** "3500000" -> cents; "none", "0" and blanks -> null (no stated limit). */
function apiMoney(value: unknown): number | null {
  const text = textOf(value).replace(/[$,\s]/g, '');
  const amount = /^\d+(?:\.\d+)?$/.test(text) ? Math.round(Number(text) * 100) : 0;
  return amount > 0 && Number.isSafeInteger(amount) ? amount : null;
}

function plainText(html: string, max: number): string | null {
  if (!html) return null;
  const spaced = html.replace(/<(?:\/p|\/li|br|\/div|\/h\d|\/tr)[^>]*>/gi, '$& ');
  const text = cheerio.load(spaced).root().text().replace(/\s+/g, ' ').trim();
  return text ? clip(text, max) : null;
}

const dollars = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/** The official record from a fetchOpportunity answer, or null when it holds no opportunity. */
export function readOpportunity(payload: Record<string, unknown>): { federal: FederalDetail; title: string; dueNote: string; contact: string; moreInfo: string } | null {
  const data = asRecord(payload.data);
  const forecast = !data.synopsis && Boolean(data.forecast);
  const source = asRecord(data.synopsis ?? data.forecast);
  const id = textOf(data.id);
  const title = unescaped(textOf(data.opportunityTitle));
  if (!id || !title || !Object.keys(source).length) return null;
  const agency = textOf(asRecord(data.agencyDetails).agencyName) || textOf(asRecord(source.agencyDetails).agencyName) || textOf(asRecord(data.topAgencyDetails).agencyName);
  const codes = (Array.isArray(source.applicantTypes) ? source.applicantTypes : [])
    .map((raw) => ({ code: textOf(asRecord(raw).id).padStart(2, '0'), label: clip(textOf(asRecord(raw).description), 200) }))
    .filter((item) => item.code !== '00' || item.label);
  return {
    title,
    dueNote: textOf(source.responseDateDesc) || textOf(source.estApplicationResponseDateDesc),
    // The office's address only: contact names are people.
    contact: /^[^\s@]+@[^\s@]+$/.test(textOf(source.agencyContactEmail)) ? textOf(source.agencyContactEmail) : '',
    moreInfo: cleanUrl(source.fundingDescLinkUrl),
    federal: {
      opportunity_id: id,
      opportunity_number: textOf(data.opportunityNumber) || null,
      agency: agency || null,
      synopsis: plainText(textOf(source.synopsisDesc) || textOf(source.forecastDesc), 4000),
      eligible_codes: codes,
      eligibility_text: plainText(textOf(source.applicantEligibilityDesc), 2000),
      award_floor_cents: apiMoney(source.awardFloor),
      award_ceiling_cents: apiMoney(source.awardCeiling),
      match_required: typeof source.costSharing === 'boolean' ? source.costSharing : null,
      posted_date: apiDate(source, 'postingDate'),
      close_date: forecast ? apiDate(source, 'estApplicationResponseDate') : apiDate(source, 'responseDate'),
      forecast,
      link: grantsGovLink(id),
    },
  };
}

/** Why the listing itself rules out nonprofits and private schools; null when it doesn't, or doesn't say. */
export function notOpenTo(federal: FederalDetail): string | null {
  const codes = federal.eligible_codes;
  if (codes.length && !codes.some((item) => OPEN_CODES.has(item.code))) return `open only to: ${codes.map((item) => item.label || `type ${item.code}`).join('; ')}`;
  return null;
}

/** What the eligibility text says about religious organizations, read sentence by sentence. */
function religiousIn(text: string | null): { value: Grant['religious_eligibility']; words: string } | null {
  for (const sentence of (text ?? '').split(/(?<=[.!?;])\s+/)) {
    if (sentence.length > 400 || !/\b(?:religious|faith[-\s]based|private\s+(?:k-?12\s+)?schools?|non-?public|parochial)\b/i.test(sentence)) continue;
    const value = parseReligiousEligibility(sentence);
    if (value && value !== 'unclear') return { value, words: clip(sentence.trim(), 300) };
  }
  return null;
}

function awardText(floor: number | null, ceiling: number | null): string | null {
  if (floor && ceiling && floor < ceiling) return `${dollars(floor)} to ${dollars(ceiling)}`;
  if (ceiling) return `Up to ${dollars(ceiling)}`;
  return floor ? `At least ${dollars(floor)}` : null;
}

function baseGrant(userId: string, hit: GrantsGovHit): Grant {
  return {
    grant_name: hit.title,
    deadline: hit.closeDate || 'Check website',
    amount: 'See listing',
    funder: hit.agency,
    description: `Federal opportunity ${hit.number}${hit.keyword ? ` (matched search: '${hit.keyword}')` : ''}. See Grants.gov listing for full details.`.replace(/\s{2,}/g, ' '),
    contact: 'See Grants.gov listing',
    url: grantsGovLink(hit.id),
    status: parseStatus(hit.oppStatus),
    geo_qualified: 'Check eligibility',
    funder_stats: null,
    category: 'non_catholic',
    source: 'grants_gov',
    eligibility_notes: null,
    funds_for: [],
    geography: 'National (federal)',
    religious_eligibility: 'unclear',
    focus_areas: [],
    sources: [],
    id: newGrantId(),
    user_id: userId,
    created_at: new Date().toISOString(),
  };
}

/** A search hit whose official record couldn't be read: kept as found, and marked unconfirmed. */
export function unconfirmedHit(userId: string, hit: GrantsGovHit, why: string): Grant {
  return {
    ...baseGrant(userId, hit),
    lead_status: 'unconfirmed',
    confidence: 'partial',
    last_verified: null,
    eligibility_notes: `Unconfirmed lead: its Grants.gov details couldn't be read (${why}). Federal grant - verify nonprofit/faith-based eligibility in the listing.`,
    federal: {
      opportunity_id: hit.id, opportunity_number: hit.number || null, agency: hit.agency, synopsis: null, eligible_codes: [], eligibility_text: null, award_floor_cents: null,
      award_ceiling_cents: null, match_required: null, posted_date: null, close_date: parseDate(hit.closeDate), forecast: /forecast/i.test(hit.oppStatus), link: grantsGovLink(hit.id),
    },
  };
}

/** A grant built from the official record. Every fact names the field of the record it came from. */
export function grantFromOpportunity(userId: string, hit: GrantsGovHit, read: NonNullable<ReturnType<typeof readOpportunity>>): Grant {
  const { federal } = read;
  const grant = baseGrant(userId, { ...hit, title: read.title, agency: federal.agency ?? hit.agency, number: federal.opportunity_number ?? hit.number });
  const checkedAt = new Date().toISOString();
  const hash = crypto.createHash('sha256').update(JSON.stringify(federal)).digest('hex').slice(0, 32);
  const evidence: FieldEvidence[] = [];
  const prove = (field: string, quote: string) => evidence.push({ field, url: federal.link, quote: clip(quote, 600), checked_at: checkedAt, content_hash: hash });
  const notes: string[] = [];

  grant.deadline = 'Check website';
  if (federal.close_date && !federal.forecast) {
    grant.deadline = federal.close_date;
    prove('deadline', `Closing date: ${federal.close_date}${read.dueNote ? ` (${read.dueNote})` : ''}`);
  }
  grant.deadline_notes = federal.forecast
    ? `Forecast: the agency has not opened this yet.${federal.close_date ? ` It estimates applications will be due ${federal.close_date}.` : ''}`
    : read.dueNote ? clip(read.dueNote, 600) : null;
  grant.status = federal.forecast ? 'Check deadline' : 'OPEN';

  const award = awardText(federal.award_floor_cents, federal.award_ceiling_cents);
  if (award) {
    grant.amount = award;
    prove('amount', `Award floor: ${federal.award_floor_cents ? dollars(federal.award_floor_cents) : 'none stated'}. Award ceiling: ${federal.award_ceiling_cents ? dollars(federal.award_ceiling_cents) : 'none stated'}.`);
  }

  const codes = federal.eligible_codes;
  if (codes.length) {
    notes.push(`Eligible applicants on Grants.gov: ${codes.map((item) => item.label).join('; ')}.`);
    if (codes.some((item) => item.code === '12' || item.code === '13')) {
      grant.applicants = ['nonprofit'];
      prove('applicants', codes.map((item) => item.label).join('; '));
    }
  } else {
    notes.push("Grants.gov doesn't list who may apply.");
  }
  if (federal.eligibility_text) notes.push(clip(federal.eligibility_text, 500));
  if (federal.match_required !== null) notes.push(federal.match_required ? 'Matching funds are required.' : 'No matching funds required.');
  grant.eligibility_notes = clip(notes.join(' '), 1500);

  const religious = religiousIn(federal.eligibility_text);
  if (religious) {
    grant.religious_eligibility = religious.value;
    grant.religious_eligibility_text = religious.words;
    prove('religious_eligibility', religious.words);
  }
  if (federal.synopsis) grant.description = clip(federal.synopsis, 700);
  if (read.contact) grant.contact = read.contact;
  grant.sources = [federal.link, ...(read.moreInfo ? [read.moreInfo] : [])];
  grant.federal = federal;
  grant.evidence = evidence;
  grant.lead_status = 'confirmed';
  grant.last_verified = todayIso();
  const proven = new Set(evidence.map((item) => item.field));
  grant.confidence = ['deadline', 'amount', 'applicants', 'religious_eligibility'].every((field) => proven.has(field)) ? 'verified' : 'partial';
  return grant;
}

/** A forecast whose estimated due date went by this long ago was never opened. */
const FORECAST_ABANDONED_DAYS = 90;

/** Something a school or parish does. Words like "community" or "education" alone match almost every federal program. */
const SCHOOL_OR_PARISH_WORK =
  /\b(?:schools?|k-?12|kindergarten|pre-?k|classrooms?|teachers?|literacy|librar(?:y|ies)|child ?care|early childhood|after-?school|summer (?:program|learning|meals?)|playgrounds?|gardens?|food (?:banks?|pantr(?:y|ies)|assistance)|houses? of worship|places of worship|church(?:es)?|parish(?:es)?|nonprofit security|historic (?:preservation|buildings?|properties)|community facilit(?:y|ies)|humanities|arts education)\b/i;

/** Would a school or parish recognize this as its own work? A phrase the person searched for always counts. */
export function fitsSchoolOrParish(hit: Pick<GrantsGovHit, 'title' | 'keyword'>, synopsis: string | null): boolean {
  const text = `${hit.title} ${synopsis ?? ''}`;
  return SCHOOL_OR_PARISH_WORK.test(text) || (hit.keyword.length > 2 && text.toLowerCase().includes(hit.keyword.toLowerCase()));
}

export type DetailVerdict =
  | { kind: 'keep'; grant: Grant }
  | { kind: 'unconfirmed'; grant: Grant }
  /** Left out of the list. `grant` still refreshes a copy the person already has. */
  | { kind: 'not_open'; grant: Grant; why: string }
  | { kind: 'excluded'; grant: Grant }
  | { kind: 'off_topic'; grant: Grant }
  | { kind: 'ended'; grant: Grant };

export function judgeOpportunity(userId: string, hit: GrantsGovHit, payload: Record<string, unknown>, today = todayIso()): DetailVerdict {
  const read = readOpportunity(payload);
  if (!read) return { kind: 'unconfirmed', grant: unconfirmedHit(userId, hit, 'Grants.gov has no details for it') };
  const grant = grantFromOpportunity(userId, hit, read);
  const { federal } = read;
  const why = notOpenTo(federal);
  if (why) {
    grant.eligibility_notes = clip(`Not open to nonprofits or private schools (${why}). ${grant.eligibility_notes ?? ''}`.trim(), 1500);
    return { kind: 'not_open', grant, why };
  }
  if (grant.religious_eligibility === 'excluded') return { kind: 'excluded', grant };
  if (federal.close_date && federal.close_date < (federal.forecast ? addDaysIso(today, -FORECAST_ABANDONED_DAYS) : today)) {
    return { kind: 'ended', grant: { ...grant, status: 'CLOSED' } };
  }
  // A line or two (many forecasts) says too little to rule anything out.
  if ((federal.synopsis?.length ?? 0) >= 120 && !fitsSchoolOrParish(hit, federal.synopsis)) return { kind: 'off_topic', grant };
  return { kind: 'keep', grant };
}

/** Ask for one opportunity's official record. Never throws. */
export async function fetchOpportunity(id: string, timeoutMs = GRANTS_GOV_TIMEOUT_MS): Promise<{ payload: Record<string, unknown> } | { failure: string }> {
  if (!/^\d{1,12}$/.test(id)) return { failure: 'its listing number is not valid' };
  try {
    return { payload: await post(grantsGovDetailUrl(), { opportunityId: Number(id) }, timeoutMs) };
  } catch (error) {
    const failure = describeFetchError(error, timeoutMs);
    logger.warn('grants_gov_detail_failed', { opportunity_id: id, error: failure });
    return { failure };
  }
}

/**
 * Official records for as many hits as fit before `timing.endBy`, in order. `rest` are the hits not
 * reached; at least `minimum` are always tried. When Grants.gov stops answering, the remaining hits
 * come back unconfirmed instead of waiting for each one to time out.
 */
export async function judgeHits(
  userId: string,
  hits: GrantsGovHit[],
  timing: GrantsGovTiming & { minimum?: number } = {},
  onProgress?: (done: number) => Promise<void>,
): Promise<{ verdicts: DetailVerdict[]; rest: GrantsGovHit[] }> {
  const verdicts: DetailVerdict[] = [];
  const size = Math.max(1, timing.concurrency ?? 4);
  const requestTimeout = timing.requestTimeoutMs ?? GRANTS_GOV_TIMEOUT_MS;
  let failedInARow = 0;
  let at = 0;
  while (at < hits.length) {
    if (failedInARow >= DETAIL_GIVE_UP) {
      logger.warn('grants_gov_detail_gave_up', { left: hits.length - at });
      verdicts.push(...hits.slice(at).map((hit): DetailVerdict => ({ kind: 'unconfirmed', grant: unconfirmedHit(userId, hit, 'Grants.gov stopped answering') })));
      at = hits.length;
      break;
    }
    const left = timing.endBy === undefined ? Number.POSITIVE_INFINITY : timing.endBy - Date.now();
    if (left < GRANTS_GOV_MIN_START_MS && at >= (timing.minimum ?? 0)) break;
    const timeoutMs = Math.min(requestTimeout, Math.max(left, GRANTS_GOV_MIN_START_MS));
    const batch = hits.slice(at, at + size);
    const answers = await Promise.all(batch.map((hit) => fetchOpportunity(hit.id, timeoutMs)));
    answers.forEach((answer, index) => {
      failedInARow = 'failure' in answer ? failedInARow + 1 : 0;
      verdicts.push('failure' in answer
        ? { kind: 'unconfirmed', grant: unconfirmedHit(userId, batch[index], answer.failure) }
        : judgeOpportunity(userId, batch[index], answer.payload));
    });
    at += batch.length;
    await onProgress?.(at);
  }
  return { verdicts, rest: hits.slice(at) };
}
