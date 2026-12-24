/**
 * Eligibility decided by rules in code, apart from fit: a failed rule can never be outweighed by a
 * score, and an unknown is never treated as a yes. Structured fields are read first, then the
 * grant's own words, conservatively: what they don't settle is `unknown` with the question to ask.
 *
 * Places: geographyRule.ts. Conditions in the notes: grantRules.ts. Dates: grantTiming.ts.
 */
import { parseDeadline } from '../deadlines';
import { asString } from '../json';
import type { Applicant, ApplicantKind, Project } from '../lifecycle/types';
import type { ApplicantType, EligibilityDecision, EligibilityRuleId, Grant, OpportunityLane, RuleCheck, RuleOutcome } from '../types';
import { readGeography } from './geographyRule';
import { federalApplicants, invitationRule, matchRequirement, publicSchoolsOnly, religiousEligibilityOf, religiousUseBar, samRequirement, taxRequirement } from './grantRules';
import { applicationWindow, awardTypeOf, deadlineInfo, freshForDays, freshnessOf } from './grantTiming';

export { applicationWindow, awardTypeOf, deadlineInfo, freshnessOf } from './grantTiming';
export type { DeadlineInfo } from './grantTiming';

export const ELIGIBILITY_VERSION = 'elig_v1';

/** Why a funder that doesn't fund religious organizations is ruled out (every GrantFinder user is a Catholic parish or school). */
export const RELIGIOUS_EXCLUDED_REASON =
  'Not eligible: this funder does not fund religious organizations or religious schools (per the grant database). No need to apply.';

type Check = Omit<RuleCheck, 'rule' | 'evidence'> & { words?: string | null };

const CHECK_DATES = "Check the funder's site for the next application dates.";
const KIND_WORDS: Record<ApplicantKind, string> = { parish: 'a parish', school: 'a school', diocese: 'a diocese', nonprofit: 'a nonprofit' };
const NOUNS: Record<ApplicantType, string> = { school: 'schools', parish: 'parishes', diocese: 'dioceses', teacher: 'teachers', family: 'families', nonprofit: 'nonprofits' };

const pass = (reason: string, words?: string | null): Check => ({ outcome: 'pass', reason, words });
const conditional = (reason: string, task: string, words?: string | null): Check => ({ outcome: 'conditional', reason, task, words });
const unknown = (reason: string, task: string, words?: string | null): Check => ({ outcome: 'unknown', reason, task, words });
const fail = (reason: string, words?: string | null, task?: string): Check => ({ outcome: 'fail', reason, words, ...(task ? { task } : {}) });

function longDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(Date.UTC(year, month - 1, day)));
}

function list(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? '';
}

function applicantTypes(grant: Grant): ApplicantType[] {
  return Array.isArray(grant.applicants) ? grant.applicants.filter((entry) => entry in NOUNS) : [];
}

const taxConfirmed = (applicant: Applicant) => applicant.tax_status === '501c3_own' || applicant.tax_status === '501c3_group_exemption';

// =============================================================================
// Rules
// =============================================================================

function religiousRule(grant: Grant, applicant: Applicant): Check {
  const { value, words } = religiousEligibilityOf(grant);
  const evidence = words ?? (value ? `Religious eligibility: ${value.replace(/_/g, ' ')}` : null);
  if (value === 'excluded') return fail(RELIGIOUS_EXCLUDED_REASON, evidence);
  if (value === 'eligible') return pass('Religious organizations may apply.', evidence);
  if (value === 'secular_purpose_only') return pass('Religious organizations may apply, for non-religious uses.', evidence);
  return unknown(
    "The grant record doesn't settle whether a religious organization may apply.",
    `Ask the funder: "May ${applicant.kind === 'school' ? 'a Catholic school' : applicant.kind === 'parish' ? 'a Catholic parish' : 'a Catholic organization'} apply?"`,
    evidence,
  );
}

interface Channel {
  check: Check;
  route: string;
  /** Someone other than the applicant submits (teachers, families, the diocese), so its tax status doesn't matter. */
  indirect: boolean;
}

/** A national society whose local groups apply, never the parish or school that hosts one. */
const LOCAL_GROUPS = /\bvincent de paul\b|\bSVdP\b/i;

function applicantRule(grant: Grant, applicant: Applicant): Channel {
  const types = applicantTypes(grant);
  const { kind, name } = applicant;
  const words = types.length ? `Who applies: ${types.join(', ')}` : null;
  const direct = awardTypeOf(grant) === 'service' && kind === 'school' ? `${name} takes part through the public school district` : `${name} applies`;
  const own = (check: Check, route = direct): Channel => ({ check, route, indirect: false });

  const publicOnly = kind === 'diocese' ? null : publicSchoolsOnly(grant);
  if (publicOnly) return own(fail('Not eligible: this grant is limited to public schools.', publicOnly));

  const federal = federalApplicants(grant);
  if (federal) {
    if (federal.open) return own(pass('Any kind of organization may apply.', federal.words));
    if (federal.c3 || federal.otherNonprofit) {
      return own(
        taxConfirmed(applicant) && !federal.c3
          ? unknown('Grants.gov lists only nonprofits without 501(c)(3) status.', 'Ask the agency contact whether a 501(c)(3) can apply.', federal.words)
          : conditional('Nonprofits may apply, according to Grants.gov.', "Read the full eligibility section of the listing: it can narrow who may apply.", federal.words),
      );
    }
    const others = federal.words.replace(/^Grants\.gov: /, '');
    if (types.includes(kind)) return own(unknown('Grants.gov and the grant record disagree about who may apply.', `Ask the agency contact whether ${KIND_WORDS[kind]} can apply.`, federal.words));
    if (federal.seeText) return own(unknown('Grants.gov says to read the listing for who may apply.', `Read the eligibility section of the listing: can ${KIND_WORDS[kind]} apply?`, asString(grant.federal?.eligibility_text) || federal.words));
    return own(fail(`Not eligible: Grants.gov limits this to other kinds of applicants (${others.slice(0, 200)}).`, federal.words));
  }

  if (!types.length) {
    return own(unknown("The grant record doesn't say who may apply.", `Check the funder's rules: can ${KIND_WORDS[kind]} apply?`));
  }
  if (types.includes(kind)) {
    const notes = asString(grant.eligibility_notes).slice(0, 5000);
    const noun = kind === 'school' ? 'schools?' : kind === 'parish' ? '(?:parish(?:es)?|churches)' : null;
    const denied = noun ? new RegExp(String.raw`(?:^|[.;]\s*)${noun} (?:are|is) not (?:eligible|the applicants?)\b[^.;]*|(?:^|[.;]\s*)${noun} (?:cannot|can not|may not) apply\b[^.;]*`, 'i').exec(notes) : null;
    if (denied) return own(unknown('The grant record contradicts itself about who may apply.', `Ask the funder whether ${KIND_WORDS[kind]} can apply.`, denied[0].replace(/^[.;\s]+/, '')));
    return own(pass(`${NOUNS[kind].charAt(0).toUpperCase()}${NOUNS[kind].slice(1)} may apply.`, words));
  }

  const indirect = (outcome: 'teacher' | 'family' | 'diocese'): Channel => {
    if (outcome === 'teacher') {
      return {
        indirect: true,
        route: kind === 'school' ? 'Your teachers apply individually' : "Your school's teachers apply individually",
        check: conditional('Teachers apply for this one themselves; the organization does not.', 'Share it with a teacher who can apply.', words),
      };
    }
    if (outcome === 'diocese') {
      return { indirect: true, route: 'The diocese applies', check: conditional('Only the diocese can submit this application.', 'Ask your diocesan office to include your project in its request.', words) };
    }
    return { indirect: true, route: 'Families apply', check: conditional('Families apply for this one themselves; the organization does not.', 'Share it with your families.', words) };
  };
  if (types.includes('teacher')) return indirect('teacher');
  if (types.includes('diocese')) return indirect('diocese');

  if (types.includes('nonprofit') && kind !== 'nonprofit') {
    const about = `${asString(grant.funder)} ${asString(grant.eligibility_notes)}`;
    if (LOCAL_GROUPS.test(about)) {
      const route = 'Your St. Vincent de Paul Conference applies';
      return { indirect: true, route, check: conditional('Only a St. Vincent de Paul Conference can apply, not the parish or school.', 'Find out whether your parish has a Conference that would apply.', words) };
    }
    const doubt = /\bnot addressed\b|\bunconfirmed\b|\bconfirm (?:with|by)\b/i.test(about);
    if (taxConfirmed(applicant) && !doubt) {
      return own(conditional('Open to nonprofits. The record does not name parishes or schools.', `Confirm with the funder that ${KIND_WORDS[kind]} can apply as a nonprofit.`, words));
    }
    return own(unknown("Open to nonprofits. The record doesn't say whether that includes you.", `Ask the funder whether ${KIND_WORDS[kind]} can apply as a nonprofit.`, words));
  }
  // A grant for schools and their families is out of a parish's reach either way.
  if (types.includes('family') && !(kind === 'parish' && types.includes('school'))) return indirect('family');

  const only = list(types.map((type) => NOUNS[type]));
  if (kind === 'diocese') {
    return { indirect: true, route: `Your ${only} apply`, check: conditional(`Only ${only} may apply, not the diocese.`, `Share it with your ${only}.`, words) };
  }
  // A stand-in parish built from the setup profile may well have a school nobody has entered yet.
  if (applicant.derived && kind === 'parish' && types.includes('school')) {
    return own(unknown('Only schools may apply. Your profile does not say whether you have one.', 'Add your school under Who can apply, if you have one.', words), 'Your school applies');
  }
  return own(fail(`Not eligible: only ${only} may apply, and ${name} is ${KIND_WORDS[kind]}.`, words, `If your ${only.replace(/schools/, 'school').replace(/parishes/, 'parish').replace(/nonprofits/, 'nonprofit')} would apply, add it under Who can apply.`));
}

/** A federal application can't go in until the applicant is registered in SAM.gov. Said with who may apply, because it is about the applicant. */
function withSam(channel: Channel, grant: Grant, applicant: Applicant): Channel {
  const words = channel.indirect || channel.check.outcome === 'fail' || applicant.sam_registered === 'yes' ? null : samRequirement(grant);
  if (!words) return channel;
  const said = applicant.sam_registered === 'no' ? 'You are not registered in SAM.gov, and this grant requires it.' : 'This grant requires a SAM.gov registration, and yours is not confirmed.';
  const task = applicant.sam_registered === 'no' ? 'Register at SAM.gov now. It is free and can take several weeks.' : 'Check your SAM.gov registration, and say so under Who can apply. Registering is free and can take several weeks.';
  if (channel.check.outcome === 'pass') return { ...channel, check: conditional(said, task, words) };
  return { ...channel, check: { ...channel.check, reason: `${channel.check.reason} ${said}`, task: [channel.check.task, task].filter(Boolean).join(' ') } };
}

function taxRule(grant: Grant, applicant: Applicant, channel: Channel): Check {
  if (channel.indirect) return pass("Your tax status doesn't matter here, because someone else submits the application.");
  const need = taxRequirement(grant, applicant.kind);
  if (!need) return pass("The grant record doesn't ask for 501(c)(3) or nonprofit status.");
  const label = need.kind === '501c3' ? '501(c)(3) status' : 'nonprofit status';
  switch (applicant.tax_status) {
    case '501c3_own':
      return pass(`Requires ${label}, which you have confirmed.`, need.words);
    case '501c3_group_exemption':
      if (need.ownLetter) {
        return conditional(
          `Requires ${label}. You are covered by a group exemption, and the funder asks for an IRS letter.`,
          "Ask the funder if it accepts the bishops' conference group ruling letter with your Official Catholic Directory listing.",
          need.words,
        );
      }
      return pass(`Requires ${label}, which you have through a group exemption.`, need.words);
    case 'fiscal_sponsor':
      if (need.sponsorAllowed) return conditional(`Requires ${label}, and a fiscal sponsor is accepted.`, 'Get your fiscal sponsor to agree to this application in writing.', need.words);
      return unknown(`Requires ${label}. The record doesn't say a fiscal sponsor is accepted.`, 'Ask the funder whether you can apply through a fiscal sponsor.', need.words);
    case 'not_exempt':
      if (need.sponsorAllowed) return conditional(`Requires ${label}, which you don't have, but a fiscal sponsor is accepted.`, 'Find a 501(c)(3) that will act as your fiscal sponsor.', need.words);
      if (need.kind === '501c3') return fail('Not eligible: this grant requires 501(c)(3) status, which you said you do not have.', need.words);
      return unknown('Requires nonprofit status. You said you are not tax exempt.', 'Ask the funder what proof of nonprofit status it takes.', need.words);
    default:
      return unknown(`Requires ${label}, and yours is not confirmed.`, 'Confirm your tax status under Who can apply (many Catholic parishes and schools are covered by a group exemption).', need.words);
  }
}

function programRule(grant: Grant, today: string): Check {
  const status = asString(grant.status).trim();
  const words = `Status: ${status || 'not stated'}`;
  if (status.toUpperCase() === 'CLOSED' || /^closed\b/i.test(asString(grant.deadline).trim())) return fail('This grant is marked CLOSED in the database.', words);
  const ended = /[^.;]*\b(?:program|grant|fund) (?:has been |has |was |is )?(?:discontinued|ended|permanently closed|no longer offered)\b[^.;]*/i.exec(`${asString(grant.eligibility_notes)} ${asString(grant.deadline_notes)}`.slice(0, 6000));
  if (ended) return unknown('The notes say this program may have ended.', "Check the funder's site to see if it is still offered.", ended[0].trim());
  const window = applicationWindow(grant, today);
  if (window.state === 'open') {
    if (status === 'OPEN' || status === 'Rolling') return pass('Taking applications, according to the grant record.', words);
    return conditional('It looks open by its dates, but the record says to check.', "Confirm on the funder's site that it is taking applications.", words);
  }
  if (window.opens) return conditional(`Not open yet. Applications open around ${longDate(window.opens)}.`, `Come back around ${longDate(window.opens)}.`, asString(grant.deadline_notes).slice(0, 240) || words);
  if (deadlineInfo(grant, today).deadline_kind === 'estimated') return conditional('It runs every year, but nothing says it is taking applications now.', CHECK_DATES, words);
  return unknown('Nothing in the record says it is taking applications now.', CHECK_DATES, asString(grant.deadline_notes).slice(0, 240) || words);
}

function deadlineRule(grant: Grant, today: string): Check {
  const info = deadlineInfo(grant, today);
  const text = asString(grant.deadline).trim();
  const words = `Deadline: ${text || 'not stated'}`;
  if (info.deadline_kind === 'passed') return fail(`Deadline passed (${text}). Check the funder's website for the next cycle.`, words);
  if (info.deadline_kind === 'rolling') return pass('No fixed deadline.', words);
  if (info.deadline_kind === 'fixed' && info.next_deadline) return pass(`Due ${longDate(info.next_deadline)}${info.days_left === 0 ? ', which is today' : ''}.`, words);
  if (info.deadline_kind === 'estimated' && info.next_deadline) {
    return conditional(
      `Usually due around ${longDate(info.next_deadline).replace(/, \d{4}$/, '')} each year. That is an estimate, not a posted date.`,
      `Confirm the date for ${info.next_deadline.slice(0, 4)} on the funder's site.`,
      words,
    );
  }
  return unknown('No deadline is posted.', CHECK_DATES, asString(grant.deadline_notes).slice(0, 240) || words);
}

function invitationCheck(grant: Grant): Check {
  const rule = invitationRule(grant);
  if (!rule) return pass('No invitation is needed, as far as the record says.');
  if (rule.kind === 'invited_only') return unknown('By invitation only.', 'Contact the funder and ask how it chooses who to invite. Apply only if invited.', rule.words);
  return conditional('Starts with a short first step (an inquiry or letter). Only some applicants are asked for a full application.', "Send the first step before the full application, and check whether it has its own due date.", rule.words);
}

const EXCLUDED_USE = /\b(?:not funded|does not fund|do not fund|will not fund|cannot fund|not for|no|excludes?|generally does not fund)\b[:\s]([^.]*)/gi;
/** Project tags against words funders use to leave a cost out. */
const TAG_WORDS: Record<string, RegExp> = {
  capital: /\bcapital\b|\bconstruction\b|\bbuilding (?:projects|renovations)\b/i,
  facilities: /\bconstruction\b|\bbuilding renovations\b/i,
  operations: /\boperating (?:costs|expenses|support)\b|\bday-to-day operating\b|\bgeneral operations\b/i,
  scholarships: /\bscholarships?\b/i,
  tuition_assistance: /\btuition\b|\bscholarships?\b/i,
};

function fundsUseRule(grant: Grant, project: Project | null): Check {
  const { value, words } = religiousEligibilityOf(grant);
  const bar = religiousUseBar(grant);
  const evidence = bar ?? words ?? 'Religious eligibility: secular purpose only';
  const secularOnly = value === 'secular_purpose_only' || bar !== null;
  if (secularOnly) {
    if (!project) return conditional('The money may only pay for non-religious work.', 'Choose a project with a non-religious purpose, such as tutoring, safety, food or books.', evidence);
    if (project.purpose === 'religious') return fail(`Not eligible for this project: the money can't pay for religious work, and "${project.name}" is religious.`, evidence);
    if (project.purpose === 'mixed') return conditional(`The money can only pay for the non-religious part of "${project.name}".`, 'Split the budget so the grant pays only for the non-religious part.', evidence);
    if (project.purpose !== 'secular') return unknown(`The money may only pay for non-religious work, and "${project.name}" isn't marked either way.`, 'Say on the project whether its purpose is religious.', evidence);
  }
  if (project) {
    const notes = asString(grant.eligibility_notes).slice(0, 5000);
    for (const match of notes.matchAll(EXCLUDED_USE)) {
      const clash = (Array.isArray(project.tags) ? project.tags : []).find((tag) => TAG_WORDS[tag]?.test(match[1]));
      if (clash) return unknown(`The notes list costs this grant won't pay for that may include "${project.name}".`, "Check the project's budget against what the funder leaves out.", match[0].trim());
    }
    if (secularOnly) return pass(`"${project.name}" is non-religious, which this grant requires.`, evidence);
  }
  return pass('Nothing in the record rules out this use of the money.');
}

function matchRule(grant: Grant, project: Project | null): Check {
  const need = matchRequirement(grant);
  if (!need) return pass('No matching money is asked for, as far as the record says.');
  const larger = /\b(?:over|above|more than) \$\d/i.test(need.words);
  const committed = (project?.committed ?? []).filter((entry) => entry.status === 'committed' && entry.counts_as_match).reduce((sum, entry) => sum + entry.amount_cents, 0);
  const total = project?.total_cost_cents ?? null;
  if (project && need.share !== null && total && committed >= Math.ceil(total * need.share)) return pass('You need matching money, and the project has enough committed.', need.words);
  return conditional(
    larger ? 'Larger requests need matching money.' : committed > 0 ? 'You need matching money. Some is committed, but maybe not enough.' : 'You need matching money, and none is confirmed.',
    'Line up the matching money, and check exactly how the funder counts it.',
    need.words,
  );
}

const GRANT_LISTS = /(?:^|\.)(?:grantwatch|instrumentl|grantstation|getedfunding|grants4teachers|fundsnetservices|terravivagrants|grantgopher|causeiq|candid|guidestar|insidephilanthropy|google|bing|facebook|linkedin)\.[a-z]+$/i;

function site(url: string | null | undefined): string | null {
  try {
    const host = new URL(asString(url)).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.');
    return parts.length > 2 && !/^(?:gov|edu|org|com|state|k12)$/.test(parts[parts.length - 2]) ? parts.slice(-2).join('.') : host;
  } catch {
    return null;
  }
}

/** A web-found grant counts as sourced only when one of its sources is on the funder's own site. */
function hasOfficialSource(grant: Grant): boolean {
  const own = site(grant.url);
  if (!own || GRANT_LISTS.test(own)) return false;
  return (Array.isArray(grant.sources) ? grant.sources : []).some((source) => site(source) === own);
}

function freshnessRule(grant: Grant, today: string): Check {
  const task = `Open the funder's site and confirm the deadline and rules${grant.url ? '' : ' (the record has no link yet)'}.`;
  const freshness = freshnessOf(grant, today);
  const words = `Last checked: ${grant.last_verified || 'never'}`;
  if (grant.lead_status === 'unconfirmed') return unknown('This is a lead. Nobody has confirmed its details on the funder\'s site.', task, words);
  if (grant.source === 'web_discovery' && grant.lead_status !== 'confirmed' && !hasOfficialSource(grant)) return unknown("Found by a web search, without a page on the funder's own site to back it up.", task, words);
  if (freshness === 'never') return unknown("This record has never been checked against the funder's site.", task, words);
  if (freshness === 'stale') {
    return unknown(`Last checked ${longDate(asString(grant.last_verified))}, more than ${freshForDays(grant, today)} days ago.`, task, words);
  }
  if (grant.confidence === 'partial') return conditional("Some details could not be confirmed on the funder's site.", "Read the funder's page for the details the notes call unconfirmed.", words);
  return pass(`Checked against the funder's site on ${longDate(asString(grant.last_verified))}.`, words);
}

// =============================================================================
// Decision
// =============================================================================

function laneOf(outcome: RuleOutcome, grant: Grant, today: string): OpportunityLane {
  if (outcome === 'fail') return 'not_eligible';
  if (applicationWindow(grant, today).state !== 'open') return 'watch';
  return outcome === 'unknown' ? 'verify' : 'pursue';
}

const RANK: Record<RuleOutcome, number> = { pass: 0, conditional: 1, unknown: 2, fail: 3 };

/** The record fields each rule reads, best proof first. */
const PROOF_FIELDS: Partial<Record<EligibilityRuleId, string[]>> = {
  religious_eligibility: ['religious_eligibility_text', 'religious_eligibility'],
  applicant_type: ['applicants'],
  geography: ['geography'],
  program_status: ['status'],
  deadline: ['deadline'],
};

/** The funder's exact words for the field a rule read, when discovery checked them against the page. */
function provenWords(grant: Grant, rule: EligibilityRuleId): { text: string; source_url: string | null } | null {
  const proofs = Array.isArray(grant.evidence) ? grant.evidence : [];
  for (const field of PROOF_FIELDS[rule] ?? []) {
    // The person's own correction isn't what the page said.
    if ((grant.user_edited_fields ?? []).some((edited) => edited === field)) continue;
    const proof = proofs.find((item) => item?.field === field && asString(item.quote).trim());
    if (proof) return { text: asString(proof.quote).slice(0, 400), source_url: asString(proof.url) || null };
  }
  return null;
}

/** GrantFinder's own note on a retired starter grant (services/discovery.ts) is not the funder's words. */
function withoutOwnNote(grant: Grant): Grant {
  const notes = asString(grant.eligibility_notes);
  const at = notes.indexOf("No longer in GrantFinder's starter database");
  if (at < 0) return grant;
  const rest = notes.slice(at).replace(/^[\s\S]*?Check the funder's site before applying\.?\s*/, '');
  return { ...grant, eligibility_notes: `${notes.slice(0, at)}${rest === notes.slice(at) ? '' : rest}`.trim() || null };
}

/** One grant, one applicant, optionally one project. Pure: no storage, no clock (pass today). */
export function evaluateEligibility(record: Grant, applicant: Applicant, project: Project | null, today: string): EligibilityDecision {
  const grant = withoutOwnNote(record);
  const source = (Array.isArray(grant.sources) ? grant.sources : [])[0] ?? (asString(grant.url) || null);
  const channel = withSam(applicantRule(grant, applicant), grant, applicant);
  const place = readGeography(grant, applicant);
  const checks: Array<[EligibilityRuleId, Check]> = [
    ['religious_eligibility', religiousRule(grant, applicant)],
    ['applicant_type', channel.check],
    ['geography', { outcome: place.outcome, reason: place.reason, task: place.task, words: place.words }],
    ['tax_status', taxRule(grant, applicant, channel)],
    ['program_status', programRule(grant, today)],
    ['deadline', deadlineRule(grant, today)],
    ['invitation', invitationCheck(grant)],
    ['use_of_funds', fundsUseRule(grant, project)],
    ['match_funds', channel.indirect ? pass('Whoever applies handles any matching money.') : matchRule(grant, project)],
    ['source_freshness', freshnessRule(grant, today)],
  ];
  const rules = checks.map(([rule, { words, task, ...check }]): RuleCheck => ({
    rule,
    outcome: check.outcome,
    reason: check.reason,
    evidence: provenWords(grant, rule) ?? (words ? { text: words.slice(0, 400), source_url: source } : null),
    task: task ?? null,
  }));
  const outcome = rules.reduce<RuleOutcome>((worst, rule) => (RANK[rule.outcome] > RANK[worst] ? rule.outcome : worst), 'pass');
  return {
    grant_id: grant.id,
    applicant_id: applicant.id,
    applicant_name: applicant.name,
    project_id: project?.id ?? null,
    outcome,
    lane: laneOf(outcome, grant, today),
    route: channel.route,
    rules,
    as_of: today,
    engine_version: ELIGIBILITY_VERSION,
  };
}

/** The best decision across applicants (pass, then conditional, unknown, fail). Null without applicants. */
export function bestEligibility(grant: Grant, applicants: Applicant[], project: Project | null, today: string): EligibilityDecision | null {
  const types = applicantTypes(grant);
  // On a tie, the school comes first for teacher and family grants: that is where the teachers and families are.
  const preferSchool = !types.includes('parish') && (types.includes('teacher') || types.includes('family'));
  const open = (decision: EligibilityDecision) => decision.rules.filter((rule) => rule.outcome !== 'pass').length;
  return (
    applicants
      .map((applicant) => ({ applicant, decision: evaluateEligibility(grant, applicant, project, today) }))
      .sort(
        (a, b) =>
          RANK[a.decision.outcome] - RANK[b.decision.outcome] ||
          (preferSchool ? Number(b.applicant.kind === 'school') - Number(a.applicant.kind === 'school') : 0) ||
          open(a.decision) - open(b.decision),
      )[0]?.decision ?? null
  );
}

/** The reasons a grant is ruled out, for one-line explanations. */
export function failureReason(decision: EligibilityDecision): string {
  return decision.rules.filter((rule) => rule.outcome === 'fail').map((rule) => rule.reason).join(' ');
}

/** True when the deadline text is a yearly date, whose next occurrence is only an estimate. */
export function isEstimatedDeadline(deadline: string | null | undefined, today: string): boolean {
  return /^annual/i.test(asString(deadline).trim()) && parseDeadline(deadline, today) !== null;
}
