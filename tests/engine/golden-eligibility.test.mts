/**
 * The golden eligibility set: hand-labeled cases the rules engine must agree with.
 *
 * The labels in golden/eligibility.json were written from the roadmap and the grant facts, not from
 * the engine, so this is an independent check. Never edit a label to make a run pass.
 *
 *   cd ~/grantfinder/frontend && npx tsx ../tests/engine/golden-eligibility.test.mts
 *
 * Every case carries its own date, so the result is the same on any day.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Applicant, Project } from '../../frontend/src/server/lifecycle/types.ts';
import type { EligibilityDecision, Grant, OpportunityLane, RuleOutcome } from '../../frontend/src/server/types.ts';
import { check, finish, repoRoot, setupEnv } from './helpers.mts';

setupEnv('golden-eligibility');
const { bestEligibility, evaluateEligibility } = await import('../../frontend/src/server/services/eligibility.ts');

interface Case {
  id: string;
  grant: string;
  applicant: string;
  project: string | null;
  today: string;
  expect: { outcome: RuleOutcome; lane: OpportunityLane };
  also: { outcome?: RuleOutcome[]; lane?: OpportunityLane[] };
  rule: string[];
  applicant_changes?: Partial<Applicant>;
  project_changes?: Partial<Project>;
  must_not_block?: string[];
  mentions?: string;
  route?: string;
  why: string;
  /** The label and the engine disagree, and the owner has not ruled yet. The label is never changed to fit. */
  owner_to_decide?: { engine: string; question: string };
}
type Facts<T> = Record<string, Partial<T>>;
const golden = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tests', 'engine', 'golden', 'eligibility.json'), 'utf8')) as {
  grants: Facts<Grant>;
  applicants: Facts<Applicant>;
  projects: Facts<Project>;
  cases: Case[];
};

const AT = '2026-01-01T00:00:00.000Z';
const base = (id: string) => ({ id, schema: 1, version: 1, created_at: AT, updated_at: AT, history: [] });
const grantOf = (id: string) => ({ contact: '', source: 'seed', funds_for: [], focus_areas: [], ...golden.grants[id], id, user_id: 'user_golden', created_at: AT }) as unknown as Grant;
const applicantOf = (id: string, changes?: Partial<Applicant>) => ({ ...base(id), ...golden.applicants[id], ...changes }) as unknown as Applicant;
const projectOf = (id: string | null, changes?: Partial<Project>) => (id ? ({ ...base(id), ...golden.projects[id], ...changes } as unknown as Project) : null);

const missing = golden.cases.filter((c) => !golden.grants[c.grant] || !golden.applicants[c.applicant] || (c.project !== null && !golden.projects[c.project]));
check('every case points at a grant, applicant and project in the set', missing.length === 0, missing.map((c) => c.id));
check('the set has 40 to 50 cases with unique ids', golden.cases.length >= 40 && golden.cases.length <= 50 && new Set(golden.cases.map((c) => c.id)).size === golden.cases.length, golden.cases.length);

const OUTCOMES: RuleOutcome[] = ['pass', 'conditional', 'unknown', 'fail'];
const outcomesFor = (c: Case) => [c.expect.outcome, ...(c.also.outcome ?? [])];
const lanesFor = (c: Case) => [c.expect.lane, ...(c.also.lane ?? [])];
/** Labeled fail with no other defensible answer. */
const isHardFail = (c: Case) => outcomesFor(c).every((outcome) => outcome === 'fail');

const run = (c: Case, today = c.today) =>
  evaluateEligibility(grantOf(c.grant), applicantOf(c.applicant, c.applicant_changes), projectOf(c.project, c.project_changes), today);

/** Everything wrong with a decision, whatever the label says. */
function inconsistencies(d: EligibilityDecision, today: string): string[] {
  const problems: string[] = [];
  const worst = [...OUTCOMES].reverse().find((outcome) => d.rules.some((rule) => rule.outcome === outcome));
  if (!d.rules.length) problems.push('no rules');
  else if (d.outcome !== worst) problems.push(`outcome ${d.outcome} but the worst rule is ${worst}`);
  if ((d.outcome === 'fail') !== (d.lane === 'not_eligible')) problems.push(`outcome ${d.outcome} in lane ${d.lane}`);
  if (d.outcome === 'unknown' && d.lane === 'pursue') problems.push('an unknown is in pursue');
  for (const rule of d.rules) {
    if (!rule.reason?.trim()) problems.push(`${rule.rule} has no reason`);
    if ((rule.outcome === 'conditional' || rule.outcome === 'unknown') && !rule.task?.trim()) problems.push(`${rule.rule} is ${rule.outcome} with no task`);
  }
  if (d.as_of !== today) problems.push(`as_of ${d.as_of}`);
  if (!d.route?.trim()) problems.push('no route');
  return problems;
}

function disagreements(c: Case, d: EligibilityDecision): string[] {
  const problems: string[] = [];
  const said = (rule: string) => d.rules.find((item) => item.rule === rule)?.outcome;
  if (!outcomesFor(c).includes(d.outcome)) problems.push(`said ${d.outcome}, expected ${outcomesFor(c).join(' or ')}`);
  if (!lanesFor(c).includes(d.lane)) problems.push(`lane ${d.lane}, expected ${lanesFor(c).join(' or ')}`);
  if (d.outcome !== 'pass' && c.rule.length && !c.rule.some((rule) => said(rule) && said(rule) !== 'pass')) problems.push(`not decided by ${c.rule.join(' or ')}`);
  if (d.outcome === 'fail' && c.rule.length && !c.rule.some((rule) => said(rule) === 'fail')) problems.push(`fails for another reason than ${c.rule.join(' or ')}`);
  for (const rule of c.must_not_block ?? []) if (said(rule) === 'fail' || said(rule) === 'unknown') problems.push(`${rule} is ${said(rule)} and should not block`);
  const words = d.rules.map((rule) => `${rule.reason} ${rule.task ?? ''}`).join(' ');
  if (c.mentions && !words.toLowerCase().includes(c.mentions.toLowerCase())) problems.push(`never mentions ${c.mentions}`);
  if (c.route && !d.route.toLowerCase().includes(c.route)) problems.push(`route "${d.route}" does not name the ${c.route}`);
  return problems;
}

const rows = golden.cases.map((c) => ({ c, d: run(c) }));
const falsePasses = rows.filter(({ c, d }) => (d.outcome === 'pass' && !outcomesFor(c).includes('pass')) || (d.lane === 'pursue' && !lanesFor(c).includes('pursue')));
const missedFails = rows.filter(({ c, d }) => isHardFail(c) && d.outcome !== 'fail');
const overBlocked = rows.filter(({ c, d }) => d.outcome === 'fail' && !outcomesFor(c).includes('fail'));

const pad = (text: string, width: number) => text.slice(0, width).padEnd(width);
console.log(`\n${pad('case', 5)}${pad('grant', 24)}${pad('applicant', 18)}${pad('project', 11)}${pad('today', 12)}${pad('expected', 26)}${pad('engine', 26)}ok`);
for (const { c, d } of rows) {
  const best = d.outcome === c.expect.outcome && d.lane === c.expect.lane;
  const mark = disagreements(c, d).length ? 'NO' : best ? 'yes' : 'accepted';
  console.log(
    pad(c.id, 5) + pad(c.grant, 23) + ' ' + pad(c.applicant, 18) + pad(c.project ?? '-', 11) + pad(c.today, 12) +
      pad(`${c.expect.outcome} / ${c.expect.lane}`, 26) + pad(`${d.outcome} / ${d.lane}`, 26) + mark,
  );
}
console.log(`\nConfusion matrix (rows: best label, columns: engine)\n${pad('', 13)}${OUTCOMES.map((o) => pad(o, 13)).join('')}`);
for (const expected of OUTCOMES) {
  console.log(pad(expected, 13) + OUTCOMES.map((got) => pad(String(rows.filter(({ c, d }) => c.expect.outcome === expected && d.outcome === got).length), 13)).join(''));
}
console.log(
  `\nFalse passes: ${falsePasses.length}   Hard fails missed: ${missedFails.length} of ${rows.filter(({ c }) => isHardFail(c)).length}   ` +
    `Over-blocked: ${overBlocked.length}   Best answer: ${rows.filter(({ c, d }) => d.outcome === c.expect.outcome && d.lane === c.expect.lane).length} of ${rows.length}\n`,
);

const ids = (list: typeof rows) => list.map(({ c, d }) => `${c.id}: ${d.outcome}/${d.lane}`);
check('no false passes', falsePasses.length === 0, ids(falsePasses));
check('every known hard fail is ruled out', missedFails.length === 0, ids(missedFails));
check('nothing that could be eligible is ruled out', overBlocked.length === 0, ids(overBlocked));
for (const { c, d } of rows.filter((row) => row.c.owner_to_decide)) {
  const { engine, question } = c.owner_to_decide!;
  console.log(`OPEN  ${c.id}: label says ${c.expect.outcome} / ${c.expect.lane}, engine says ${d.outcome} / ${d.lane}. ${question}`);
  const cautious = d.outcome === 'unknown' && d.lane !== 'pursue';
  check(`${c.id} still disagrees with its label (owner to decide), on the cautious side`, `${d.outcome} / ${d.lane}` === engine && cautious && disagreements(c, d).length > 0 && inconsistencies(d, c.today).length === 0, d);
}
for (const { c, d } of rows.filter((row) => !row.c.owner_to_decide)) {
  const problems = [...disagreements(c, d), ...inconsistencies(d, c.today)];
  check(`${c.id} ${c.grant} / ${c.applicant}${c.project ? ` / ${c.project}` : ''}: ${c.why}`, problems.length === 0, `${problems.join('; ')} | ${d.rules.filter((rule) => rule.outcome !== 'pass').map((rule) => `${rule.rule}=${rule.outcome}: ${rule.reason}`).join(' | ')}`);
}

// The same inputs always give the same answer, and evaluating changes nothing it was given.
const impure = golden.cases.filter((c) => {
  const [grant, applicant, project] = [grantOf(c.grant), applicantOf(c.applicant, c.applicant_changes), projectOf(c.project, c.project_changes)];
  const before = JSON.stringify([grant, applicant, project]);
  const first = JSON.stringify(evaluateEligibility(grant, applicant, project, c.today));
  return JSON.stringify(evaluateEligibility(grant, applicant, project, c.today)) !== first || JSON.stringify([grant, applicant, project]) !== before;
});
check('deciding is repeatable and changes nothing', impure.length === 0, impure.map((c) => c.id));

// Two years on, nobody has rechecked anything: a hard fail stays one, and nothing is a clean pass.
const later = golden.cases.map((c) => ({ c, d: run(c, '2028-11-20') }));
const revived = later.filter(({ c, d }) => isHardFail(c) && c.rule[0] !== 'deadline' && d.outcome !== 'fail');
check('on 2028-11-20 every hard fail is still a fail', revived.length === 0, ids(revived));
const tooSure = later.filter(({ d }) => d.outcome === 'pass');
check('on 2028-11-20 nothing passes on facts last checked in 2026', tooSure.length === 0, ids(tooSure));

// The best route across applicants: a pass beats a fail, whatever the order.
const travisOnly = golden.cases.find((c) => c.grant === 'inv_travis_only' && !c.applicant_changes)!;
for (const order of [['bell_school', 'school'], ['school', 'bell_school']]) {
  const best = bestEligibility(grantOf(travisOnly.grant), order.map((id) => applicantOf(id)), projectOf('tutoring'), travisOnly.today);
  check(`the applicant in the right county is chosen (${order.join(', ')})`, best?.applicant_id === 'school' && best.outcome === 'pass', best);
}
check('no applicants, no decision', bestEligibility(grantOf('inv_rolling'), [], null, travisOnly.today) === null);

finish();
