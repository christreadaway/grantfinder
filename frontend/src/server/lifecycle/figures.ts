/**
 * Every figure in a piece of text (money, percents, counts, dates) as comparable tokens, so code
 * can check that each one a report states is in the record it came from.
 *
 *   "$4,000.00" -> money:400000    "40%" -> pct:40     "twelve" -> num:12
 *   "March 3, 2026" -> date:2026-03-03    "March 2026" -> month:2026-03    "2026" -> year:2026
 */
import { parseDate } from '../deadlines';

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const FULL_DATE = new RegExp(String.raw`\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}/\d{1,2}/(?:\d{4}|\d{2})\b|\b${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+${MONTH},?\s+\d{4}\b`, 'gi');
const MONTH_YEAR = new RegExp(String.raw`\b(${MONTH})\s+(?:of\s+)?(\d{4})\b`, 'gi');
const MONTH_DAY = new RegExp(String.raw`\b(${MONTH})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*%)`, 'gi');
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9, hundred: 100 };
const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?`;
const MONEY = new RegExp(String.raw`(?:\$|\busd\s?)\s?${NUMBER}(?:\s?(k|m|b|thousand|million|billion)\b)?|\b${NUMBER}(?:\s(hundred|thousand|million|billion))?\s(?:us\s)?dollars\b`, 'gi');
const PERCENT = new RegExp(String.raw`(?<![\d.,])${NUMBER}\s?(?:%|percent\b|per cent\b)`, 'gi');
const PLAIN = new RegExp(String.raw`(?<![\d.,])${NUMBER}(?:\s(hundred|thousand|million|billion)\b)?`, 'gi');

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ALL_ONES = ONES.join('|');
/** "twelve", "twenty-five", "three hundred". A lone "one" is usually a pronoun, so it isn't a figure. */
const WORDED = new RegExp(String.raw`\b(?:(${TENS.join('|')})(?:[- ](${ONES.slice(1, 10).join('|')}))?|(${ALL_ONES}))(?:\s(hundred|thousand|million))?(\s?percent|\sper cent)?\b`, 'gi');
/** Sizes stated without a digit. Supported only when the record says the same word. */
const VAGUE = /\b(doubled?|tripled?|quadrupled?|twice|half|halved|dozens?|hundreds|thousands|majority|two-thirds|one-third|three-quarters|unanimous(?:ly)?)\b/gi;

const scaled = (whole: string, fraction: string | undefined, scale: string | undefined) =>
  Number((Number(`${whole.replace(/,/g, '')}${fraction ?? ''}`) * (scale ? (SCALE[scale.toLowerCase()] ?? 1) : 1)).toFixed(6));

const monthOf = (name: string) => parseDate(`${name.replace('.', '')} 1, 2000`)?.slice(5, 7) ?? null;

export function figures(text: string): Set<string> {
  const found = new Set<string>();
  // Compatibility forms ("１２", "½") and odd spaces first, so they can't slip past.
  let rest = text.normalize('NFKC').replace(/\s+/g, ' ');
  const take = (pattern: RegExp, read: (match: string[]) => boolean) => {
    rest = rest.replace(pattern, (...match: string[]) => (read(match) ? ' ~ ' : match[0]));
  };
  const addDate = (iso: string) => {
    found.add(`date:${iso}`);
    return true;
  };
  take(FULL_DATE, (match) => {
    const iso = parseDate(match[0]);
    return iso ? addDate(iso) : false;
  });
  take(MONTH_YEAR, (match) => {
    const month = monthOf(match[1]);
    if (month) found.add(`month:${match[2]}-${month}`);
    return month !== null;
  });
  take(MONTH_DAY, (match) => {
    const month = monthOf(match[1]);
    if (month) found.add(`day:${month}-${match[2].padStart(2, '0')}`);
    return month !== null;
  });
  take(MONEY, (match) => {
    const value = match[1] !== undefined ? scaled(match[1], match[2], match[3]) : scaled(match[4], match[5], match[6]);
    found.add(`money:${Math.round(value * 100)}`);
    return true;
  });
  take(PERCENT, (match) => {
    found.add(`pct:${scaled(match[1], match[2], undefined)}`);
    return true;
  });
  take(PLAIN, (match) => {
    const value = scaled(match[1], match[2], match[3]);
    const year = /^(?:19|20)\d{2}$/.test(match[1]) && !match[2] && !match[3];
    found.add(year ? `year:${value}` : `num:${value}`);
    return true;
  });
  take(WORDED, (match) => {
    const base = match[1] ? (TENS.indexOf(match[1].toLowerCase()) + 2) * 10 + (match[2] ? ONES.indexOf(match[2].toLowerCase()) : 0) : ONES.indexOf(match[3].toLowerCase());
    if (base === 1 && !match[4] && !match[5]) return false;
    const value = base * (match[4] ? SCALE[match[4].toLowerCase()] : 1);
    found.add(`${match[5] ? 'pct' : 'num'}:${value}`);
    return true;
  });
  take(VAGUE, (match) => {
    found.add(`word:${match[1].toLowerCase()}`);
    return true;
  });
  return found;
}

/** What a source text backs up: its own figures, plus the month, day and year of each date in it. */
export function backedFigures(text: string): Set<string> {
  const found = figures(text);
  for (const token of [...found]) {
    const [kind, value] = [token.slice(0, token.indexOf(':')), token.slice(token.indexOf(':') + 1)];
    if (kind === 'date') {
      found.add(`month:${value.slice(0, 7)}`);
      found.add(`day:${value.slice(5)}`);
    }
    if (kind === 'date' || kind === 'month') found.add(`year:${value.slice(0, 4)}`);
    // "2,026 books" and the year 2026 look alike once the comma is gone.
    if (kind === 'num' && /^(?:19|20)\d{2}$/.test(value)) found.add(`year:${value}`);
    if (kind === 'year') found.add(`num:${value}`);
  }
  return found;
}
