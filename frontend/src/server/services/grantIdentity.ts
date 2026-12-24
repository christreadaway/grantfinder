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
/** Who a grant is for doesn't say which grant it is: a "School Grant" and a "School Security Grant" are two. */
const AUDIENCE = new Set(['catholic', 'school', 'parish', 'parishe', 'church', 'churche', 'private', 'faith', 'based', 'education', 'educational', 'nonprofit', 'k', '12']);

/** The words that tell this program from the funder's others, and the ones that say who it is for. */
function nameParts(grant: Grant): { own: Set<string>; audience: Set<string> } {
  const words = (name: string) => name.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter((word) => word && !GENERIC.has(word) && !/^(?:19|20)\d\d$/.test(word)).map((word) => word.replace(/(?<=\p{L}{3})s$/u, ''));
  const funder = new Set(words(grant.funder));
  const all = words(grant.grant_name);
  const audience = new Set(all.filter((word) => AUDIENCE.has(word)));
  return { own: new Set(all.filter((word) => !audience.has(word) && !funder.has(word))), audience };
}

const within = (small: Set<string>, big: Set<string>) => [...small].every((word) => big.has(word));

/**
 * One page can list several programs, so a shared address counts only when the names say the same
 * thing: 2 for the same words, 1 when one name only leaves some out, 0 for two programs.
 */
function nameMatch(a: Grant, b: Grant): number {
  const [x, y] = [nameParts(a), nameParts(b)];
  const [fewer, more] = x.own.size <= y.own.size ? [x, y] : [y, x];
  if (!within(fewer.own, more.own) || !(within(x.audience, y.audience) || within(y.audience, x.audience))) return 0;
  if (fewer.own.size === more.own.size) {
    if (x.audience.size === y.audience.size) return 2;
    return x.own.size || !x.audience.size || !y.audience.size ? 1 : 0;
  }
  return fewer.own.size >= 2 && fewer.own.size / more.own.size >= 0.6 ? 1 : 0;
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
    const named = (this.byName.get(dedupKey(grant.grant_name, grant.funder)) ?? []).filter((position) => !otherCycle(position));
    const here = (url ? this.byUrl.get(url) ?? [] : []).filter((position) => !otherCycle(position));
    if (official && here.length) return here[0];
    // The very same name wins over a similar one listed on the same page.
    const exact = named.find((position) => here.includes(position)) ?? named[0];
    if (exact !== undefined) return exact;
    const close = here.map((position) => ({ position, match: nameMatch(this.grants[position], grant) })).filter(({ match }) => match > 0).sort((a, b) => b.match - a.match);
    return close[0]?.position ?? -1;
  }
}
