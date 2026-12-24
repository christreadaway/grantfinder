/**
 * Does a quote from a funder's page support the value claimed with it? One check per kind of fact.
 *
 * The right date or dollar figure in the quote is not enough: "Letters of intent are due March 1",
 * "applications open March 1" and "$2,000,000 awarded since 1990" all hold a real figure that is not
 * the fact claimed. Each check also reads what the words around the figure say it is. When in doubt
 * the answer is no: the claim is then shown as unconfirmed, never as a fact.
 */
import { parseDate } from '../deadlines';
import { parseApplicants, parseReligiousEligibility } from '../grantDetails';
import type { ReligiousEligibility } from '../types';

export const plain = (text: string) =>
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
export const asWritten = (words: string) =>
  words.replace(/ ' (?=[a-z])/g, "'").replace(/ - /g, '-').replace(/ ([,.:;!?)])/g, '$1').replace(/([($]) /g, '$1');

export type Verdict = { ok: true; value: unknown } | { ok: false; reason: string };
export const no = (reason: string): Verdict => ({ ok: false, reason });

// =============================================================================
// Deadlines
// =============================================================================

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_FORMS = new RegExp(
  String.raw`\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}/\d{1,2}/\d{2,4}\b|\b${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\.?,?\s+\d{4}\b`,
  'gi',
);
const ROLLING = /\brolling\b|\byear[-\s]round\b|\bany\s*time\b|\bongoing\b|\bcontinuous(?:ly)?\b|\bno\s+(?:set\s+|fixed\s+|application\s+)?deadlines?\b|\bthroughout\s+the\s+year\b|\ball\s+year\b/i;
/** What has to be rolling: "ongoing support" and "call us any time" say nothing about applications. */
const APPLYING = /\bappl(?:y|ies|ied|ications?|icants?)\b|\bproposals?\b|\brequests?\b|\binquir(?:y|ies)\b|\bsubmi(?:t|ssions?|tted)\b|\bdeadlines?\b|\baccept(?:s|ed|ing)?\b|\brolling\s+basis\b|\breview(?:s|ed)?\b/i;
const NOT_ROLLING = /\b(?:not|never|cannot|no\s+longer)\b[^.;]*\b(?:rolling|year[-\s]round|any\s*time|ongoing|continuous|throughout|all\s+year)|\b(?:contact|call|e-?mail|phone|reach)\b[^.;]*\bany\s*time\b/i;
const EVERY_YEAR = /\bannual(?:ly)?\b|\b(?:each|every)\s+(?:calendar\s+|school\s+)?year\b|\byearly\b/i;

const DUE = /\bdue\b|\bdeadlines?\b|\bclos(?:e|es|ed|ing)\b|\bsubmit(?:ted)?\b|\bby\b|\buntil\b|\bthrough\b|\bbefore\b|\bno\s+later\b|\breceived\b|\bpostmarked\b|\bends?\b|\bresponsedate\b/i;
/** Words that make the date after them the last day to apply. "By" and "before" alone don't: winners are also notified by a date. */
const LAST_DAY = /\bdue\b|\bdeadlines?\b|\bclos(?:e|es|ed|ing)\b|\bsubmit(?:ted)?\b|\buntil\b|\bthrough\b|\bno\s+later\b|\breceived\b|\bpostmarked\b|\baccepted\b|\bappl(?:y|ications?)\s+by\b/gi;
/** What else a page puts a date on. */
const OTHER_EVENT =
  /\b(?:re-?)?open(?:s|ed|ing)?\b|\bbeg[iu]ns?\b|\bbeginning\b|\bstart(?:s|ed|ing)?\b|\blaunch\w*|\beffective\b|\bannounc\w*|\bnotif(?:y|ied|ications?)\b|\bdecisions?\b|\bwinners?\b|\brecipients?\b|\baward(?:s|ed|ees?)\b|\bspen[dt]\b|\bexpended\b|\bprojects?\b[^.;]*\bcomplet\w*|\bgala\b|\bevents?\b|\bconference\b|\bworkshop\b|\bfounded\b|\bestablished\b|\bupdated\b|\bposted\b|\bpublished\b/gi;
/** Something sent in by a date that isn't the application. */
const OTHER_PAPER =
  /\bletters?\s+of\s+(?:intent|inquir(?:y|ies)|interest)\b|\bl\.?o\.?i\.?s?\b|\binquir(?:y|ies)\b|\bpre-?\s?(?:applications?|proposals?)\b|\bconcept\s+(?:papers?|notes?)\b|\breports?\b|\bquestions\b|\bnominations?\b|\bregist(?:er|ration)\b|\bwebinars?\b|\binformation(?:al)?\s+sessions?\b|\brsvp\b|\bintent\s+to\s+apply\b|\beligibility\s+quiz\b/gi;
const THE_APPLICATION = /\b(?<!pre-|pre )(?:applications?|proposals?|grant\s+requests?|submissions?)\b/gi;
/** "The deadline is no longer March 1", "moved from March 1 to April 1", "not before March 1". */
const TAKEN_BACK = /\bno\s+longer\b|\b(?:moved|changed|extended|postponed|rescheduled)\s+from\b|\binstead\s+of\b|\boriginal(?:ly)?\b|\bprevious(?:ly)?\b|\b(?:is|are|was|were)\s+not\b(?![^.;]*\b(?:after|later)\b)|\bnot\b[^.;]*\bbefore\s*$/i;

/** Every full date (with its year) written in the text, as YYYY-MM-DD. */
export function datesIn(text: string): string[] {
  return Array.from(plain(text).matchAll(DATE_FORMS), (match) => parseDate(match[0])).filter((date): date is string => date !== null);
}

/** Where the last match of a pattern starts, or -1. */
const lastAt = (pattern: RegExp, text: string): number => Array.from(text.matchAll(pattern)).pop()?.index ?? -1;

/** Why a date is not the last day to apply, from the words leading up to it and just after it; null when it is. */
function notTheDeadline(before: string, after: string): string | null {
  if (TAKEN_BACK.test(before)) return 'the quoted words say this date no longer applies';
  // "March 1, 2027: letters of intent due" says what the date is only afterwards.
  const words = DUE.test(before) && lastAt(OTHER_PAPER, before) === -1 && lastAt(LAST_DAY, before) !== -1 ? before : `${after} ${before}`;
  const paper = lastAt(OTHER_PAPER, words);
  if (paper !== -1 && paper > lastAt(THE_APPLICATION, words)) return 'the quoted words give this date for something other than the application';
  const last = lastAt(LAST_DAY, words);
  const event = lastAt(OTHER_EVENT, words);
  if (event !== -1 && event > last) return "the quoted words don't say this date is the last day to apply";
  return DUE.test(words) ? null : "the quoted words don't say this date is a deadline";
}

/** The quote with its surroundings, split at each date that `pattern` finds: every place `isIt` matches is judged. */
function judgeDate(context: string, pattern: RegExp, isIt: (text: string) => boolean): string | null {
  const text = plain(context).replace(/(\d) ?\/ ?(?=\d)/g, '$1/').replace(/(\d) (st|nd|rd|th)\b/g, '$1$2');
  const found = Array.from(text.matchAll(pattern));
  let why: string | null = "the quoted words don't say this date is a deadline";
  for (const [n, match] of found.entries()) {
    if (!isIt(match[0])) continue;
    const from = n ? found[n - 1].index + found[n - 1][0].length : 0;
    const end = match.index + match[0].length;
    let before = text.slice(from, match.index);
    // "open March 1, 2027 to May 1, 2027": the range's words come before its first date.
    if (n && /^\s*(?:to|through|until|-|and)\s*$/.test(before)) before = `${text.slice(0, from)} until `;
    const after = text.slice(end, found[n + 1]?.index ?? text.length).split(/;| and |[.!?](?:\s|$)/)[0];
    why = notTheDeadline(before, after);
    if (!why) return null;
  }
  return why;
}

export function checkDeadline(value: string, quote: string, context: string): Verdict {
  const said = plain(quote);
  if (/rolling/i.test(value)) {
    return ROLLING.test(said) && APPLYING.test(plain(context)) && !NOT_ROLLING.test(plain(context)) ? { ok: true, value: 'Rolling' } : no("the quoted words don't say applications are taken all year");
  }
  const annual = /^annual(?:ly)?\s*[:,-]?\s*([a-z]+)\.?\s+(\d{1,2})$/i.exec(value);
  if (annual) {
    const day = new RegExp(String.raw`\b${annual[1].slice(0, 3)}[a-z]*\.?\s+${annual[2]}(?:st|nd|rd|th)?\b`, 'i');
    if (!day.test(said)) return no("the date isn't in the quoted words");
    if (!EVERY_YEAR.test(said)) return no("the page gives the date but doesn't say it repeats every year");
    const why = judgeDate(context, new RegExp(String.raw`\b${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?\b`, 'gi'), (text) => day.test(text));
    return why ? no(why) : { ok: true, value };
  }
  const date = parseDate(value);
  if (!date) return no("it isn't a date GrantFinder can check");
  if (!datesIn(quote).includes(date)) return no("the full date, with its year, isn't in the quoted words");
  const why = judgeDate(context, DATE_FORMS, (text) => parseDate(text) === date);
  return why ? no(why) : { ok: true, value };
}

// =============================================================================
// Money
// =============================================================================

interface MoneyMention {
  cents: number;
  /** Written as money: a dollar sign, "dollars", or the other end of a range that has one. */
  isMoney: boolean;
  before: string;
  after: string;
}

/** Figures in the text ("$25,000", "$25K", "1.5 million") with the words between each one and its neighbors. */
function moneyIn(text: string): MoneyMention[] {
  const said = plain(text);
  const found = Array.from(said.matchAll(/(\$\s?)?(\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|m|thousand|million|billion)?\b(\s*(?:dollars?|usd)\b)?/g));
  const out: MoneyMention[] = [];
  for (const [n, match] of found.entries()) {
    const scale = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, billion: 1e9 }[match[3] as 'k'] ?? 1;
    const before = said.slice(n ? found[n - 1].index + found[n - 1][0].length : 0, match.index);
    const after = said.slice(match.index + match[0].length, found[n + 1]?.index ?? said.length);
    out.push({ cents: Math.round(Number(match[2].replace(/,/g, '')) * scale * 100), isMoney: Boolean(match[1] || match[4]), before, after });
  }
  const range = /^\s*(?:to|-|and|or)\s*$/;
  out.forEach((mention, n) => {
    const last = out[n - 1];
    if (!last || !range.test(mention.before)) return;
    if (last.isMoney || mention.isMoney) last.isMoney = mention.isMoney = true;
    mention.before = `${last.before} ${mention.before}`;
  });
  return out;
}

/** Money that isn't what one grant pays: the whole fund, all it ever gave, the applicant's budget, a fee. */
const OTHER_MONEY =
  /\btotal(?:s|ing|ed)?\b(?!\s+(?:grant|award|request|project))|\bsince\b|\boverall\b|\bcombined\b|\bpool\b|\bbudgets?\b|\bendowments?\b|\bassets\b|\brevenues?\b|\bincomes?\b|\bfees?\b|\bsalar(?:y|ies)\b|\btuition\s+(?:is|averages|of|costs)\b|\bmatch(?:ing)?\b(?!\s+(?:grants?|awards?)\b)|\braised\b|\bdonat(?:ed|ions?)\b|\b(?:has|have)\s+(?:\w+\s+){0,2}(?:given|awarded|granted|distributed|invested|provided|made)\b|\bfund(?:ing)?\s+available\b|\bavailable\s+funds?\b/gi;
const OTHER_MONEY_AFTER = /^\s*(?:in\s+(?:total|all|assets|matching)\b|total\b|since\b|to\s+date\b|(?:annual\s+)?budgets?\b|endowment\b|pool\b|(?:application\s+)?fees?\b|match\b|in\s+(?:grants|awards|funding)\s+(?:since|to\s+date|annually|each|every|last)\b)/i;
const ONE_AWARD = /\bup\s+to\b|\bmaximum\b|\bmax\b|\bgrants?\s+(?:of|are|is|range)\b|\bawards?\s+(?:of|are|is|range)\b|\brequests?\b|\beach\b|\bper\b|\bexceed\b/gi;
const LEAST = /\bminimum\b|\bat\s+least\b|\bstart(?:s|ing)?\s+at\b|\bno\s+less\s+than\b|\bfloor\b/i;
const MOST = /\bup\s+to\b|\bmaximum\b|\bmax\b|\bceiling\b|\bnot?\s+(?:to\s+)?exceed\b|\bno\s+more\s+than\b/i;
const NOT_PAID = /(?:\bnot\b|\bnever\b|n't\b|\bno\s+longer\b|\bcannot\b)(?!\s+(?:to\s+)?exceed|\s+(?:be\s+)?(?:more|greater|larger|over|above))/i;

/** Is this figure what one grant pays, going by the words around it? */
function isOneAward(mention: MoneyMention, value: string, single: boolean): boolean {
  const before = mention.before.split(/[;:]\s|\.\s/).pop() ?? '';
  const other = lastAt(OTHER_MONEY, before);
  if (other !== -1 && (lastAt(ONE_AWARD, before) < other || /budgets?|revenues?|incomes?|assets/i.test(before.slice(other)))) return false;
  if (OTHER_MONEY_AFTER.test(mention.after) || NOT_PAID.test(before)) return false;
  if (/^\s*(?:is|are|will\s+be|was)\s+available\b/.test(mention.after) && !MOST.test(before)) return false;
  // "$250,000 each year" is what the funder gives away, unless each grant is up to that much.
  if (/\b(?:gives|awards|distributes|grants|donates)\s+(?:\w+\s+){0,2}\$?\s?$/.test(before) && /^\s*(?:annually|(?:a|each|every|per)\s+year)\b/.test(mention.after) && !MOST.test(before)) return false;
  if (!single) return true;
  return LEAST.test(before) ? LEAST.test(value) : !(LEAST.test(value) && MOST.test(before));
}

export function checkMoney(value: string, quote: string, context = quote): Verdict {
  const wanted = Array.from(new Set(moneyIn(value).map((mention) => mention.cents)));
  if (!wanted.length) {
    const words = wordsOf(value);
    if (/^var(?:y|ies)/.test(words)) return /\bvar(?:y|ies)\b/.test(plain(quote)) ? { ok: true, value } : no("the quoted words don't say the amount varies");
    return ` ${wordsOf(quote)} `.includes(` ${words} `) ? { ok: true, value } : no("the amount isn't in the quoted words");
  }
  if (!/\$|\bdollars?\b|\busd\b/.test(plain(quote))) return no("the quoted words don't give a dollar amount");
  const given = moneyIn(quote).filter((mention) => mention.isMoney);
  if (!wanted.every((cents) => given.some((mention) => mention.cents === cents))) return no("the amount isn't in the quoted words");
  const around = moneyIn(context);
  const single = wanted.length === 1;
  return wanted.every((cents) => around.some((mention) => mention.cents === cents && isOneAward(mention, plain(value), single)))
    ? { ok: true, value }
    : no("the quoted words don't say this is what one grant pays");
}

// =============================================================================
// Who and where
// =============================================================================

/** Groups that are religious, not a funder's name with "Catholic" in it. */
const RELIGIOUS_GROUP =
  /\b(?:religious(?:ly)?|faith[-\s]based|sectarian|parochial|catholic|christian|private|non-?public)\b(?:[\s,/-]+(?:or|and|affiliated|elementary|middle|high|secondary|primary|k-?\s?12|private|public|independent|parochial|religious|catholic|christian|non-?profits?|community|educational|charitable|other|faith[-\s]based|tax-exempt)){0,5}[\s,/-]+(?:schools?|organizations?|institutions?|entities|groups|agencies|ministries|non-?profits?|charities|parishes|academies|colleges|applicants?|causes)\b|\bchurch(?:es)?\b|\bparish(?:es)?\b|\bdioces(?:e|es|an)\b|\bhouses?\s+of\s+worship\b|\bcongregations?\b/;
/** The words are about who gets or may ask for the money. */
const ABOUT_APPLYING =
  /\beligib|\bapply\b|\bapplicants?\b|\bapplications?\b|\bopen\s+to\b|\bfund(?:s|ed|ing)?\b|\bgrants?\b|\bsupport(?:s|ed|ing)?\b|\baward(?:s|ed|ing)?\b|\bwelcomes?\b|\bqualif|\binvite[sd]?\b|\bavailable\s+to\b|\binclud(?:e|es|ing)\b|\bconsider(?:s|ed)?\b|\bmay\b|\bmust\s+be\b|\bserves?\b|\bhelps?\b|\bgives?\s+to\b|\bwho\s+can\b/;
/** What a heading just above a bare list ("Private schools, parishes") has to say for the list to count. */
const APPLY_HEADING = /\beligib|\bappl(?:y|icants?)\b|\bopen\s+to\b|\bqualif|\bwe\s+(?:fund|support)\b/;
const aboutApplying = (quote: string, context: string) => ABOUT_APPLYING.test(plain(quote)) || APPLY_HEADING.test(plain(context));
const NOT_ANY_MORE = /\bno\s+longer\b|\bonce\b|\bformerly\b|\bpreviously\b|\bused\s+to\b|\bin\s+the\s+past\b/;
const NEGATIVE = /\bnot\b|n't\b|\bno\b|\bnever\b|\bcannot\b|\bexcept\b|\bexclud|\bineligible\b|\bunless\b|\bonly\b/;
/** "The following may not apply:" ahead of a list, or "... are not eligible" after it. */
const REFUSED = /\bnot\b|n't\b|\bcannot\b|\bnever\b|\bexcept\b|\bexclud|\bineligible\b|\bno\s+longer\b|\bother\s+than\b/;

export function checkReligious(value: string, quote: string, context: string): Verdict {
  const claimed = parseReligiousEligibility(value);
  const says = parseReligiousEligibility(quote);
  const around = parseReligiousEligibility(context);
  const said = plain(quote);
  const mentions = RELIGIOUS_GROUP.test(said);
  if (says === 'excluded' && (mentions || /\breligious\b|\bpublic\b/.test(said))) return { ok: true, value: 'excluded' satisfies ReligiousEligibility };
  // The words just around the quote turn it around ("we do not fund" + "religious schools").
  if (says !== around && (around === 'excluded' || (around === null && NEGATIVE.test(plain(context)) && !NEGATIVE.test(said)))) {
    return no('the words around the quote may say the opposite');
  }
  if (says === 'eligible' && around === 'secular_purpose_only') return no('the words around the quote limit what the money may pay for');
  if (says === 'secular_purpose_only') return { ok: true, value: says };
  const applies = mentions && aboutApplying(quote, context) && !NOT_ANY_MORE.test(said);
  if (claimed === 'eligible' && applies && (says === 'eligible' || (says === null && !NEGATIVE.test(said)))) return { ok: true, value: claimed };
  return no("the quoted words don't say whether religious organizations or schools may apply");
}

export function checkApplicants(value: unknown, quote: string, context: string): Verdict {
  const said = plain(context);
  const inQuote = asWritten(wordsOf(quote));
  const at = said.indexOf(inQuote);
  if (at !== -1 && !REFUSED.test(plain(quote)) && (REFUSED.test(said.slice(0, at)) || /^\W*(?:(?:are|is|may|can|will|do)\s*)?(?:not|n't|cannot|never|ineligible)\b/.test(said.slice(at + inQuote.length)))) {
    return no('the words around the quote may say the opposite');
  }
  const named = parseApplicants(quote);
  const kept = parseApplicants(value).filter((type) => named.includes(type));
  return kept.length && aboutApplying(quote, context) && !NOT_ANY_MORE.test(plain(quote)) ? { ok: true, value: kept } : no("the quoted words don't say who applies");
}

const COMMON = new Set(['and', 'the', 'of', 'in', 'area', 'areas', 'region', 'county', 'counties', 'only', 'state', 'city', 'greater']);
/** "National" and "United States" inside somebody's name. */
const NATIONAL_NAMES =
  /\b(?:united states|u\.\s?s\.?)\s+(?:department|government|treasury|congress|senate|agency|office|bank|census|conference)\b|\b(?:\w+\s+)?national\s+(?:bank|endowment|association|institutes?|parks?|councils?|foundation|science|society|center|museum|committee|academy)\b/g;
const NOT_THERE = /\bnot\b|n't\b|\bno\s+longer\b|\bcannot\b|\bnever\b|\boutside\b|\bexcept\b|\bexclud|\bother\s+than\b|\bineligible\b/;
const OUR_OFFICE = /\b(?:our|foundation's|fund's)\s+(?:\w+\s+)?(?:offices?|headquarters)\b|\bheadquartered\b|\bfounded\b|\bestablished\s+in\b/;

export function checkGeography(value: string, quote: string, context: string): Verdict {
  if (NOT_THERE.test(plain(quote)) || (NOT_THERE.test(plain(context)) && !/[.;]/.test(plain(quote)))) return no('the quoted words may say the opposite');
  if (OUR_OFFICE.test(plain(quote))) return no("the quoted words don't say where applicants must be");
  const text = plain(quote).replace(NATIONAL_NAMES, ' ');
  if (/^\s*(?:national|nationwide|united states)/i.test(value)) {
    return /\bnational(?:ly)?\b|\bnationwide\b|\bunited states\b|\bu\.\s?s\.?(?=\W|$)|\ball\s+(?:50|fifty)\s+states\b|\bacross\s+the\s+(?:country|nation)\b/.test(text)
      ? { ok: true, value }
      : no("the quoted words don't say it is national");
  }
  const places = wordsOf(value).split(' ').filter((word) => /^\p{L}{3,}$/u.test(word) && !COMMON.has(word));
  const said = ` ${wordsOf(quote)} `;
  return places.length > 0 && places.every((place) => said.includes(` ${place} `)) ? { ok: true, value } : no("the place isn't in the quoted words");
}

const PROGRAM = String.raw`(?:applications?|programs?|cycles?|grants?|rounds?|portal|window|submissions?|funding|funds?|opportunit(?:y|ies)|deadlines?|proposals?|competition)`;
const CLOSED = new RegExp(
  String.raw`\b${PROGRAM}\b[^.;]{0,60}\b(?:closed|ended|discontinued|suspended|paused|has\s+passed)\b|\bclosed\s+to\s+(?:new\s+)?(?:applications|applicants|proposals)\b|\bno\s+longer\s+(?:be(?:ing)?\s+)?(?:accept\w*|offer\w*|fund\w*|available|open|active|tak\w+|award\w*|mak\w+)\b|\bnot\s+(?:currently\s+)?accept\w*`,
);
/** Closed on some day, under some condition, or only to one way of applying. */
const NOT_CLOSED = /\b(?:will\s+be|once|when|if|unless|after)\b[^.;]{0,40}\b(?:closed|ended|suspended)\b|\bclosed\s+on\s+(?:\w+days?|weekends|holidays)\b|\baccept\w*\s+(?:\w+\s+)?(?:paper|mailed|e-?mailed|faxed|late|incomplete|hard\s?copy|hand-?written|unsolicited)\b/;

export function checkStatus(value: string, quote: string): Verdict {
  const text = plain(quote);
  if (/clos/i.test(value)) return CLOSED.test(text) && !NOT_CLOSED.test(text) ? { ok: true, value: 'CLOSED' } : no("the quoted words don't say it is closed");
  if (/open/i.test(value)) {
    const open = /\bnow\s+open\b|\b(?:is|are)\s+(?:now\s+|currently\s+)?open\b|\b(?:now|currently)\s+accepting\b|\bapply\s+now\b/.test(text);
    // "open March 1" is a plan and "open to all schools" is about who may apply.
    const other = /\bnot\b|\bopens\b/.test(text) || (new RegExp(String.raw`\bopen\s+(?:(?:on|from|in|beginning|starting)\s+)?(?:${MONTH}\b|\d)`).test(text)) || (/\bopen\s+(?:only\s+)?to\b/.test(text) && !/\b(?:now|currently)\b/.test(text));
    return open && !other ? { ok: true, value: 'OPEN' } : no("the quoted words don't say it is open now");
  }
  return no('nothing to check');
}

// =============================================================================
// Which program a quote is about
// =============================================================================

/** Words in a heading that don't tell one program from another. */
const PLAIN_NAME_WORDS = new Set(
  ('the and for of to in a an at by our your this that its with from on all any other new current past more about how what who when where why is are ' +
    'we us you they do does will not can each match matching ' +
    'grant grants grantmaking program programs award awards fund funds funding foundation scholarship scholarships initiative initiatives trust ' +
    'apply application applications applying guideline guidelines overview amount amounts size eligibility eligible deadline deadlines process timeline schedule information info ' +
    'details criteria requirements faq questions recipients recipient winners cycle cycles round rounds period year annual open available opportunities opportunity types type areas ' +
    'request requests receive received seeking review home contact news history mission impact map search online portal description purpose summary').split(' '),
);
const PROGRAM_NAME = /(?:[\p{Lu}\d][\p{L}\p{N}'’&.-]*\s+(?:(?:and|of|for|in|the|&)\s+)*){1,7}(?:Grants?|Programs?|Awards?|Funds?|Scholarships?|Initiatives?)\b/gu;
const keyWords = (name: string) => plain(name).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1 && !PLAIN_NAME_WORDS.has(word) && !/^\d+$/.test(word)).map((word) => word.replace(/s$/, ''));

/**
 * The other program a stretch of page text is about, or null. `lines` are the page's lines up to and
 * including the one the quote starts in: the nearest program named there (in the quote itself, then
 * in a heading above it) is the one the quote belongs to.
 */
export function otherProgram(lines: string[], quote: string, grantName: string, funder: string): string | null {
  const funderWords = new Set(keyWords(funder));
  const ours = new Set(keyWords(grantName).filter((word) => !funderWords.has(word)));
  const initials = plain(grantName).split(/[^\p{L}\p{N}]+/u).map((word) => word.charAt(0)).join('');
  /** "The EE Grants" for the Environmental Education Grants. */
  const isOurs = (word: string) => ours.has(word) || (word.length >= 2 && word.length <= 6 && new RegExp(word.split('').join('.?'), 'u').test(initials));
  /** Another program's name; '' when it is ours; null when the name says nothing. */
  const belongs = (name: string): string | null => {
    const words = keyWords(name).filter((word) => !funderWords.has(word));
    if (!words.length) return null;
    return words.filter(isOurs).length >= words.length / 2 ? '' : name.trim();
  };
  const inline = Array.from(quote.matchAll(PROGRAM_NAME), (match) => belongs(match[0])).filter((name): name is string => name !== null);
  if (inline.length) return inline.includes('') ? null : inline[0];
  for (let n = lines.length - 1; n >= 0; n--) {
    const line = lines[n].trim();
    if (line.length > 90 || /[.!?,;]$/.test(line)) continue;
    const heading = line.replace(/\s*(?:\([^)]*\)|[-:|].*|\b(?:19|20)\d\d(?:-\d+)?)\s*$/u, '');
    // Our own name needs no "Grant" at its end to count.
    if (belongs(line) === '') return null;
    const names = Array.from(heading.matchAll(PROGRAM_NAME), (match) => match[0]);
    if (names.length !== 1 || !heading.endsWith(names[0].trim())) continue;
    const other = belongs(names[0]);
    if (other) return other;
  }
  return null;
}
