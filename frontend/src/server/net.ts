/**
 * Fetching other websites safely (parish/school sites, grant guidelines).
 *
 * SSRF protection ported from backend/services/ai_service.py: only http(s),
 * never localhost or private/link-local addresses, checked again on every
 * redirect hop.
 */
import dnsCallback from 'node:dns';
import dns from 'node:dns/promises';
import net from 'node:net';

import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import { Agent, fetch as undiciFetch } from 'undici';

import { WEBSITE_CRAWL_MAX_PAGES } from './config';
import { logger } from './log';
import { extractPdfText } from './pdf';

const BLOCKED = new net.BlockList();
BLOCKED.addSubnet('10.0.0.0', 8, 'ipv4');
BLOCKED.addSubnet('172.16.0.0', 12, 'ipv4');
BLOCKED.addSubnet('192.168.0.0', 16, 'ipv4');
BLOCKED.addSubnet('127.0.0.0', 8, 'ipv4');
BLOCKED.addSubnet('169.254.0.0', 16, 'ipv4');
BLOCKED.addSubnet('0.0.0.0', 8, 'ipv4');
BLOCKED.addSubnet('100.64.0.0', 10, 'ipv4');
BLOCKED.addSubnet('192.0.0.0', 24, 'ipv4');
BLOCKED.addSubnet('192.0.2.0', 24, 'ipv4');
BLOCKED.addSubnet('198.18.0.0', 15, 'ipv4');
BLOCKED.addSubnet('198.51.100.0', 24, 'ipv4');
BLOCKED.addSubnet('203.0.113.0', 24, 'ipv4');
BLOCKED.addSubnet('224.0.0.0', 4, 'ipv4');
BLOCKED.addSubnet('240.0.0.0', 4, 'ipv4');
BLOCKED.addSubnet('192.88.99.0', 24, 'ipv4'); // 6to4 relays
BLOCKED.addSubnet('2001::', 23, 'ipv6'); // Teredo and other special uses (embeds an IPv4 address)
BLOCKED.addSubnet('2001:db8::', 32, 'ipv6'); // documentation
BLOCKED.addSubnet('2002::', 16, 'ipv6'); // 6to4 (embeds an IPv4 address)
BLOCKED.addSubnet('3fff::', 20, 'ipv6'); // documentation
/** The public IPv6 internet. Loopback, link-local, private, NAT64 and IPv4-in-IPv6 are all outside it. */
const PUBLIC_IPV6 = new net.BlockList();
PUBLIC_IPV6.addSubnet('2000::', 3, 'ipv6');

const allowLocalForTests = () =>
  process.env.GRANTFINDER_TEST_MODE === '1' && process.env.GRANTFINDER_ALLOW_LOCAL_FETCH === '1';

export function isBlockedAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return BLOCKED.check(mapped[1], 'ipv4');
  const family = net.isIP(address);
  if (family === 4) return BLOCKED.check(address, 'ipv4');
  if (family === 6) return !PUBLIC_IPV6.check(address, 'ipv6') || BLOCKED.check(address, 'ipv6');
  return true;
}

export type UrlProblem = 'unparseable' | 'scheme' | 'localhost' | 'private_ip' | 'dns_failed';

/**
 * Is this an http(s) address of a public website? Returns the reason when
 * not, so callers can tell a typo ("no such website") from a blocked address.
 */
export async function checkUrl(url: string): Promise<{ ok: true } | { ok: false; reason: UrlProblem }> {
  const blocked = (reason: UrlProblem, extra: Record<string, unknown> = {}) => {
    logger.warn('url_blocked', { url, reason, ...extra });
    return { ok: false as const, reason };
  };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return blocked('unparseable');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return blocked('scheme');
  // Tests serve a fake parish website on localhost. Needs BOTH switches, so a
  // production deploy can never turn SSRF protection off by accident.
  if (allowLocalForTests()) return { ok: true };
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return blocked('localhost');
  if (net.isIP(host)) {
    return isBlockedAddress(host) ? blocked('private_ip') : { ok: true };
  }
  try {
    const addresses = await dns.lookup(host, { all: true });
    for (const { address } of addresses) {
      if (isBlockedAddress(address)) return blocked('private_ip', { address });
    }
    return addresses.length > 0 ? { ok: true } : blocked('dns_failed');
  } catch {
    return blocked('dns_failed');
  }
}

/** http(s) to a public host only. DNS failure counts as unsafe. */
export async function isSafeUrl(url: string): Promise<boolean> {
  return (await checkUrl(url)).ok;
}

function urlProblemMessage(reason: UrlProblem, url: string): string {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // keep the raw text
  }
  switch (reason) {
    case 'dns_failed':
      return `Couldn't find a website at ${host} (check the address for typos)`;
    case 'unparseable':
      return `"${url}" is not a website address`;
    case 'scheme':
      return `Only http:// and https:// addresses can be read (got ${url})`;
    default:
      return `Blocked: ${host} is a private or local address`;
  }
}

/** Add https:// when someone types "stmary.org". */
export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  ok: boolean;
  status: number | null;
  text: string;
  links: string[];
  /** Why nothing came back, in plain English. */
  error?: string;
}

/**
 * Connection-time DNS check. checkUrl() validates a hostname before the
 * request, but the HTTP client resolves it again when connecting; a hostname
 * that switches to a private address in between (DNS rebinding) would slip
 * through. This lookup runs for the real connection and refuses private
 * addresses there, so the address checked is the address used.
 */
function safeLookup(
  hostname: string,
  options: dnsCallback.LookupOptions,
  callback: (error: NodeJS.ErrnoException | null, address: string | dnsCallback.LookupAddress[], family?: number) => void,
): void {
  dnsCallback.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
      return;
    }
    const list = addresses as dnsCallback.LookupAddress[];
    const blocked = allowLocalForTests() ? undefined : list.find((entry) => isBlockedAddress(entry.address));
    if (blocked || list.length === 0) {
      logger.warn('url_blocked', { host: hostname, reason: 'connect_private', address: blocked?.address });
      callback(Object.assign(new Error(`Blocked: ${hostname} points to a private or local address`), { code: 'EBLOCKED' }), []);
      return;
    }
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}

const safeAgent = new Agent({ connect: { lookup: safeLookup as never } });

const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 GrantFinder/3.0',
  accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,text/plain;q=0.8,*/*;q=0.5',
  'accept-language': 'en-US,en;q=0.9',
};

const MAX_BYTES = 8 * 1024 * 1024;
const STRIP_TAGS = new Set(['script', 'style', 'nav', 'footer', 'header', 'noscript', 'svg', 'template', 'iframe']);

type Element = AnyNode & { name?: string; attribs?: Record<string, string>; children?: AnyNode[]; parent?: Element | null };
const FOLDED = /accordion|collaps|toggle|tab|panel|faq|expand|answer|dropdown/i;

/**
 * Hidden from the reader: last year's text a site keeps in the page with display:none, for example.
 * Text a click opens (an accordion, a tab, anything a button on the page points at) still counts.
 */
function isHidden(node: Element, opened: ReadonlySet<string>): boolean {
  const { hidden, style = '', id = '', class: classes = '', role = '' } = node.attribs ?? {};
  if (hidden === undefined && !/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style)) return false;
  const parent = node.parent?.attribs;
  return !(opened.has(id) || FOLDED.test(`${classes} ${role} ${id} ${parent?.class ?? ''} ${parent?.id ?? ''}`));
}

/** Text nodes joined by newlines, like BeautifulSoup get_text('\n', strip=True). */
function visibleText(nodes: AnyNode[], out: string[], opened: ReadonlySet<string>): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      const value = (node as unknown as { data: string }).data.replace(/\s+/g, ' ').trim();
      if (value) out.push(value);
    } else if ('children' in node && Array.isArray((node as { children?: AnyNode[] }).children)) {
      const name = (node as { name?: string }).name?.toLowerCase();
      if ((name && STRIP_TAGS.has(name)) || isHidden(node as Element, opened)) continue;
      visibleText((node as { children: AnyNode[] }).children, out, opened);
    }
  }
}

/**
 * The HTML parser slows down with the square of the nesting depth and then overflows the stack: a
 * 1 MB page of nested <div>s held the engine for 88 seconds. Real pages stay well under 1,000 levels.
 */
const MAX_NESTING = 1500;
const NEVER_NEST = new Set(['p', 'li', 'td', 'th', 'tr', 'dt', 'dd', 'option', 'br', 'img', 'hr', 'input', 'meta', 'link', 'wbr', 'source', 'area', 'base', 'col', 'embed', 'track', 'param']);
const RAW_TEXT = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'title']);

/**
 * One pass over the page without building a tree: how deep it nests, and its text and links in case
 * the parser can't be used. Every step moves forward, so any page costs time in line with its size.
 */
function scanHtml(html: string): { depth: number; text: string; hrefs: string[] } {
  const lower = html.toLowerCase();
  const parts: string[] = [];
  const hrefs: string[] = [];
  const missing = new Set<string>();
  /** indexOf that remembers a miss, so a page full of unclosed openers isn't searched again and again. */
  const find = (needle: string, from: number): number => {
    if (missing.has(needle)) return -1;
    const at = lower.indexOf(needle, from);
    if (at === -1) missing.add(needle);
    return at;
  };
  let open = 0;
  let depth = 0;
  let at = 0;
  while (at < html.length) {
    const tag = find('<', at);
    const value = html.slice(at, tag === -1 ? html.length : tag).replace(/\s+/g, ' ').trim();
    if (value) parts.push(value);
    if (tag === -1) break;
    if (lower.startsWith('<!--', tag)) {
      const end = find('-->', tag + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const end = find('>', tag);
    if (end === -1) break;
    at = end + 1;
    const name = /^<(\/?)([a-z][a-z0-9-]*)/.exec(lower.slice(tag, tag + 40));
    if (!name) continue;
    if (name[1]) {
      if (!NEVER_NEST.has(name[2])) open = Math.max(0, open - 1);
      continue;
    }
    if (RAW_TEXT.has(name[2])) {
      const close = find(`</${name[2]}`, at);
      if (close !== -1) at = close;
    }
    if (!NEVER_NEST.has(name[2])) depth = Math.max(depth, ++open);
    if (name[2] === 'a' && end - tag < 4000) {
      const href = /\shref\s*=\s*["']?([^"'\s>]+)/i.exec(html.slice(tag, end));
      if (href) hrefs.push(href[1]);
    }
  }
  return { depth, text: parts.join('\n'), hrefs };
}

export function htmlToText(html: string, baseUrl: string): { text: string; links: string[] } {
  const scan = scanHtml(html);
  const tooDeep = scan.depth > MAX_NESTING;
  const $ = tooDeep ? null : cheerio.load(html);
  let baseHost = '';
  try {
    baseHost = new URL(baseUrl).hostname;
  } catch {
    // Links stay empty.
  }
  const links: string[] = [];
  const hrefs = $ ? $('a[href]').toArray().map((element) => $(element).attr('href') || '') : scan.hrefs;
  for (const href of hrefs) {
    try {
      const absolute = new URL(href, baseUrl);
      if ((absolute.protocol === 'http:' || absolute.protocol === 'https:') && absolute.hostname === baseHost) {
        absolute.hash = '';
        links.push(absolute.toString());
      }
    } catch {
      // Ignore malformed links.
    }
  }
  if (!$) return { text: scan.text, links };
  const parts: string[] = [];
  const opened = new Set<string>();
  for (const element of $('[aria-controls], [data-target], [data-bs-target], a[href^="#"]').toArray()) {
    for (const name of ['aria-controls', 'data-target', 'data-bs-target', 'href']) {
      const target = $(element).attr(name)?.replace(/^#/, '').trim();
      if (target) opened.add(target);
    }
  }
  visibleText($.root().children().toArray(), parts, opened);
  return { text: parts.join('\n'), links };
}

/** The page's bytes as text, in the encoding it names; without one, UTF-8, or Windows-1252 when it isn't valid UTF-8 (older parish and foundation sites). */
export function decodeText(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const named = bom ?? /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1] ?? /^<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(head)?.[1];
  for (const encoding of [named, 'utf-8']) {
    if (!encoding) continue;
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // An unknown name, or bytes that aren't in that encoding.
    }
  }
  return new TextDecoder(named ? 'utf-8' : 'windows-1252').decode(bytes);
}

/** "30 seconds", "1.5 seconds", "1 second". */
function seconds(ms: number): string {
  const value = Math.round(ms / 100) / 10;
  return `${value} second${value === 1 ? '' : 's'}`;
}

/** Rejects with the signal's reason once it aborts, so a slow DNS check can't outlast a page's time limit. */
function whenAborted(signal: AbortSignal): Promise<never> {
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  aborted.catch(() => undefined); // only ever used in a race
  return aborted;
}

/**
 * Fetch one page and return its readable text (HTML, plain text, or PDF).
 * Never throws: failures come back as ok=false with a plain-English error.
 */
export async function fetchPage(url: string, options: { maxChars?: number; timeoutMs?: number } = {}): Promise<FetchedPage> {
  const maxChars = options.maxChars ?? 20000;
  const timeoutMs = Math.max(1, Math.round(options.timeoutMs ?? 30000));
  const deadline = AbortSignal.timeout(timeoutMs);
  const timedOut = whenAborted(deadline);
  let current = url;
  try {
    for (let hop = 0; hop <= 5; hop++) {
      const check = await Promise.race([checkUrl(current), timedOut]);
      if (!check.ok) {
        return { url, finalUrl: current, ok: false, status: null, text: '', links: [], error: urlProblemMessage(check.reason, current) };
      }
      const response = await undiciFetch(current, { headers: BROWSER_HEADERS, redirect: 'manual', signal: deadline, dispatcher: safeAgent });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return { url, finalUrl: current, ok: false, status: response.status, text: '', links: [], error: 'Redirect without a destination' };
        }
        current = new URL(location, current).toString();
        continue;
      }
      if (!response.ok) {
        const hint = response.status === 403 || response.status === 429
          ? ' (the site blocks automated reading; paste the text instead)'
          : '';
        return { url, finalUrl: current, ok: false, status: response.status, text: '', links: [], error: `HTTP ${response.status}${hint}` };
      }
      const declared = Number(response.headers.get('content-length') || 0);
      if (declared > MAX_BYTES) {
        return { url, finalUrl: current, ok: false, status: response.status, text: '', links: [], error: 'Page is too large to read' };
      }
      // Read with a running cap: a server can omit content-length and stream forever.
      const chunks: Uint8Array[] = [];
      let received = 0;
      let tooLarge = false;
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > MAX_BYTES) {
            tooLarge = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(value);
        }
      }
      if (tooLarge) {
        return { url, finalUrl: current, ok: false, status: response.status, text: '', links: [], error: 'Page is too large to read' };
      }
      const buffer = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        buffer.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const type = (response.headers.get('content-type') || '').toLowerCase();
      let text = '';
      let links: string[] = [];
      if (type.includes('pdf') || current.toLowerCase().split('?')[0].endsWith('.pdf')) {
        text = await extractPdfText(buffer);
      } else if (type.includes('html') || type.includes('xml') || !type) {
        ({ text, links } = htmlToText(decodeText(buffer, type), current));
      } else if (type.startsWith('text/')) {
        text = decodeText(buffer, type);
      } else {
        return { url, finalUrl: current, ok: false, status: response.status, text: '', links: [], error: `Unsupported content type ${type}` };
      }
      return { url, finalUrl: current, ok: text.trim().length > 0, status: response.status, text: text.slice(0, maxChars), links, error: text.trim() ? undefined : 'Page had no readable text' };
    }
    return { url, finalUrl: current, ok: false, status: null, text: '', links: [], error: 'Too many redirects' };
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    const message = (error as Error).name === 'TimeoutError'
      ? `Timed out after ${seconds(timeoutMs)}`
      : cause?.code === 'EBLOCKED'
        ? cause.message || 'Blocked: that address points to a private or local network'
        : `${(error as Error).message}${cause?.code ? ` (${cause.code})` : ''}`;
    logger.warn('fetch_page_failed', { url: current, error: message });
    return { url, finalUrl: current, ok: false, status: null, text: '', links: [], error: message };
  }
}

/** Path keywords worth crawling on a parish/school website, in priority order. */
const PRIORITY_PATH_KEYWORDS = [
  'about', 'school', 'academic', 'admission', 'ministr', 'parish',
  'news', 'bulletin', 'giving', 'stewardship', 'capital', 'facilities',
];

export interface CrawlResult {
  text: string;
  pagesRead: string[];
  /** Per-URL problems, e.g. "https://x.org: HTTP 403 (the site blocks automated reading...)" */
  problems: string[];
  /** Relevant pages not fetched because the crawl's time ran out (CrawlTiming.endBy). */
  skippedForTime: number;
}

/** Time limits for one crawl (direct job mode leaves most of its minute to Claude). */
export interface CrawlTiming {
  /** Finish by this time (ms since epoch): no page starts after it, and fetches in progress end by it. */
  endBy?: number;
  /** Don't start another batch of pages with less than this long left before endBy. */
  minStartMs?: number;
  /** Longest wait for one page (default 30 seconds). */
  pageTimeoutMs?: number;
}

/**
 * Homepage plus the most grant-relevant internal pages (about, school,
 * ministries, news, bulletins, giving...). Port of AIService._fetch_webpage.
 * With timing.endBy the crawl stops in time, keeping what it already read.
 */
export async function crawlSite(url: string, maxPages = WEBSITE_CRAWL_MAX_PAGES, timing: CrawlTiming = {}): Promise<CrawlResult> {
  const pageTimeout = timing.pageTimeoutMs ?? 30000;
  const minStart = timing.minStartMs ?? 0;
  const timeLeft = () => (timing.endBy === undefined ? Number.POSITIVE_INFINITY : timing.endBy - Date.now());
  // The homepage is always tried (a scan needs it), with at least the start window.
  const timeoutFor = (floor: number) => Math.min(pageTimeout, Math.max(floor, timeLeft()));
  const start = normalizeUrl(url);
  const home = await fetchPage(start, { timeoutMs: timeoutFor(Math.max(minStart, 1000)) });
  if (!home.ok) {
    return { text: '', pagesRead: [], problems: [`${start}: ${home.error || 'no readable text'}`], skippedForTime: 0 };
  }
  const pages = [`=== PAGE: ${start} ===\n${home.text}`];
  const pagesRead = [start];
  const problems: string[] = [];
  const visited = new Set([start.replace(/\/+$/, ''), home.finalUrl.replace(/\/+$/, '')]);

  const scored: Array<{ score: number; link: string }> = [];
  const seen = new Set<string>();
  for (const link of home.links) {
    const normalized = link.replace(/\/+$/, '');
    if (visited.has(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    let pathName = '';
    try {
      pathName = new URL(link).pathname.toLowerCase();
    } catch {
      continue;
    }
    const score = PRIORITY_PATH_KEYWORDS.filter((keyword) => pathName.includes(keyword)).length;
    if (score > 0) scored.push({ score, link });
  }
  scored.sort((a, b) => b.score - a.score);
  const targets = scored.slice(0, Math.max(0, maxPages - 1)).map((item) => item.link);

  // Three at a time: quick, but polite to small parish web hosts.
  let skippedForTime = 0;
  for (let i = 0; i < targets.length; i += 3) {
    if (timeLeft() < Math.max(minStart, 1)) {
      skippedForTime = targets.length - i;
      break;
    }
    const pageTimeoutMs = timeoutFor(1);
    const batch = await Promise.all(targets.slice(i, i + 3).map((link) => fetchPage(link, { timeoutMs: pageTimeoutMs })));
    batch.forEach((page, index) => {
      const link = targets[i + index];
      if (page.ok) {
        pages.push(`=== PAGE: ${link} ===\n${page.text}`);
        pagesRead.push(link);
      } else {
        problems.push(`${link}: ${page.error || 'no readable text'}`);
      }
    });
  }

  const combined = pages.join('\n\n').slice(0, 80000);
  logger.info('site_crawled', { url: start, pages: pagesRead.length, problems: problems.length, skipped_for_time: skippedForTime });
  return { text: combined, pagesRead, problems, skippedForTime };
}
