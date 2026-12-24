/**
 * The Today screen: what is overdue, due this week, due in the next 30 days, and what has no date.
 * Worked out on every read. Each item says why it is there, and one thing to do appears once: a task
 * made from a message is part of that message's item, and a task made from a report, payment or
 * condition is part of that one's.
 *
 * Anything due more than 30 days out stays on its own screen until it gets closer.
 */
import { daysUntil, parseDate, parseDeadline } from '../deadlines';
import { seedVersion } from '../services/discovery';
import type { Grant } from '../types';
import { deadlineInfo, freshnessOf } from './grantFacts';
import { formatCents } from './money';
import { paymentShort } from './awardTotals';
import { awardFunding, receivedCents, spentCents } from './projects';
import { grantLookup, PREPARING_STAGES, STAGES } from './pursuits';
import { organizationView } from './organization';
import { todaySnapshot, type TodaySnapshot } from './snapshot';
import type { Award, Correspondence, Pursuit, Task } from './types';
import type { TodayItem, TodayKind, TodayView } from './views';

const KIND_ORDER: TodayKind[] = ['response', 'report', 'payment', 'deadline', 'task', 'next_step', 'renewal', 'term_end', 'condition', 'verify'];
/** The monthly research should have replaced the starter database by then. */
const DATABASE_STALE_DAYS = 45;
const OPEN_AWARDS: Award['status'][] = ['conditional', 'active', 'reporting'];

type Draft = Omit<TodayItem, 'days_left'>;
const q = encodeURIComponent;
const quoted = (text: string, max = 80) => {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const earliest = (dates: Array<string | null | undefined>): string | null => dates.filter((date): date is string => Boolean(date)).sort()[0] ?? null;

function taskHref(task: Task, snap: TodaySnapshot): string {
  const id = task.link_id ? q(task.link_id) : '';
  switch (task.link_kind) {
    case 'grant':
      return `/opportunities?grant=${id}`;
    case 'pursuit':
      return `/projects?pursuit=${id}`;
    case 'application':
      return `/writer?id=${id}`;
    case 'project':
      return `/projects?project=${id}`;
    case 'correspondence':
      return `/correspondence?id=${id}`;
    case 'award':
      return `/awards?id=${id}`;
    case 'report': {
      const award = snap.awards.find((item) => (item.reports ?? []).some((report) => report.id === task.link_id));
      return award ? `/awards?id=${q(award.id)}` : '/awards';
    }
    default:
      return `/today?task=${q(task.id)}`;
  }
}

/** Tasks the app made from one message (not ones a person linked to it by hand). */
function tasksFromMessage(message: Correspondence, tasks: Task[]): Task[] {
  // An obligation ("report by June") outlives the reply, so its task keeps its own place.
  const obligations = new Set((message.items ?? []).filter((item) => item.kind === 'obligation').flatMap((item) => [item.id, item.task_id]));
  const own = new Set((message.items ?? []).map((item) => item.task_id).filter(Boolean));
  return tasks.filter((task) => {
    const parts = (task.origin_key ?? '').split(':');
    if (!own.has(task.id) && !(parts[0] === 'correspondence' && parts[1] === message.id)) return false;
    return !obligations.has(task.id) && !parts.slice(2).some((part) => obligations.has(part));
  });
}

function messageItems(snap: TodaySnapshot, openTasks: Task[], covered: Set<string>): Draft[] {
  const answered = new Set(snap.messages.filter((item) => item.direction === 'outgoing' && (item.status === 'sent' || Boolean(item.sent_on))).map((item) => item.reply_to_id));
  const items: Draft[] = [];
  for (const message of snap.messages) {
    if (message.status === 'sent' || message.status === 'closed' || answered.has(message.id)) continue;
    // A reply being written is part of the message it answers.
    if (message.direction === 'outgoing' && (!message.response_due || message.reply_to_id)) continue;
    const tasks = tasksFromMessage(message, openTasks);
    for (const task of tasks) covered.add(task.id);
    const due = earliest([message.response_due, ...tasks.map((task) => task.due_date)]);
    const steps = tasks.length ? ` It asks for ${plural(tasks.length, 'thing')} still open, starting with "${quoted([...tasks].sort((a, b) => (a.due_date ?? '9').localeCompare(b.due_date ?? '9'))[0].title)}".` : '';
    const reason =
      message.status === 'approved'
        ? `The reply is approved but not recorded as sent${due ? `, and it is due ${due}` : ''}.`
        : due
          ? `${message.funder} is waiting for an answer by ${due}.`
          : `${message.funder} wrote and nobody has recorded an answer or a due date.`;
    items.push({
      id: `message:${message.id}`,
      kind: 'response',
      title: `Reply to ${message.funder}: ${quoted(message.subject || 'no subject')}`,
      reason: `${reason}${steps}`,
      due_date: due,
      owner_role: message.owner_role ?? tasks.find((task) => task.owner_role)?.owner_role ?? null,
      href: `/correspondence?id=${q(message.id)}`,
      action: message.status === 'approved' ? 'Send it, then record the date' : message.status === 'new' ? 'Read it and list what they need' : 'Finish the reply',
    });
  }
  return items;
}

/** Report, payment and condition ids already on the screen, with the award each belongs to. */
type Shown = Map<string, string>;

function awardItems(snap: TodaySnapshot, shown: Shown): Draft[] {
  const items: Draft[] = [];
  const renewed = new Set(snap.awards.map((award) => award.renews_id).filter(Boolean));
  for (const award of snap.awards) {
    const href = `/awards?id=${q(award.id)}`;
    const add = (kind: TodayKind, id: string, item: Pick<Draft, 'title' | 'reason' | 'due_date' | 'action'>) => {
      shown.set(id, award.id);
      items.push({ id: `${kind}:${award.id}:${id}`, kind, owner_role: award.owner_role, href, ...item });
    };
    const open = OPEN_AWARDS.includes(award.status);
    // An award that ended early still owes its reports.
    if (open || award.status === 'terminated') {
      for (const report of award.reports ?? []) {
        if (report.status === 'submitted' || report.submitted_on) continue;
        add('report', report.id, {
          title: `${report.title || 'Report'}: ${award.title}`,
          reason: report.due_date ? `${award.funder} requires this report by ${report.due_date}, and it isn't recorded as submitted.` : `${award.funder} requires this report, and it has no due date yet.`,
          due_date: report.due_date,
          action: report.status === 'approved' ? 'Submit it, then record the date' : report.due_date ? 'Work on the report' : 'Find the due date in the agreement',
        });
      }
    }
    if (open) {
      for (const payment of award.payments ?? []) {
        const short = paymentShort(payment);
        if (short === 0) continue;
        const part = payment.received_cents ? ` ${formatCents(payment.received_cents)} of ${formatCents(payment.expected_cents)} has arrived.` : '';
        const late = payment.expected_on !== null && payment.expected_on < snap.today;
        add('payment', payment.id, {
          title: `${formatCents(short)} ${part ? 'still to come' : 'payment'} from ${award.funder}: ${award.title}`,
          reason: `${late ? `It was expected on ${payment.expected_on} and ${part ? 'the rest ' : ''}isn't recorded as received.` : payment.expected_on ? `It is expected on ${payment.expected_on}.` : 'It has no expected date.'}${part}${payment.condition ? ` Condition: ${quoted(payment.condition, 160)}` : ''}`,
          due_date: payment.expected_on,
          action: late ? 'Check the bank record, then ask the funder' : payment.expected_on ? 'Watch for it and record the date received' : 'Find the payment date in the agreement',
        });
      }
      for (const condition of award.conditions ?? []) {
        if (condition.met) continue;
        add('condition', condition.id, {
          title: `Condition to meet: ${award.title}`,
          reason: `${award.funder} set this condition and it isn't marked met: "${quoted(condition.text, 200)}"`,
          due_date: null,
          action: 'Meet it, then mark it met',
        });
      }
      if (award.term_end) {
        const over = award.term_end < snap.today;
        add('term_end', `${award.id}:term`, {
          title: `Grant term ${over ? 'ended' : 'ends'}: ${award.title}`,
          reason: over ? `The term ended on ${award.term_end} and the award is still open.` : `The money must be used by ${award.term_end}, when the term ends.`,
          due_date: award.term_end,
          action: over ? 'Finish the final report and close the award' : 'Check what is left to spend, or ask for an extension',
        });
      }
    }
    if (award.renewal_on && (open || award.status === 'closed') && !renewed.has(award.id)) {
      add('renewal', `${award.id}:renewal`, {
        title: `Renewal: ${award.title}`,
        reason: `You set ${award.renewal_on} as the date to ask ${award.funder} for another cycle, and none has been started.`,
        due_date: award.renewal_on,
        action: 'Start the renewal, or clear the date',
      });
    }
  }
  return items;
}

/** When a pursuit's own cycle is due, and whether that is the funder's date or an estimate. */
function pursuitDeadline(pursuit: Pursuit, grant: Grant | undefined, today: string): { due: string | null; estimated: boolean; moved?: string } {
  if (parseDate(pursuit.cycle)) {
    // The funder may move a date after the work started. An earlier one is the one to meet; a much later one is the next round.
    const listed = parseDate(grant?.deadline);
    if (!listed || listed === pursuit.cycle || listed < today || daysUntil(listed, pursuit.cycle) > 120) return { due: pursuit.cycle, estimated: false };
    const moved = ` This pursuit was started for ${pursuit.cycle}, and your grant list now says ${listed}. Confirm the date on the funder's page.`;
    return { due: listed < pursuit.cycle ? listed : pursuit.cycle, estimated: false, moved };
  }
  if (!grant) return { due: null, estimated: false };
  const estimated = !parseDate(grant.deadline);
  // A yearly cycle takes its date from its own year, even once that has passed; an unscheduled one takes the date once the funder posts it.
  if (/^\d{4}$/.test(pursuit.cycle)) {
    const due = parseDeadline(grant.deadline, `${pursuit.cycle}-01-01`);
    return { due: due?.startsWith(pursuit.cycle) ? due : null, estimated };
  }
  return { due: pursuit.cycle === 'unscheduled' ? deadlineInfo(grant, today).next_deadline : null, estimated };
}

function pursuitItems(snap: TodaySnapshot, grantOf: (pursuit: Pursuit) => Grant | undefined): Draft[] {
  const items: Draft[] = [];
  const checked = new Set<string>();
  const projects = new Map(snap.projects.map((project) => [project.id, project.name]));
  for (const pursuit of snap.pursuits) {
    const preparing = PREPARING_STAGES.includes(pursuit.stage);
    if (!preparing && pursuit.stage !== 'submitted' && pursuit.stage !== 'awarded') continue;
    const grant = grantOf(pursuit);
    const project = pursuit.project_id ? projects.get(pursuit.project_id) : null;
    const name = `${pursuit.grant_name}${project ? ` for ${project}` : ''}`;
    const href = `/opportunities?grant=${q(grant?.id ?? pursuit.grant_id)}`;
    const base = { owner_role: pursuit.owner_role, href };
    const { due, estimated, moved = '' } = preparing ? pursuitDeadline(pursuit, grant, snap.today) : { due: null, estimated: false };
    const stage = pursuit.stage.replace(/_/g, ' ');

    if (due) {
      const passed = due < snap.today;
      // The next step on the same day as the deadline is the deadline.
      const step = pursuit.next_step && pursuit.next_step_due === due ? ` Next step: ${pursuit.next_step}` : '';
      items.push({
        id: `deadline:${pursuit.id}`,
        kind: 'deadline',
        title: `${passed ? 'Deadline passed' : 'Application due'}: ${name}`,
        reason: `${
          passed
            ? `The deadline was ${estimated ? 'expected around ' : ''}${due} and this is still at "${stage}".`
            : estimated
              ? `This is at "${stage}" and usually comes due around ${due}. The funder has not confirmed this year's date in your records.`
              : `This is at "${stage}" and the funder's deadline is ${due}.`
        }${moved}${step}`,
        due_date: due,
        action: passed ? 'Record the date you submitted it, or mark it lapsed' : estimated ? "Confirm the date on the funder's page" : 'Finish and submit it',
        ...base,
      });
    }
    if (pursuit.next_step && !(due && pursuit.next_step_due === due)) {
      items.push({
        id: `next_step:${pursuit.id}`,
        kind: 'next_step',
        title: `${quoted(pursuit.next_step, 120)}: ${name}`,
        reason: pursuit.next_step_due ? `You set this as the next step, due ${pursuit.next_step_due}.` : 'You set this as the next step and it has no date.',
        due_date: pursuit.next_step_due,
        action: pursuit.next_step_due ? 'Do it, then set the next step' : 'Do it, or give it a date',
        ...base,
      });
    } else if (!pursuit.next_step && !due && ['selected', 'preparing', 'internal_review', 'ready'].includes(pursuit.stage)) {
      items.push({
        id: `next_step:${pursuit.id}`,
        kind: 'next_step',
        title: `Choose the next step: ${name}`,
        reason: `This is at "${stage}" with no deadline and no next step, so it is easy to forget.`,
        due_date: null,
        action: 'Set a next step with a date',
        ...base,
      });
    }
    if (preparing && !checked.has(pursuit.grant_id)) {
      checked.add(pursuit.grant_id);
      const freshness = grant ? freshnessOf(grant, snap.today) : null;
      if (!grant || freshness === 'stale' || freshness === 'never') {
        items.push({
          id: `verify:${pursuit.grant_id}`,
          kind: 'verify',
          title: `Check the details: ${pursuit.grant_name}`,
          reason: !grant
            ? 'You are working on this grant, but it is no longer in your grant list. The program may have ended or changed.'
            : freshness === 'never'
              ? "You are working on this grant, and nobody has checked its details against the funder's own site."
              : `You are working on this grant, and its details were last checked on ${grant.last_verified}.`,
          due_date: null,
          action: "Confirm the deadline and rules on the funder's page",
          ...base,
        });
      }
    }
  }
  return items;
}

/** Applications opened in the writer that no pursuit tracks. */
function applicationItems(snap: TodaySnapshot): Draft[] {
  const tracked = new Set(snap.pursuits.flatMap((pursuit) => [pursuit.application_id, pursuit.grant_id]));
  return snap.applications
    .filter((app) => !tracked.has(app.id) && !tracked.has(app.grant_id))
    .flatMap((app): Draft[] => {
      // The grant's date as it stands now; the one saved when the application was started may have moved.
      const grant = snap.grants.find((item) => item.id === app.grant_id);
      const { next_deadline: due, days_left: days } = deadlineInfo(grant ?? { deadline: app.deadline ?? '', status: 'OPEN' }, snap.today);
      if (!due || days === null || days < 0) return [];
      return [{
        id: `application:${app.id}`,
        kind: 'deadline',
        title: `Application due: ${app.grant_name}`,
        reason: `You started this application in the writer, and the deadline is ${due}. No pursuit tracks it yet.`,
        due_date: due,
        owner_role: null,
        href: `/writer?id=${q(app.id)}`,
        action: 'Finish and submit it',
      }];
    });
}

function taskItems(snap: TodaySnapshot, openTasks: Task[], covered: Set<string>, shown: Shown): Draft[] {
  /** Made by the app from something already on the screen. */
  const repeats = (task: Task) => {
    if (!task.origin_key) return false;
    if (task.link_kind === 'report' && shown.has(task.link_id ?? '')) return true;
    const parts = task.origin_key.split(':');
    return parts.some((part) => shown.has(part) && (parts.includes(shown.get(part)!) || task.link_id === shown.get(part)));
  };
  return openTasks
    .filter((task) => !covered.has(task.id) && !repeats(task))
    .map((task) => ({
      id: `task:${task.id}`,
      kind: 'task' as const,
      title: task.title,
      reason: `${task.origin_key ? 'GrantFinder made this task from your records' : 'You added this task'}${task.due_date ? `, due ${task.due_date}` : ', with no date'}.`,
      due_date: task.due_date,
      owner_role: task.owner_role,
      href: taskHref(task, snap),
      action: task.due_date ? 'Do it, then mark it done' : 'Do it, or give it a date',
    }));
}

/** Requested, awarded, received and spent never stand in for one another. */
function money(snap: TodaySnapshot): TodayView['money'] {
  const total = <T>(items: T[], value: (item: T) => number) => items.reduce((sum, item) => sum + value(item), 0);
  const waiting = snap.pursuits.filter((pursuit) => pursuit.stage === 'submitted');
  const tracked = new Set(waiting.map((pursuit) => pursuit.id));
  const viaPursuit = new Set(waiting.map((pursuit) => pursuit.award_id).filter(Boolean));
  const awardById = new Map(snap.awards.map((award) => [award.id, award]));
  const awardOf = (pursuit: Pursuit) => snap.awards.find((award) => award.pursuit_id === pursuit.id) ?? awardById.get(pursuit.award_id ?? '');
  // A request with an award record is pending only while that award is; its amount falls back to the award's.
  const pendingPursuits = waiting.filter((pursuit) => (awardOf(pursuit)?.status ?? 'pending') === 'pending');
  const pendingAwards = snap.awards.filter((award) => award.status === 'pending' && !tracked.has(award.pursuit_id ?? '') && !viaPursuit.has(award.id));
  return {
    requested_pending_cents:
      total(pendingPursuits, (pursuit) => pursuit.requested_cents ?? awardOf(pursuit)?.requested_cents ?? 0) + total(pendingAwards, (award) => award.requested_cents ?? 0),
    awarded_cents: total(snap.awards, awardFunding),
    received_cents: total(snap.awards, receivedCents),
    spent_cents: total(snap.awards, spentCents),
    restricted_remaining_cents: total(snap.awards.filter((award) => OPEN_AWARDS.includes(award.status)), (award) => Math.max(0, awardFunding(award) - spentCents(award))),
  };
}

function database(snap: TodaySnapshot): TodayView['database'] {
  const grants = snap.grants.slice(0, snap.own_grants);
  const newest = grants.map((grant) => parseDate(grant.last_verified)).filter((date): date is string => Boolean(date)).sort().pop() ?? null;
  const updated = (grants.some((grant) => grant.source === 'seed') ? parseDate(snap.starter_version) : null) ?? newest;
  const age = updated ? Math.max(0, -daysUntil(updated, snap.today)) : null;
  return {
    grants: grants.length,
    updated,
    days_old: age,
    stale: grants.length > 0 && (age === null || age > DATABASE_STALE_DAYS || (snap.starter_version !== null && snap.starter_version !== seedVersion())),
    not_checked_90_days: grants.filter((grant) => {
      const checked = parseDate(grant.last_verified);
      return grant.status !== 'CLOSED' && (!checked || -daysUntil(checked, snap.today) > 90);
    }).length,
  };
}

function setup(snap: TodaySnapshot): TodayView['setup'] {
  const steps = [
    { title: 'Tell GrantFinder about your parish or school', done: organizationView(snap.profile, snap.applicants).missing.length === 0, href: '/organization' },
    { title: 'Load the starter grant list, or add your own grants', done: snap.grants.length > 0, href: '/dashboard' },
    { title: 'Confirm who can apply and their tax status', done: snap.applicants.some((applicant) => !applicant.derived && applicant.tax_status !== 'unknown'), href: '/projects#applicants' },
    { title: 'Add your first project, so grants are checked against a real need', done: snap.projects.length > 0, href: '/projects' },
  ];
  return steps.every((step) => step.done) ? [] : steps;
}

export function buildToday(snap: TodaySnapshot): TodayView {
  const openTasks = snap.tasks.filter((task) => task.status === 'open');
  const covered = new Set<string>();
  const shown: Shown = new Map();
  const drafts = [...messageItems(snap, openTasks, covered), ...awardItems(snap, shown), ...pursuitItems(snap, grantLookup(snap.grants, snap.today)), ...applicationItems(snap)];
  drafts.push(...taskItems(snap, openTasks, covered, shown));

  const items = drafts
    .map((item): TodayItem => ({ ...item, days_left: item.due_date ? daysUntil(item.due_date, snap.today) : null }))
    .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.title.localeCompare(b.title));
  const between = (from: number, to: number) => items.filter((item) => item.days_left !== null && item.days_left >= from && item.days_left <= to);
  return {
    organization: organizationView(snap.profile, snap.applicants),
    overdue: between(-Infinity, -1),
    this_week: between(0, 7),
    next_30_days: between(8, 30),
    no_date: items.filter((item) => item.days_left === null),
    money: money(snap),
    stages: STAGES.map((stage) => ({ stage, count: snap.pursuits.filter((pursuit) => pursuit.stage === stage).length })).filter((entry) => entry.count > 0),
    database: database(snap),
    setup: setup(snap),
    as_of: snap.today,
  };
}

export const today = async (userId: string): Promise<TodayView> => buildToday(await todaySnapshot(userId));
