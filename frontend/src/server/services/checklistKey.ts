/** The stable keys of the Application Checklist's ticks and the placeholder pattern, shared by the website and the engine. */

/** "[NEEDS INPUT: ...]" markers that drafting leaves where a fact was missing, also when the closing bracket was lost. */
export const NEEDS_INPUT = /\[\s*NEEDS\s+INPUT(?:[^\]]*\]|[^\]\n]*)/gi;

/** Longest slug kept whole in an item key; a longer text ends in a short hash instead. */
const SLUG_MAX = 80;

/** A short, stable hash (FNV-1a), to tell long texts apart inside a key. */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * The stable key for one checklist item: a prefix ("deliverable", "format",
 * "process") and a slug of its text, so the same requirement keeps its tick
 * when the requirements are re-analyzed with the same wording. A long text
 * keeps 80 characters and gets a short hash, so two long items never share a key.
 */
export function itemKey(prefix: string, text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug && slug.length <= SLUG_MAX) return `${prefix}:${slug}`;
  const base = slug ? slug.slice(0, SLUG_MAX).replace(/-+$/, '') : 'item';
  return `${prefix}:${base}-${shortHash(slug || text.trim().toLowerCase())}`;
}

/** The part of the checklist record other modules read (routes/checklist.ts owns it). */
export interface ChecklistTicks {
  done?: Record<string, boolean>;
}
