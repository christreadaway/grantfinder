/** AI jobs for awards: reading an award letter, and drafting a report from the record. Neither has any tools. */
import { HttpError } from '../errors';
import type { JobHandler } from '../jobs';
import { asString } from '../json';
import { saveDraftedReport } from '../lifecycle/awardActions';
import { LETTER_PROMPT_ID, letterPrompt, readLetterAnswer } from '../lifecycle/awardLetter';
import { readReportAnswer, REPORT_PROMPT_ID, reportEvidence, reportPrompt } from '../lifecycle/awardReport';
import { listItems, requireRecord } from '../lifecycle/repo';
import { logger } from '../log';

const readLetter: JobHandler = async (ctx) => {
  const letter = asString(ctx.input.text);
  await ctx.progress('Reading the letter...');
  const claude = await ctx.claude();
  const answer = await claude.call({ stage: 'award_letter', promptId: LETTER_PROMPT_ID, prompt: letterPrompt(letter), maxTokens: 8000 });
  const reading = readLetterAnswer(answer.text, letter, Number(ctx.input.removed) || 0);
  logger.info('award_letter_read', { user_id: ctx.userId, confirmed: Object.keys(reading.quotes).length, unclear: reading.unclear.length });
  return reading;
};

const draftReport: JobHandler = async (ctx) => {
  const awardId = asString(ctx.input.award_id);
  const reportId = asString(ctx.input.report_id);
  const award = await requireRecord(ctx.userId, 'awards', awardId);
  const report = award.reports.find((item) => item.id === reportId);
  if (!report) throw new HttpError(404, 'Report not found');
  const evidence = reportEvidence(award, report, await listItems(ctx.userId, 'tasks'));
  await ctx.progress('Writing the report from your records...');
  const claude = await ctx.claude();
  const answer = await claude.call({ stage: 'award_report', promptId: REPORT_PROMPT_ID, prompt: reportPrompt(award, report, evidence), maxTokens: 8000 });
  const { body, claims } = readReportAnswer(answer.text, award, report, evidence);
  ctx.note(`${claims.length} statements checked, ${claims.filter((item) => !item.supported).length} not backed by the record`);
  return saveDraftedReport(ctx.userId, awardId, report, body, claims);
};

export const awardJobs: Record<string, JobHandler> = {
  'awards.read_letter': readLetter,
  'awards.draft_report': draftReport,
};
