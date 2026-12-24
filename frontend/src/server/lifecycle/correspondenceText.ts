/**
 * Plain-code checks on text: is a quote really in the message, can a date be read from it, and
 * which figures (amounts, dates, numbers, addresses) does a sentence state. No AI here: these are
 * what an AI answer is checked against.
 */
import { addDaysIso, parseDate } from '../deadlines';

const LOOKALIKES: Record<string, string> = Object.fromEntries(
  [...'\u0430a\u0435e\u043Eo\u0440p\u0441c\u0445x\u0443y\u0456i\u0458j\u0455s\u0501d\u051Dw\u0432b\u043Ch\u0442t\u043Cm\u043Ak\u0410A\u0412B\u0415E\u041AK\u041CM\u041DH\u041EO\u0420P\u0421C\u0422T\u0425X\u0406I\u0408J\u0405S\u051CW\u03B1a\u03BFo\u03C1p\u03BDv\u03B9i\u0391A\u0392B\u0395E\u0397H\u0399I\u039AK\u039CM\u039DN\u039FO\u03A1P\u03A4T\u03A7X\u0396Z'.matchAll(/(.)(.)/gu)].map((pair) => [pair[1], pair[2]]),
);

/** For the checks only, never for a quote: full-width, look-alike and invisible characters read as the plain ones they pass for. */
export const unmasked = (text: string) =>
  text.normalize('NFKC').replace(/[\u00AD\u200B-\u200F\u2060-\u2064\u202A-\u202E\uFEFF]/g, '').replace(/[\u0370-\u03FF\u0400-\u052F]/g, (char) => LOOKALIKES[char] ?? char);

/** Whitespace and quote marks only: a quote that differs in any other way isn't word for word. */
export function normalizeQuote(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/[\s\u00A0\u200B\uFEFF]+/g, ' ')
    .trim();
}

export interface QuotePlace {
  source: number;
  start: number;
  end: number;
}

/** Where a quote stands in the (normalized) sources, or null when it isn't there word for word. */
export function findQuote(quote: string, normalizedSources: string[]): QuotePlace | null {
  const wanted = normalizeQuote(quote);
  if (wanted.length < 8 || !wanted.includes(' ')) return null; // a stray word proves nothing
  for (let source = 0; source < normalizedSources.length; source++) {
    const start = normalizedSources[source].indexOf(wanted);
    if (start !== -1) return { source, start, end: start + wanted.length };
  }
  return null;
}

/** Two quotes cover the same words: they share at least half of the shorter one. */
export function samePlace(a: QuotePlace, b: QuotePlace): boolean {
  if (a.source !== b.source) return false;
  const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return shared * 2 >= Math.min(a.end - a.start, b.end - b.start);
}

// --- Dates -------------------------------------------------------------------

const MONTH = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const two = (n: number) => String(n).padStart(2, '0');
const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

interface FoundDate {
  /** YYYY-MM-DD, or --MM-DD when no year is written. */
  value: string;
  start: number;
  end: number;
}

function datesIn(text: string): FoundDate[] {
  const found: FoundDate[] = [];
  const add = (match: RegExpMatchArray, year: string | undefined, month: number, day: number) => {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (found.some((other) => start < other.end && end > other.start)) return;
    // 2028 is a leap year, so "February 29" without a year is a real day.
    const fullYear = year ? (year.length === 2 ? `20${year}` : year) : '2028';
    if (!parseDate(`${fullYear}-${month}-${day}`)) return;
    found.push({ value: `${year ? fullYear : '-'}-${two(month)}-${two(day)}`, start, end });
  };
  for (const m of text.matchAll(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g)) add(m, m[1], +m[2], +m[3]);
  for (const m of text.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/g)) add(m, m[3], +m[1], +m[2]);
  for (const m of text.matchAll(new RegExp(`\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4})\\b)?`, 'gi'))) add(m, m[3], monthOf(m[1]), +m[2]);
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\b\\.?(?:,?\\s+(\\d{4})\\b)?`, 'gi'))) add(m, m[3], monthOf(m[2]), +m[1]);
  for (const m of text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/g)) add(m, undefined, +m[1], +m[2]);
  return found;
}

/**
 * True when `date` can be read from the quote. A date written without a year is the next one on or
 * after `anchor` (the day the message was written).
 */
export function dateReadableIn(quote: string, date: string, anchor: string): boolean {
  return datesIn(normalizeQuote(quote)).some(({ value }) => {
    if (!value.startsWith('--')) return value === date;
    return value.slice(2) === date.slice(5) && date >= anchor && date < addDaysIso(anchor, 366);
  });
}

// --- Figures -------------------------------------------------------------------

const WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, million: 1000000,
};
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, billion: 1e9 };

const plain = (value: number) => String(Number(value.toFixed(4)));

/**
 * Every figure a text states, as comparable tokens: "$:18500", "d:2027-03-03", "md:03-03",
 * "n:312", "%:15", "u:name@example.org", "w:friday". "$18,500.00", "18,500 dollars" and "$18.5K" are one token.
 */
export function figuresIn(raw: string): Set<string> {
  let text = normalizeQuote(unmasked(raw)).replace(/^\s*\d{1,2}[.)]\s+/, '');
  const tokens = new Set<string>();
  const take = (pattern: RegExp, token: (match: RegExpMatchArray) => string | null) => {
    text = text.replace(pattern, (...args) => {
      const groups = args.slice(0, args.findIndex((arg, i) => i > 0 && typeof arg === 'number')) as string[];
      const value = token(groups as unknown as RegExpMatchArray);
      if (value === null) return groups[0];
      tokens.add(value);
      return ' ; ';
    });
  };
  take(/https?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+/gi, (m) => `u:${m[0].toLowerCase().replace(/[.,;/]+$/, '')}`);
  take(/\b501\s?\(c\)\s?\(?3\)?/gi, () => 'n:501c3');
  take(/\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(k|m|thousand|million|billion)\b)?/gi, (m) => `$:${plain(Number(m[1].replace(/,/g, '')) * (SCALE[(m[2] ?? '').toLowerCase()] ?? 1))}`);
  take(/\b(\d[\d,]*(?:\.\d+)?)(?:\s(thousand|million|billion))?\s(?:US\s)?dollars\b/gi, (m) => `$:${plain(Number(m[1].replace(/,/g, '')) * (SCALE[(m[2] ?? '').toLowerCase()] ?? 1))}`);
  for (const date of datesIn(text).sort((a, b) => b.start - a.start)) {
    tokens.add(date.value.startsWith('--') ? `md:${date.value.slice(2)}` : `d:${date.value}`);
    text = `${text.slice(0, date.start)} ; ${text.slice(date.end)}`;
  }
  take(new RegExp(`\\b(${MONTH})\\.?,?\\s+(\\d{4})\\b`, 'gi'), (m) => `ym:${m[2]}-${two(monthOf(m[1]))}`);
  take(/\b(?:in|by|until|through|since|early|late|mid-?|this|next|last|end of|before|after)\s+(January|February|March|April|May|June|July|August|September|October|November|December)\b/g, (m) => `mo:${two(monthOf(m[1]))}`);
  take(new RegExp(`\\b(${WEEKDAYS.join('|')})s?\\b`, 'gi'), (m) => `w:${m[1].toLowerCase()}`);
  take(/\b(\d[\d,]*(?:\.\d+)?)\s?(?:%|percent\b)/gi, (m) => `%:${plain(Number(m[1].replace(/,/g, '')))}`);
  take(/\b(\d{1,3})(?:st|nd|rd|th)\b/gi, (m) => `o:${m[1]}`);
  take(/(\d[\d,]*(?:\.\d+)?)(?:\s?(thousand|million|billion)\b)?/gi, (m) => {
    const value = Number(m[1].replace(/,/g, '')) * (SCALE[(m[2] ?? '').toLowerCase()] ?? 1);
    return Number.isFinite(value) ? `n:${plain(value)}` : null;
  });
  // "your two questions" counts what is in the message, not a fact about the organization.
  text = text.replace(/\b(?:two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:follow-up|remaining|other|specific)\s+)?(?:questions|clarifications|items|points|requests|attachments|topics)\b/gi, ' ');
  take(new RegExp(`\\b(${Object.keys(WORDS).join('|')})s?\\b`, 'gi'), (m) => `n:${WORDS[m[1].toLowerCase()]}`);
  return tokens;
}

/** The figures a piece of evidence can back: its own, plus the shorter ways of writing its dates. */
export function figuresBackedBy(evidence: string, looseMoney = false): Set<string> {
  const tokens = figuresIn(evidence);
  for (const token of [...tokens]) {
    const [kind, value] = [token.slice(0, token.indexOf(':')), token.slice(token.indexOf(':') + 1)];
    if (kind === 'd') {
      const [year, month, day] = value.split('-');
      const weekday = WEEKDAYS[new Date(`${value}T00:00:00Z`).getUTCDay()];
      for (const extra of [`md:${month}-${day}`, `ym:${year}-${month}`, `mo:${month}`, `n:${year}`, `o:${Number(day)}`, `w:${weekday}`]) tokens.add(extra);
    } else if (kind === 'md') {
      tokens.add(`mo:${value.slice(0, 2)}`).add(`o:${Number(value.slice(3))}`);
    } else if (kind === 'ym') {
      tokens.add(`mo:${value.slice(5)}`).add(`n:${value.slice(0, 4)}`);
    } else if (kind === 'n' && looseMoney) {
      tokens.add(`$:${value}`); // a person who answers "18500" to "how much" means dollars
    }
  }
  return tokens;
}

/** Sentences (and lines) of a reply, trimmed, blanks dropped. */
export function sentencesOf(body: string): string[] {
  return body
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?]["')\]]?)(?<!\b(?:St|Dr|Mr|Mrs|Ms|Fr|Sr|Rev|Msgr|No|Inc|vs)\.)\s+(?=["'(\[]?[A-Z0-9$])/))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

// --- Placeholders and commitments ----------------------------------------------

/** Text still waiting to be filled in: [NEEDS ANSWER: ...], [Your name], TBD, a blank line to write on. */
export function placeholdersIn(body: string): string[] {
  const found = [...body.matchAll(/\[([^\][]{0,600})\](?!\()/g)]
    .map((match) => match[1].replace(/^\s*needs answer\s*:?\s*/i, '').replace(/\s+/g, ' ').trim() || match[0])
    .filter((inside) => /[a-z]{2}/i.test(inside) && !/^sic$/i.test(inside));
  const loose = [...body.matchAll(/\b(?:TBD|TBC|XX+)\b|_{3,}/g)].map((match) => match[0]);
  if (!found.length && /\[\s*needs answer/i.test(body)) loose.push('[NEEDS ANSWER');
  return [...new Set([...found, ...loose])];
}

const WILL = String.raw`(?:we|i|our (?:school|parish|team|organization|board)|the (?:school|parish|organization|board))(?:\s+(?:hereby|fully|also|gladly|now|formally|certainly|both))?`;
const PROMISE = new RegExp(
  [
    String.raw`\b${WILL}(?:\s+(?:will|shall|can|are able to|are prepared to|are willing to|are happy to|would|intend to|plan to))?\s+(?:accept|agree|commit|promise|pledge|guarantee|undertake|consent|certify|approve)s?\b`,
    String.raw`\b(?:we|i)(?:'ll| will| shall)\b`,
    String.raw`\b(?:our (?:school|parish|team|organization|board)|the (?:school|parish|organization|board)) (?:will|shall)\b`,
    String.raw`\b(?:we|i)(?:'re| are| am) (?:committed|prepared|willing|able|happy|pleased|glad|going) to (?:accept|agree|spend|pay|match|contribute|provide|deliver|submit|send|complete|return|reduce|revise|sign|do)\b`,
    String.raw`\b(?:is|are) (?:accepted|agreed)\b`,
    String.raw`\bwill be (?:accepted|sent|submitted|delivered|paid|spent|completed|returned|provided|matched|revised|reduced)\b`,
    String.raw`\bwe can (?:spend|pay|match|contribute|deliver|submit|send|complete|return|provide)\b`,
    String.raw`\byou (?:will|can expect to) (?:have|receive)\b`,
    // Spanish: "aceptamos", "nos comprometemos", "enviaremos", "la escuela se compromete".
    String.raw`\b(?:aceptamos|acepto|acordamos|prometemos|garantizamos|nos comprometemos|me comprometo|se comprometen?|nos obligamos|(?:enviar|entregar|pagar|gastar|igualar|aportar|contribuir|proporcionar|presentar|cumplir|completar|devolver|firmar|contratar|har)emos)\b`,
  ].join('|'),
  'i',
);
const COURTESY = /\b(?:we|i)(?:'ll| will| would) (?:gladly|be (?:happy|glad|pleased) to) (?:answer|discuss|talk|speak|clarify|help)\b/i;
const FIRM = /\b(?:accept|agree|commit|spend|pay|match|deliver|submit|send|sign|return|guarantee|complete)\b/i;

/** The sentence promises that the organization will do, spend, accept or deliver something. */
export function isCommitment(sentence: string): boolean {
  const text = normalizeQuote(unmasked(sentence));
  if (!PROMISE.test(text)) return false;
  return !(COURTESY.test(text) && !FIRM.test(text));
}

const NEGATED = /\b(?:not?|never|none|neither|nor|without|cannot|unable|unchanged|declined?|denied|lacks?|failed|jam[a\u00e1]s|nunca|ning[u\u00fa]n|sin)\b|n't\b/i;

/** The sentence says that something is not so, or did not happen. */
export const isNegated = (sentence: string): boolean =>
  NEGATED.test(normalizeQuote(unmasked(sentence)).replace(/\bnot only\b|\bnot? (?:later|more|less) than\b|\bwithout (?:delay|interruption)\b/gi, ' '));

const COURTEOUS = /^(?:dear|hello|hi|good (?:morning|afternoon|evening)|thank|thanks|many thanks|sincerely|respectfully|regards|best|warm(?:ly|est)?|kind(?:ly|est)?|with (?:gratitude|thanks|appreciation)|gratefully|yours|please|if you|we (?:are |remain )?(?:very |truly |deeply )?(?:grateful|thankful)|we (?:truly |greatly |very much )?appreciate|we look forward|we (?:would|will) be (?:happy|glad|pleased) to (?:answer|discuss|talk|speak|clarify|help)|here (?:is|are) (?:our|the) (?:answers?|repl(?:y|ies)|responses?))\b/i;
const ALSO_STATES = /[;:]|\b(?:and|that|because|since|now that|as|but|while)\s+(?:we|our|the (?:school|parish|project|program))\b/i;

/** A greeting, thanks, a sign-off or a blank to fill in: nothing in it needs backing. */
export function isCourtesy(sentence: string): boolean {
  const text = normalizeQuote(unmasked(sentence)).replace(/\[[^\][]*\]/g, ' ').trim();
  if (!/\p{L}{2}/u.test(text)) return true;
  if (COURTEOUS.test(text)) return !ALSO_STATES.test(text.replace(/[;:]$/, ''));
  // A name or title on its own line.
  return !/[.!?;:]["')\]]?$/.test(text) && text.split(/\s+/).length <= 8 && !/\b(?:we|our|is|are|was|were|has|have|had|did|does)\b/i.test(text);
}
