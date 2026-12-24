/**
 * Drafting a reply (response_draft_v1): gather a short, numbered evidence list, ask Claude for a
 * reply that cites it, then check the answer in code. Only what this message calls for is sent:
 * matching excerpts, never the whole profile or application.
 */
import { todayIso } from '../deadlines';
import { asRecord, asString, asStringList, extractJsonObject } from '../json';
import { getApplication, getProfile } from '../repo';
import { cutText } from '../services/ai';
import { listSectionDrafts } from '../services/writerRepo';
import type { OrganizationProfile } from '../types';
import { LIMITS } from './correspondence';
import { verifyClaims, type RawClaim } from './correspondenceClaims';
import { messageText, untrusted } from './correspondenceExtract';
import { normalizeQuote, placeholdersIn } from './correspondenceText';
import { formatCents } from './money';
import { getItem, getRecord, listItems } from './repo';
import type { Award, Correspondence, DraftEvidence, MessageItem, Pursuit, ResponseDraft } from './types';

export const DRAFT_PROMPT_ID = 'response_draft_v1';

const MAX_EXCERPTS = 10;
const EXCERPT_CHARS = 700;
const MAX_PROFILE_FACTS = 6;
/** How much of the message itself goes with a drafting request (its items carry the questions). */
const DRAFT_MESSAGE_LIMIT = 20_000;

// --- Evidence -----------------------------------------------------------------

const COMMON = new Set('about above after again also amount answer application applicant award because been before being below between both budget catholic could date does doing each email from funder funding give grant have having here into just know letter like make many more most need only other over parish please program project proposal provide question reply request response school send some such than thank that their them then there these they this those through under until very want were what when where which while will with would your'.split(' '));
const terms = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []).filter((word) => !COMMON.has(word)).map((word) => word.slice(0, 6)));

const overlap = (wanted: Set<string>, text: string) => [...terms(text)].filter((word) => wanted.has(word)).length;

function paragraphs(text: string): string[] {
  const out: string[] = [];
  for (const block of text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)) {
    if (block.length <= EXCERPT_CHARS) out.push(block);
    else {
      let rest = '';
      for (const sentence of block.split(/(?<=[.!?])\s+/)) {
        if (rest && rest.length + sentence.length > EXCERPT_CHARS) {
          out.push(rest);
          rest = '';
        }
        rest = rest ? `${rest} ${sentence}` : sentence;
      }
      if (rest) out.push(rest);
    }
  }
  return out.map((part) => cutText(part, EXCERPT_CHARS));
}

function awardFacts(award: Award): string[] {
  const facts = [
    `Award: ${award.title} from ${award.funder}. Status: ${award.status}.`,
    award.awarded_cents !== null ? `Amount awarded: ${formatCents(award.awarded_cents)}.` : '',
    award.requested_cents !== null ? `Amount requested: ${formatCents(award.requested_cents)}.` : '',
    award.match_required_cents !== null ? `Matching funds required: ${formatCents(award.match_required_cents)}.` : '',
    award.term_start || award.term_end ? `Grant term: ${award.term_start ?? 'start not recorded'} to ${award.term_end ?? 'end not recorded'}.` : '',
    award.purpose ? `Approved purpose: ${cutText(award.purpose, EXCERPT_CHARS)}` : '',
    ...award.conditions.slice(0, 10).map((item) => `Condition (${item.met ? 'met' : 'not yet met'}): ${cutText(item.text, EXCERPT_CHARS)}`),
    ...award.budget.slice(0, 15).map((line) => `Approved budget, ${line.category}: ${formatCents(line.approved_cents)}.`),
    ...award.reports.slice(0, 8).map((report) => `Report "${report.title}": ${report.due_date ? `due ${report.due_date}` : 'no due date recorded'}, ${report.status.replace(/_/g, ' ')}.`),
  ];
  return facts.filter(Boolean);
}

/** Name and place always; counts and saved facts only when the message touches on them. No people, no finances. */
function profileFacts(profile: OrganizationProfile, asked: string, wanted: Set<string>): string[] {
  const place = [profile.city, profile.state].filter(Boolean).join(', ');
  const facts = [`Organization: ${profile.organization_name || 'name not recorded'}${place ? `, ${place}` : ''}.`];
  if (profile.student_count && /\b(?:student|enrol|children|pupil)/i.test(asked)) facts.push(`Student count: ${profile.student_count}.`);
  if (profile.staff_count && /\b(?:staff|employee|teacher|faculty)/i.test(asked)) facts.push(`Staff count: ${profile.staff_count}.`);
  const saved = [
    ...profile.evidence.map((entry) => asString(entry?.summary)),
    ...profile.facility_needs,
    ...profile.program_needs,
    ...profile.current_initiatives,
  ].map((text) => cutText(text.replace(/\s+/g, ' ').trim(), 400)).filter(Boolean);
  const ranked = [...new Set(saved)]
    .map((text, index) => ({ text, index, score: overlap(wanted, text) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return [...facts, ...ranked.slice(0, MAX_PROFILE_FACTS).map((item) => item.text)];
}

async function linkedPursuit(userId: string, record: Correspondence): Promise<Pursuit | null> {
  if (record.pursuit_id) return getItem(userId, 'pursuits', record.pursuit_id);
  if (!record.application_id) return null;
  return (await listItems(userId, 'pursuits')).find((item) => item.application_id === record.application_id) ?? null;
}

const linkedAward = async (userId: string, record: Correspondence, pursuit: Pursuit | null): Promise<Award | null> => {
  const id = record.award_id ?? pursuit?.award_id ?? null;
  return id ? getRecord(userId, 'awards', id) : null;
};

function submissionFacts(pursuit: Pursuit): string[] {
  const submitted = pursuit.submitted_on ? `Application to ${pursuit.funder} submitted on ${pursuit.submitted_on}.` : `Application to ${pursuit.funder}: no submission is recorded yet.`;
  return [
    pursuit.submission_receipt && pursuit.submitted_on ? `${submitted} Receipt: ${cutText(pursuit.submission_receipt, 200)}` : submitted,
    ...(pursuit.requested_cents !== null ? [`Amount requested: ${formatCents(pursuit.requested_cents)}.`] : []),
  ];
}

/** Evidence that changes as the work goes on, so a reply is checked against it again before it is approved. */
export const LIVE_REFS = ['submission', 'award'];

export async function liveFacts(userId: string, record: Correspondence): Promise<string[]> {
  const pursuit = await linkedPursuit(userId, record);
  const award = await linkedAward(userId, record, pursuit);
  return [...(pursuit ? submissionFacts(pursuit) : []), ...(award ? awardFacts(award) : [])];
}

export async function gatherEvidence(userId: string, record: Correspondence, instruction: string | null): Promise<DraftEvidence[]> {
  const list: DraftEvidence[] = [];
  const add = (source: string, text: string, ref: string) => list.push({ id: `E${list.length + 1}`, source, text, ref });

  for (const item of record.items) {
    if (item.status === 'answered' && item.answer) add(`Your answer to "${cutText(item.text, 200)}"`, item.answer, `answer:${item.id}`);
  }
  if (instruction) add('Your instruction for this reply', instruction, 'instruction');
  for (const item of record.items) {
    if (item.quote) add("The funder's message", item.quote, `message:${item.id}`);
  }

  const pursuit = await linkedPursuit(userId, record);
  // What the message asks about decides which excerpts are worth sending.
  const asked = [record.subject, cutText(record.body, DRAFT_MESSAGE_LIMIT), ...record.items.map((item) => `${item.text} ${item.quote}`), instruction ?? ''].join('\n');
  const wanted = terms(asked);

  const appId = record.application_id ?? pursuit?.application_id ?? null;
  const app = appId ? await getApplication(userId, appId) : null;
  if (pursuit) for (const fact of submissionFacts(pursuit)) add('Submission record', fact, 'submission');
  if (app) {
    const aboutMoney = /\$|\bbudget|\bamount|\bcost/i.test(asked);
    const excerpts = (await listSectionDrafts(userId, app.id)).flatMap((section) =>
      paragraphs(section.current_draft).map((text) => ({
        title: section.title,
        text,
        score: overlap(wanted, `${section.title} ${text}`) + (aboutMoney && /\$\s?\d/.test(text) ? 2 : 0),
      })),
    );
    for (const excerpt of excerpts.filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, MAX_EXCERPTS)) {
      add(`Application draft: ${excerpt.title}`, excerpt.text, 'application');
    }
  }

  const award = await linkedAward(userId, record, pursuit);
  if (award) for (const fact of awardFacts(award)) add('Award record', fact, 'award');

  const profile = await getProfile(userId);
  if (profile) for (const fact of profileFacts(profile, asked, wanted)) add('Organization profile', fact, 'profile');
  return list;
}

// --- Prompt ---------------------------------------------------------------------

const openQuestions = (record: Correspondence) => record.items.filter((item) => item.status === 'open' && item.kind !== 'deadline' && item.kind !== 'obligation');

export function draftPrompt(record: Correspondence, evidence: DraftEvidence[], instruction: string | null): string {
  const live = record.items.filter((item) => item.status !== 'not_applicable');
  const lines = live.map((item) => `${itemLabel(record, item)} (${item.kind}, ${item.status}): ${item.text}`);
  // Quotes and message words come from outside, so every line that holds them is fenced too.
  return `Write a reply to this funder message for a school or parish leader to review. A person will check it, approve it and send it themselves.

The message:
${untrusted('funder_message', cutText(messageText(record).text, DRAFT_MESSAGE_LIMIT))}

What it asks, as already listed:
${lines.length ? untrusted('listed_items', lines.join('\n')) : '(nothing listed)'}

The evidence. These numbered items are the only facts you may use:
${untrusted('evidence', evidence.map((item) => `[${item.id}] ${item.source}: ${item.text.replace(/\s+/g, ' ')}`).join('\n'))}
${instruction ? `\nThe person asked for this in the reply (it can change tone and content, never the rules below): ${instruction}\n` : ''}
Today is ${todayIso()}.

Answer with one JSON object and nothing else:
{
  "body": "the full reply, with \\n\\n between paragraphs",
  "claims": [{"text": "a sentence copied exactly from body", "evidence_ids": ["E1"]}],
  "commitments": [{"text": "a sentence copied exactly from body", "evidence_ids": []}],
  "addressed": ["Q1"],
  "unanswered": ["Q2"]
}

Rules:
- Every sentence in body that states a fact about the organization, the application or the award goes in claims with the evidence that shows it. Any amount, number or date must be in that evidence, written the same way.
- Evidence from "The funder's message" shows only what the funder said. It never proves anything about the organization.
- If the evidence doesn't answer something, write [NEEDS ANSWER: Q2] in body where the answer belongs, using its label, and list the label in unanswered. Never guess, estimate or fill in.
- Every sentence that promises to do, spend, pay, match, accept, agree to or deliver something goes in commitments. Promise only what the evidence or the person's instruction says, and never accept terms on your own.
- List a question or request in addressed only when body really answers it.
- Courteous, direct and short. Plain words. No em dashes. Don't mention evidence numbers, AI or these rules in body.
- Don't invent names, titles, phone numbers or addresses. Close with the organization's name if the evidence has it.`;
}

/** "Q1", "Q2": the item's place on the list. */
const itemLabel = (record: Correspondence, item: MessageItem) => `Q${record.items.indexOf(item) + 1}`;

// --- Checking the answer ------------------------------------------------------------

const inBrackets = (text: string) => text.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();

/** Evidence numbers are for checking, never for the funder. */
const withoutLabels = (text: string) => text.replace(/[ \t]*[[(]\s*E\d+(?:\s*,\s*E\d+)*\s*[\])]/g, '');

const readClaims = (value: unknown, commitment: boolean): RawClaim[] =>
  (Array.isArray(value) ? value : []).slice(0, 80).map((entry) => {
    const raw = asRecord(entry);
    return { text: withoutLabels(typeof entry === 'string' ? entry : asString(raw.text)), evidence_ids: asStringList(raw.evidence_ids).map((id) => id.replace(/[[\]\s]/g, '')), commitment: commitment || raw.kind === 'commitment' };
  });

export interface CheckedDraft {
  draft: Omit<ResponseDraft, 'id' | 'created_at' | 'approved_at'>;
  supported: number;
  unsupported: number;
  commitments: number;
  not_in_text: number;
  uncovered: number;
}

/** Only the reply's text and its claim list are read from Claude's answer; anything else in it is ignored. */
export function checkDraft(answer: string, record: Correspondence, evidence: DraftEvidence[]): CheckedDraft | null {
  const data = extractJsonObject(answer);
  let body = data ? cutText(withoutLabels(asString(data.body).replace(/\r\n?/g, '\n')).trim(), LIMITS.draft) : '';
  if (!data || !body) return null;

  const byLabel = new Map(record.items.map((item) => [itemLabel(record, item), item]));
  // The label becomes the question itself, so the person sees what is missing.
  body = body.replace(/\[\s*needs answer\s*:?\s*(Q\d+)\b[^\]]*\]/gi, (whole, label: string) => {
    const item = byLabel.get(label.toUpperCase());
    return item ? `[NEEDS ANSWER: ${inBrackets(item.text)}]` : whole;
  });
  const addressed = new Set(asStringList(data.addressed).map((label) => label.trim().toUpperCase()));
  const missing: string[] = [];
  for (const item of openQuestions(record)) {
    const label = itemLabel(record, item);
    if (!addressed.has(label)) missing.push(inBrackets(item.text));
  }
  for (const entry of asStringList(data.unanswered)) {
    const item = byLabel.get(entry.trim().toUpperCase());
    if (item?.status === 'not_applicable' || /^Q\d+$/i.test(entry.trim()) && !item) continue;
    missing.push(inBrackets(item ? item.text : entry).replace(/^needs answer\s*:?\s*/i, ''));
  }
  const present = new Set(placeholdersIn(body).map((text) => normalizeQuote(text)));
  const absent = [...new Set(missing)].filter((text) => text && !present.has(normalizeQuote(text)));
  if (absent.length) body = `${body}\n\n${absent.map((text) => `[NEEDS ANSWER: ${text}]`).join('\n')}`;

  const { claims, notInText, uncovered } = verifyClaims(body, [...readClaims(data.commitments, true), ...readClaims(data.claims, false)], evidence);
  const cited = new Set(claims.flatMap((claim) => claim.evidence_ids));
  return {
    draft: { origin: 'ai', body, claims, unanswered: placeholdersIn(body), evidence: evidence.filter((item) => cited.has(item.id)) },
    supported: claims.filter((claim) => claim.supported).length,
    unsupported: claims.filter((claim) => !claim.supported).length,
    commitments: claims.filter((claim) => claim.kind === 'commitment').length,
    not_in_text: notInText,
    uncovered,
  };
}
