/**
 * The claim ledger: which statements in a section are backed by the organization's own facts.
 *
 * Claude names a claim, its sentence and the ids of the facts behind it. Everything else is decided
 * here, on every read, from what is stored now: the ids exist, the facts still read the same, every
 * number, amount, percent and year in the claim is in them, and they are about the same thing. A
 * stored "supported" is never trusted, and words in evidence_ref prove nothing.
 *
 * What code can't do is prove that a fact means what the claim says. Weak word overlap, a name the
 * fact doesn't have, or one saying "not" when the other doesn't goes to a person (needs_review), and a person
 * approves the whole package in the end.
 */
import crypto from 'node:crypto';

import { asRecord, asString, asStringList } from '../json';
import type { ClaimCheckView, ClaimFlag, ClaimsReview, ClaimState, SectionDraft, UncoveredFigure } from '../types';
import type { EvidenceItem } from './facts';
import { mismatch, NEGATIVE, stemList } from './claimCompare';
import { findFigures, hasFigure, type Figure } from './figures';

const FACT_ID = /fact_[0-9a-f]{10}/g;
/** More claims than this in one section is a broken answer, not a section. */
const MAX_CLAIMS = 200;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
export const textHash = (text: string) => digest(text).slice(0, 16);
const newClaimId = () => `clm_${crypto.randomBytes(5).toString('hex')}`;

// ---------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------

const ABBREVIATION = /(?:^|[\s("'\u201C])(?:St|Sts|Dr|Mr|Mrs|Ms|Fr|Sr|Jr|Rev|Msgr|Bp|No|vs|etc|e\.g|i\.e|U\.S|approx|Ft|Mt|Inc|Ave|Blvd|Dept|[A-Z])\.$/;

/** The sentences of a text, spacing tidied. Line breaks end one too. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    let current = '';
    const pieces = line.trim().replace(/([.!?]["'\u201D\u2019)\]]*)\s+/g, '$1\n').split('\n');
    for (const piece of pieces) {
      current = current ? `${current} ${piece}` : piece;
      if (ABBREVIATION.test(current)) continue;
      if (current.trim()) out.push(oneLine(current));
      current = '';
    }
    if (current.trim()) out.push(oneLine(current));
  }
  return out;
}

const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}+/gu, '');

const stems = (text: string) => new Set(stemList(text));

function overlap(claim: string, text: string, wanted = stems(claim), have = stems(text)): number {
  if (!wanted.size) return 1;
  return [...wanted].filter((stem) => have.has(stem)).length / wanted.size;
}

/** Each sentence read once, however many claims are compared with it. */
const readings = new WeakMap<string[], Array<{ sentence: string; figures: Figure[]; stems: Set<string> }>>();
function read(sentences: string[]) {
  const known = readings.get(sentences) ?? sentences.map((sentence) => ({ sentence, figures: findFigures(sentence, true), stems: stems(sentence) }));
  readings.set(sentences, known);
  return known;
}

/** The sentence of the text a claim is about: the one given if it is there word for word, else the closest. Null when none is. */
export function locateSentence(claim: string, given: string | null, sentences: string[]): string | null {
  const wanted = given ? oneLine(given) : '';
  if (wanted) {
    const exact = sentences.find((sentence) => sentence === wanted);
    if (exact) return exact;
    const near = sentences.filter((sentence) => wanted.includes(sentence) || (wanted.length > 20 && sentence.includes(wanted)));
    if (near.length) return near.sort((a, b) => overlap(claim, b) - overlap(claim, a))[0];
  }
  const figures = findFigures(claim);
  const words = stems(claim);
  const best = read(sentences)
    .filter((item) => figures.every((figure) => hasFigure(figure, item.sentence, item.figures)))
    .map((item) => ({ sentence: item.sentence, score: overlap(claim, item.sentence, words, item.stems) }))
    .sort((a, b) => b.score - a.score)[0];
  return best && best.score >= 0.6 ? best.sentence : null;
}

// ---------------------------------------------------------------------------
// Checking one claim
// ---------------------------------------------------------------------------

interface Verdict {
  state: ClaimState;
  reason: string | null;
}

const quoteList = (items: string[]) => items.map((item) => `"${item}"`).join(', ');

/** Capitalized names inside a claim (not its first word) that the cited facts never mention. */
function missingNames(claim: string, facts: string): string[] {
  const have = plain(facts).toLowerCase();
  const names = [...oneLine(claim).matchAll(/(?<=[^.!?\s]\s)\p{Lu}[\p{L}'\u2019-]{2,}/gu)].map((match) => match[0]);
  return Array.from(new Set(names)).filter((name) => !have.includes(plain(name).toLowerCase()));
}

/** Compare a claim with the facts it cites. Pure. */
export function verifyClaim(claim: string, sentence: string | null, cited: EvidenceItem[], unknownRefs: string[] = [], ownName = ''): Verdict {
  if (sentence === null) return { state: 'needs_review', reason: 'These words are no longer in the section.' };
  if (!cited.length) {
    return {
      state: 'unsupported',
      reason: unknownRefs.length ? 'It cites a fact that is not in your profile, answers, documents or budget.' : 'No supporting evidence in profile',
    };
  }
  const texts = cited.map((item) => `${item.label}: ${item.text}`);
  const facts = texts.join('\n');
  const missing = findFigures(claim).filter((figure) => !cited.some((item) => hasFigure(figure, `${item.label}: ${item.text}`)));
  if (missing.length) {
    return { state: 'unsupported', reason: `The cited fact does not say ${quoteList(Array.from(new Set(missing.map((figure) => figure.raw))))}.` };
  }
  if (findFigures(claim).some((figure) => !hasFigure(figure, sentence))) {
    return { state: 'needs_review', reason: 'The numbers in this claim are not the ones in its sentence.' };
  }
  if (overlap(claim, sentence) < 0.34 || NEGATIVE.test(claim) !== NEGATIVE.test(sentence) || (claim !== sentence && mismatch(claim, [sentence]))) {
    return { state: 'needs_review', reason: 'This claim is worded differently from its sentence. Check the sentence itself.' };
  }
  if (NEGATIVE.test(claim) !== NEGATIVE.test(facts)) {
    return { state: 'needs_review', reason: 'One of these says "no" or "not" and the other does not. Check that the fact really says this.' };
  }
  const problem = mismatch(claim, texts);
  if (problem) return { state: 'needs_review', reason: problem };
  // The organization's own name needs no fact of its own.
  const names = missingNames(claim, `${facts}\n${ownName}`);
  if (names.length) return { state: 'needs_review', reason: `The cited fact does not mention ${quoteList(names.slice(0, 3))}.` };
  if (overlap(claim, facts) < 0.34) return { state: 'needs_review', reason: 'The cited fact uses different words. Check that it really says this.' };
  return { state: 'supported', reason: null };
}

const ownName = (evidence: Map<string, EvidenceItem>) => [...evidence.values()].find((item) => item.label === 'Organization name')?.text ?? '';

/** A stored claim as it stands today: older shapes are filled in, and its state is worked out again. */
function liveClaim(stored: ClaimFlag, index: number, sentences: Set<string>, evidence: Map<string, EvidenceItem>): ClaimFlag {
  const claim = asString(stored.claim);
  const ids = asStringList(stored.evidence_ids);
  const sentence = typeof stored.sentence === 'string' ? stored.sentence : null;
  const older = stored.id === undefined;
  const base: ClaimFlag = {
    claim,
    criterion_ref: stored.criterion_ref ?? null,
    evidence_ref: stored.evidence_ref ?? null,
    flagged: true,
    reason: null,
    id: stored.id ?? `clm_${digest(`${index}\n${claim}`).slice(0, 10)}`,
    sentence,
    evidence_ids: ids,
    evidence: Array.isArray(stored.evidence) ? stored.evidence : [],
    unknown_refs: asStringList(stored.unknown_refs),
    stale: stored.stale === true,
    decision: stored.decision ?? null,
    decided_at: stored.decided_at ?? null,
  };
  const as = ({ state, reason }: Verdict): ClaimFlag => ({ ...base, state, reason, flagged: state !== 'supported' && state !== 'confirmed_by_person' });

  if (older && !stored.flagged) return as({ state: 'needs_review', reason: 'This claim was checked by an older version. Check claims again.' });
  if (older) return as({ state: 'unsupported', reason: stored.reason ?? 'No supporting evidence in profile' });
  if (sentence === null) return as({ state: 'needs_review', reason: 'These words are no longer in the section.' });
  if (base.stale || !sentences.has(sentence)) return as({ state: 'needs_review', reason: 'This sentence changed after the claim was checked.' });
  const gone = ids.filter((id) => !evidence.has(id));
  if (gone.length) {
    const was = base.evidence?.find((item) => gone.includes(item.id));
    return as({ state: 'needs_review', reason: `A fact it relied on was changed or removed${was ? `: "${clip(`${was.label}: ${was.text}`, 120)}"` : ''}.` });
  }
  if (base.decision === 'confirmed') return as({ state: 'confirmed_by_person', reason: null });
  if (base.decision === 'wrong') return as({ state: 'unsupported', reason: 'You marked this as wrong. Change the text.' });
  return as(verifyClaim(claim, sentence, ids.map((id) => evidence.get(id) as EvidenceItem), base.unknown_refs, ownName(evidence)));
}

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join('').trimEnd()}...`;
}

/** Numbers and amounts in the text that no claim on the same sentence covers. */
export function uncoveredFigures(text: string, claims: ClaimFlag[]): UncoveredFigure[] {
  const out: UncoveredFigure[] = [];
  for (const sentence of new Set(sentencesOf(text))) {
    const figures = findFigures(sentence);
    if (!figures.length) continue;
    const covering = claims.filter((claim) => claim.sentence === sentence && !claim.stale).map((claim) => claim.claim);
    const seen = new Set<string>();
    for (const figure of figures) {
      if (seen.has(figure.raw)) continue;
      // "240 students and 240 families" is two statements: one claim about 240 does not cover both.
      const same = (list: Figure[]) => list.filter((other) => other.kind === figure.kind && other.value === figure.value).length;
      const backed = covering.filter((claim) => hasFigure(figure, claim));
      if (backed.length && (same(figures) < 2 || backed.reduce((sum, claim) => sum + same(findFigures(claim)), 0) > 1)) continue;
      seen.add(figure.raw);
      out.push({ figure: figure.raw, sentence });
    }
  }
  return out;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** Copies of the drafts with every claim checked against the text and the facts as they are now. Nothing is saved. */
export function liveClaims(drafts: SectionDraft[], evidence: Map<string, EvidenceItem>): SectionDraft[] {
  return drafts.map((draft) => {
    const sentences = new Set(sentencesOf(draft.current_draft));
    const claims = (draft.claims ?? []).map((claim, index) => liveClaim(claim, index, sentences, evidence));
    const review = draft.claims_review ?? null;
    const hash = textHash(draft.current_draft);
    const current = review?.status === 'current' && review.text_hash === hash;
    const open = claims.filter((claim) => claim.flagged).length;
    const uncovered = uncoveredFigures(draft.current_draft, claims);
    const parts = [
      open ? `${plural(open, 'claim')} still to settle` : '',
      uncovered.length ? `${plural(uncovered.length, 'number')} in the text with no fact behind ${uncovered.length === 1 ? 'it' : 'them'}` : '',
    ].filter(Boolean);
    const left = parts.length ? `${parts.join(' and ')}.` : '';
    const view: ClaimCheckView = {
      current,
      checked_at: review?.at ?? null,
      checked_by: review?.by ?? null,
      text_hash: hash,
      open,
      uncovered,
      message: current
        ? left || 'Every claim is backed by a fact or confirmed by you.'
        : `${review ? 'The text changed after its claims were checked.' : 'The claims in this section have not been checked yet.'} Check claims again, or read the section and mark it as checked.${left ? ` ${left}` : ''}`,
    };
    return { ...draft, claims, claim_check: view };
  });
}

export const sectionClaimsSettled = (draft: SectionDraft): boolean =>
  Boolean(draft.claim_check?.current && !draft.claim_check.open && !draft.claim_check.uncovered.length);

// ---------------------------------------------------------------------------
// Building and changing the stored list
// ---------------------------------------------------------------------------

/** The claims in a model answer, tied to the text and to facts that exist. */
export function claimsFromAnswer(raw: unknown, text: string, evidence: Map<string, EvidenceItem>): ClaimFlag[] {
  const sentences = sentencesOf(text);
  const claims: ClaimFlag[] = [];
  for (const item of (Array.isArray(raw) ? raw : []).slice(0, MAX_CLAIMS)) {
    const c = asRecord(item);
    const claim = oneLine(asString(c.claim) || asStringList(c.claim).join(' '));
    if (!claim) continue;
    // Ids may arrive as a list, one string, or inside evidence_ref; only ids count.
    const refs = Array.from(new Set(JSON.stringify([c.evidence_ids ?? null, c.evidence_ref ?? null]).match(FACT_ID) ?? []));
    const cited = refs.filter((id) => evidence.has(id)).map((id) => evidence.get(id) as EvidenceItem);
    const named = [c.evidence_ids, c.evidence_ref].flat().some((ref) => /[\p{L}\d]/u.test(asString(ref)) && !/^(null|none|n\/?a|unsupported|unknown)\.?$/i.test(asString(ref).trim()));
    const criterion = asString(c.criterion_ref).trim();
    claims.push({
      id: newClaimId(),
      claim,
      criterion_ref: criterion && !/^(null|none|n\/?a)$/i.test(criterion) ? criterion : null,
      evidence_ref: cited.length ? cited.map((fact) => `${fact.label}: ${fact.text}`).join('; ') : null,
      flagged: true,
      reason: null,
      sentence: locateSentence(claim, asString(c.sentence) || null, sentences),
      evidence_ids: cited.map((fact) => fact.id),
      evidence: cited.map(({ id, label, text: words }) => ({ id, label, text: words })),
      unknown_refs: refs.length ? refs.filter((id) => !evidence.has(id)) : named && !cited.length ? ['not an id'] : [],
      stale: false,
      decision: null,
      decided_at: null,
    });
  }
  return claims;
}

export function reviewOf(text: string, by: ClaimsReview['by']): ClaimsReview {
  return { status: 'current', at: new Date().toISOString(), by, text_hash: textHash(text) };
}

/**
 * Call after every change to a section's text, in place: the review is out of date, a claim whose
 * sentence is still there word for word keeps its state, and every other claim needs a fresh look
 * (a person's decision was about words that are gone).
 */
export function textChanged(draft: SectionDraft): void {
  const sentences = sentencesOf(draft.current_draft);
  const present = new Set(sentences);
  draft.claims = (draft.claims ?? []).map((claim) => {
    if (claim.id === undefined || (claim.sentence && present.has(claim.sentence) && !claim.stale)) return claim;
    return { ...claim, stale: true, decision: null, decided_at: null, sentence: locateSentence(claim.claim, claim.sentence ?? null, sentences) };
  });
  if (draft.claims_review) draft.claims_review = { ...draft.claims_review, status: 'stale' };
  draft.text_updated_at = new Date().toISOString();
}

/** The new claim says the same thing about the same sentence as one a person already decided on. */
function sameClaim(a: ClaimFlag, b: ClaimFlag): boolean {
  if (a.sentence !== b.sentence) return false;
  if (oneLine(a.claim).toLowerCase() === oneLine(b.claim).toLowerCase()) return true;
  return findFigures(b.claim).every((figure) => hasFigure(figure, a.claim)) && overlap(b.claim, a.claim) >= 0.6;
}

/** A fresh claim list for the same text. A person's decision about an unchanged sentence outranks a new reading. */
export function mergeCheckedClaims(before: ClaimFlag[], after: ClaimFlag[], text: string): ClaimFlag[] {
  const present = new Set(sentencesOf(text));
  const decided = before.filter((claim) => claim.decision && !claim.stale && claim.sentence && present.has(claim.sentence));
  return [...decided, ...after.filter((claim) => !decided.some((kept) => sameClaim(kept, claim)))];
}

/** A person's decision about one claim. Only facts that still exist stay cited. */
export function decide(claim: ClaimFlag, decision: 'confirmed' | 'wrong' | null, evidence: Map<string, EvidenceItem>): ClaimFlag {
  const ids = asStringList(claim.evidence_ids).filter((id) => evidence.has(id));
  return {
    ...claim,
    stale: false,
    decision,
    decided_at: decision ? new Date().toISOString() : null,
    evidence_ids: ids,
    evidence: (claim.evidence ?? []).filter((item) => ids.includes(item.id)),
  };
}

/** A claim a person added for words in the text that no claim covered. */
export function personClaim(sentence: string, decision: 'confirmed' | 'wrong'): ClaimFlag {
  return {
    id: newClaimId(), claim: sentence, criterion_ref: null, evidence_ref: null, flagged: decision === 'wrong', reason: null, sentence,
    evidence_ids: [], evidence: [], unknown_refs: [], stale: false, decision, decided_at: new Date().toISOString(),
  };
}
