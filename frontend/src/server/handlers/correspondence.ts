/**
 * Correspondence jobs: read a funder's message, draft a reply. Both answer with the whole saved
 * record. Neither has tools, and neither can approve, send, link, or change who a message is from.
 */
import { HttpError } from '../errors';
import type { JobContext, JobHandler } from '../jobs';
import { asRecord, asString } from '../json';
import { logger } from '../log';
import { addDraft, requireDraftable } from '../lifecycle/correspondence';
import { DRAFT_PROMPT_ID, checkDraft, draftPrompt, gatherEvidence } from '../lifecycle/correspondenceDraft';
import { EXTRACT_PROMPT_ID, MESSAGE_LIMIT, SYSTEM, checkExtraction, ensureTasks, extractPrompt, mergeExtraction, messageText } from '../lifecycle/correspondenceExtract';
import { requireRecord, updateRecord } from '../lifecycle/repo';
import { withCurrentAnswers } from '../lifecycle/correspondenceItems';
import { blankSensitive } from '../lifecycle/sensitive';
import type { Correspondence } from '../lifecycle/types';

const UNREADABLE = "Claude's answer couldn't be read, so nothing was changed. Try again. You can also do this step by hand.";
const REFUSED = "Claude wouldn't work on this message, so nothing was changed. You can still do this step by hand.";

const count = (n: number) => n.toLocaleString('en-US');

async function extractJob(ctx: JobContext): Promise<Correspondence> {
  const id = asString(asRecord(ctx.input).correspondence_id);
  const record = await requireRecord(ctx.userId, 'correspondence', id);
  const message = messageText(record);
  if (message.cut) ctx.note(`Only the first ${count(MESSAGE_LIMIT)} of ${count(message.chars)} characters were read. Log the rest as a separate message to include it.`);
  await ctx.progress('Reading the message...');
  const ai = await ctx.claude();
  const answer = await ai.call({ stage: 'correspondence', promptId: EXTRACT_PROMPT_ID, system: SYSTEM, prompt: blankSensitive(extractPrompt(record, message.text)).text, maxTokens: 6000 });
  const found = checkExtraction(answer.text, record);
  if (!found) {
    logger.warn('correspondence_extract_unreadable', { user_id: ctx.userId, correspondence_id: id, stop_reason: answer.stopReason, chars: answer.text.length });
    throw new HttpError(502, answer.stopReason === 'refusal' ? REFUSED : UNREADABLE);
  }
  let added = 0;
  let already = 0;
  const merged = await updateRecord(ctx.userId, 'correspondence', id, (current) => {
    const result = mergeExtraction(current, found);
    ({ added, already } = result);
    return result.next;
  });
  const { record: saved, created } = await ensureTasks(ctx.userId, merged);
  if (found.dropped_quotes) ctx.note(`${found.dropped_quotes} item(s) left out: the quote isn't word for word in the message.`);
  if (found.dropped_dates) ctx.note(`${found.dropped_dates} date(s) left out: the date can't be read from the quote.`);
  if (found.reworded) ctx.note(`${found.reworded} item(s) use the funder's own words: the summary had a figure the quote doesn't.`);
  ctx.note(`${added} item(s) added, ${already} already on the list, ${created} task(s) created.`);
  logger.info('correspondence_extracted', {
    user_id: ctx.userId, correspondence_id: id, correlation_id: ctx.correlationId, items_added: added, items_already: already, tasks_created: created,
    dropped_quotes: found.dropped_quotes, dropped_dates: found.dropped_dates, reworded: found.reworded,
  });
  return saved;
}

async function draftJob(ctx: JobContext): Promise<Correspondence> {
  const input = asRecord(ctx.input);
  const id = asString(input.correspondence_id);
  const instruction = asString(input.instruction).trim() || null;
  const record = await requireRecord(ctx.userId, 'correspondence', id);
  requireDraftable(record);
  await ctx.progress('Gathering what your records say...');
  const evidence = await gatherEvidence(ctx.userId, record, instruction);
  await ctx.progress('Writing a reply...');
  const ai = await ctx.claude();
  const answer = await ai.call({ stage: 'correspondence', promptId: DRAFT_PROMPT_ID, system: SYSTEM, prompt: blankSensitive(draftPrompt(record, evidence, instruction)).text, maxTokens: 5000 });
  const checked = checkDraft(answer.text, record, evidence);
  if (!checked) {
    logger.warn('correspondence_draft_unreadable', { user_id: ctx.userId, correspondence_id: id, stop_reason: answer.stopReason, chars: answer.text.length });
    throw new HttpError(502, answer.stopReason === 'refusal' ? REFUSED : UNREADABLE);
  }
  const saved = await updateRecord(ctx.userId, 'correspondence', id, (current) =>
    withCurrentAnswers(addDraft(current, checked.draft, 'Reply drafted with AI'), record),
  );
  const { draft, ...counts } = checked;
  ctx.note(`${evidence.length} evidence item(s) given. ${counts.supported} statement(s) backed up, ${counts.unsupported} not, ${counts.commitments} promise(s) to confirm, ${draft.unanswered.length} still to fill in.`);
  if (counts.uncovered) ctx.note(`${counts.uncovered} sentence(s) had a figure or promise the draft didn't list; the check added them.`);
  logger.info('correspondence_drafted', { user_id: ctx.userId, correspondence_id: id, correlation_id: ctx.correlationId, evidence: evidence.length, unanswered: draft.unanswered.length, ...counts });
  return saved;
}

export const correspondenceJobs: Record<string, JobHandler> = {
  correspondence_extract: extractJob,
  correspondence_draft: draftJob,
};
