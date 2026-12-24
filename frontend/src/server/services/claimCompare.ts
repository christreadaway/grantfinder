/**
 * Does a text say what a claim says? Rules for the ways a true number makes a false statement: about
 * something else, for another year, "more than" where the fact is exact, up where it went down,
 * "most" or "only" where the fact has neither. They never prove a claim. They find a reason to ask a person.
 */
import { findFigures, isYear, sameFigure, type Figure } from './figures';

const STOP = new Set(
  'about above after also among and any are because been before being below both but can could did does each else ever every for from get had has have her here his how into its just like many may more most much must nor off one only other our out over own per shall she should some such than that the their them then there these they this those through too under until upon use very was way were what when where which while who whom whose why will with within would you your'.split(' '),
);
/** Words that name the same thing, by their first five letters. */
const SAME: Record<string, string> = { child: 'stude', kids: 'stude', pupil: 'stude', learn: 'stude', youth: 'stude', house: 'famil', emplo: 'staff', annua: 'year', yearl: 'year', price: 'cost' };
const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}+/gu, '');

/** Meaningful words in order, cut to five letters so "families" and "family" agree. */
export function stemList(text: string): string[] {
  const words = plain(text).toLowerCase().match(/\p{L}{3,}/gu) ?? [];
  return words.filter((word) => !STOP.has(word)).map((word) => word.slice(0, 5)).map((stem) => SAME[stem] ?? stem);
}

// --- One figure where it stands in a text -----------------------------------

type Bound = 'exact' | 'about' | 'over' | 'under';
const OVER_BEFORE = /(?:\b(?:more than|over|at least|above|upwards? of|greater than|no (?:fewer|less) than|not (?:fewer|less) than|a minimum of|exceed(?:s|ed|ing)?|surpass(?:es|ed|ing)?|beyond)|>)\s*$/i;
const UNDER_BEFORE = /(?:\b(?:less than|fewer than|under|below|nearly|almost|up to|as many as|at most|no more than|not more than|a maximum of|close to|just shy of)|<)\s*$/i;
const ABOUT_BEFORE = /(?:\b(?:about|around|approximately|approx\.?|roughly|some|an estimated)|~)\s*$/i;

interface Mention {
  figure: Figure;
  bound: Bound;
  /** What is counted: the first few meaningful words after it. */
  counted: string[];
  /** "for the gym": what an amount was for. */
  purpose: boolean;
  per: string | null;
  year: number | null;
}

const PERIOD: Record<string, string> = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month', annually: 'year', yearly: 'year' };

function mentions(text: string): Mention[] {
  const whole = text.normalize('NFKC');
  const figures = findFigures(whole, true);
  const years = figures.filter(isYear);
  return figures.map((figure, index) => {
    const end = figure.at + figure.raw.length;
    const before = whole.slice(Math.max(0, figure.at - 30), figure.at);
    const after = whole.slice(end, Math.min(figures[index + 1]?.at ?? whole.length, end + 80)).replace(/^\s*(?:dollars?|percent|per\s+cent)\b/i, '');
    const phrase = after.split(/[.;:!?()\n]|,\s/)[0];
    const orMore = /^\s*(?:\+|or (?:more|greater)\b|plus\b)/i.test(after);
    const orLess = /^\s*or (?:less|fewer)\b/i.test(after);
    const bound: Bound = orMore || (!UNDER_BEFORE.test(before) && OVER_BEFORE.test(before)) ? 'over' : orLess || UNDER_BEFORE.test(before) ? 'under' : ABOUT_BEFORE.test(before) ? 'about' : 'exact';
    const rate = /^\s*(?:\p{L}+\s+)?(?:(?:per|an?|each|every)\s+|\/\s*)(hour|day|week|month|semester|quarter|year|student|child|pupil|family|household|person|teacher|classroom|school)/iu.exec(after)?.[1]?.toLowerCase();
    const period = /^\s*(hourly|daily|weekly|monthly|annually|yearly)\b/i.exec(after)?.[1]?.toLowerCase();
    // "240 students in 2024": the year in the same clause, else the closest one.
    const joined = (year: Figure | undefined, from: number, to: number) => (year && isYear(year) && !/[,;.]|\b(?:and|then|but|while)\b/i.test(whole.slice(from, to)) ? year : undefined);
    const [previous, next] = [figures[index - 1], figures[index + 1]];
    const nearest =
      joined(next, end, next?.at ?? end) ?? joined(previous, (previous?.at ?? 0) + (previous?.raw.length ?? 0), figure.at) ??
      years.filter((year) => year !== figure).sort((a, b) => Math.abs(a.at - figure.at) - Math.abs(b.at - figure.at))[0];
    return {
      figure,
      bound,
      counted: stemList(phrase).slice(0, 3),
      purpose: /^\s*(?:for|towards?)\s/i.test(after),
      per: rate ? (stemList(rate)[0] ?? rate) : period ? PERIOD[period] : null,
      year: nearest?.value ?? null,
    };
  });
}

/** Nearest budget word to an amount: what the claim says the money is. */
function budgetRole(text: string, figure: Figure): string | null {
  const roles: Array<[RegExp, string]> = [[/match/giu, 'match'], [/request|ask|seek|grant/giu, 'requested'], [/other|committed/giu, 'other'], [/total|in all|cost/giu, 'in all']];
  const at = (index: number, length: number) => (index < figure.at ? figure.at - index - length : index - figure.at - figure.raw.length);
  return roles.flatMap(([pattern, role]) => [...text.matchAll(pattern)].map((match) => ({ role, distance: at(match.index, match[0].length) }))).sort((a, b) => a.distance - b.distance)[0]?.role ?? null;
}

/** Why this mention in a fact does not back that mention in a claim; null when nothing speaks against it. */
function mentionProblem(claim: string, said: Mention, fact: string, given: Mention): string | null {
  const raw = `"${said.figure.raw}"`;
  if (said.bound !== given.bound && !(said.bound === 'about' || (said.bound === 'exact' && given.bound === 'about'))) {
    return `The claim and the fact do not agree on whether ${raw} is exact, a minimum or a maximum.`;
  }
  if (isYear(said.figure) && isYear(given.figure)) return null;
  const different = `The cited fact has ${raw}, but it may be about something else.`;
  if (said.figure.kind !== 'money' || (said.purpose && given.purpose)) {
    if (said.counted.length && given.counted.length) {
      if (!given.counted.includes(said.counted[0]) && !said.counted.includes(given.counted[0])) return different;
    } else if (!stemList(fact).some((stem) => stemList(claim).includes(stem))) return different;
  } else if (!stemList(fact).some((stem) => stemList(claim).includes(stem))) return different;
  if (said.per !== given.per) {
    const missing = said.per && !given.per ? !stemList(fact).includes(said.per) && !fact.toLowerCase().includes(said.per) : true;
    if (given.per === 'year' ? said.per : missing) return `The claim and the fact do not agree on what ${raw} is for: each year, month, student or family.`;
  }
  const years = new Set(findFigures(fact).filter(isYear).map((figure) => figure.value));
  if (said.year !== null && given.year !== null && said.year !== given.year && years.size > 1) return `The cited fact gives ${raw} for a different year.`;
  if (/^Budget (?:line|total)/.test(fact) && said.figure.kind === 'money') {
    const role = budgetRole(claim, said.figure);
    const after = fact.normalize('NFKC').slice(given.figure.at + given.figure.raw.length).split(',')[0];
    const amounts = mentions(fact).filter((item) => item.figure.value === said.figure.value);
    if (role && !after.includes(role) && !amounts.some((item) => fact.normalize('NFKC').slice(item.figure.at + item.figure.raw.length).split(',')[0].includes(role))) {
      return `The budget does not show ${raw} as ${role === 'match' ? 'the match' : role === 'requested' ? 'the amount requested' : role === 'other' ? 'other committed money' : 'the total'}.`;
    }
  }
  return null;
}

// --- Words that change what a sentence says ----------------------------------

const UP = /\b(?:grew|grown|growing|rose|risen|rising|increased|increasing|climbed|gained|doubled|tripled|quadrupled|expanded|improved)\b/i;
const DOWN = /\b(?:fell|fallen|falling|declined|declining|dropped|dropping|decreased|decreasing|shrank|shrunk|shrinking|reduced|worsened)\b/i;
const MULTIPLIED = /\b(?:doubled|tripled|quadrupled|twice)\b/i;
const STRONG: RegExp[] = [
  /(?<!\bin )\b(?:all|every|everyone|entire|always)\b/i,
  /(?<!\bat )\b(?:most|mostly|majority)\b(?! recent)/i,
  /\b(?:only|sole)\b/i,
  /\bthe first\b(?! (?:grade|time|year|step|phase|day|week|month|floor))|\b(?:largest|biggest|oldest|highest|lowest|finest|leading)\b|\bbest\b(?! practice)/i,
];
export const NEGATIVE = /\b(?:no|not|never|none|without|lacks?|lacking|cannot|nor|neither|unable|lost|loses|fail(?:s|ed)?|\p{L}+n['\u2019]t)\b/iu;

/** What each "no" or "not" is about: the meaningful words that follow it, up to the next clause. */
function denied(text: string): string[][] {
  return [...text.matchAll(new RegExp(NEGATIVE.source, 'giu'))]
    .map((match) => stemList(text.slice(match.index + match[0].length).split(/[,;.:]|\b(?:but|and|although|yet)\b/i)[0]).slice(0, 4))
    .filter((words) => words.length);
}

/** The first reason these texts, together, may not say what the claim says; null when no rule finds one. */
export function mismatch(claim: string, texts: string[]): string | null {
  const facts = texts.map((text) => ({ text, mentions: mentions(text) }));
  const said = mentions(claim);
  for (const mention of said) {
    if (mention.figure.kind === 'number' && /^(?:zero|one)$/i.test(mention.figure.raw)) continue; // "one of our", "one investment"
    const reasons = facts.flatMap(({ text, mentions: given }) => given.filter((other) => sameFigure(mention.figure, other.figure, text)).map((other) => mentionProblem(claim, mention, text, other)));
    if (!reasons.length) return `The cited fact does not say "${mention.figure.raw}".`;
    if (!reasons.includes(null)) return reasons[0];
  }
  // "From 240 to 200" is not "from 200 to 240".
  const span = (list: Mention[], text: string) => list.flatMap((item, i) => (list[i + 1] && /\bfrom\s*$/i.test(text.normalize('NFKC').slice(0, item.figure.at)) && /\bto\s*$/i.test(text.normalize('NFKC').slice(0, list[i + 1].figure.at)) ? [[item.figure.value, list[i + 1].figure.value]] : []));
  for (const [from, to] of span(said, claim)) {
    if (from !== to && facts.some((fact) => span(fact.mentions, fact.text).some(([a, b]) => a === to && b === from))) return 'The cited fact has these two numbers the other way around.';
  }
  const all = texts.join('\n');
  if ((UP.test(claim) && !UP.test(all)) || (DOWN.test(claim) && !DOWN.test(all))) return `The cited fact does not say this went ${UP.test(claim) && !UP.test(all) ? 'up' : 'down'}.`;
  if (MULTIPLIED.test(claim) && !MULTIPLIED.test(all)) return `The cited fact does not say "${MULTIPLIED.exec(claim)?.[0]}".`;
  for (const pattern of STRONG) {
    const word = pattern.exec(claim)?.[0];
    if (word && !pattern.test(all) && !(pattern === STRONG[0] && /\b100\s*(?:%|percent)/i.test(all))) return `The cited fact does not say "${word}".`;
  }
  const no = denied(all);
  if (denied(claim).some((words) => no.length > 0 && !no.some((other) => other.some((word) => words.includes(word))))) {
    return 'The claim and the fact say "no" or "not" about different things.';
  }
  return null;
}
