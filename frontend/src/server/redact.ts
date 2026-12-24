/**
 * What must never leave in a log line, the debug report or the writer's debug bundle: keys and
 * tokens, emails, phone numbers, tax and account numbers, names, file names, website addresses,
 * and the organization's own words (evidence, answers, messages). What stays: ids, counts, timings,
 * prompt ids, statuses and error kinds, so the text is still worth pasting into Claude Code.
 *
 * Two layers. redactText() works on patterns alone, so log.ts can use it on every line.
 * redactReport() also takes this person's own names and words (privateTerms.ts collects them).
 * This file imports nothing: log.ts needs it before storage exists.
 */

const FILE_NAME = String.raw`[\p{L}\p{N}][\p{L}\p{N} _.,&()'’\[\]-]{0,120}?\.(pdf|docx?|xlsx?|csv|txt|rtf|pages|odt|pptx?|png|jpe?g)\b`;

const SECRETS: Array<[RegExp, string]> = [
  [/sk-ant-[A-Za-z0-9_-]{4,}/g, 'sk-ant-[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, '[token]'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [token]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{30,}|nf[pc]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,})/g, '[key]'],
  [/\b((?:x-)?api[_-]?key|authorization|password|secret(?:[_-]key)?|access[_-]token|token|signature)(["']?\s*[:=]\s*["']?)(?!sk-ant-\[|\[)[A-Za-z0-9+/_=.~-]{12,}/gi, '$1$2[redacted]'],
];

const PERSONAL: Array<[RegExp, string]> = [
  [/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+'’-]{1,64}(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.){1,6}\p{L}{2,24}/giu, '[email]'],
  [/(?<![\w.-])(?:\+?1[-. ]?)?(?:\(\d{3}\)[ -]?|\d{3}[-. ])\d{3}[-. ]\d{4}(?![\w-])/g, '[phone]'],
  [/(?<!\w)\+\d{10,15}\b/g, '[phone]'],
  [/\b(phone|tel|telephone|cell|mobile|fax|call)([:. ]{1,3})\d{10,11}\b/gi, '$1$2[phone]'],
  [/(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g, '[ssn]'],
  [/(?<![\w-])\d{2}-\d{7}(?![\w-])/g, '[ein]'],
];

/** Addresses that say nothing about the person: kept whole (without the query). */
const PUBLIC_HOST = /(^|\.)(anthropic\.com|claude\.com|grants\.gov|localhost)$|^127\.0\.0\.1$/i;

/** Short, stable stand-in, so two mentions of one address can still be matched up. */
function tag(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0').slice(0, 6);
}

function redactUrl(url: string): string {
  const match = /^(https?):\/\/(?:[^/@\s]*@)?(\[[^\]]*\]|[^/:?#\s]*)(:\d+)?([^?#\s]*)/i.exec(url);
  if (!match) return '[site]';
  const [, scheme, host, port = '', path] = match;
  if (PUBLIC_HOST.test(host)) return `${scheme}://${host}${port}${path}`;
  // Our own function addresses say which part was called; the site name stays out.
  const ours = /\/\.netlify\/functions\/[\w-]+/.exec(path)?.[0] ?? '';
  return `[site ${tag(host.toLowerCase())}]${ours}`;
}

/** Quoted words the app itself wrote ("limit", "invalid x-api-key") stay; names, titles and file names don't. */
const PLAIN_QUOTE = /^[a-z0-9_.:/ -]{1,40}$/;

/** Keys, contact details, addresses, file names, home folders and quoted words. Safe to run twice. */
export function redactText(value: string): string {
  // Each stage caps its own repetition, so a huge line can't stall the request.
  let text = value.length > 200_000 ? `${value.slice(0, 200_000)} [cut]` : value;
  for (const [pattern, replacement] of SECRETS) text = text.replace(pattern, replacement);
  text = text.replace(/https?:\/\/[^\s"'<>|)\]]+/gi, redactUrl);
  for (const [pattern, replacement] of PERSONAL) text = text.replace(pattern, replacement);
  return (
    text
      .replace(/\/(?:Users|home)\/[^/\s"']+/g, '~')
      // Where the engine quotes the start of an answer or what the person typed.
      .replace(/\b(It began|Start|focus|Grants\.gov keywords): *([^\n]+)/g, (whole, label: string, rest: string) => (/^\[\d+ chars\]/.test(rest) ? whole : `${label}: [${rest.length} chars]`))
      // What the person searched for, and the address they typed (often their own school's).
      .replace(/\b(Search(?:ing Grants\.gov for)?) (['"])([^\n]{1,200}?)\2(?=:| failed| skipped| \()/g, (whole, label: string, _quote: string, words: string) => (/^\[\d+ chars\]$/.test(words) ? whole : `${label} "[${words.length} chars]"`))
      .replace(/\b(website at|Blocked:) ([\p{L}\d.-]+\.\p{L}{2,})/gu, (_whole, label: string, host: string) => `${label} [site ${tag(host.toLowerCase())}]`)
      // JSON.parse errors quote the text they choked on.
      .replace(/(Unexpected (?:token|non-whitespace character)[^\n]{0,20}?),? [^\n]{0,400}? (is not valid JSON)/g, '$1 (text removed) $2')
      .replace(/"([^"\n]{1,400})"|“([^”\n]{1,400})”/g, (whole, straight?: string, curly?: string) => {
        const inside = straight ?? curly ?? '';
        if (PLAIN_QUOTE.test(inside) && !new RegExp(FILE_NAME, 'iu').test(inside)) return whole;
        if (/^\[[^\]]*\](\.\w+)?$/.test(inside)) return whole;
        const file = new RegExp(`^${FILE_NAME}$`, 'iu').exec(inside);
        return file ? `"[file].${file[1].toLowerCase()}"` : `"[${inside.length} chars]"`;
      })
  );
}

// ---------------------------------------------------------------------------
// Log fields
// ---------------------------------------------------------------------------

/** Log fields that hold somebody's words: only their size is logged, whatever they contain. */
const CONTENT_FIELDS = new Set([
  'answer', 'answer_preview', 'body', 'claims', 'content', 'counterpart', 'description', 'draft', 'evidence', 'excerpt', 'focus',
  'free_form', 'headers', 'instruction', 'keyword', 'keywords', 'name', 'names', 'note', 'notes', 'organization', 'organization_name',
  'preview', 'prompt', 'quote', 'quotes', 'sheet', 'sheets', 'skipped_sheets', 'subject', 'text', 'title',
]);
const SECRET_FIELDS = /^(authorization|cookie|password|secret|api_?key|access_token|token|signature)$/i;
const FILE_FIELDS = /^(file_?name|file|files)$/i;

const extension = (name: string) => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase() ?? 'no extension';

function sizeOf(value: unknown): unknown {
  if (typeof value === 'string') return `[${value.length} chars]`;
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (value && typeof value === 'object') return `[${Object.keys(value).length} fields]`;
  return value;
}

/** One log field, cleaned by its name and its content. Numbers and booleans always stay. */
export function redactField(key: string, value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') return value;
  if (SECRET_FIELDS.test(key)) return '[redacted]';
  if (CONTENT_FIELDS.has(key)) return sizeOf(value);
  if (typeof value === 'string') {
    if (FILE_FIELDS.test(key)) return `[file .${extension(value)}, ${value.length} chars]`;
    // DELETE .../funder-profile/files/<the file's name>
    const text = redactText(key === 'path' ? value.replace(/(\/files\/)[^/?]+/g, '$1[file]') : value);
    return text.length > 2000 ? `${text.slice(0, 2000)} [cut]` : text;
  }
  if (depth >= 4) return sizeOf(value);
  if (value instanceof Error) {
    return { name: value.name, message: redactField('message', value.message), stack: redactField('stack', value.stack?.split('\n').slice(0, 6).join('\n')) };
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactField(key, item, depth + 1));
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactField(k, v, depth + 1)]));
  return String(value);
}

// ---------------------------------------------------------------------------
// Reports: this person's own names and words
// ---------------------------------------------------------------------------

export interface PrivateTerms {
  /** Parish, school, applicant, project and partner names. */
  organizations: string[];
  people: string[];
  /** Evidence, answers, notes, messages: any run of six words from these is removed. */
  content: string[];
}

export const NO_TERMS: PrivateTerms = { organizations: [], people: [], content: [] };

const TITLES = /^(?:(?:the|very|rev(?:erend)?|fr|father|msgr|monsignor|deacon|dcn|sr|sister|br|brother|bishop|most|dr|mr|mrs|ms|miss|prof)\b\.?\s+)+/i;
const ORG_TAIL = /[\s,]+(?:roman|catholic|church|parish|school|academy|community|elementary|middle|high|regional|primary|preparatory|prep|k-?8)$/i;
/** Words a report needs even when somebody has them as a surname. */
const REPORT_WORDS = new Set(
  'application case chapel church claude created cross draft drafted error field files generated grant grants guest limit major model page pages price profile recent reading school section sections site step steps storage user version website writer young'.split(' '),
);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The term however it is spaced, punctuated or put in an address: "St. Example" also finds "saint-example". */
function termPattern(term: string): string | null {
  const words = term.normalize('NFC').split(/[^\p{L}\p{N}'’]+/u).filter(Boolean);
  if (!words.length || words.join('').length < 3) return null;
  return words
    .map((word) => (/^(st|saint)$/i.test(word) ? '(?:st|saint)' : escape(word).replace(/['’]/g, "['’]?")))
    .join(String.raw`[\s._,&/-]{0,3}`);
}

function replaceTerms(text: string, terms: string[], flags: string, replacement: string): string {
  const patterns = [...new Set(terms.map(termPattern).filter((p): p is string => p !== null))].sort((a, b) => b.length - a.length).slice(0, 1000);
  if (!patterns.length) return text;
  return text.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${patterns.join('|')})(?![\p{L}\p{N}])`, `gu${flags}`), replacement);
}

function organizationTerms(names: string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    let name = raw.replace(/\([^)]*\)\s*$/, '').trim();
    out.push(name);
    while (ORG_TAIL.test(name)) name = name.replace(ORG_TAIL, '');
    // "St. Example" alone still names the parish; a lone word ("Holy") would hit ordinary text.
    if (name.split(/\s+/).length >= 2 && name.length >= 6) out.push(name);
  }
  return out.filter((name) => !REPORT_WORDS.has(name.toLowerCase()));
}

const WORD = /[\p{L}\p{N}]+/gu;
const RUN = 6;

/** Blanks every run of six or more words that also appears in the person's own material. */
function removeContent(text: string, content: string[]): string {
  const runs = new Set<string>();
  const short: string[] = [];
  let budget = 400_000;
  for (const item of content) {
    if (budget <= 0) break;
    const words = item.slice(0, budget).toLowerCase().match(WORD) ?? [];
    budget -= item.length;
    if (words.length < RUN) {
      if (item.trim().length >= 12 && words.length >= 2) short.push(item);
    } else for (let i = 0; i + RUN <= words.length; i++) runs.add(words.slice(i, i + RUN).join(' '));
  }
  if (runs.size) {
    const found = [...text.matchAll(WORD)].map((m) => ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
    const spans: Array<[number, number]> = [];
    for (let i = 0; i + RUN <= found.length; i++) {
      if (!runs.has(found.slice(i, i + RUN).map((w) => w.word).join(' '))) continue;
      const [start, end] = [found[i].start, found[i + RUN - 1].end];
      const last = spans[spans.length - 1];
      if (last && start <= last[1]) last[1] = end;
      else spans.push([start, end]);
    }
    for (const [start, end] of spans.reverse()) text = `${text.slice(0, start)}[private text]${text.slice(end)}`;
  }
  return replaceTerms(text, short, 'i', '[private text]');
}

/** A whole debug report or bundle, cleaned for pasting somewhere else. */
export function redactReport(markdown: string, terms: PrivateTerms = NO_TERMS): string {
  const people = terms.people.map((name) => name.replace(TITLES, '').trim()).filter(Boolean);
  const surnames = people.map((name) => name.split(/\s+/).pop() ?? '').filter((name) => name.length >= 3 && !REPORT_WORDS.has(name.toLowerCase()));
  let text = removeContent(markdown, terms.content);
  text = redactText(text);
  text = replaceTerms(text, organizationTerms(terms.organizations), 'i', '[organization]');
  text = replaceTerms(text, people.filter((name) => name.includes(' ')), 'i', '[person]');
  return replaceTerms(text, surnames, '', '[person]');
}
