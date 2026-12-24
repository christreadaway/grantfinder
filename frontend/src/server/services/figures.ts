/**
 * Numbers in prose, read by rules: dollar amounts, percentages, years and counts, in digits
 * ("$1.2 million", "38%", "1952") or words ("two hundred forty"). Used to check that a figure in a
 * claim really is in the facts it cites, and to find figures no claim covers.
 */
export interface Figure {
  kind: 'money' | 'percent' | 'number';
  value: number;
  /** As written. */
  raw: string;
  /** Where it is in the text, once the text is in NFKC form. */
  at: number;
  /** Written as a share ("a third", "one in five"), so a rounded percent is the same figure. */
  share?: boolean;
}

const DIGITS = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+`;
const SCALE: Record<string, number> = { hundred: 100, thousand: 1e3, k: 1e3, million: 1e6, mm: 1e6, m: 1e6, billion: 1e9, b: 1e9 };

/** Digits that are names or idioms, not figures. */
const NOT_FIGURES = [
  /\[NEEDS INPUT[^\]]*\]?/gi,
  /https?:\/\/\S+/gi,
  /\b501\s*\(\s*c\s*\)\s*(?:\(\s*\d+\s*\))?/gi,
  /\b(?:pre-?k|p?k|tk)(?:indergarten)?\s*(?:-|\u2013|\u2014|to|through)\s*(?:grades?\s*)?\d{1,2}(?:th)?\b/gi,
  /\bcovid-?19\b/gi,
  /\b24\s*\/\s*7\b/g,
  /^[ \t]{0,20}\d{1,2}[.)]\s/gm,
];

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const WORD_VALUE = new Map<string, number>([...UNITS.map((word, i) => [word, i] as const), ...TENS.flatMap((word, i) => (word ? [[word, i * 10] as const] : []))]);
const NUMBER_WORD = `(?:${[...WORD_VALUE.keys(), 'hundred', 'thousand', 'million', 'billion'].sort((a, b) => b.length - a.length).join('|')})`;
const WORDS = new RegExp(String.raw`(?<![\p{L}\p{N}-])(?:an?\s+(?=hundred|thousand|million|billion))?${NUMBER_WORD}(?:(?:\s+and\s+|[\s-]+)${NUMBER_WORD})*(?![\p{L}\p{N}])(?:\s+(percent|per\s+cent|dollars?))?`, 'giu');

const SHARE_OF: Record<string, number> = { half: 2, third: 3, quarter: 4, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const SMALL = `(?:\\d{1,3}|${[...UNITS.slice(1), ...TENS.filter(Boolean)].sort((a, b) => b.length - a.length).join('|')})`;
const smallValue = (word: string) => WORD_VALUE.get(word.toLowerCase()) ?? Number(word);

function wordsValue(text: string): number {
  let total = 0;
  let part = 0;
  for (const word of text.toLowerCase().split(/[\s-]+/)) {
    const value = WORD_VALUE.get(word);
    if (value !== undefined) part += value;
    else if (word === 'hundred') part = (part || 1) * 100;
    else if (SCALE[word]) {
      total += (part || 1) * SCALE[word];
      part = 0;
    }
  }
  return total + part;
}

const clean = (value: number) => Math.round(value * 1e4) / 1e4;
const digits = (text: string) => Number(text.replace(/,/g, ''));

/**
 * Every figure in a text. Small numbers written as words ("one investment", "three goals") are
 * left out unless `all` is set: they are ordinary prose, not claims to check.
 */
export function findFigures(text: string, all = false): Figure[] {
  let rest = text.normalize('NFKC');
  for (const pattern of NOT_FIGURES) rest = rest.replace(pattern, (match) => ' '.repeat(match.length));
  const found: Figure[] = [];
  const take = (pattern: RegExp, read: (match: RegExpExecArray) => Omit<Figure, 'raw' | 'at'> | null) => {
    rest = rest.replace(pattern, (...args) => {
      const groups = args.slice(0, args.findIndex((arg, i) => i > 0 && typeof arg === 'number'));
      const at = args[groups.length] as number;
      const figure = read(groups as unknown as RegExpExecArray);
      if (!figure) return String(groups[0]);
      if (Number.isFinite(figure.value)) found.push({ ...figure, value: clean(figure.value), raw: String(groups[0]).trim(), at });
      return ' '.repeat(String(groups[0]).length);
    });
  };
  // "Two-thirds of", "half our", "one in five", "3 out of 4": a share is a claim like any percent.
  take(new RegExp(String.raw`(?<![\p{L}\p{N}-])(?:(an?|${SMALL})[\s-]+)?(half|third|quarter|fourth|fifth|sixth|seventh|eighth|ninth|tenth)s?(?=\s+(?:of|our|the|its|their|all)(?!\p{L}))`, 'giu'), (m) => {
    if (!m[1] && m[2].toLowerCase() !== 'half') return null; // "the fifth of May"
    return { kind: 'percent', value: ((m[1] && !/^an?$/i.test(m[1]) ? smallValue(m[1]) : 1) * 100) / SHARE_OF[m[2].toLowerCase()], share: true };
  });
  take(new RegExp(String.raw`(?<![\p{L}\p{N}.,$-])(${SMALL})\s+(?:in|out\s+of)(?:\s+every)?\s+(${SMALL})(?![\p{L}\p{N}%]|[.,]\d|\s+(?:percent|years?|months?|weeks?|days?))`, 'giu'), (m) => {
    const [part, whole] = [smallValue(m[1]), smallValue(m[2])];
    return part > 0 && part < whole ? { kind: 'percent', value: (part * 100) / whole, share: true } : null;
  });
  take(new RegExp(String.raw`(?<![\p{L}\p{N}-])(an?|${SMALL})\s+dozen(?!\p{L})`, 'giu'), (m) => ({ kind: 'number', value: (/^an?$/i.test(m[1]) ? 1 : smallValue(m[1])) * 12 }));
  const scale = (word: string | undefined) => (word ? SCALE[word.toLowerCase()] : 1);
  take(new RegExp(String.raw`(?:US)?\$\s*(${DIGITS})(?:[\s-]*(hundred|thousand|million|billion|mm|k|m|b)(?![\p{L}\p{N}]))?`, 'giu'), (m) => ({ kind: 'money', value: digits(m[1]) * scale(m[2]) }));
  take(new RegExp(String.raw`(?<![\p{L}\d.,])(${DIGITS})(?:\s*(thousand|million|billion))?\s+(?:US\s+)?dollars?(?!\p{L})`, 'giu'), (m) => ({ kind: 'money', value: digits(m[1]) * scale(m[2]) }));
  take(new RegExp(String.raw`(?<![\p{L}\d.,])(${DIGITS})\s*(?:%|percent(?!\p{L})|per\s+cent(?!\p{L}))`, 'giu'), (m) => ({ kind: 'percent', value: digits(m[1]) }));
  take(new RegExp(String.raw`(?<![\p{L}\d.,]|\p{L}[-\u2013])(${DIGITS})(?:\s*(hundred|thousand|million|billion)(?!\p{L}))?`, 'giu'), (m) => ({ kind: 'number', value: digits(m[1]) * scale(m[2]) }));
  take(WORDS, (m) => {
    const unit = (m[1] ?? '').toLowerCase();
    const value = wordsValue(unit ? m[0].slice(0, -m[1].length) : m[0]);
    if (!all && !unit && value < 10) return null;
    return { kind: unit.startsWith('per') ? 'percent' : unit ? 'money' : 'number', value };
  });
  return found.sort((a, b) => a.at - b.at);
}

const ABOUT_MONEY = /budget|cost|dollar|amount|income|revenue|expense|tuition|price|fund|gift|grant|donat|spen[dt]|paid|\$/i;
export const isYear = (figure: Figure) => figure.kind === 'number' && /^(?:1[89]|20)\d\d$/.test(figure.raw);

/** The same figure: 38% is not 38, $5,000 is not 5,000 students, and the year 2024 is not 2,024 of anything. */
export function sameFigure(figure: Figure, other: Figure, otherText: string): boolean {
  const close = figure.kind === 'percent' && other.kind === 'percent' && (figure.share || other.share) ? Math.abs(figure.value - other.value) < 1 : figure.value === other.value;
  if (!close) return false;
  if (other.kind === figure.kind) return isYear(figure) === isYear(other) || !(figure.raw + other.raw).includes(',');
  // "Annual budget: 1200000" is an amount without its sign; "240 families" is not.
  return figure.kind === 'money' && other.kind === 'number' && !isYear(other) && ABOUT_MONEY.test(otherText) &&
    /^\s*(?:$|[^\s\p{L}]|(?:for|in|per|a|an|each|annually|toward|from|to|and|or|was|is|were)(?!\p{L}))/u.test(otherText.normalize('NFKC').slice(other.at + other.raw.length));
}

/** The figure is in this text, as the same kind of thing. */
export function hasFigure(figure: Figure, text: string, figures = findFigures(text, true)): boolean {
  return figures.some((other) => sameFigure(figure, other, text));
}
