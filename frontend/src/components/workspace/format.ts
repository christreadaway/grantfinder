/** Display helpers. Money is whole cents everywhere; only these functions turn it into text and back. */

export function formatCents(cents: number | null | undefined, missing = 'Unknown'): string {
  if (cents === null || cents === undefined) return missing;
  const abs = Math.abs(cents);
  const rest = abs % 100;
  return `${cents < 0 ? '-' : ''}$${Math.floor(abs / 100).toLocaleString('en-US')}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}

/** "12,500.50" -> 1250050; null when it isn't one plain, non-negative amount. */
export function dollarsToCents(text: string): number | null {
  const match = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const cents = Number(match[1].replace(/,/g, '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents <= 100_000_000_000 ? cents : null;
}

/** "2027-01-15" -> "Jan 15, 2027", without shifting a day across time zones. */
export function formatDate(iso: string | null | undefined, missing = 'No date'): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!match) return missing;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "It is due 2027-01-15." -> "It is due Jan 15, 2027.", for sentences the engine wrote. */
export const plainDates = (text: string): string => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (date) => formatDate(date, date));

export function daysText(days: number | null): string {
  if (days === null) return '';
  if (days < 0) return days === -1 ? '1 day overdue' : `${-days} days overdue`;
  if (days === 0) return 'Due today';
  return days === 1 ? '1 day left' : `${days} days left`;
}

/** "internal_review" -> "Internal review" */
export const words = (value: string): string => (value.charAt(0).toUpperCase() + value.slice(1)).replace(/_/g, ' ');
