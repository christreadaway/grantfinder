/**
 * Which records are the same grant. In order: the official opportunity number, then the program's
 * own web address, then funder and program name.
 */
import type { Grant } from '../types';

/** Normalize name+funder into a stable dedup key (same rule as the Python). */
export function dedupKey(grantName: string, funder: string): string {
  return `${grantName}|${funder}`.toLowerCase().replace(/[^a-z0-9|]/g, '');
}

const TRACKING = /^(?:utm_|fbclid$|gclid$|mc_|_hs|ref$|source$)/i;

/** One spelling per page: no scheme, www, tracking, fragment or trailing slash. '' for a site's home page or no link. */
export function canonicalUrl(value: string | null | undefined): string {
  try {
    const url = new URL(String(value ?? ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const query = Array.from(url.searchParams.entries()).filter(([name]) => !TRACKING.test(name)).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const path = url.pathname.replace(/\/(?:index|default)\.(?:html?|php|aspx?)$/i, '').replace(/\/+$/, '');
    if (!path && !query.length) return '';
    const host = url.host.toLowerCase().replace(/^www\./, '');
    return `${host}${path}${query.length ? `?${query.map(([name, text]) => `${name}=${text}`).join('&')}` : ''}`;
  } catch {
    return '';
  }
}

const opportunityNumber = (grant: Grant): string => (grant.federal?.opportunity_number ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The strongest name this record has: opp:..., url:... or name:... */
export function identityKey(grant: Grant): string {
  const number = opportunityNumber(grant);
  if (number) return `opp:${number}`;
  const url = canonicalUrl(grant.url);
  return url ? `url:${url}` : `name:${dedupKey(grant.grant_name, grant.funder)}`;
}

const GENERIC = new Set(['the', 'and', 'for', 'of', 'to', 'in', 'a', 'an', 'grant', 'grants', 'program', 'programs', 'award', 'awards', 'fund', 'funds', 'funding', 'foundation', 'initiative', 'application']);
const nameTokens = (name: string) => new Set(name.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter((word) => word && !GENERIC.has(word) && !/^(?:19|20)\d\d$/.test(word)));

/** One page can list several programs, so a shared address counts only when the names are close too. */
function similarNames(a: string, b: string): boolean {
  const [x, y] = [nameTokens(a), nameTokens(b)];
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const shared = [...x].filter((word) => y.has(word)).length;
  return shared / Math.min(x.size, y.size) >= 0.6 && shared / Math.max(x.size, y.size) >= 0.34;
}

/** Finds the record a grant is already saved as. */
export class GrantIndex {
  private byNumber = new Map<string, number>();
  private byUrl = new Map<string, number[]>();
  private byName = new Map<string, number[]>();

  constructor(private readonly grants: Grant[]) {
    grants.forEach((_, position) => this.add(position));
  }

  add(position: number): void {
    const grant = this.grants[position];
    const number = opportunityNumber(grant);
    if (number && !this.byNumber.has(number)) this.byNumber.set(number, position);
    const url = canonicalUrl(grant.url);
    if (url) this.byUrl.set(url, [...(this.byUrl.get(url) ?? []), position]);
    const name = dedupKey(grant.grant_name, grant.funder);
    this.byName.set(name, [...(this.byName.get(name) ?? []), position]);
  }

  /** The position of the same grant, or -1. */
  find(grant: Grant): number {
    const number = opportunityNumber(grant);
    if (number && this.byNumber.has(number)) return this.byNumber.get(number)!;
    // Two official numbers that differ are two opportunities (this year's and last year's), whatever the name.
    const otherCycle = (position: number) => {
      const theirs = opportunityNumber(this.grants[position]);
      return Boolean(number && theirs && theirs !== number);
    };
    const url = canonicalUrl(grant.url);
    const official = /^grants\.gov\/search-results-detail\//.test(url);
    const sameUrl = (url ? this.byUrl.get(url) ?? [] : []).find(
      (position) => !otherCycle(position) && (official || similarNames(this.grants[position].grant_name, grant.grant_name)),
    );
    if (sameUrl !== undefined) return sameUrl;
    return (this.byName.get(dedupKey(grant.grant_name, grant.funder)) ?? []).find((position) => !otherCycle(position)) ?? -1;
  }
}
