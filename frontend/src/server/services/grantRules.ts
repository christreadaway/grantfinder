/**
 * Conditions read from a grant's own words (eligibility notes, deadline notes, amount): public
 * schools only, tax status, invitation only, matching funds. Each reader returns the sentence it
 * relied on. A sentence about a separate program or one category never decides for the whole grant.
 */
import { parseReligiousEligibility } from '../grantDetails';
import { asString } from '../json';
import type { Grant, ReligiousEligibility } from '../types';

const NOTE_LIMIT = 5000;

/** The sentences of a note (";" ends one too), without breaking "501(c)(3)" or "U.S.". */
export function sentencesOf(...texts: Array<string | null | undefined>): string[] {
  return texts
    .map((text) => asString(text).slice(0, NOTE_LIMIT).replace(/[–—]/g, '-').replace(/\bU\.S\.A?\.?/g, 'US'))
    .flatMap((text) => text.split(/(?<=[.!?])\s+(?=[A-Z0-9'"‘“(])|\n+/))
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** A sentence about something other than this grant as a whole: another program, one category, an example. */
function aboutAnotherProgram(sentence: string, grantName: string): boolean {
  if (/\bseparate(?:ly)?\b|\bcategor(?:y|ies)\b|\bsome (?:workshops|programs|past cohorts)\b|\bfor example\b/i.test(sentence)) return true;
  const named = /\b(?:The|Its|Their|A|An)\s+((?:[A-Z][\w&'’-]*\s+)+)(?:[a-z-]+\s+){0,2}(?:[Gg]rants?|[Ff]und|[Aa]wards?|[Pp]rograms?|[Ss]cholarships?)\b/.exec(sentence);
  if (!named) return false;
  const words = named[1].trim().toLowerCase().split(/\s+/);
  const own = grantName.toLowerCase();
  return !words.every((word) => own.includes(word));
}

// -----------------------------------------------------------------------------
// Public schools only
// -----------------------------------------------------------------------------

const PUBLIC = String.raw`(?:(?:texas|state-certified|certified|title i|eligible|accredited)\s+)*public\s+(?:(?:and|or|&|,)\s+(?:public\s+)?charter\s+|charter\s+|k-?\s?12\s+|pre-?k-12\s+|elementary\s+|secondary\s+|middle\s+|high\s+)*(?:schools?|school\s+(?:districts?|systems?|teachers?|educators?|employees|staff|classrooms?)|teachers?|educators?|districts?)`;
const PUBLIC_ONLY: RegExp[] = [
  new RegExp(String.raw`\b(?:only|exclusively)\s+(?:open\s+|available\s+)?(?:to\s+|for\s+|by\s+|at\s+)?(?:the\s+)?${PUBLIC}\b`, 'i'),
  new RegExp(String.raw`\b${PUBLIC}\b[^.;,]{0,40}?\s+(?:only|exclusively)\b`, 'i'),
  new RegExp(String.raw`\b(?:limited|restricted)\s+(?:only\s+)?to\s+${PUBLIC}\b`, 'i'),
  new RegExp(String.raw`\bmust\s+(?:be|teach|work)\s+(?:(?:full[- ]time\s+)?(?:a|an|in|at|for|employed by)\s+)*${PUBLIC}\b`, 'i'),
];
const NOT_PUBLIC = String.raw`(?:private|parochial|religious|faith-based|independent|non-?public|catholic)`;
const PRIVATE_OUT: RegExp[] = [
  new RegExp(String.raw`\b${NOT_PUBLIC}(?:\s*(?:,|and|or|\/)\s*${NOT_PUBLIC})*\s+(?:k-?12\s+)?schools?\s+(?:(?:are|is)\s+(?:not\s+eligible|ineligible|excluded|not\s+allowed)|(?:may|can)\s?not\s+apply|cannot\s+apply|not\s+eligible|ineligible|do\s+not\s+qualify|don't\s+qualify)`, 'i'),
  new RegExp(String.raw`\b(?:no|excludes|excluding|not\s+open\s+to)\s+${NOT_PUBLIC}(?:\s*(?:,|and|or|\/)\s*${NOT_PUBLIC})*\s+(?:k-?12\s+)?schools?\b`, 'i'),
];

/** The sentence that limits this grant to public schools (or shuts private ones out), or null. */
export function publicSchoolsOnly(grant: Grant): string | null {
  const own = [grant.eligibility_notes, grant.religious_eligibility_text];
  for (const sentence of sentencesOf(...own)) {
    if (aboutAnotherProgram(sentence, asString(grant.grant_name))) continue;
    for (const part of sentence.split(/;\s*/)) {
      if (PRIVATE_OUT.some((re) => re.test(part))) return sentence;
      if (/\bno\b[^.;]{0,20}\bpublic\b|\bnot\s+(?:limited|restricted)\b/i.test(part)) continue;
      // "must be a public school or a 501(c)(3)", "public, charter or private": public is one of several.
      if (/\b(?:private|parochial|independent|nonprofits?|non-profits?|501)/i.test(part)) continue;
      if (PUBLIC_ONLY.some((re) => re.test(part))) return sentence;
    }
  }
  return null;
}

// -----------------------------------------------------------------------------
// Religious eligibility
// -----------------------------------------------------------------------------

const RELIGIOUS_WORDS = /\b(?:religio\w*|faith[- ]based|church(?:es)?|catholic|parochial|sectarian)\b/i;

/** The record's value, else what the funder's own words clearly say; null when neither says. */
export function religiousEligibilityOf(grant: Grant): { value: ReligiousEligibility | null; words: string | null } {
  const own = asString(grant.religious_eligibility_text).trim();
  if (typeof grant.religious_eligibility === 'string' && grant.religious_eligibility) return { value: grant.religious_eligibility, words: own || null };
  if (own) return { value: parseReligiousEligibility(own), words: own };
  const about = sentencesOf(grant.eligibility_notes).filter((sentence) => RELIGIOUS_WORDS.test(sentence) && !aboutAnotherProgram(sentence, asString(grant.grant_name)));
  const reads = about.map((sentence) => ({ sentence, value: parseReligiousEligibility(sentence) })).filter((read) => read.value !== null);
  const values = new Set(reads.map((read) => read.value));
  if (values.size === 1) return { value: reads[0].value, words: reads[0].sentence };
  return { value: values.size ? 'unclear' : null, words: reads[0]?.sentence ?? null };
}

// -----------------------------------------------------------------------------
// Federal grants: Grants.gov's own applicant list, and SAM.gov
// -----------------------------------------------------------------------------

export interface FederalApplicants {
  words: string;
  /** Any kind of applicant may apply (code 99). */
  open: boolean;
  /** Nonprofits with 501(c)(3) status (12), or without it (13). */
  c3: boolean;
  otherNonprofit: boolean;
  /** "Others" (25): only the listing's text says who. */
  seeText: boolean;
}

/** Who Grants.gov says may apply, or null when the record has no official list. */
export function federalApplicants(grant: Grant): FederalApplicants | null {
  const listed = Array.isArray(grant.federal?.eligible_codes) ? grant.federal.eligible_codes.filter((item) => item && typeof item === 'object') : [];
  if (!listed.length || (grant.user_edited_fields ?? []).includes('applicants')) return null;
  const has = (code: string) => listed.some((item) => asString(item.code) === code);
  const words = `Grants.gov: ${listed.map((item) => asString(item.label) || `applicant type ${asString(item.code)}`).join('; ')}`;
  return { words, open: has('99'), c3: has('12'), otherNonprofit: has('13'), seeText: has('25') };
}

const SAM = /\bSAM\.gov\b|\bSAM registration\b|\bUEI\b/i;
/** The words that ask for a SAM.gov registration (every direct federal application needs one), or null. */
export function samRequirement(grant: Grant): string | null {
  const said = sentencesOf(grant.eligibility_notes, grant.deadline_notes).find((sentence) => SAM.test(sentence) && !/\bnot (?:required|needed)\b|\bno SAM\b/i.test(sentence));
  return said ?? (grant.federal?.opportunity_id ? `Federal opportunity ${asString(grant.federal.opportunity_number) || asString(grant.federal.opportunity_id)} on Grants.gov` : null);
}

// -----------------------------------------------------------------------------
// What the money can't pay for
// -----------------------------------------------------------------------------

const RELIGIOUS_USE = String.raw`(?:worship|prayer|proselyti[sz]\w*|evangeli[sz]\w*|(?:inherently |explicitly )?(?:religious|sectarian) (?:instruction|activit(?:y|ies)|purposes?|uses?|programs?|programming|education|materials|services?|content))`;
const NO_RELIGIOUS_USE = [
  new RegExp(String.raw`\b(?:may not|cannot|can not|can't|must not|not) (?:be )?(?:used?|pay|spent|fund(?:ed)?|support)\b[^.;]{0,60}?\b${RELIGIOUS_USE}`, 'i'),
  new RegExp(String.raw`\b(?:not funded|does not fund|do not fund|will not fund|excludes?|no funds? for|no funding for)\b[^.;]{0,120}?\b${RELIGIOUS_USE}`, 'i'),
  new RegExp(String.raw`\b${RELIGIOUS_USE}\b[^.;]{0,60}? (?:is|are) not (?:eligible|funded|allowed|allowable|permitted)\b`, 'i'),
];
/** The sentence that keeps the money away from worship or religious teaching, or null. */
export function religiousUseBar(grant: Grant): string | null {
  return sentencesOf(grant.eligibility_notes, grant.religious_eligibility_text)
    .filter((sentence) => !aboutAnotherProgram(sentence, asString(grant.grant_name)))
    .find((sentence) => NO_RELIGIOUS_USE.some((pattern) => pattern.test(sentence))) ?? null;
}

// -----------------------------------------------------------------------------
// Tax status
// -----------------------------------------------------------------------------

export interface TaxRequirement {
  /** 501c3: federal tax-exempt status; nonprofit: nonprofit status without naming 501(c)(3). */
  kind: '501c3' | 'nonprofit';
  words: string;
  /** The notes say a fiscal sponsor (or fiscal agent) is fine. */
  sponsorAllowed: boolean;
  /** Asks for the applicant's own IRS letter, which an entity under a group exemption may not have. */
  ownLetter: boolean;
}

const C3 = /501\s*\(?c\)?\s*\(?3\)?/i;
const TAX_EXEMPT = /\btax[- ]exempt\b/i;
const NONPROFIT = /\b(?:non-?\s?profits?|not-for-profit|public charit(?:y|ies)|charitable organizations?)\b/i;
/** A way in for schools that isn't tax status: "K-12 schools or nonprofits", "an NCES number or 501(c)(3)". */
const SCHOOL_ROUTE = /\bNCES\b|\beducational institutions\b|(?<!public |private |nonprofit |non-profit |charter )\bschools?\b(?:\s*,|\s+or\b|\s+and\b)|(?:,|\bor\b|\band\b)\s+(?:k-?12\s+|private\s+|public\s+and\s+private\s+)?schools?\b/i;
const PARISH_ROUTE = /\bnon-?profits?\b[^.;]{0,20}\b(?:and|or)\s+(?:churches|parishes|congregations)\b|\b(?:churches|parishes)\s+(?:and|or)\s+(?:[\w()]+\s+)?non-?profits?\b/i;
/** The list names them outright: "nonprofits serving the area, including parishes and Catholic schools". */
const NAMED: Record<string, RegExp> = { school: /\bincluding\b[^.;]*(?<!public )\bschools\b|\bprivate institutions\b/i, parish: /\bincluding\b[^.;]*\b(?:parishes|churches)\b/i };
/** Mentions that set no requirement. */
const NOT_A_RULE = /\bwithout a 501|\bno 501|\bnot required\b|\bnot (?:a )?requirement\b|\bor for-profit\b|\bpast (?:grantees|winners|recipients)\b|\brecipients included\b/i;

/** What tax status this grant requires of this kind of applicant, or null when the record doesn't require one. */
export function taxRequirement(grant: Grant, kind: string): TaxRequirement | null {
  const all = sentencesOf(grant.eligibility_notes);
  const whole = all.join(' ');
  const federal = federalApplicants(grant);
  if (federal?.open) return null;
  const sponsorAllowed = /\bfiscal(?:ly)?[- ](?:sponsor|agent)/i.test(whole) && !/\bno fiscal (?:sponsor|agent)|\bfiscal (?:sponsors?|agents?)(?:hip)? (?:are|is) not\b/i.test(whole);
  // The Official Catholic Directory lists everyone covered by the bishops' group ruling.
  const ownLetter = /\bdetermination letter\b|\bIRS letter\b/i.test(whole) && !/\bofficial catholic directory\b|\bgroup (?:ruling|exemption)\b/i.test(whole);
  const relevant = all
    .filter((sentence) => !aboutAnotherProgram(sentence, asString(grant.grant_name)))
    .flatMap((sentence) => sentence.split(/;\s+/))
    .filter((part) => !NOT_A_RULE.test(part));
  let found: TaxRequirement | null = null;
  // Once the notes let schools in by themselves, "nonprofits" in a later clause is the other way in.
  let ownWayIn = kind === 'school' && /\bschools (?:apply|register|qualify)\b/i.test(whole) && !/\bnon-?profit (?:private|schools)/i.test(whole);
  for (const part of relevant) {
    const c3 = (C3.test(part) || TAX_EXEMPT.test(part)) && !/\bNCES\b/.test(part);
    if (!c3 && !NONPROFIT.test(part) && !C3.test(part)) continue;
    const route = kind === 'school' ? SCHOOL_ROUTE : kind === 'parish' ? PARISH_ROUTE : null;
    // "nonprofits, including parishes" lets parishes in; "501(c)(3) organizations, including parishes" still asks for the status.
    const asksStatus = /501\s*\(?c\)?\s*\(?3\)?[^.;]{0,60}?,?\s+including\b/i.test(part);
    const open = !asksStatus && (route?.test(part) || NAMED[kind]?.test(part)) && !/\bpublic school or\b|\bas a 501|\bnon-?profit (?:private|elementary|secondary)\b|\bprivate non-?profit\b|\b(?:runs|operates) private schools\b/i.test(part);
    if (open) {
      ownWayIn = true;
      continue;
    }
    if (ownWayIn && !c3) continue;
    const next: TaxRequirement = { kind: c3 ? '501c3' : 'nonprofit', words: part, sponsorAllowed, ownLetter };
    if (!found || (found.kind === 'nonprofit' && c3)) found = next;
  }
  if (federal?.c3 && !found) return { kind: federal.otherNonprofit ? 'nonprofit' : '501c3', words: federal.words, sponsorAllowed, ownLetter };
  const applicants = Array.isArray(grant.applicants) ? grant.applicants : [];
  if (!found && applicants.length && applicants.every((entry) => entry === 'nonprofit')) {
    return { kind: 'nonprofit', words: 'Who applies: nonprofit', sponsorAllowed, ownLetter };
  }
  return found;
}

// -----------------------------------------------------------------------------
// Invitation and letters of inquiry
// -----------------------------------------------------------------------------

const INVITED = /\binvitation[- ]only\b|\b(?:only )?by invitation\b|\bmust be invited\b|\binvited applicants only\b|\bonly invited\b|\b(?:does not|doesn't|do not|not) accept(?:ing)? unsolicited\b|\bunsolicited (?:applications|proposals|requests)(?: for grants)? (?:are )?not\b|\bno unsolicited\b/i;
const OPEN_FIRST_STEP = /\bletters? of (?:inquiry|intent|interest|request)\b|\bLOIs?\b|\binquir(?:y|ies)\b|\bpreliminary (?:letter|proposal)\b|\binterest questionnaire\b/i;

export function invitationRule(grant: Grant): { kind: 'invited_only' | 'two_step'; words: string } | null {
  const all = sentencesOf(grant.deadline, grant.eligibility_notes, grant.deadline_notes)
    .filter((sentence) => !aboutAnotherProgram(sentence, asString(grant.grant_name)) && !/\bmay be invited into\b|\bnot by invitation\b|\bnot invitation[- ]only\b/i.test(sentence));
  const only = all.find((sentence) => INVITED.test(sentence));
  const step = all.find((sentence) => OPEN_FIRST_STEP.test(sentence) && /\binvit|\bfirst\b|\bif approved\b|\bapproved\b|\bopen\b|\bdue\b|\baccepted\b/i.test(sentence));
  if (only && !(/\bother (?:requests|applicants)\b/i.test(only) && OPEN_FIRST_STEP.test(only))) return { kind: 'invited_only', words: only };
  const twoStep = step ?? only;
  return twoStep ? { kind: 'two_step', words: twoStep } : null;
}

// -----------------------------------------------------------------------------
// Matching funds
// -----------------------------------------------------------------------------

const NO_MATCH = /\bno\s+(?:cash\s+|local\s+)?(?:match(?:ing)?|cost[- ]shar\w*)\b|\bmatch(?:ing funds)?\s+(?:is\s+|are\s+)?not\s+required\b|\bwithout (?:a )?match\b/i;
const MATCH = /\b1\s*:\s*1\b|\bdollar[- ]for[- ]dollar\b|\b\d{1,3}\s*%\s+(?:[a-z-]+\s+){0,4}(?:match|cost[- ]share)\b|\bmatching (?:funds|requirement)\b|\b(?:cash|required|local|requires? (?:a )?)\s*match\b|\bcost[- ]shar(?:e|ing)\b|\bat least \d{1,3}\s*% (?:secured|of (?:the )?(?:cost|project)[^.;]{0,30}(?:in hand|secured))|\bafter \d{1,3}\s*% of (?:the )?cost is in hand\b|\bup to \d{1,3}\s*% of the (?:total |project )?cost\b/i;

export interface MatchRequirement {
  words: string;
  /** Share of the total project cost the applicant must cover (0 to 1), when the words settle it. */
  share: number | null;
}

export function matchRequirement(grant: Grant): MatchRequirement | null {
  if (grant.federal?.match_required === false) return null;
  const words = sentencesOf(grant.amount, grant.eligibility_notes, grant.deadline_notes)
    .filter((sentence) => !aboutAnotherProgram(sentence, asString(grant.grant_name)))
    .find((sentence) => MATCH.test(sentence.replace(new RegExp(NO_MATCH.source, 'gi'), ' ')));
  if (!words) return grant.federal?.match_required === true ? { words: 'Grants.gov: cost sharing or matching is required.', share: null } : null;
  if (/\b1\s*:\s*1\b|\bdollar[- ]for[- ]dollar\b/i.test(words)) return { words, share: 0.5 };
  const percent = /\b(\d{1,3})\s*%\s+(?:[a-z-]+\s+){0,4}(?:match|cost[- ]share)\b/i.exec(words);
  const share = percent ? Number(percent[1]) / 100 : null;
  return { words, share: share !== null && share > 0 && share <= 1 ? share : null };
}
