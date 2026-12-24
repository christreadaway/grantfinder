/**
 * What backs each statement in a reply. An AI draft's claims are checked here, in code, against the
 * numbered evidence it was given, and again when the person edits the text.
 */
import { newLifecycleId } from './repo';
import { figuresBackedBy, figuresIn, isCommitment, isCourtesy, isNegated, normalizeQuote, placeholdersIn, sentencesOf, unmasked } from './correspondenceText';
import type { DraftClaim, DraftEvidence, ResponseDraft } from './types';

/** Evidence that is the funder's own words: it shows what the funder said, never a fact about the organization. */
const fromFunder = (item: DraftEvidence) => item.ref.startsWith('message');
const fromPerson = (item: DraftEvidence) => item.ref.startsWith('answer:') || item.ref === 'instruction';
const ABOUT_US = /\b(?:we|our|ours|us|i|my)\b/i;
const ABOUT_THEM = /\b(?:you|your|funder|foundation)\b/i;

const FILLER = new Set('about after again also and are been being both but can could each for from has have her here his how into its more most not now off once only other our out over own same she should some such than that the their them then there these they this those through too under until very was were what when where which while who will with would you your'.split(' '));
const stems = (text: string) => new Set((normalizeQuote(unmasked(text)).toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []).filter((word) => !FILLER.has(word)).map((word) => word.slice(0, 5)));

/** Shares at least a quarter of its words with what it cites (a citation to something unrelated backs nothing). */
function onTopic(claim: string, evidence: DraftEvidence[]): boolean {
  const words = [...stems(claim)];
  if (!words.length) return true;
  const known = stems(evidence.map((item) => `${item.source} ${item.text}`).join(' '));
  return words.filter((word) => known.has(word)).length * 4 >= words.length;
}

/** "We have hired a contractor", citing "No, we have not hired a contractor": the closest thing the record says is the opposite. */
function saysOpposite(claim: string, evidence: DraftEvidence[]): boolean {
  const words = stems(claim);
  const lines = evidence.flatMap((item) => {
    const said = sentencesOf(item.text);
    // A bare "No." answers the question it was asked.
    return said.map((text, at) => ({ negated: isNegated(text) || (at === 0 && /^no\b/i.test(text)), score: [...stems(said.length === 1 ? `${item.source} ${text}` : text)].filter((word) => words.has(word)).length }));
  });
  const best = Math.max(0, ...lines.map((line) => line.score));
  const closest = lines.filter((line) => line.score === best);
  return closest.length > 0 && closest.every((line) => line.negated !== isNegated(claim));
}

/** Every cited id exists, every figure in the claim is in what it cites, and the citation is about the claim. */
export function isSupported(text: string, evidenceIds: string[], evidence: DraftEvidence[]): boolean {
  if (!evidenceIds.length) return false;
  const cited = evidenceIds.map((id) => evidence.find((item) => item.id === id));
  if (cited.some((item) => !item)) return false;
  const items = cited as DraftEvidence[];
  if (items.every(fromFunder) && (ABOUT_US.test(text) || !ABOUT_THEM.test(text))) return false;
  const backed = new Set(items.flatMap((item) => [...figuresBackedBy(item.text, fromPerson(item))]));
  return [...figuresIn(text)].every((figure) => backed.has(figure)) && onTopic(text, items) && !saysOpposite(text, items);
}

const newClaim = (text: string, kind: DraftClaim['kind'], evidenceIds: string[] = [], supported = false): DraftClaim => ({
  id: newLifecycleId('clm'), text, evidence_ids: evidenceIds, supported, kind, confirmed: false,
});

const overlaps = (a: string, b: string) => a.includes(b) || b.includes(a);

/** Sentences with a figure no claim covers, or a promise no commitment covers, become claims of their own. */
export function claimsForUncovered(sentences: string[], claims: DraftClaim[]): DraftClaim[] {
  const added: DraftClaim[] = [];
  const known = claims.map((claim) => ({ claim, text: normalizeQuote(claim.text) }));
  for (const sentence of new Set(sentences)) {
    const text = normalizeQuote(sentence.replace(/\[[^\][]*\]/g, ' '));
    const over = known.filter((item) => item.text && overlaps(normalizeQuote(sentence), item.text)).map((item) => item.claim);
    const promised = isCommitment(text) && !over.some((claim) => claim.kind === 'commitment');
    const covered = new Set(over.flatMap((claim) => [...figuresIn(claim.text)]));
    const stray = [...figuresIn(text)].some((figure) => !covered.has(figure));
    if (promised || stray) added.push(newClaim(sentence, promised ? 'commitment' : 'fact'));
  }
  return added;
}

export interface RawClaim {
  text: string;
  evidence_ids: string[];
  commitment: boolean;
}

/** Checks an AI draft's own claim list, then adds what it left out. Nothing starts out confirmed. */
export function verifyClaims(body: string, raw: RawClaim[], evidence: DraftEvidence[]): { claims: DraftClaim[]; notInText: number; uncovered: number } {
  const text = normalizeQuote(body);
  const claims: DraftClaim[] = [];
  const seen = new Set<string>();
  let notInText = 0;
  for (const item of raw) {
    const claimText = normalizeQuote(item.text);
    if (!claimText || seen.has(claimText)) continue;
    seen.add(claimText);
    const commitment = item.commitment || isCommitment(claimText);
    if (!text.includes(claimText)) {
      notInText++;
      // A claim about words that aren't there covers nothing. A promise is kept: better one too many to confirm.
      if (!commitment) continue;
    }
    const ids = [...new Set(item.evidence_ids)];
    claims.push(newClaim(item.text.trim(), commitment ? 'commitment' : 'fact', ids.filter((id) => evidence.some((entry) => entry.id === id)), isSupported(claimText, ids, evidence)));
  }
  const uncovered = claimsForUncovered(sentencesOf(body), claims);
  // Whatever else it states that nobody listed is shown as unbacked, never passed along in silence.
  const listed = [...claims, ...uncovered].map((claim) => normalizeQuote(claim.text));
  const silent = [...new Set(sentencesOf(body))].filter((sentence) => !isCourtesy(sentence) && !placeholdersIn(sentence).length && !listed.some((known) => overlaps(normalizeQuote(sentence), known))).map((sentence) => newClaim(sentence, 'fact'));
  return { claims: [...claims, ...uncovered, ...silent], notInText, uncovered: uncovered.length + silent.length };
}

function similarity(a: Set<string>, b: Set<string>): number {
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

/**
 * The claims of a draft after the person changed its text. A claim whose sentence reads exactly as
 * before keeps its state. A changed sentence starts over, unsupported and unconfirmed, because what
 * backed the old wording doesn't have to back the new one.
 */
export function draftClaimsAfterEdit(draft: ResponseDraft, body: string): DraftClaim[] {
  const before = new Set(sentencesOf(draft.body).map(normalizeQuote));
  const now = sentencesOf(body);
  const unchanged = now.map(normalizeQuote).filter((sentence) => before.has(sentence));
  const changed = now.filter((sentence) => !before.has(normalizeQuote(sentence)));
  const kept: DraftClaim[] = [];
  const restarted = new Map<string, DraftClaim>();
  const text = normalizeQuote(body);
  for (const claim of draft.claims) {
    const claimText = normalizeQuote(claim.text);
    // Its whole sentence (or sentences) must be unchanged, not just the words of the claim.
    const home = [...before].filter((sentence) => overlaps(sentence, claimText));
    if (text.includes(claimText) && home.length && home.every((sentence) => unchanged.includes(sentence))) {
      kept.push(claim);
      continue;
    }
    const words = stems(claimText);
    const closest = changed
      .map((sentence) => ({ sentence, score: similarity(words, stems(sentence)) }))
      .sort((a, b) => b.score - a.score)[0];
    if (!closest || closest.score < 0.5) continue; // the sentence is gone
    const earlier = restarted.get(closest.sentence);
    const kind = claim.kind === 'commitment' || earlier?.kind === 'commitment' || isCommitment(closest.sentence) ? 'commitment' : 'fact';
    // In a hand-written draft only promises are tracked.
    if (draft.origin === 'manual' && !isCommitment(closest.sentence)) continue;
    restarted.set(closest.sentence, newClaim(closest.sentence, kind));
  }
  const claims = [...kept, ...restarted.values()];
  const extra = claimsForUncovered(changed, claims).filter((claim) => draft.origin === 'ai' || claim.kind === 'commitment');
  return [...claims, ...extra];
}

/** Backed statements that cite something the record no longer says lose that backing. The same draft when none do. */
export function withoutStale(draft: ResponseDraft, refs: string[], current: string[]): ResponseDraft {
  const stale = new Set((draft.evidence ?? []).filter((item) => refs.includes(item.ref) && !current.includes(item.text)).map((item) => item.id));
  const hit = (claim: DraftClaim) => claim.supported && claim.evidence_ids.some((id) => stale.has(id));
  if (!stale.size || !draft.claims.some(hit)) return draft;
  return { ...draft, claims: draft.claims.map((claim) => (hit(claim) ? { ...claim, supported: false, confirmed: false } : claim)) };
}

/** An answer (or other record) a draft relied on changed: statements citing it are unsupported again. */
export function withoutEvidence(draft: ResponseDraft, ref: string): ResponseDraft {
  const stale = new Set((draft.evidence ?? []).filter((item) => item.ref === ref).map((item) => item.id));
  if (!stale.size || !draft.claims.some((claim) => claim.evidence_ids.some((id) => stale.has(id)))) return draft;
  return {
    ...draft,
    claims: draft.claims.map((claim) => (claim.evidence_ids.some((id) => stale.has(id)) ? { ...claim, supported: false, confirmed: false } : claim)),
  };
}
