/**
 * The final checks between a working draft and a submission package. All of it is code: Claude has
 * no say here. The package can be downloaded only when every check passes, including a person's
 * approval of exactly this text, budget and document list. The app never sends anything to a funder.
 */
import crypto from 'node:crypto';

import { deadlinePassed, parseDeadline } from '../deadlines';
import { applicantsFor } from '../lifecycle/applicants';
import { readableDay } from '../lifecycle/money';
import type {
  Application, AttachmentItem, BudgetView, EligibilityDecision, Gap, Grant, GrantSpec, OrganizationProfile, Preflight, PreflightCheck, SectionDraft,
} from '../types';
import { getGrantOrFoundation } from './ai';
import { attachmentProblem, longDate } from './attachments';
import { budgetView, emptyBudget } from './budget';
import { bestEligibility } from './eligibility';
import { blockingGaps, draftsVsSpec, findPlaceholders, limitsFor, overLimitLabel } from './writer';
import { getBudget } from './writerRepo';
import { loadAttachments, loadLiveSections } from './writerState';

export interface PackageData {
  app: Application;
  profile: OrganizationProfile | null;
  spec: GrantSpec | null;
  gaps: Gap[];
  /** Every saved section, live. */
  sections: SectionDraft[];
  /** Live sections that answer the current requirements, and those that no longer do. */
  current: SectionDraft[];
  stale: SectionDraft[];
  missing: Array<{ id: string; title: string }>;
  budget: BudgetView;
  attachments: AttachmentItem[];
  grant: Grant | null;
  eligibility: EligibilityDecision | null;
  today: string;
}

export async function loadPackage(userId: string, app: Application, today: string): Promise<PackageData> {
  const [{ profile, spec, gaps, sections }, budget, grant] = await Promise.all([
    loadLiveSections(userId, app),
    getBudget(userId, app.id),
    getGrantOrFoundation(userId, app.grant_id),
  ]);
  const attachments = await loadAttachments(userId, app, spec);
  const coverage = spec ? draftsVsSpec(sections, spec) : { current: [], stale: sections, missing: [] };
  return {
    app,
    profile,
    spec,
    gaps,
    sections,
    ...coverage,
    budget: budgetView(budget ?? emptyBudget(app.id)),
    attachments,
    grant,
    eligibility: grant ? bestEligibility(grant, await applicantsFor(userId, profile), null, today) : null,
    today,
  };
}

/** A digest of everything a person approves. Any difference, however small, needs a new approval. */
export function packageFingerprint(data: PackageData): string {
  const { app, spec, budget } = data;
  const parts = [
    // The date too: once "Every October 15" passes, the approval was for last year's.
    [app.grant_name, app.funder, app.deadline, parseDeadline(app.deadline, data.today), app.strategy ?? null, app.strategy_confirmed],
    [spec?.required_sections ?? [], spec?.format_constraints ?? [], spec?.deliverables ?? []],
    data.current.map((d) => [d.section_id, d.title, d.current_draft, d.claims.map((c) => [c.claim, c.sentence, c.state, c.decided_at ?? null, c.evidence_ids])]),
    [budget.lines, budget.request_cap_cents, budget.match_rate_bps, budget.match_basis, budget.stated_total_cents],
    data.attachments.map((a) => [a.id, a.name, a.status, a.location, a.expires_on, a.note, a.no_longer_required]),
  ];
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

const quoted = (items: Array<{ title: string }>) => items.map((item) => `"${item.title}"`);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function buildPreflight(data: PackageData): Preflight {
  const { app, spec, current, missing, budget, today } = data;
  const checks: PreflightCheck[] = [];
  const check = (id: string, title: string, problems: string[], ok: string, bad: string, anchor: string, label: string) => {
    checks.push({ id, title, passed: !problems.length, message: problems.length ? bad : ok, details: problems, fix: problems.length ? { anchor, label } : null });
  };
  const inSections = (id: string, title: string, problems: string[], ok: string, bad: string) => check(id, title, problems, ok, bad, 'writer-sections', 'Go to the sections');

  const undrafted = spec ? (missing.length || current.length ? quoted(missing) : ['The requirements list no sections. Paste the guidelines and analyze them again.']) : ['The grant requirements have not been read yet.'];
  const nothing = !current.length;
  inSections('sections_drafted', 'Every required section is drafted', undrafted, 'Every required section has a draft.', spec ? (missing.length ? `Not drafted yet: ${undrafted.join(', ')}.` : undrafted[0]) : 'Read the grant requirements first, then draft every section.');

  const placeholders = current.flatMap((d) => findPlaceholders(d.current_draft).map((text) => `"${d.title}": ${text}`));
  inSections('no_placeholders', 'No placeholders are left', placeholders, 'No [NEEDS INPUT] placeholders are left.', `${plural(placeholders.length, 'placeholder')} still to fill in.`);

  const over = current.filter((d) => d.over_limit).map((d) => overLimitLabel(d, limitsFor(d, spec)));
  inSections('within_limits', 'Every section is within its limit', over, 'Every section is within its word or character limit.', `Over the limit: ${over.join(', ')}. Shorten ${over.length === 1 ? 'it' : 'them'}.`);

  const banned = current.filter((d) => d.banned_phrase_hits.length).map((d) => `"${d.title}": ${d.banned_phrase_hits.join(', ')}`);
  inSections('no_banned_phrases', 'No banned phrases', banned, 'No banned phrases were found.', 'Some sections still use phrases on your banned list. Reword them.');

  const claims = current.flatMap((d) => {
    const view = d.claim_check;
    return view && view.current && !view.open && !view.uncovered.length ? [] : [`"${d.title}": ${view?.message ?? 'Not checked yet.'}`];
  });
  inSections('claims_supported', 'Every claim is backed or confirmed', claims, 'Every claim is backed by a fact or confirmed by a person, and no text changed since it was checked.', `${plural(claims.length, 'section')} still ${claims.length === 1 ? 'has' : 'have'} claims to settle.`);

  check('strategy_confirmed', 'The strategy is confirmed', app.strategy_confirmed ? [] : ['Not confirmed.'], 'A person confirmed the strategy.', 'Review the strategy and confirm it.', 'writer-fit', 'Go to the strategy');
  const gaps = blockingGaps(data.gaps).map((gap) => gap.description);
  check('gaps_settled', 'No serious gap is open', gaps, 'No serious gap is open.', `${plural(gaps.length, 'serious gap')} still open. Answer, confirm or set aside each one.`, 'missing-info', 'Go to the gaps');

  // Old drafts carry no date, so nothing shows they were written after the requirements were last read.
  const readAt = (d: SectionDraft) => [d.text_updated_at, d.claims_review?.by === 'person' ? d.claims_review.at : null].filter(Boolean).sort().pop() ?? '';
  const outdated = spec ? quoted(current.filter((d) => (spec.enriched_at ?? '') > readAt(d))) : [];
  inSections('requirements_older', 'Sections match the latest requirements', outdated, nothing ? 'There are no sections to compare yet.' : 'The requirements have not changed since the sections were written.', `The requirements were read after ${outdated.join(', ')} ${outdated.length === 1 ? 'was' : 'were'} written. Compare them, then edit the section or mark it as checked.`);

  const documents = data.attachments.map((item) => attachmentProblem(item, today)).filter((problem): problem is string => problem !== null);
  check('attachments_ready', 'Every attachment is accounted for', documents, data.attachments.length ? 'Every attachment is ready or does not apply.' : 'The requirements list no attachments.', `${plural(documents.length, 'attachment')} still to settle.`, 'writer-attachments', 'Go to the attachments');

  check('budget_reconciled', 'The budget adds up', budget.problems, budget.lines.length ? 'The budget adds up and is within the funder\'s rules you entered.' : 'No budget was entered. Add one if the funder asks for it.', 'The budget has something to fix.', 'writer-budget', 'Go to the budget');

  const due = parseDeadline(app.deadline, today);
  const late = deadlinePassed(app.deadline, today);
  check('deadline_open', 'The deadline has not passed', late ? [`The deadline was ${readableDay(app.deadline ?? null)}.`] : [], due ? `Due ${longDate(due)}.` : 'No exact deadline is recorded. Check the date with the funder.', `The deadline (${readableDay(app.deadline ?? null)}) has passed. If the funder set a new date, update it on the grant.`, 'writer-header', 'Go to the top');

  const failed = data.eligibility?.outcome === 'fail' ? data.eligibility.rules.filter((rule) => rule.outcome === 'fail').map((rule) => rule.reason) : [];
  const excluded = data.grant?.religious_eligibility === 'excluded';
  const barred = failed.length ? failed : excluded || data.eligibility?.outcome === 'fail' ? ['This funder does not fund religious schools or parishes, or another eligibility rule was not met.'] : [];
  check('eligible', 'No eligibility rule fails', barred, data.eligibility?.outcome === 'pass' ? 'The eligibility rules pass.' : 'No eligibility rule fails, but not everything could be confirmed. Check the funder\'s rules yourself.', 'Your organization does not meet a rule for this grant.', 'writer-header', 'Go to the top');

  const canApprove = checks.every((item) => item.passed);
  const fingerprint = packageFingerprint(data);
  const approval = app.approval ? { approved_at: app.approval.approved_at, approved_by_role: app.approval.approved_by_role, current: app.approval.fingerprint === fingerprint } : null;
  check('approved', 'A person approved the final version', approval?.current ? [] : ['Not approved.'], 'A person approved this exact version.', approval ? 'Something changed after it was approved. Read it again and approve it.' : canApprove ? 'Read the whole application, then approve it.' : 'Settle the checks above, then read the whole application and approve it.', 'writer-approval', 'Go to the approval');
  return { ready: canApprove && approval?.current === true, can_approve: canApprove, checks, approval, fingerprint, as_of: today };
}

/** What is unfinished, for the working draft's own warning list: each failing check, then each thing to fix under it. */
export function unfinishedList(preflight: Preflight): string[] {
  return preflight.checks
    .filter((item) => !item.passed)
    .flatMap((item) => [item.message, ...item.details.filter((detail) => !item.message.includes(detail) && !/^Not (approved|confirmed)\.$/.test(detail))]);
}

export const refusal = (preflight: Preflight): string =>
  `The submission package is not ready. ${preflight.checks.filter((item) => !item.passed).map((item) => `${item.title}: ${item.message}`).join(' ')} You can still download a working draft.`;
