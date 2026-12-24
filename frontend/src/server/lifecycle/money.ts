/** Money as whole cents. No floating-point arithmetic on dollars anywhere in the lifecycle. */
import { HttpError } from '../errors';

/** The most a single amount may be: $1 billion. */
export const MAX_CENTS = 100_000_000_000;

/** "$12,500.50", "12500.5", 12500.5 (dollars) -> 1250050. Null when it isn't one plain amount. */
export function dollarsToCents(value: unknown): number | null {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  const match = /^(-)?\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[2].replace(/,/g, '')) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) return null;
  return match[1] && cents ? -cents : cents;
}

/** 1250050 -> "$12,500.50"; 1250000 -> "$12,500"; null -> "unknown". */
export function formatCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return 'unknown';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  const rest = abs % 100;
  return `${cents < 0 ? '-' : ''}$${dollars}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}

/** A cents field from a request body: a whole number of cents from 0 up, or null. */
export function centsField(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_CENTS) {
    throw new HttpError(422, `"${field}" must be a whole number of cents, zero or more.`);
  }
  return value;
}

/** 2027-01-15 -> "Jan 15, 2027", for sentences people read. Anything else comes back as it is. */
export function readableDay(iso: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(match?.[2]) - 1];
  return match && month ? `${month} ${Number(match[3])}, ${match[1]}` : (iso ?? '');
}
