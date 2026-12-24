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
  const found: Array<Figure & { at: number }> = [];
  const take = (pattern: RegExp, read: (match: RegExpExecArray) => Omit<Figure, 'raw'> | null) => {
    rest = rest.replace(pattern, (...args) => {
      const groups = args.slice(0, args.findIndex((arg, i) => i > 0 && typeof arg === 'number'));
      const at = args[groups.length] as number;
      const figure = read(groups as unknown as RegExpExecArray);
      if (figure && Number.isFinite(figure.value)) found.push({ ...figure, value: clean(figure.value), raw: String(groups[0]).trim(), at });
      return ' '.repeat(String(groups[0]).length);
    });
  };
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
  return found.sort((a, b) => a.at - b.at).map(({ kind, value, raw }) => ({ kind, value, raw }));
}

const ABOUT_MONEY = /budget|cost|dollar|amount|income|revenue|expense|tuition|price|fund|gift|grant|donat|spen[dt]|paid|\$/i;

/** The figure is in this text, as the same kind of thing: 38% is not 38, and $5,000 is not 5,000 students. */
export function hasFigure(figure: Figure, text: string, figures = findFigures(text, true)): boolean {
  return figures.some(
    (other) =>
      other.value === figure.value &&
      (other.kind === figure.kind || (other.kind !== 'percent' && figure.kind !== 'percent' && ABOUT_MONEY.test(other.kind === 'money' ? '' : text) && figure.kind === 'money')),
  );
}
