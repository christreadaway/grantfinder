/**
 * The workspace: applicants, projects, pursuits, tasks, Opportunities, Today, backup and restore.
 *   cd ~/grantfinder/frontend && npx tsx ../tests/engine/workspace.test.mts
 * No AI here, so no mock Claude. Awards and messages are stored directly with lifecycle/repo.ts (their
 * routes have their own suites), and eligibility decisions are put in by hand where a lane matters.
 */
import { api, check, finish, guest, setupEnv, type ApiResult } from './helpers.mts';

setupEnv('workspace');

const repo = await import('../../frontend/src/server/repo.ts');
const life = await import('../../frontend/src/server/lifecycle/repo.ts');
const store = await import('../../frontend/src/server/store.ts');
const deadlines = await import('../../frontend/src/server/deadlines.ts');
const discovery = await import('../../frontend/src/server/services/discovery.ts');
const ai = await import('../../frontend/src/server/services/ai.ts');
const opp = await import('../../frontend/src/server/lifecycle/opportunities.ts');
const facts = await import('../../frontend/src/server/lifecycle/grantFacts.ts');
const log = await import('../../frontend/src/server/log.ts');

type Grant = import('../../frontend/src/server/types.ts').Grant;
type Decision = import('../../frontend/src/server/types.ts').EligibilityDecision;
type Rule = import('../../frontend/src/server/types.ts').RuleCheck;
type Award = import('../../frontend/src/server/lifecycle/types.ts').Award;
type Message = import('../../frontend/src/server/lifecycle/types.ts').Correspondence;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const W = '/api/workspace';
const today = deadlines.todayIso();
const day = (offset: number) => deadlines.addDaysIso(today, offset);
const year = Number(today.slice(0, 4));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const annual = (iso: string) => `Annual: ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const detail = (result: ApiResult) => String(result.data?.detail ?? '');

const logged: string[] = [];
for (const level of ['info', 'warn', 'error'] as const) {
  const real = log.logger[level];
  log.logger[level] = (event: string, fields?: Record<string, unknown>) => {
    logged.push(JSON.stringify({ event, ...fields }));
    real(event, fields);
  };
}

interface Person {
  id: string;
  get(path: string): Promise<ApiResult>;
  post(path: string, json?: unknown): Promise<ApiResult>;
  put(path: string, json: unknown): Promise<ApiResult>;
  del(path: string): Promise<ApiResult>;
}
async function person(): Promise<Person> {
  const token = await guest();
  const id = (await api('GET', '/api/auth/me', { token })).data.id;
  return {
    id,
    get: (path) => api('GET', W + path, { token }),
    post: (path, json = {}) => api('POST', W + path, { token, json }),
    put: (path, json) => api('PUT', W + path, { token, json }),
    del: (path) => api('DELETE', W + path, { token }),
  };
}

function grant(id: string, userId: string, fields: Partial<Grant> = {}): Grant {
  return {
    id, user_id: userId, created_at: `${today}T12:00:00.000Z`, grant_name: `Program ${id}`, funder: 'Example Foundation', deadline: 'Check website', amount: 'Varies',
    description: '', contact: '', url: 'https://example.org/grants', status: 'OPEN', geo_qualified: 'Yes', category: 'mixed', source: 'upload', funds_for: [], last_verified: day(-5),
    ...fields,
  };
}
const profileFor = (userId: string, fields: Record<string, unknown> = {}) =>
  repo.saveProfile(userId, { ...ai.minimalProfile(userId), organization_name: 'St. Example', organization_type: 'both', city: 'Austin', state: 'TX', has_school: true, ...fields } as Any);

const award = (fields: Partial<Award> = {}): Award => ({
  ...life.newBase('awards'), title: 'Science lab award', funder: 'Example Foundation', external_id: null, grant_id: null, pursuit_id: null, application_id: null, applicant_id: null,
  project_id: null, renews_id: null, status: 'active', requested_cents: null, awarded_cents: null, match_required_cents: null, decision_on: null, term_start: null, term_end: null,
  purpose: null, conditions: [], owner_role: null, budget: [], payments: [], expenses: [], metrics: [], reports: [], amendments: [], renewal_on: null, closed_on: null, source_note: null, notes: null,
  ...fields,
});
const message = (fields: Partial<Message> = {}): Message => ({
  ...life.newBase('correspondence'), direction: 'incoming', funder: 'Example Foundation', subject: 'Two questions', counterpart: null, message_date: today, body: 'Please answer.', attachments: [],
  category: 'clarification', status: 'new', response_due: null, owner_role: null, grant_id: null, pursuit_id: null, application_id: null, award_id: null, reply_to_id: null, items: [], drafts: [],
  sent_on: null, sent_note: null, ...fields,
});
const report = (id: string, fields: Record<string, unknown> = {}): Any => ({ id, kind: 'progress', title: 'Progress report', due_date: null, requirements: null, status: 'not_started', draft: null, claims: [], approved_at: null, submitted_on: null, receipt: null, ...fields });
const payment = (id: string, cents: number, fields: Record<string, unknown> = {}): Any => ({ id, label: 'First payment', expected_cents: cents, expected_on: null, received_cents: null, received_on: null, condition: null, ...fields });
const application = (id: string, userId: string, grantId: string, fields: Record<string, unknown> = {}): Any => ({
  id, user_id: userId, grant_id: grantId, grant_name: 'Program', funder: 'Example Foundation', status: 'drafting', strategy: 'Lead with results', strategy_confirmed: true, deadline: null, urgent: false,
  correlation_id: `cid_${id}`, created_at: `${today}T12:00:00.000Z`, updated_at: `${today}T12:00:00.000Z`, ...fields,
});

const realBest = opp.rules.best;
/** Decisions by grant id; anything else goes to the real rules. */
const decisions = new Map<string, { lane: Decision['lane']; rules?: Rule[] }>();
opp.rules.best = (item, applicants, project, at) => {
  const set = decisions.get(item.id);
  const real = realBest(item, applicants, project, at);
  if (!set || !real) return real;
  const outcome = { pursue: 'pass', verify: 'unknown', watch: 'conditional', not_eligible: 'fail' } as const;
  return { ...real, lane: set.lane, outcome: outcome[set.lane], rules: set.rules ?? [] };
};

const a = await person();
const b = await person();

// ---------------------------------------------------------------------------
console.log('\n== Access');
for (const [method, path] of [['GET', '/today'], ['GET', '/opportunities'], ['POST', '/opportunities'], ['GET', '/applicants'], ['POST', '/projects'], ['GET', '/pursuits'], ['GET', '/tasks'], ['GET', '/project-templates'], ['GET', '/backup'], ['POST', '/restore']] as const) {
  const result = await api(method, W + path, method === 'POST' ? { json: {} } : {});
  check(`${method} ${path} needs a sign-in`, result.status === 401, result.data);
}

console.log('\n== A brand new account');
const empty = await a.get('/today');
check('today reads with nothing saved', empty.status === 200 && ['overdue', 'this_week', 'next_30_days', 'no_date', 'stages'].every((key) => same(empty.data[key], [])), empty.data);
check('the setup list shows four steps, none done', empty.data.setup.length === 4 && empty.data.setup.every((step: Any) => !step.done && step.href.startsWith('/')), empty.data.setup);
check('an empty database is not called stale', same(empty.data.database, { grants: 0, updated: null, days_old: null, stale: false, not_checked_90_days: 0 }), empty.data.database);
check('money starts at zero in every column', Object.values(empty.data.money).every((value) => value === 0) && Object.keys(empty.data.money).length === 5, empty.data.money);
const emptyOpp = await a.get('/opportunities');
check('opportunities reads with nothing saved', emptyOpp.status === 200 && same(emptyOpp.data.rows, []) && emptyOpp.data.matched === false && same(emptyOpp.data.counts, { pursue: 0, verify: 0, watch: 0, not_eligible: 0 }), emptyOpp.data);
check('no applicants before there is a profile', same((await a.get('/applicants')).data, { items: [] }));

// ---------------------------------------------------------------------------
console.log('\n== Applicants');
await profileFor(a.id);
const standIns = (await a.get('/applicants')).data.items;
check('a parish with a school shows two stand-ins', same(standIns.map((item: Any) => item.id), ['profile_parish', 'profile_school']) && standIns.every((item: Any) => item.derived && item.tax_status === 'unknown'), standIns);
const early = await a.post('/projects', { name: 'Early project', applicant_id: 'profile_school' });
check('a project can point at a stand-in', early.status === 200 && early.data.applicant_id === 'profile_school', early.data);
const [saveParish, saveSchool] = await Promise.all([
  a.put('/applicants/profile_parish', { version: 0, tax_status: '501c3_group_exemption', tax_status_basis: 'Diocesan letter in the parish office' }),
  a.put('/applicants/profile_school', { version: 0, county: 'Travis', state: 'Texas' }),
]);
check('two people saving the two stand-ins at once both succeed', saveParish.status === 200 && saveSchool.status === 200, [saveParish.data, saveSchool.data]);
check('a saved stand-in is a real record', saveParish.data.version === 1 && !('derived' in saveParish.data) && saveSchool.data.state === 'TX', saveParish.data);
const savedList = (await a.get('/applicants')).data.items;
check('both are saved under the same ids, with both changes', savedList.length === 2 && savedList[0].tax_status === '501c3_group_exemption' && savedList[1].county === 'Travis' && savedList.every((item: Any) => !item.derived), savedList);
check('the project still points at its applicant', savedList.some((item: Any) => item.id === (early.data.applicant_id as string)));
const c = await person();
await profileFor(c.id);
await c.put('/applicants/profile_school', { city: 'Round Rock' });
const cList = (await c.get('/applicants')).data.items;
check('saving one stand-in keeps the other', cList.length === 2 && cList.every((item: Any) => !item.derived) && cList[0].id === 'profile_parish', cList);
check('the untouched one can still be saved by a form opened earlier', (await c.put('/applicants/profile_parish', { version: 0, notes: 'ok' })).status === 200);
const stale = await a.put('/applicants/profile_parish', { version: 0, city: 'Elsewhere' });
check('a stale version is a 409', stale.status === 409 && /changed in another tab/.test(detail(stale)), stale.data);
const added = await a.post('/applicants', { name: 'Example Education Fund', kind: 'nonprofit', service_counties: ['Hays', 'Hays', ' Travis '] });
check('a new applicant defaults to unknown, never tax exempt', added.status === 200 && added.data.tax_status === 'unknown' && added.data.sam_registered === 'unknown' && same(added.data.service_counties, ['Hays', 'Travis']), added.data);
check('the same applicant twice is refused in plain words', (await a.post('/applicants', { name: 'example education fund', kind: 'nonprofit' })).status === 409);
const d = await person();
await profileFor(d.id);
await d.post('/applicants', { name: 'Example Fund', kind: 'nonprofit' });
check('adding the first applicant keeps the stand-ins', (await d.get('/applicants')).data.items.length === 3);
for (const [field, value] of [['tax_status_basis', 'EIN 12-3456789'], ['notes', 'Our number is 123456789.'], ['notes', '12\u20133456789'], ['tax_status_basis', '12 3456789'], ['name', 'Example 12-3456789']] as const) {
  const result = await a.put('/applicants/profile_parish', { [field]: value });
  check(`a tax ID in ${field} is refused with the reason (${JSON.stringify(value)})`, result.status === 422 && /tax ID \(EIN\)/.test(detail(result)) && detail(result).includes(field) && !detail(result).includes('3456789".'), result.data);
}
check('a tax ID is refused on create too', (await a.post('/applicants', { name: 'X', kind: 'school', notes: '98-7654321' })).status === 422);
check('a phone number and a ZIP+4 are fine', (await a.put('/applicants/profile_parish', { notes: 'Call 512-555-0100 or 5125550100. ZIP 78704-1234.' })).status === 200);
for (const [body, why] of [[{ kind: 'school' }, 'no name'], [{ name: 'X' }, 'no kind'], [{ name: 'X', kind: 'club' }, 'unknown kind'], [{ name: '   ', kind: 'school' }, 'blank name'], [{ name: 7, kind: 'school' }, 'name not text'], [{ name: 'x'.repeat(5000), kind: 'school' }, 'huge name'], [{ name: 'X', kind: 'school', tax_status: 'yes' }, 'tax status'], [{ name: 'X', kind: 'school', state: 'Narnia' }, 'state'], [{ name: 'X', kind: 'school', service_counties: 'Travis' }, 'counties not a list']] as const) {
  check(`applicant refused: ${why}`, (await a.post('/applicants', body)).status === 422);
}
check('the server owns ids, history and versions', await (async () => {
  const result = await a.post('/applicants', { name: 'Spoofed', kind: 'diocese', id: 'mine', history: [], created_at: '1999-01-01', derived: true, schema: 9, version: 50 });
  return result.status === 200 && result.data.id !== 'mine' && result.data.version === 1 && result.data.history.length === 1 && !('derived' in result.data);
})());
const used = await a.del('/applicants/profile_school');
check('deleting an applicant a project uses is refused, with the way out', used.status === 409 && /1 project/.test(detail(used)) && /different applicant/.test(detail(used)), used.data);
check('an unused applicant deletes', same((await a.del(`/applicants/${added.data.id}`)).data, { deleted: true }));
check("another person's applicant is a 404", (await b.put('/applicants/profile_parish', { city: 'X' })).status === 404 && (await b.del('/applicants/profile_parish')).status === 404);
const e = await person();
await profileFor(e.id, { organization_type: 'school' });
check('the only stand-in cannot be deleted by accident', (await e.del('/applicants/profile_school')).status === 409);

// ---------------------------------------------------------------------------
console.log('\n== Projects');
const templates = (await a.get('/project-templates')).data.items;
check('nine starting points, each with questions', templates.length === 9 && templates.every((item: Any) => item.name && item.tags.length && item.prompts.length >= 3), templates.length);
check('templates carry no amounts and no claimed need', !/\$|\d{3,}/.test(JSON.stringify(templates)) && templates.every((item: Any) => !('need' in item) && !('total_cost_cents' in item)));
const seedTags = new Set(discovery.loadSeedGrants('x').grants.flatMap((item) => item.funds_for));
check('every template tag is one grants really use', templates.every((item: Any) => item.tags.every((tag: string) => seedTags.has(tag))), templates.flatMap((item: Any) => item.tags).filter((tag: string) => !seedTags.has(tag)));
const { id: _templateId, prompts: _prompts, ...fromTemplate } = templates[2];
void _templateId; void _prompts;
check('a template can be saved as a project as it is', (await a.post('/projects', fromTemplate)).status === 200);

const lab = (await a.post('/projects', {
  name: 'Science lab', tags: ['STEM', 'Teacher Development'], total_cost_cents: 10_000_000, start_date: day(10), end_date: day(100),
  committed: [
    { source: 'Parish reserves', amount_cents: 2_000_001, status: 'committed', counts_as_match: true },
    { source: 'Another funder', amount_cents: 5_000_000, status: 'requested', counts_as_match: true },
  ],
})).data;
check('requested money never counts as funding or match', lab.committed_cents === 2_000_001 && lab.requested_cents === 5_000_000 && lab.match_available_cents === 2_000_001 && lab.gap_cents === 7_999_999 && lab.awarded_cents === 0, lab);
check('tags match the grant vocabulary, and lines get ids', same(lab.tags, ['stem', 'teacher_development']) && lab.committed.every((line: Any) => line.id), lab);
check('money with no status counts as only asked for', (await a.post('/projects', { name: 'P', committed: [{ source: 'S', amount_cents: 100 }] })).data.committed_cents === 0);
check('no cost means no gap, not a gap of zero', (await a.post('/projects', { name: 'No cost yet' })).data.gap_cents === null);
const labAward = await life.saveNewRecord(a.id, 'awards', award({ project_id: lab.id, awarded_cents: 3_000_000, funder: 'The Example Foundation' }));
const project = async (id: string) => (await a.get('/projects')).data.items.find((item: Any) => item.id === id);
let view = await project(lab.id);
check('a linked award lowers the gap once', view.awarded_cents === 3_000_000 && view.gap_cents === 4_999_999 && same(view.warnings, []), view);
await a.put(`/projects/${lab.id}`, { committed: [...lab.committed, { source: 'example foundation', amount_cents: 3_000_000, status: 'committed', counts_as_match: true }] });
view = await project(lab.id);
check('the same money listed as funding and as an award counts once, and says so', view.committed_cents === 2_000_001 && view.awarded_cents === 3_000_000 && view.gap_cents === 4_999_999 && /counted once/.test(view.warnings[0]), view);
check('it can still serve as match', view.match_available_cents === 5_000_001, view);
await a.put(`/projects/${lab.id}`, { committed: [{ source: 'Example Foundation', amount_cents: 1_000_000, status: 'committed' }] });
view = await project(lab.id);
check('the same funder with a different amount counts, with a warning', view.committed_cents === 1_000_000 && view.gap_cents === 6_000_000 && /counted twice/.test(view.warnings[0]), view);
await a.put(`/projects/${lab.id}`, { committed: [{ source: 'Spring gala check', amount_cents: 1_000_000, status: 'committed', award_id: labAward.id }] });
view = await project(lab.id);
check('a line that names its award is that award', view.committed_cents === 0 && view.gap_cents === 7_000_000 && same(view.warnings, []), view);
check("a line can't name an award that isn't yours", (await a.put(`/projects/${lab.id}`, { committed: [{ source: 'S', amount_cents: 1, award_id: 'awd_nope' }] })).status === 404);
const setAward = (fields: Partial<Award>) => life.updateRecord(a.id, 'awards', labAward.id, (item) => ({ ...item, ...fields }));
await setAward({ status: 'pending' });
view = await project(lab.id);
check('a pending award is not money', view.awarded_cents === 0 && view.committed_cents === 0 && view.gap_cents === 10_000_000, view);
await setAward({ status: 'terminated', payments: [payment('pay_t', 3_000_000, { received_cents: 500_000, received_on: today })] });
view = await project(lab.id);
check('a terminated award counts only what arrived', view.awarded_cents === 500_000, view);
await setAward({ status: 'active', payments: [], awarded_cents: 99_000_000 });
check('the gap never goes below zero', (await project(lab.id)).gap_cents === 0);
await setAward({ awarded_cents: null });
check('an award with no amount is pointed out', /no amount yet/.test((await project(lab.id)).warnings.join(' ')));
for (const [body, why] of [[{}, 'no name'], [{ name: 'X', total_cost_cents: 12.5 }, 'cost with a fraction of a cent'], [{ name: 'X', total_cost_cents: '1000' }, 'cost as text'], [{ name: 'X', total_cost_cents: -1 }, 'negative cost'], [{ name: 'X', start_date: '2027-02-30' }, 'impossible date'], [{ name: 'X', start_date: day(5), end_date: day(4) }, 'ends before it starts'], [{ name: 'X', committed: {} }, 'funding not a list'], [{ name: 'X', committed: [{ source: 'S' }] }, 'funding without an amount'], [{ name: 'X', committed: [null] }, 'funding line not a record'], [{ name: 'X', purpose: 'holy' }, 'purpose'], [{ name: 'X', tags: [1] }, 'tags']] as const) {
  const result = await a.post('/projects', body);
  check(`project refused: ${why}`, result.status === 422 && detail(result).length > 10, result.data);
}
check('an unknown applicant is a 404', (await a.post('/projects', { name: 'X', applicant_id: 'apl_nope' })).status === 404);
const before = (await project(lab.id)).version;
const race = await Promise.all([a.put(`/projects/${lab.id}`, { version: before, need: 'one' }), a.put(`/projects/${lab.id}`, { version: before, need: 'two' })]);
check('two saves from the same version: one wins, one hears about it', same(race.map((item) => item.status).sort(), [200, 409]), race.map((item) => item.status));
const unchanged = await a.put(`/projects/${lab.id}`, { name: 'Science lab' });
check('saving without a change adds no version or history', unchanged.data.version === before + 1, unchanged.data.version);
const status = await a.put(`/projects/${lab.id}`, { status: 'on_hold', readiness: 'approved', notes: 'x' });
check('history says what changed', ['Status changed from active to on_hold', 'Readiness changed from idea to approved', 'Changed notes'].every((line) => status.data.history.some((entry: Any) => entry.what === line)), status.data.history);
const usedProject = await a.del(`/projects/${lab.id}`);
check('deleting a project an award uses is refused and offers archiving', usedProject.status === 409 && /1 award/.test(detail(usedProject)) && /Archive it instead/.test(detail(usedProject)), usedProject.data);
check("another person's project is a 404", (await b.put(`/projects/${lab.id}`, { name: 'X' })).status === 404 && (await b.del(`/projects/${lab.id}`)).status === 404);
const throwaway = (await a.post('/projects', { name: 'Throwaway \u{1F3EB} \u0000\u0007 caf\u00e9' })).data;
check('emoji and accents are kept, control characters dropped', throwaway.name === 'Throwaway \u{1F3EB}  caf\u00e9', throwaway.name);
check('an unused project deletes once', (await a.del(`/projects/${throwaway.id}`)).status === 200 && (await a.del(`/projects/${throwaway.id}`)).status === 404);

// ---------------------------------------------------------------------------
console.log('\n== Pursuits');
const annualIso = day(60);
await repo.saveGrants(a.id, [
  grant('g_fixed', a.id, { deadline: day(20), funds_for: ['stem'] }),
  grant('g_annual', a.id, { deadline: annual(annualIso) }),
  grant('g_rolling', a.id, { deadline: 'Rolling', status: 'Rolling' }),
  grant('g_none', a.id),
]);
check('cycles read from the deadline', same([day(20), annual(annualIso), 'Rolling', 'Check website', '', null].map((text) => facts.cycleOf(text, today)), [day(20), annualIso.slice(0, 4), 'rolling', 'unscheduled', 'unscheduled', 'unscheduled']));
const twice = await Promise.all(Array.from({ length: 6 }, () => a.post('/pursuits', { grant_id: 'g_fixed', applicant_id: 'profile_school', project_id: lab.id })));
check('six simultaneous creates make one pursuit', new Set(twice.map((item) => item.data.id)).size === 1 && twice.every((item) => item.status === 200) && (await a.get('/pursuits')).data.items.length === 1, twice.map((item) => item.data));
const p = twice[0].data;
check('it copies the name and works out the cycle', p.cycle === day(20) && p.grant_name === 'Program g_fixed' && p.funder === 'Example Foundation' && p.stage === 'lead' && p.priority === 'normal', p);
check('a different project is a different pursuit', (await a.post('/pursuits', { grant_id: 'g_fixed', applicant_id: 'profile_school' })).data.id !== p.id);
const nextCycle = await a.post('/pursuits', { grant_id: 'g_fixed', applicant_id: 'profile_school', project_id: lab.id, cycle: String(year + 1) });
check('a new cycle is a new pursuit', nextCycle.status === 200 && nextCycle.data.id !== p.id && nextCycle.data.cycle === String(year + 1));
check('an unknown grant is a 404', (await a.post('/pursuits', { grant_id: 'nope' })).status === 404 && (await b.post('/pursuits', { grant_id: 'g_fixed' })).status === 404);
check('no grant is a 422', (await a.post('/pursuits', {})).status === 422);
const move = (body: Any, id = p.id) => a.put(`/pursuits/${id}`, body);
const jump = await move({ stage: 'awarded' });
check('lead to awarded is refused and says where it can go', jump.status === 409 && /qualifying, selected, preparing, passed, lapsed/.test(detail(jump)), jump.data);
check('lead straight to submitted is refused', (await move({ stage: 'submitted', submitted_on: today })).status === 409);
check('passing needs a reason', (await move({ stage: 'passed' })).status === 422 && (await move({ stage: 'passed', reason: '  ' })).status === 422);
const passed = await move({ stage: 'passed', reason: 'Too small for the work' });
check('passing with a reason lands in history', passed.data.stage === 'passed' && passed.data.history.at(-1).what === 'Stage changed from lead to passed: Too small for the work', passed.data.history);
check('the reason cannot be blanked while it is passed', (await move({ reason: null })).status === 422);
const reopened = await move({ ...passed.data, stage: 'preparing' });
check('reopening clears the reason, even from a form that sends every field', reopened.status === 200 && reopened.data.reason === null && reopened.data.stage === 'preparing', reopened.data);
check('a submitted date needs the submitted stage', (await move({ submitted_on: today })).status === 422);
check('submitting needs the date', (await move({ stage: 'submitted' })).status === 422);
check('a submitted date in the future is refused', (await move({ stage: 'submitted', submitted_on: day(1) })).status === 422);
const linked = await move({ award_id: labAward.id });
check('linking an award does not move the stage', linked.data.stage === 'preparing' && linked.data.award_id === labAward.id);
await repo.updateGrants(a.id, (items) => items.map((item) => (item.id === 'g_fixed' ? { ...item, deadline: day(-3) } : item)));
await a.get('/today');
check('a passed deadline does not move the stage either', (await a.get('/pursuits')).data.items.find((item: Any) => item.id === p.id).stage === 'preparing');
await repo.updateGrants(a.id, (items) => items.map((item) => (item.id === 'g_fixed' ? { ...item, deadline: day(20) } : item)));
const submitted = await move({ stage: 'submitted', submitted_on: day(-1), submission_receipt: 'Confirmation 88', requested_cents: 2_500_000 });
check('submitting with a date works', submitted.status === 200 && submitted.data.history.at(-2).what === `Stage changed from preparing to submitted on ${day(-1)}`, submitted.data.history);
check('the applicant and project are locked once submitted', (await move({ applicant_id: 'profile_parish' })).status === 409 && (await move({ project_id: null })).status === 409);
check('a decision before the submission is refused', (await move({ stage: 'declined', reason: 'Not chosen', decision_on: day(-2) })).status === 422);
const undone = await move({ stage: 'ready' });
check('undoing a mistaken submission clears the date and keeps it in history', undone.data.submitted_on === null && undone.data.submission_receipt === null && undone.data.history.at(-1).what.includes(`marked submitted on ${day(-1)}`), undone.data);
await move({ stage: 'submitted', submitted_on: today });
check('declined needs a reason, then works', (await move({ stage: 'declined' })).status === 422 && (await move({ stage: 'declined', reason: 'Many applicants', decision_on: today })).data.stage === 'declined');
const versionNow = (await move({ notes: 'n' })).data.version;
const clicks = await Promise.all([move({ version: versionNow, stage: 'submitted' }), move({ version: versionNow, stage: 'submitted' })]);
check('a double click on a stage: one saves, one is told', same(clicks.map((item) => item.status).sort(), [200, 409]), clicks.map((item) => item.data));
for (const [body, why] of [[{ stage: 'won' }, 'stage'], [{ priority: 1 }, 'priority'], [{ hours_estimate: -2 }, 'hours'], [{ hours_estimate: 'ten' }, 'hours as text'], [{ requested_cents: 1.5 }, 'amount'], [{ next_step_due: 'soon' }, 'date'], [{ cycle: 'someday' }, 'cycle'], [{ version: 'x' }, 'version']] as const) {
  check(`pursuit change refused: ${why}`, (await move(body)).status === 422);
}
const other = (await a.get('/pursuits')).data.items.find((item: Any) => item.cycle === day(20) && item.project_id === null);
const clash = await move({ project_id: lab.id }, other.id);
check('an edit cannot create a second pursuit for the same cycle, applicant and project', clash.status === 409 && /already have a pursuit/.test(detail(clash)), clash.data);
check("another person's pursuit is a 404", (await b.put(`/pursuits/${p.id}`, { notes: 'x' })).status === 404 && (await b.del(`/pursuits/${p.id}`)).status === 404);
check('links must be yours', (await move({ project_id: 'prj_nope' }, other.id)).status === 404 && (await move({ award_id: 'awd_nope' }, other.id)).status === 404 && (await move({ application_id: 'app_nope' }, other.id)).status === 404);
const usedApplicant = await a.del('/applicants/profile_school');
check('an applicant used by projects and pursuits names both', /1 project and 3 pursuits/.test(detail(usedApplicant)), usedApplicant.data);
const kept = await life.saveNewRecord(a.id, 'correspondence', message({ pursuit_id: p.id, status: 'closed' }));
check('a pursuit with a message is not deleted', /1 message/.test(detail(await a.del(`/pursuits/${p.id}`))));
await life.deleteRecord(a.id, 'correspondence', kept.id);

await store.kv().set(repo.applicationKey(a.id, 'app_1'), application('app_1', a.id, 'g_annual', { deadline: annual(annualIso) }));
const withApp = (await a.post('/pursuits', { grant_id: 'g_annual' })).data;
check("the writer's application is linked on create", withApp.application_id === 'app_1', withApp);
const laterCycle = (await a.post('/pursuits', { grant_id: 'g_annual', cycle: String(year + 5) })).data;
check('but not to a later cycle', laterCycle.application_id === null, laterCycle);
await store.kv().set(repo.applicationKey(a.id, 'app_2'), application('app_2', a.id, 'g_none'));
await a.post('/pursuits', { grant_id: 'g_none' });
await repo.updateGrants(a.id, (items) => items.filter((item) => item.id !== 'g_annual'));
const afterRetire = (await a.get('/pursuits')).data.items;
check('an application started later shows up too', afterRetire.find((item: Any) => item.grant_id === 'g_none').application_id === 'app_2');
check('a pursuit still reads and saves after its grant is retired', afterRetire.find((item: Any) => item.id === withApp.id).grant_name === 'Program g_annual' && (await move({ stage: 'selected' }, withApp.id)).status === 200);

// ---------------------------------------------------------------------------
{
  const t = await guest();
  const grant = (await api('POST', '/api/workspace/opportunities', { token: t, json: { grant_name: 'Ending Grant', funder: 'Example Fund' } })).data.grant_id;
  const pursuit = (await api('POST', '/api/workspace/pursuits', { token: t, json: { grant_id: grant, next_step: 'Ask the pastor', next_step_due: '2030-01-05' } })).data;
  const passed = (await api('PUT', `/api/workspace/pursuits/${pursuit.id}`, { token: t, json: { stage: 'passed', reason: 'Too small' } })).data;
  check('ending a pursuit drops its next step and keeps it in the history', passed.next_step === null && passed.next_step_due === null && passed.history.some((h: { what: string }) => h.what === 'Next step dropped: Ask the pastor'), passed);
}
console.log('\n== Tasks');
const madeTasks = await Promise.all(Array.from({ length: 5 }, () => a.post('/tasks', { title: 'Send the budget', origin_key: 'correspondence:x:q1' })));
check('an app-made task is made once', new Set(madeTasks.map((item) => item.data.id)).size === 1, madeTasks.map((item) => item.data));
const t = madeTasks[0].data;
const done = await a.put(`/tasks/${t.id}`, { status: 'done' });
check('done stamps the time, reopening clears it', Boolean(done.data.done_at) && (await a.put(`/tasks/${t.id}`, { status: 'open' })).data.done_at === null);
await a.put(`/tasks/${t.id}`, { status: 'dropped' });
check('asking again for a dropped task does not bring it back', (await a.post('/tasks', { title: 'Send the budget', origin_key: 'correspondence:x:q1' })).data.status === 'dropped');
check('typed tasks are never merged', (await a.post('/tasks', { title: 'Same' })).data.id !== (await a.post('/tasks', { title: 'Same' })).data.id);
for (const [body, code, why] of [[{}, 422, 'no title'], [{ title: 'X', due_date: '1/2/2027' }, 422, 'date format'], [{ title: 'X', link_kind: 'grant' }, 422, 'half a link'], [{ title: 'X', link_kind: 'moon', link_id: 'x' }, 422, 'unknown link'], [{ title: 'X', link_kind: 'award', link_id: 'nope' }, 404, 'award not there'], [{ title: 'X', link_kind: 'report', link_id: 'nope' }, 404, 'report not there'], [{ title: 'X', status: 'maybe' }, 422, 'status']] as const) {
  check(`task refused: ${why}`, (await a.post('/tasks', body)).status === code);
}
check('a task can link to a grant', (await a.post('/tasks', { title: 'Call them', link_kind: 'grant', link_id: 'g_none' })).data.link_id === 'g_none');
check("another person's task is a 404", (await b.put(`/tasks/${t.id}`, { status: 'done' })).status === 404 && (await b.del(`/tasks/${t.id}`)).status === 404);
check('a task deletes', (await a.del(`/tasks/${t.id}`)).status === 200);

// ---------------------------------------------------------------------------
console.log('\n== Opportunities');
const o = await person();
await profileFor(o.id);
const taxTask = 'Confirm your tax status with the diocese.';
const rule = (id: Rule['rule'], outcome: Rule['outcome'], task: string | null = null, reason = 'Reason.'): Rule => ({ rule: id, outcome, reason, task });
await repo.saveGrants(o.id, [
  grant('o_pursue', o.id, { grant_name: 'Lab Grant', deadline: day(12), funds_for: ['STEM', 'education'], url: '' }),
  grant('o_low', o.id, { grant_name: 'Low Fit', deadline: day(3) }),
  grant('o_verify1', o.id, { grant_name: 'Verify One' }),
  grant('o_verify2', o.id, { grant_name: 'Verify Two', last_verified: null }),
  grant('o_verify3', o.id, { grant_name: 'Verify Three', last_verified: day(-91) }),
  grant('o_watch', o.id, { grant_name: 'Watch Me', deadline: annual(day(200)), status: 'Check deadline', last_verified: day(-85) }),
  grant('o_no', o.id, { grant_name: 'Not For Us', applicants: ['teacher'] }),
  grant('o_dup', o.id, { grant_name: 'lab grant!', deadline: day(12), last_verified: null }),
  grant('o_other_cycle', o.id, { grant_name: 'Lab Grant', deadline: day(200) }),
]);
await repo.saveFoundations(o.id, [
  { id: 'foundation_1', user_id: o.id, created_at: '', foundation_name: 'Quiet Family Trust', application_cycle: 'Rolling', focus_areas: 'schools', location: '', contact: '', website: '', annual_giving: '', notes: null },
  { id: 'foundation_2', user_id: o.id, created_at: '', foundation_name: 'Closed Circle Fund', application_cycle: 'By invitation only', focus_areas: '', location: '', contact: '', website: '', annual_giving: '', notes: 'Does not accept applications.' },
]);
decisions.set('o_pursue', { lane: 'pursue' });
decisions.set('o_low', { lane: 'pursue', rules: [rule('match_funds', 'conditional', 'Line up $5,000 in matching funds.')] });
decisions.set('o_verify1', { lane: 'verify', rules: [rule('tax_status', 'unknown', taxTask)] });
decisions.set('o_verify2', { lane: 'verify', rules: [rule('tax_status', 'unknown', taxTask), rule('geography', 'unknown', 'Ask whether Travis County is covered.')] });
decisions.set('o_verify3', { lane: 'verify', rules: [rule('source_freshness', 'unknown', null, 'The page has not been checked.')] });
decisions.set('o_watch', { lane: 'watch' });
decisions.set('o_no', { lane: 'not_eligible', rules: [rule('applicant_type', 'fail', null, 'Only teachers may apply.')] });
const match = (grant_id: string, score: number | null, tier: string, explanation = 'Good fit.'): Any => ({ grant_id, grant_name: '', funder: '', amount: '', deadline: '', url: '', contact: '', category: 'mixed', geo_qualified: 'Yes', score, score_tier: tier, score_breakdown: {}, explanation, evidence: [], is_shortlisted: false });
const session = (id: string, matches: Any[]) => repo.saveMatchResults({ session_id: id, user_id: o.id, profile_id: o.id, total_grants_evaluated: matches.length, matches, excellent_matches: 0, good_matches: 0, possible_matches: 0, weak_matches: 0, not_eligible: 0, created_at: `${today}T10:00:00.000Z`, expires_at: '' });
await session('match_20260101T000000000Z_aaaaaaaa', [match('o_verify3', 99, 'excellent')]);
await session('match_20260201T000000000Z_bbbbbbbb', [
  match('o_pursue', 88, 'excellent'), match('o_low', 40, 'weak'), match('o_verify1', null, 'unscored', 'Not assessed yet.'), match('o_verify2', 50, 'possible', `${ai.NOT_AI_SCORED} the answer could not be read.`), match('o_no', 97, 'excellent'), match('o_watch', 0, 'not_eligible', 'Ruled out.'),
]);
const oProject = (await o.post('/projects', { name: 'New lab', tags: ['stem'], applicant_id: 'profile_school' })).data;
let board = (await o.get('/opportunities')).data;
const row = (id: string) => board.rows.find((item: Any) => item.grant_id === id);
check('the same program and cycle appears once, whatever the spelling', board.rows.filter((item: Any) => /lab grant/i.test(item.grant_name)).length === 2 && !row('o_dup') && Boolean(row('o_other_cycle')), board.rows.map((item: Any) => item.grant_id));
check('the row for a duplicate uses the better-checked record', Boolean(row('o_pursue')));
check('foundations that take applications are listed, invitation-only ones are not', board.rows.some((item: Any) => item.grant_name === 'Quiet Family Trust (Foundation)') && !JSON.stringify(board.rows).includes('Closed Circle'));
check('pursue comes first, best fit first, and not eligible last', board.rows[0].grant_id === 'o_pursue' && board.rows[1].grant_id === 'o_low' && board.rows.at(-1).grant_id === 'o_no', board.rows.map((item: Any) => item.grant_id));
check('a high fit never lifts a grant that is ruled out', row('o_no').lane === 'not_eligible' && row('o_no').fit === null && row('o_no').fit_tier === null);
check('unscored, unreadable and rule-made scores all show as no fit', ['o_verify1', 'o_verify2', 'o_watch'].every((id) => row(id).fit === null && row(id).fit_tier === null && row(id).fit_note), ['o_verify1', 'o_verify2', 'o_watch'].map((id) => row(id)));
check('only the newest matching counts', row('o_verify3').fit === null && row('o_verify3').fit_note === null && board.matched && board.matched_at === `${today}T10:00:00.000Z`);
check('counts add up by lane', board.counts.pursue === 2 && board.counts.watch === 1 && board.counts.not_eligible === 1 && Object.values(board.counts).reduce((x: Any, y: Any) => x + y, 0) === board.rows.length, board.counts);
check('deadlines: fixed, estimated, rolling and unknown', row('o_pursue').deadline_kind === 'fixed' && row('o_pursue').days_left === 12 && row('o_watch').deadline_kind === 'estimated' && row('o_watch').next_deadline === day(200) && row('o_verify1').deadline_kind === 'unknown' && board.rows.find((item: Any) => item.grant_name.startsWith('Quiet')).deadline_kind === 'rolling');
check('freshness: fresh, due, stale and never', same(['o_verify1', 'o_watch', 'o_verify3', 'o_verify2'].map((id) => row(id).freshness), ['fresh', 'due', 'stale', 'never']));
check('a blank link is null, and teacher grants are labeled', row('o_pursue').url === null && row('o_no').award_type === 'individual');
check('projects line up by tag', same(row('o_pursue').project_ids, [oProject.id]) && same(row('o_low').project_ids, []));
check('next actions are specific', row('o_pursue').next_action === 'Start a pursuit: it is due in 12 days.' && row('o_low').next_action === 'Line up $5,000 in matching funds.' && row('o_verify1').next_action === taxTask && row('o_no').next_action === 'Skip it: Only teachers may apply.' && row('o_watch').next_action.includes(day(200)), board.rows.map((item: Any) => item.next_action));
const [first] = board.confirmations;
const second = board.confirmations.find((item: Any) => item.task === 'Ask whether Travis County is covered.');
check('confirmations are grouped, most useful first', first.task === taxTask && first.grants === 2 && first.unblocks === 1 && first.href === '/projects' && second.unblocks === 0 && second.grants === 1, board.confirmations);
check('every row carries the full decision', board.rows.every((item: Any) => item.decision.applicant_name && item.decision.lane === item.lane && item.next_action));

const oPursuit = (await o.post('/pursuits', { grant_id: 'o_dup' })).data;
await o.put(`/pursuits/${oPursuit.id}`, { next_step: 'Call the program officer', next_step_due: day(2) });
board = (await o.get('/opportunities')).data;
check('a pursuit on a duplicate record shows on the one row', board.rows.filter((item: Any) => item.pursuits.length).length === 1 && row('o_dup')?.pursuits[0].id === oPursuit.id && row('o_dup').next_action === `Call the program officer (by ${day(2)})`, board.rows.filter((item: Any) => item.pursuits.length));
await repo.updateGrants(o.id, (items) => items.map((item) => (item.id === 'o_dup' ? { ...item, id: 'o_reloaded' } : item)));
board = (await o.get('/opportunities')).data;
check('a pursuit finds its grant again after the list is reloaded with new ids, and only that cycle', board.rows.filter((item: Any) => item.pursuits.length).length === 1 && board.rows.find((item: Any) => item.pursuits.length).deadline_text === day(12), board.rows.map((item: Any) => [item.grant_id, item.pursuits.length]));

const reloadedId = board.rows.find((item: Any) => item.pursuits.length).grant_id;
await repo.updateGrants(o.id, (items) => items.filter((item) => item.id === 'o_reloaded' || item.id !== 'o_pursue'));
check('starting it again returns the same pursuit', (await o.post('/pursuits', { grant_id: 'o_reloaded' })).data.id === oPursuit.id && Boolean(reloadedId));
const oToday = (await o.get('/today')).data;
check('Today finds the grant too, and links to its new id', JSON.stringify(oToday.this_week).includes('/opportunities?grant=o_reloaded') && !JSON.stringify(oToday).includes('no longer in your grant list'), oToday.this_week);

let asked: Any = null;
const bestNow = opp.rules.best;
opp.rules.best = (item, applicants, forProject, at) => ((asked = { applicants: applicants.map((entry) => entry.id), project: forProject?.id, at }), bestNow(item, applicants, forProject, at));
check('a project narrows who applies to its own applicant', (await o.get(`/opportunities?project_id=${oProject.id}`)).status === 200 && same(asked, { applicants: ['profile_school'], project: oProject.id, at: today }), asked);
await o.get('/opportunities');
check('without a project every applicant is tried', same(asked, { applicants: ['profile_parish', 'profile_school'], project: undefined, at: today }), asked);
opp.rules.best = bestNow;
check("someone else's project is a 404", (await o.get(`/opportunities?project_id=${lab.id}`)).status === 404);

check('dismiss with a reason', (await o.post('/opportunities/o_low/dismiss', { reason: 'Too much work' })).data.ok === true);
board = (await o.get('/opportunities')).data;
check('a dismissed grant stays listed, last, with its reason, out of the counts', row('o_low').dismissed.reason === 'Too much work' && board.rows.at(-1).grant_id === 'o_low' && board.counts.pursue === 0 && /Undo/.test(row('o_low').next_action), board.counts);
check('undo works, and twice is fine', (await o.del('/opportunities/o_low/dismiss')).data.ok && (await o.del('/opportunities/o_low/dismiss')).data.ok && (await o.get('/opportunities')).data.rows.find((item: Any) => item.grant_id === 'o_low').dismissed === null);
check('dismissing without a reason is allowed', (await o.post('/opportunities/o_low/dismiss', { reason: null })).data.ok);
check('dismissing a grant that is not yours is a 404', (await b.post('/opportunities/o_low/dismiss', {})).status === 404 && (await o.post('/opportunities/nope/dismiss', {})).status === 404);
check('a reason must be text', (await o.post('/opportunities/o_low/dismiss', { reason: 5 })).status === 422);

const hand = await Promise.all(Array.from({ length: 4 }, () => o.post('/opportunities', { grant_name: 'Neighbor Fund', funder: 'Example Neighbors', url: 'example.org/apply', deadline: day(40), amount: '$5,000' })));
check('adding by hand four times at once makes one grant', new Set(hand.map((item) => item.data.grant_id)).size === 1 && hand.filter((item) => !item.data.existing).length === 1, hand.map((item) => item.data));
const handGrant = await repo.getGrant(o.id, hand[0].data.grant_id);
check('it goes into the one grant list, marked manual and unchecked', handGrant?.source === 'manual' && handGrant.last_verified === null && handGrant.geo_qualified === 'Check eligibility' && handGrant.status === 'Check deadline' && handGrant.url === 'https://example.org/apply', handGrant);
check('adding a grant already listed returns it unchanged', (await o.post('/opportunities', { grant_name: 'WATCH ME', funder: 'example foundation' })).data.grant_id === 'o_watch');
const kanji = [await o.post('/opportunities', { grant_name: '\u6559\u80b2', funder: '\u8ca1\u56e3' }), await o.post('/opportunities', { grant_name: '\u79d1\u5b66', funder: '\u8ca1\u56e3' })];
check('names without Latin letters stay separate grants', kanji[0].data.grant_id !== kanji[1].data.grant_id);
for (const [body, why] of [[{ funder: 'F' }, 'no name'], [{ grant_name: 'N' }, 'no funder'], [{ grant_name: 'N', funder: 'F', url: 'javascript:alert(1)' }, 'unsafe link'], [{ grant_name: 'N', funder: 'F', url: 'see website' }, 'not a link'], [{ grant_name: 'N', funder: 'F', deadline: 5 }, 'deadline not text']] as const) {
  check(`manual grant refused: ${why}`, (await o.post('/opportunities', body)).status === 422);
}
const lonely = await person();
await repo.saveGrants(lonely.id, [grant('l_1', lonely.id), grant('l_2', lonely.id)]);
const lonelyBoard = (await lonely.get('/opportunities')).data;
check('with nobody set up to apply, nothing is confirmed and one task covers everything', lonelyBoard.counts.verify === 2 && lonelyBoard.confirmations.length === 1 && lonelyBoard.confirmations[0].unblocks === 2, lonelyBoard);

const kv = store.kv();
async function reads(run: () => Promise<unknown>): Promise<string[]> {
  const keys: string[] = [];
  const real = { get: kv.get, getVersioned: kv.getVersioned, list: kv.list };
  kv.get = ((key: string) => (keys.push(key), real.get.call(kv, key))) as Any;
  kv.getVersioned = ((key: string) => (keys.push(key), real.getVersioned.call(kv, key))) as Any;
  kv.list = (prefix: string) => (keys.push(`list:${prefix}`), real.list.call(kv, prefix));
  await run();
  Object.assign(kv, real);
  return keys;
}
for (const path of ['/opportunities', '/today']) {
  const keys = await reads(() => o.get(path));
  check(`${path} fetches each key once`, keys.length > 5 && new Set(keys).size === keys.length, keys);
}

const bulk = await person();
await profileFor(bulk.id);
await repo.saveGrants(bulk.id, Array.from({ length: 5000 }, (_, index) => grant(`bulk_${index}`, bulk.id, { sources: Array.from({ length: 6 }, (__, n) => `https://example.org/${'x'.repeat(100)}/${n}`) })));
const huge = await bulk.get('/opportunities');
check('5,000 grants still answer under the size limit and say what was left out', huge.status === 200 && huge.bytes.length < 5_500_000 && huge.data.omitted > 0 && huge.data.rows.length + huge.data.omitted === 5000 && huge.data.counts.verify === 5000, { bytes: huge.bytes.length, omitted: huge.data.omitted });

// ---------------------------------------------------------------------------
console.log('\n== Today');
const y = await person();
await profileFor(y.id);
await repo.saveGrants(y.id, [
  grant('y_soon', y.id, { grant_name: 'Soon Grant', deadline: day(5) }),
  grant('y_late', y.id, { grant_name: 'Late Grant', deadline: day(-2) }),
  grant('y_stale', y.id, { grant_name: 'Stale Grant', deadline: 'Rolling', last_verified: day(-200) }),
  grant('y_far', y.id, { grant_name: 'Far Grant', deadline: day(90) }),
  grant('y_solo', y.id, { grant_name: 'Solo Grant', deadline: day(15) }),
]);
const newPursuit = async (body: Any) => (await y.post('/pursuits', body)).data;
const soon = await newPursuit({ grant_id: 'y_soon', stage: 'preparing', next_step: 'Get the budget approved', next_step_due: day(1), owner_role: 'Principal' });
await newPursuit({ grant_id: 'y_late', stage: 'preparing' });
await newPursuit({ grant_id: 'y_stale', stage: 'selected' });
await newPursuit({ grant_id: 'y_far', stage: 'preparing', next_step: 'Think about it' });
await newPursuit({ grant_id: 'y_far', stage: 'passed', reason: 'No', project_id: null, cycle: 'rolling', next_step: 'Never shown', next_step_due: day(1) });
await store.kv().set(repo.applicationKey(y.id, 'app_solo'), application('app_solo', y.id, 'y_solo', { grant_name: 'Solo Grant', deadline: day(3) }));
const item = (id: string, kind = 'question', extra: Any = {}) => ({ id, kind, text: 'T', quote: 'Q', due_date: null, owner_role: null, answer: null, status: 'open', task_id: null, ...extra });
const mail = await life.saveNewRecord(y.id, 'correspondence', message({ response_due: day(6), items: [item('q1'), item('q2'), item('ob1', 'obligation')] }));
await y.post('/tasks', { title: 'Answer question one', due_date: day(3), origin_key: `correspondence:${mail.id}:q1` });
await y.post('/tasks', { title: 'Answer question two', due_date: day(4), origin_key: `correspondence:${mail.id}:q2`, link_kind: 'correspondence', link_id: mail.id });
await y.post('/tasks', { title: 'Yearly report they asked for', due_date: day(25), origin_key: `correspondence:${mail.id}:ob1` });
await y.post('/tasks', { title: 'My own reminder about that letter', due_date: day(2), link_kind: 'correspondence', link_id: mail.id });
await life.saveNewRecord(y.id, 'correspondence', message({ subject: 'Undated note', funder: 'Quiet Trust' }));
await life.saveNewRecord(y.id, 'correspondence', message({ subject: 'Handled', status: 'closed', response_due: day(1) }));
const answeredMail = await life.saveNewRecord(y.id, 'correspondence', message({ subject: 'Already answered', status: 'triaged', response_due: day(1) }));
await life.saveNewRecord(y.id, 'correspondence', message({ subject: 'Our answer', direction: 'outgoing', status: 'sent', reply_to_id: answeredMail.id }));
const run = await life.saveNewRecord(y.id, 'awards', award({
  title: 'Running award', awarded_cents: 4_000_000, term_end: day(28), renewal_on: day(20), owner_role: 'Bookkeeper',
  reports: [report('rep_1', { due_date: day(-4) }), report('rep_2', { due_date: day(-9), status: 'submitted', submitted_on: day(-9) }), report('rep_3', { title: 'Final report' })],
  payments: [payment('pay_1', 1_000_000, { received_cents: 1_000_000, received_on: day(-30), expected_on: day(-30) }), payment('pay_2', 2_000_000, { expected_on: day(-1) }), payment('pay_3', 1_000_000, { expected_on: day(10), condition: 'After the report' })],
  conditions: [{ id: 'con_1', text: 'Send proof of insurance', met: false }, { id: 'con_2', text: 'Done one', met: true }],
  expenses: [{ id: 'x1', spent_on: day(-5), description: 'Benches', budget_line_id: null, amount_cents: 300_000, fund: 'grant', proof: null, reconciled: true }, { id: 'x2', spent_on: day(-5), description: 'Labor', budget_line_id: null, amount_cents: 700_000, fund: 'match', proof: null, reconciled: true }],
}));
await y.post('/tasks', { title: 'Write the progress report', due_date: day(-4), origin_key: `award:${run.id}:report:rep_1`, link_kind: 'award', link_id: run.id });
await y.post('/tasks', { title: 'Photograph the lab', link_kind: 'award', link_id: run.id });
await life.saveNewRecord(y.id, 'awards', award({ title: 'Closed award', status: 'closed', awarded_cents: 1_000_000, term_end: day(-3), reports: [report('rep_old', { due_date: day(-3) })], payments: [payment('pay_old', 1_000_000, { received_cents: 900_000, received_on: day(-60) })] }));
await life.saveNewRecord(y.id, 'awards', award({ title: 'Asked award', status: 'pending', requested_cents: 600_000, pursuit_id: null }));
await life.saveNewRecord(y.id, 'awards', award({ title: 'Lost award', status: 'declined', requested_cents: 999, awarded_cents: 999 }));
const now = (await y.get('/today')).data;
const all: Any[] = [...now.overdue, ...now.this_week, ...now.next_30_days, ...now.no_date];
const titles = (list: Any[]) => list.map((entry) => entry.title);
const find = (id: string) => all.find((entry) => entry.id === id);
check('every item says why, what to do and where', all.every((entry) => entry.reason.length > 15 && entry.action && entry.href.startsWith('/') && (entry.days_left === null) === (entry.due_date === null)), all);
check('no item appears twice', new Set(all.map((entry) => entry.id)).size === all.length);
check('overdue: the late report, payment and deadline, oldest first', same(titles(now.overdue), ['Progress report: Running award', 'Deadline passed: Late Grant', '$20,000 payment from Example Foundation: Running award']), titles(now.overdue));
const replies = all.filter((entry) => entry.kind === 'response');
check('a message and its tasks are one item, due at the first date', replies.length === 2 && find(`message:${mail.id}`).due_date === day(3) && /2 things still open, starting with "Answer question one"/.test(find(`message:${mail.id}`).reason) && !titles(all).some((title) => title.startsWith('Answer question')), replies);
check('an obligation in the message keeps its own date', titles(now.next_30_days).includes('Yearly report they asked for'));
check('a reminder a person linked to the message stays', titles(now.this_week).includes('My own reminder about that letter'));
check('answered and closed messages are gone', !/Handled|Already answered|Our answer/.test(JSON.stringify(all)));
check('a message with no due date is in the undated list', titles(now.no_date).includes('Reply to Quiet Trust: Undated note'));
check('a report and the task made for it are one item, a hand-made task stays', !titles(all).includes('Write the progress report') && titles(now.no_date).includes('Photograph the lab'));
check('this week holds the next step and the deadline, with the owner', same(titles(now.this_week).filter((title) => /Soon Grant/.test(title)), ['Get the budget approved: Soon Grant', 'Application due: Soon Grant']) && find(`next_step:${soon.id}`).owner_role === 'Principal');
check('next 30 days: payment, renewal, term end and a writer application', ['$10,000 payment from Example Foundation: Running award', 'Renewal: Running award', 'Grant term ends: Running award', 'Application due: Solo Grant'].every((title) => titles(now.next_30_days).includes(title)), titles(now.next_30_days));
check('no date: the open condition and the report with no date', titles(now.no_date).includes('Condition to meet: Running award') && titles(now.no_date).includes('Final report: Running award') && !JSON.stringify(all).includes('Done one'));
check('an old check on a grant being worked on is flagged once', all.filter((entry) => entry.kind === 'verify').length === 1 && find('verify:y_stale').reason.includes(day(-200)));
check('an application shows the date the grant has now, not the one saved when it was started', !titles(now.this_week).includes('Application due: Solo Grant'), titles(now.this_week));
check('a deadline 90 days out waits its turn', !titles(all).includes('Application due: Far Grant') && titles(now.no_date).includes('Think about it: Far Grant'));
check('closed awards and passed pursuits ask for nothing', !/Closed award|Never shown|Lost award/.test(JSON.stringify(all)));
check('requested, awarded, received and spent stay apart', same(now.money, { requested_pending_cents: 600_000, awarded_cents: 5_000_000, received_cents: 1_900_000, spent_cents: 300_000, restricted_remaining_cents: 3_700_000 }), now.money);
check('stages are counted in order', same(now.stages, [{ stage: 'selected', count: 1 }, { stage: 'preparing', count: 3 }, { stage: 'passed', count: 1 }]), now.stages);
check('the database line counts grants not checked in 90 days', now.database.grants === 5 && now.database.not_checked_90_days === 1 && now.database.updated === day(-5) && now.database.stale === false, now.database);
await y.put(`/pursuits/${soon.id}`, { stage: 'submitted', submitted_on: today, requested_cents: 250_000 });
await life.saveNewRecord(y.id, 'awards', award({ title: 'Decision to come', status: 'pending', requested_cents: 250_000, pursuit_id: soon.id }));
const afterSubmit = (await y.get('/today')).data;
check('a request tracked as a pursuit and an award counts once', afterSubmit.money.requested_pending_cents === 850_000, afterSubmit.money);
check('a submitted application no longer shows a deadline', !JSON.stringify(afterSubmit).includes('Application due: Soon Grant'));
const renewal = await life.saveNewRecord(y.id, 'awards', award({ title: 'Next cycle', status: 'pending', renews_id: run.id }));
check('starting the renewal clears the reminder', !JSON.stringify((await y.get('/today')).data).includes('Renewal: Running award') && Boolean(renewal));
await repo.updateGrants(y.id, (items) => items.filter((entry) => entry.id !== 'y_stale'));
check('a retired grant being worked on is flagged', /no longer in your grant list/.test(JSON.stringify((await y.get('/today')).data.no_date)));
const firstDay = `${year}-01-01`;
const cycleYear = await person();
await repo.saveGrants(cycleYear.id, [grant('cy', cycleYear.id, { grant_name: 'Yearly', deadline: annual(day(-10)) })]);
if (day(-10) >= firstDay) {
  await cycleYear.post('/pursuits', { grant_id: 'cy', cycle: String(year), stage: 'preparing' });
  const yearly = (await cycleYear.get('/today')).data.overdue;
  check("a yearly date that passed stays overdue instead of rolling to next year", yearly.length === 1 && yearly[0].due_date === day(-10) && /expected around/.test(yearly[0].reason), yearly);
} else check('a yearly date that passed (the year just began, nothing to test)', true);
await y.put('/applicants/profile_parish', { tax_status: '501c3_group_exemption', county: 'Travis', diocese: 'Diocese of Austin' });
for (const other of (await y.get('/applicants')).data.items) if (!other.county) await y.put(`/applicants/${other.id}`, { county: 'Travis', diocese: 'Diocese of Austin' });
check('three steps done: the setup list shows the one left', (await y.get('/today')).data.setup.filter((step: Any) => !step.done).length === 1);
await y.post('/projects', { name: 'Lab' });
check('setup is empty once everything is done', same((await y.get('/today')).data.setup, []));

// ---------------------------------------------------------------------------
console.log('\n== Backup and restore');
const starter = discovery.loadSeedGrants(y.id);
await repo.updateGrants(y.id, (items) => [...items, ...starter.grants]);
await repo.saveFoundations(y.id, starter.foundations);
await store.kv().set(`apikeys/${y.id}`, { secret: 'encrypted-key-never-in-a-backup' });
await y.post('/opportunities/y_far/dismiss', { reason: 'Later' });
const writerRecords: Record<string, unknown> = {
  'specs/y_solo': { grant_id: 'y_solo', required_sections: [], format_constraints: [], deliverables: [], rubric: [], rubric_source: 'inferred', funder_language_cues: [], funder_priorities: [] },
  'apps/app_solo/fit': { application_id: 'app_solo', fit_map: [], strength_leads: ['x'], honesty_ledger: [], recommended_strategy: 's', generated_at: today },
  'apps/app_solo/gaps': [{ id: 'gap_1' }],
  'apps/app_solo/sections/need': { id: 's', application_id: 'app_solo', section_id: 'need', title: 'Need', current_draft: 'Our words', versions: ['old'], claims: [], word_count: 2, char_count: 9, over_limit: false, banned_phrase_hits: [], compliance_notes: [] },
  'checklist/app_solo': { application_id: 'app_solo', done: { a: true }, notes: {}, updated_at: '' },
};
for (const [key, value] of Object.entries(writerRecords)) await store.kv().set(`writer/${y.id}/${key}`, value);
await repo.saveMatchResults({ session_id: 'match_20260101T000000000Z_cccccccc', user_id: y.id, profile_id: y.id, total_grants_evaluated: 1, matches: [match('y_far', 70, 'good')], excellent_matches: 0, good_matches: 1, possible_matches: 0, weak_matches: 0, not_eligible: 0, created_at: `${today}T10:00:00.000Z`, expires_at: '' });
const backup = (await y.get('/backup')).data;
check('the backup is versioned, dated and counted', backup.format === 'grantfinder-backup' && backup.version === 1 && backup.counts.grants === backup.data.grants.length && backup.counts.writer === 5 && backup.counts.applications === 1 && backup.counts.awards === 6, backup.counts);
check('no key, session or job is in it', !/encrypted-key-never|apikeys|access_token/.test(JSON.stringify(backup)));

const z = await person();
const nothingYet = (await z.get('/backup')).data;
check('an empty account backs up too', Object.values(nothingYet.counts).every((count) => count === 0), nothingYet.counts);
const dry = await z.post('/restore', { backup });
check('restore is a dry run unless told otherwise', dry.status === 200 && dry.data.dry_run === true && dry.data.added.grants === backup.counts.grants && same(dry.data.problems, []), dry.data);
check('a dry run saves nothing', same((await z.get('/backup')).data.counts, nothingYet.counts));
for (const flag of ['false', 0, null]) check(`dry_run ${JSON.stringify(flag)} still saves nothing`, (await z.post('/restore', { backup, dry_run: flag })).data.dry_run === true);
const real = await z.post('/restore', { backup, dry_run: false });
check('the real run does exactly what the dry run said', real.data.dry_run === false && same(real.data.added, dry.data.added) && same(real.data.kept, dry.data.kept) && same(real.data.problems, []), [dry.data, real.data]);
const copy = (await z.get('/backup')).data;
// Only the owner and the profile's own save stamp may differ.
const neutral = (data: Any, owner: string) => JSON.parse(JSON.stringify({ ...data, profile: { ...data.profile, last_updated: null } }).replaceAll(owner, 'OWNER'));
const original = neutral(backup.data, y.id);
const restored = neutral(copy.data, z.id);
for (const name of Object.keys(original)) {
  const sorted = (value: Any) => (Array.isArray(value) ? [...value].sort((m, n) => String(m.id ?? m.session_id).localeCompare(String(n.id ?? n.session_id))) : value);
  const deep = (value: Any): Any => (Array.isArray(value) ? value.map(deep) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([m], [n]) => m.localeCompare(n)).map(([k, v]) => [k, deep(v)])) : value);
  const [want, got] = [deep(sorted(original[name])), deep(sorted(restored[name]))];
  check(`round trip: ${name} comes back identical`, same(want, got), Array.isArray(want) ? want.flatMap((entry: Any, n: number) => (same(entry, got?.[n]) ? [] : [[entry, got?.[n]]])).slice(0, 1) : [want, got]);
}
check('everything belongs to the new account', !JSON.stringify(copy).includes(y.id));
const bothToday = await Promise.all([y.get('/today'), z.get('/today')]);
const noStarter = (data: Any) => ({ ...data, database: null });
check('the Today screen reads the same in both accounts', same(noStarter(bothToday[0].data), noStarter(bothToday[1].data)));
const again = await z.post('/restore', { backup, dry_run: false });
check('restoring twice adds nothing', Object.values(again.data.added).every((count) => count === 0) && same(again.data.problems, []), again.data);

await z.put(`/pursuits/${soon.id}`, { notes: 'Newer work' });
await repo.updateProfile(z.id, (current) => ({ ...current!, organization_name: 'Renamed School' }));
await store.kv().set(`writer/${z.id}/apps/app_solo/sections/need`, { ...(writerRecords['apps/app_solo/sections/need'] as object), current_draft: 'Newer words' });
await z.post('/restore', { backup, dry_run: false });
check('a restore never overwrites newer work', (await z.get('/pursuits')).data.items.find((entry: Any) => entry.id === soon.id).notes === 'Newer work' && (await repo.getProfile(z.id))?.organization_name === 'Renamed School' && ((await store.kv().get(`writer/${z.id}/apps/app_solo/sections/need`)) as Any).current_draft === 'Newer words');

const loaded = await person();
await profileFor(loaded.id);
await repo.saveGrants(loaded.id, [...discovery.loadSeedGrants(loaded.id).grants, grant('mine_solo', loaded.id, { grant_name: 'Solo Grant' })]);
await repo.saveFoundations(loaded.id, discovery.loadSeedGrants(loaded.id).foundations);
await store.kv().set(repo.applicationKey(loaded.id, 'app_mine'), application('app_mine', loaded.id, 'mine_solo'));
const count = (await repo.getGrants(loaded.id)).length;
const merged = (await loaded.post('/restore', { backup, dry_run: false })).data;
const mergedGrants = await repo.getGrants(loaded.id);
check('restoring over a loaded starter list does not double it', merged.added.grants === 3 && mergedGrants.length === count + merged.added.grants && merged.added.foundations === 0, merged);
check('an application for a grant you already have one for is kept out, writing included', merged.added.applications === 0 && (await repo.listApplications(loaded.id)).length === 1 && (await store.kv().list(`writer/${loaded.id}/apps/`)).length === 0 && merged.kept.writer === 4, merged);
check('requirements land on the grant already there', Boolean(await store.kv().get(`writer/${loaded.id}/specs/mine_solo`)));
check('stand-ins in the target account are replaced by the saved applicants', (await loaded.get('/applicants')).data.items.every((entry: Any) => !entry.derived) && (await loaded.get('/applicants')).data.items.length === 2);

const forged = structuredClone(backup);
forged.data.grants = [{ ...forged.data.grants[0], user_id: b.id, id: 'forged_1', url: 'javascript:alert(1)' }, { id: 'forged_2' }, 'nonsense', { ...forged.data.grants[1], id: '../../users/x' }, { ...forged.data.grants[1], id: 'forged_3', funds_for: 'stem' , status: 'FREE'}];
forged.data.profile = { ...forged.data.profile, user_id: b.id };
forged.data.applicants = [{ id: 'apl_bad', name: 'With a number', kind: 'school', notes: '12-3456789' }];
forged.data.awards = [award({ awarded_cents: 10.5 }), { id: 'awd_x', title: 'Y', status: 'active', payments: 'none' }, null];
forged.data.correspondence = { not: 'a list' };
forged.data.pursuits = [{ ...forged.data.pursuits[0], id: 'pur_x', key: 'forged key', stage: 'won' }];
forged.data.tasks = [{ id: 'tsk_1', title: 'Fine' }, { id: 'tsk_1', title: 'Twice' }];
forged.data.writer = { '../../../users/x': {}, 'apps/other/fit': {}, 'apps/app_solo/fit': { fit_map: 'no' }, 'apps/app_solo/gaps': 'no' };
forged.data.dismissals = { ok: { reason: null, at: today }, bad: 'x' };
const f = await person();
const usersBefore = await store.kv().list('users/');
const forgedRun = await f.post('/restore', { backup: forged, dry_run: false });
const problems: string[] = forgedRun.data.problems;
check('a damaged file is restored record by record, each problem named', forgedRun.status === 200 && forgedRun.data.added.grants === 1 && forgedRun.data.added.tasks === 1 && forgedRun.data.added.awards === 0 && forgedRun.data.added.pursuits === 0 && problems.length >= 13, forgedRun.data);
check('problems are plain sentences', problems.some((text) => /^Grant 2 was left out/.test(text)) && problems.some((text) => /tax ID/.test(text)) && problems.some((text) => /"correspondence" is not a list/.test(text)) && problems.some((text) => /same id appears twice/.test(text)), problems);
const forgedGrants = await repo.getGrants(f.id);
check('user ids in the file are ignored and unsafe links dropped', forgedGrants[0].user_id === f.id && forgedGrants[0].url === '' && (await repo.getProfile(f.id))?.user_id === f.id && !(await repo.getProfile(b.id)) && (await repo.getGrants(b.id)).length === 0, forgedGrants[0]);
check('nothing is written outside the account', same(usersBefore, await store.kv().list('users/')));
check('the screens still open after a damaged restore', (await f.get('/today')).status === 200 && (await f.get('/opportunities')).status === 200);
for (const [body, why] of [[{}, 'nothing'], [{ backup: 'x' }, 'text'], [{ backup: { hello: 1 } }, 'another file'], [{ backup: { format: 'grantfinder-backup', version: 99, data: {} } }, 'a newer version'], [{ backup: { format: 'grantfinder-backup', version: 1, data: [] } }, 'no data']] as const) {
  const result = await f.post('/restore', body);
  check(`restore refuses ${why} in plain words`, result.status === 422 && /GrantFinder/.test(detail(result)), result.data);
}
let nested: Any = {};
for (let depth = 0; depth < 3000; depth++) nested = { nested };
check('a file nested thousands deep is refused, not a crash', (await f.post('/restore', { backup: { format: 'grantfinder-backup', version: 1, data: { tasks: [nested] } } })).status === 422);
const tooBig = await f.post('/restore', { backup: { format: 'grantfinder-backup', version: 1, data: { tasks: [{ title: 'x'.repeat(4_300_000) }] } } });
check('a restore over the limit says so', tooBig.status === 413 && /4\.3 MB/.test(detail(tooBig)) && /in parts/.test(detail(tooBig)), tooBig.data);
for (let n = 0; n < 3; n++) await life.saveNewRecord(f.id, 'correspondence', message({ body: 'x'.repeat(1_200_000) }));
await f.post('/projects', { name: 'Kept in a part' });
await life.saveNewRecord(f.id, 'awards', award({ notes: 'y'.repeat(600_000) }));
const over = await f.get('/backup');
check('a backup over the limit says so and names the parts', over.status === 413 && /setup, workspace, correspondence, writer/.test(detail(over)) && same(over.data.parts, ['setup', 'workspace', 'correspondence', 'writer']), over.data);
const parts = await person();
for (const part of over.data.parts) {
  const piece = await f.get(`/backup?part=${part}`);
  const back = await parts.post('/restore', { backup: piece.data, dry_run: false });
  check(`part "${part}" downloads and restores`, piece.status === 200 && back.status === 200 && same(back.data.problems, []), [piece.data?.counts, back.data]);
}
check('the parts add up to the whole', (await parts.get('/projects')).data.items.length === (await f.get('/projects')).data.items.length && (await life.listRecords(parts.id, 'correspondence')).length === 3 && (await life.listRecords(parts.id, 'awards')).length === 1);
check('an unknown part is refused', (await f.get('/backup?part=__proto__')).status === 422);

// ---------------------------------------------------------------------------
console.log('\n== Found in review');
{
  const t = await guest();
  const uid = (await api('GET', '/api/auth/me', { token: t })).data.id;
  const go = (method: string, path: string, json?: unknown) => api(method, path, { token: t, json });
  const A = '/api/awards';
  const screen = async () => {
    const view = (await go('GET', `${W}/today`)).data;
    return [...view.overdue, ...view.this_week, ...view.next_30_days, ...view.no_date] as Any[];
  };
  // Money still owed, reports still owed, replies never sent.
  const part = (await go('POST', A, { title: 'Two halves', funder: 'Half Fund', status: 'active', awarded_cents: 1_000_000, payments: [{ label: 'All', expected_cents: 1_000_000, expected_on: day(-3), received_cents: 400_050, received_on: day(-3) }] })).data;
  const rest = (await screen()).find((item) => item.kind === 'payment');
  check('a payment that arrived in part stays on Today with what is still to come', rest?.title.startsWith('$5,999.50 still to come') && /\$4,000\.50 of \$10,000 has arrived/.test(rest.reason) && rest.days_left === -3, rest);
  await go('PUT', `${A}/${part.id}/payments/${part.payments[0].id}`, { received_cents: 1_000_000 });
  check('and leaves once the rest is in', !(await screen()).some((item) => item.kind === 'payment'));
  const ended = (await go('POST', A, { title: 'Cut short', funder: 'Gone Fund', status: 'terminated', awarded_cents: 500_000, payments: [{ label: 'x', expected_cents: 500_000, expected_on: day(-10) }], reports: [{ kind: 'final', title: 'Last report', due_date: day(5) }] })).data;
  check('an award that ended early still owes its report, and is owed no money', ended.totals.overdue_cents === 0 && (await screen()).some((item) => item.title === 'Last report: Cut short') && !(await screen()).some((item) => item.kind === 'payment'));
  const asked = (await go('POST', '/api/correspondence', { funder: 'Half Fund', subject: 'Budget', body: 'Please send the final budget.', response_due: day(3) })).data;
  const reply = (await go('POST', '/api/correspondence', { direction: 'outgoing', funder: 'Half Fund', subject: 'Re: Budget', body: 'Started, never sent', reply_to_id: asked.id })).data;
  await go('PUT', `/api/correspondence/${reply.id}`, { status: 'closed' });
  check('a reply closed without being sent does not answer the message', (await screen()).some((item) => item.id === `message:${asked.id}`));
  await go('PUT', `/api/correspondence/${reply.id}`, { status: 'triaged' });
  await go('POST', `/api/correspondence/${reply.id}/sent`, { sent_on: today });
  check('once it is sent, the message is answered', !(await screen()).some((item) => item.id === `message:${asked.id}`));

  // A funder that moves its date.
  await repo.saveGrants(uid, [grant('moved', uid, { deadline: day(40) })]);
  const pursuit = (await go('POST', `${W}/pursuits`, { grant_id: 'moved', stage: 'preparing' })).data;
  const due = async (deadline: string) => {
    await repo.saveGrants(uid, [grant('moved', uid, { deadline })]);
    return (await screen()).find((item) => item.id === `deadline:${pursuit.id}`);
  };
  const earlier = await due(day(6));
  check('a deadline the funder moved up is due on the new date, and says so', earlier?.due_date === day(6) && earlier.reason.includes(day(40)), earlier);
  await go('PUT', `${W}/pursuits/${pursuit.id}`, { cycle: day(10) });
  const later = await due(day(24));
  check('one that moved back keeps the date and names the other', later?.due_date === day(10) && later.reason.includes(day(24)), later);
  check('the next yearly round is not a moved date', (await due(day(375)))?.reason.includes('grant list now says') === false);

  // Funding tied to an award that brings nothing.
  const lost = (await go('POST', A, { title: 'Turned down', funder: 'No Fund', status: 'declined', requested_cents: 500_000 })).data;
  const gym = (await go('POST', `${W}/projects`, { name: 'Gym', total_cost_cents: 1_000_000, committed: [{ source: 'No Fund', amount_cents: 500_000, status: 'committed', counts_as_match: true, award_id: lost.id }] })).data;
  check('a funding line tied to a declined award is not funding or match, and says why', gym.committed_cents === 0 && gym.match_available_cents === 0 && gym.gap_cents === 1_000_000 && /was declined/.test(gym.warnings[0]), gym);
  const clicks = await Promise.all([1, 2, 3].map(() => go('POST', `${W}/projects`, { name: 'Clicked thrice', committed: [{ source: 'Gala', amount_cents: 5 }] })));
  check('three clicks at once make one project', new Set(clicks.map((r) => r.data.id)).size === 1);

  // New Year's Eve in Texas is already January in UTC.
  check('a timestamp belongs to the day it was in Texas', deadlines.dayOf('2031-01-01T03:30:00.000Z') === '2030-12-31' && deadlines.dayOf('2028-03-01T05:59:00Z') === '2028-02-29' && deadlines.dayOf('2030-12-31') === '2030-12-31');

  // A backup somebody edited.
  const back = async (data: Any, who = go) => who('POST', `${W}/restore`, { backup: { format: 'grantfinder-backup', version: 1, data }, dry_run: false });
  const awd = (id: string, fields: Any) => ({ id, title: `Edited ${id}`, funder: 'F', status: 'active', ...fields });
  const mail = (id: string, fields: Any) => ({ id, direction: 'incoming', status: 'new', funder: 'F', subject: `Edited ${id}`, body: 'b', ...fields });
  const damaged = await back({
    awards: [
      awd('w1', { conditions: [{}] }), awd('w2', { reports: [{ id: 'r' }] }), awd('w3', { expenses: [{ id: 'e', spent_on: today, description: 'x', amount_cents: -500, fund: 'grant', reconciled: true }] }),
      awd('w4', { awarded_cents: -5 }), awd('w5', { status: 'pending', payments: [{ id: 'p', label: 'x', expected_cents: 5, received_cents: 7 }] }), awd('w6', { notes: 'EIN 12-3456789' }),
      awd('w7', { payments: [{ id: 'p', label: 'x', expected_cents: 5 }, { id: 'p', label: 'x', expected_cents: 5 }] }), awd('w8', { amendments: [{ id: 'a', description: 'x', status: 'requested', changes: { budget: [{}] } }] }),
    ],
    correspondence: [
      mail('m1', { items: [{}] }), mail('m2', { attachments: [{}] }), mail('m3', { drafts: [{ id: 'd', origin: 'ai', body: 'x', claims: [{}] }] }),
      mail('m4', { status: 'approved', drafts: [{ id: 'd', origin: 'ai', body: 'We will match $5,000.', claims: [], approved_at: '2030-01-01T00:00:00Z' }] }),
    ],
  });
  check('damaged awards and messages are left out one by one, with the reason', damaged.data.added.awards === 0 && damaged.data.added.correspondence === 1 && damaged.data.problems.length === 11, damaged.data);
  check('an approval in the file does not cover a promise nobody confirmed', (await go('GET', '/api/correspondence/m4')).data.status === 'draft' && (await go('POST', '/api/correspondence/m4/sent', { sent_on: today })).status === 409);
  check('every screen still opens', (await Promise.all([`${W}/today`, `${W}/projects`, `${W}/backup`, A, '/api/correspondence'].map((path) => go('GET', path)))).every((r) => r.status === 200));

  const target = await person();
  await target.post('/applicants', { name: 'St. Example Parish', kind: 'parish' });
  const old = { applicants: [{ id: 'apl_old', name: 'ST. EXAMPLE PARISH', kind: 'parish' }], projects: [{ id: 'prj_old', name: 'Roof', applicant_id: 'apl_old' }] };
  await target.post('/restore', { backup: { format: 'grantfinder-backup', version: 1, data: old }, dry_run: false });
  const people = (await target.get('/applicants')).data.items;
  check('an applicant you already have is not added twice, and what points at it follows', people.length === 1 && (await target.get('/projects')).data.items[0].applicant_id === people[0].id, people);
}

// ---------------------------------------------------------------------------
console.log('\n== A whole year at a parish school, every number worked out by hand');
{
  const pinned = process.env.GRANTFINDER_TODAY!;
  const at = (iso: string) => { process.env.GRANTFINDER_TODAY = iso; };
  const t = await guest();
  const uid = (await api('GET', '/api/auth/me', { token: t })).data.id;
  const ok = async (method: string, path: string, json?: unknown): Promise<Any> => {
    const r = await api(method, path, { token: t, json });
    if (r.status !== 200) check(`${method} ${path} works`, false, r.data);
    return r.data;
  };
  const A = '/api/awards';
  const C = '/api/correspondence';
  const cash = async () => { const m = (await ok('GET', `${W}/today`)).money; return [m.requested_pending_cents, m.awarded_cents, m.received_cents, m.spent_cents, m.restricted_remaining_cents]; };
  const list = async () => { const v = await ok('GET', `${W}/today`); return [...v.overdue, ...v.this_week, ...v.next_30_days, ...v.no_date].map((i: Any) => `${i.kind} ${i.days_left} ${i.title}`) as string[]; };

  at('2031-01-06');
  await profileFor(uid, { organization_name: 'St. Example Parish' });
  const roof = await ok('POST', `${W}/projects`, { name: 'Gym roof', total_cost_cents: 8_000_000, committed: [{ source: 'Parish reserve', amount_cents: 2_000_000, status: 'committed', counts_as_match: true }, { source: 'Gala', amount_cents: 500_000, status: 'requested' }] });
  const lab = await ok('POST', `${W}/projects`, { name: 'Reading lab', total_cost_cents: 3_000_010 });
  const start = async (name: string, deadline: string, project: string, cents: number) => {
    const { grant_id } = await ok('POST', `${W}/opportunities`, { grant_name: name, funder: `${name} Fund`, deadline });
    return ok('POST', `${W}/pursuits`, { grant_id, project_id: project, applicant_id: 'profile_school', stage: 'preparing', requested_cents: cents });
  };
  const pa = await start('Alpha', '2031-02-15', roof.id, 4_000_000);
  const pb = await start('Bravo', '2031-02-28', roof.id, 2_500_050);
  const pc = await start('Charlie', 'Annual: March 1', lab.id, 1_500_010);
  const pd = await start('Delta', 'Rolling', lab.id, 500_000);
  at('2031-02-10');
  let seen = await list();
  check('February: three deadlines, at 5, 18 and 19 days', ['deadline 5 Application due: Alpha', 'deadline 18 Application due: Bravo', 'deadline 19 Application due: Charlie'].every((line) => seen.some((item) => item.startsWith(line))) && seen.filter((item) => item.startsWith('deadline')).length === 3, seen);
  check('asking is not money', same(await cash(), [0, 0, 0, 0, 0]));
  at('2031-03-02');
  for (const [p, on] of [[pa, '2031-02-12'], [pb, '2031-02-12'], [pc, '2031-02-28'], [pd, '2031-03-01']] as const) await ok('PUT', `${W}/pursuits/${p.id}`, { stage: 'submitted', submitted_on: on });
  check('March: $85,000.60 asked for, nothing awarded', same(await cash(), [8_500_060, 0, 0, 0, 0]), await cash());

  at('2031-04-02');
  await ok('PUT', `${W}/pursuits/${pb.id}`, { stage: 'declined', reason: 'Too many applicants', decision_on: '2031-04-01' });
  const letter = { decision_on: '2031-04-01', status: 'active' };
  let a = await ok('POST', A, { ...letter, title: 'Alpha grant', funder: 'Alpha Fund', pursuit_id: pa.id, project_id: roof.id, requested_cents: 4_000_000, awarded_cents: 3_500_000, match_required_cents: 1_000_000, term_start: '2031-04-01', term_end: '2032-03-31', status: 'conditional', conditions: [{ text: 'Name a contact' }], budget: [{ category: 'Materials', approved_cents: 2_500_000 }, { category: 'Labor', approved_cents: 1_000_000 }], payments: [{ label: 'First', expected_cents: 2_000_000, expected_on: '2031-04-15' }, { label: 'Second', expected_cents: 1_500_000, expected_on: '2031-09-01' }], reports: [{ kind: 'progress', title: 'Progress', due_date: '2031-10-01' }, { kind: 'final', title: 'Final', due_date: '2032-04-30' }] });
  let c = await ok('POST', A, { ...letter, title: 'Charlie grant', funder: 'Charlie Fund', pursuit_id: pc.id, project_id: lab.id, awarded_cents: 1_500_010, term_start: '2031-05-01', term_end: '2031-11-30', budget: [{ category: 'Books', approved_cents: 1_500_010 }], payments: [{ label: 'All', expected_cents: 1_500_010, expected_on: '2031-05-01' }], reports: [{ kind: 'final', title: 'Final', due_date: '2031-12-15' }], renewal_on: '2032-01-05' });
  for (const p of [pa, pc]) await ok('PUT', `${W}/pursuits/${p.id}`, { stage: 'awarded', decision_on: '2031-04-01' });
  check('April: $5,000 still asked for, $50,000.10 awarded, none of it here', same(await cash(), [500_000, 5_000_010, 0, 0, 5_000_010]), await cash());
  const project = async (id: string) => (await ok('GET', `${W}/projects`)).items.find((item: Any) => item.id === id);
  await ok('PUT', `${W}/projects/${roof.id}`, { committed: [...(await project(roof.id)).committed, { source: 'Alpha Fund', amount_cents: 3_500_000, status: 'committed' }] });
  let view = await project(roof.id);
  check('the roof needs $25,000 more, the award counted once', view.committed_cents === 2_000_000 && view.awarded_cents === 3_500_000 && view.gap_cents === 2_500_000 && view.requested_cents === 500_000 && view.match_available_cents === 2_000_000, view);
  check('the lab needs $15,000 more', (await project(lab.id)).gap_cents === 1_500_000);

  a = await ok('PUT', `${A}/${a.id}`, { status: 'active', conditions: [{ ...a.conditions[0], met: true }] });
  at('2031-04-20');
  a = await ok('PUT', `${A}/${a.id}/payments/${a.payments[0].id}`, { received_cents: 1_200_050, received_on: '2031-04-15' });
  seen = await list();
  check('a short first installment: $7,999.50 is five days late', a.totals.overdue_cents === 799_950 && seen.some((item) => item.startsWith('payment -5 $7,999.50 still to come')), seen);
  const mailed = await ok('POST', C, { funder: 'Alpha Fund', subject: 'Your request', body: 'Please confirm the new budget by May 2, 2031.', message_date: '2031-04-20', response_due: '2031-05-02', award_id: a.id });
  check('the letter is on Today at 12 days', (await list()).some((item) => item === 'response 12 Reply to Alpha Fund: Your request'));
  const drafted = await ok('POST', `${C}/${mailed.id}/drafts`, { body: 'The new budget is $38,000. We will send the signed form.' });
  check('the promise in the reply waits for a person', (await api('POST', `${C}/${mailed.id}/drafts/${drafted.drafts[0].id}/approve`, { token: t, json: {} })).status === 409);
  await ok('PUT', `${C}/${mailed.id}/drafts/${drafted.drafts[0].id}/claims/${drafted.drafts[0].claims[0].id}`, { confirmed: true });
  await ok('POST', `${C}/${mailed.id}/drafts/${drafted.drafts[0].id}/approve`, {});
  await ok('POST', `${C}/${mailed.id}/sent`, { sent_on: '2031-04-20' });
  check('answered, it leaves Today', !(await list()).some((item) => item.startsWith('response')));

  at('2031-08-01');
  a = await ok('PUT', `${A}/${a.id}/payments/${a.payments[0].id}`, { received_cents: 2_000_000, received_on: '2031-04-25' });
  c = await ok('PUT', `${A}/${c.id}/payments/${c.payments[0].id}`, { received_cents: 1_500_010, received_on: '2031-05-01' });
  const spend = (award: Any, line: number, cents: number, on: string, fund = 'grant') => ok('POST', `${A}/${award.id}/expenses`, { spent_on: on, description: `Receipt ${cents}`, amount_cents: cents, fund, budget_line_id: fund === 'grant' ? award.budget[line].id : null, reconciled: true });
  await spend(a, 0, 1_825_025, '2031-06-01');
  await spend(a, 1, 400_075, '2031-06-15');
  await spend(a, 0, 1_000_000, '2031-06-20', 'match');
  c = await spend(c, 0, 1_500_010, '2031-07-01');
  a = await ok('POST', `${A}/${a.id}/amendments`, { requested_on: '2031-07-01', description: 'Add $3,000 and three months', changes: { awarded_cents: 3_800_000, term_end: '2032-06-30', budget: [{ category: 'Materials', approved_cents: 2_800_000 }, { category: 'Labor', approved_cents: 1_000_000 }] } });
  a = await ok('PUT', `${A}/${a.id}/amendments/${a.amendments[0].id}`, { status: 'approved', decided_on: '2031-08-01' });
  check('August: $53,000.10 awarded, $35,000.10 in, $37,251.10 out, $15,749 left', same(await cash(), [500_000, 5_300_010, 3_500_010, 3_725_110, 1_574_900]), await cash());
  check('Alpha: $15,749 left, $2,251 ahead of its cash, match met, lines $9,749.75 and $5,999.25 under', a.totals.remaining_cents === 1_574_900 && a.totals.cash_on_hand_cents === -225_100 && a.totals.match_recorded_cents === 1_000_000 && same(a.totals.by_line.map((line: Any) => line.variance_cents), [974_975, 599_925]) && a.term_end === '2032-06-30', a.totals);
  view = await project(roof.id);
  check('the amended award is still counted once: $22,000 to go', view.awarded_cents === 3_800_000 && view.committed_cents === 2_000_000 && view.gap_cents === 2_200_000, view);

  at('2031-10-01');
  a = await ok('PUT', `${A}/${a.id}/payments/${a.payments[1].id}`, { expected_cents: 1_800_000, received_cents: 1_800_000, received_on: '2031-09-02' });
  await spend(a, 0, 974_975, '2031-09-10');
  a = await spend(a, 1, 599_925, '2031-09-20');
  check('Alpha is spent to the cent', a.totals.received_cents === 3_800_000 && a.totals.spent_cents === 3_800_000 && a.totals.remaining_cents === 0 && a.totals.cash_on_hand_cents === 0 && a.totals.by_line.every((line: Any) => line.variance_cents === 0) && same(a.totals.warnings, []), a.totals);
  check('the progress report is due today', (await list()).includes('report 0 Progress: Alpha grant'));
  await ok('POST', `${A}/${a.id}/reports/${a.reports[0].id}/submitted`, { submitted_on: '2031-10-01', receipt: 'R-1' });

  at('2031-12-20');
  check('Charlie cannot close with its report outstanding', (await api('POST', `${A}/${c.id}/close`, { token: t, json: { closed_on: '2031-12-20' } })).status === 409 && (await list()).includes('report -5 Final: Charlie grant'));
  await ok('POST', `${A}/${c.id}/reports/${c.reports[0].id}/submitted`, { submitted_on: '2031-12-20' });
  await ok('POST', `${A}/${c.id}/close`, { closed_on: '2031-12-20' });
  check('its renewal is 16 days out', (await list()).includes('renewal 16 Renewal: Charlie grant'));
  await ok('POST', `${A}/${c.id}/renew`);
  const again = await ok('POST', `${W}/pursuits`, { grant_id: pc.grant_id, project_id: lab.id, applicant_id: 'profile_school', stage: 'selected' });
  check('next year is its own pursuit', again.id !== pc.id && again.cycle === '2032');
  at('2031-12-31');
  const eve = await list();
  at('2032-01-01');
  check('nothing is overdue on New Year\'s Day, and nothing appeared or vanished overnight', (await ok('GET', `${W}/today`)).overdue.length === 0 && same(eve.map((item) => item.replace(/ -?\d+ /, ' ')), (await list()).map((item) => item.replace(/ -?\d+ /, ' '))), [eve, await list()]);
  at('2032-02-01');
  check('March 1 is 29 days from February 1 in a leap year', (await list()).some((item) => item.startsWith('deadline 29 Application due: Charlie')), await list());
  const final = [500_000, 5_300_010, 5_300_010, 5_300_010, 0];
  check('the year: $53,000.10 awarded, received and spent, $5,000 still asked for', same(await cash(), final), await cash());
  check('stages: one each selected, submitted and declined, two awarded', same((await ok('GET', `${W}/today`)).stages, [{ stage: 'selected', count: 1 }, { stage: 'submitted', count: 1 }, { stage: 'awarded', count: 2 }, { stage: 'declined', count: 1 }]));

  const backup = await ok('GET', `${W}/backup`);
  const next = await person();
  const first = await next.post('/restore', { backup, dry_run: false });
  const second = await next.post('/restore', { backup, dry_run: false });
  const sum = (counts: Record<string, number>) => Object.values(counts).reduce((total, count) => total + count, 0);
  check('the year restores whole, and a second restore adds nothing', same(first.data.problems, []) && first.data.added.awards === 3 && first.data.added.pursuits === 5 && sum(second.data.added) === 0, [first.data, second.data]);
  const [mine, theirs] = await Promise.all([ok('GET', `${W}/today`), next.get('/today')]);
  check('Today and Projects read the same after it', same(mine.money, theirs.data.money) && same(mine.this_week, theirs.data.this_week) && same(mine.next_30_days, theirs.data.next_30_days) && same((await ok('GET', `${W}/projects`)).items, (await next.get('/projects')).data.items));
  check('restoring into the account it came from adds nothing', sum((await ok('POST', `${W}/restore`, { backup, dry_run: false })).added) === 0);
  process.env.GRANTFINDER_TODAY = pinned;
}

// ---------------------------------------------------------------------------
console.log('\n== Logs');
check('every kind of change is logged', ['applicant_created', 'applicant_updated', 'applicant_deleted', 'project_created', 'project_updated', 'project_deleted', 'pursuit_created', 'pursuit_updated', 'task_created', 'task_updated', 'task_deleted', 'opportunity_added', 'opportunity_dismissed', 'opportunity_undismissed', 'backup_made', 'restore_checked', 'restore_done'].every((event) => logged.some((line) => line.includes(`"event":"${event}"`))));
check('logs hold ids and counts, never what people typed', !/Too small for the work|Too much work|Diocesan letter|Call the program officer|Send the budget|Newer work|Many applicants/.test(logged.filter((line) => !line.includes('"event":"request')).join('\n')));

finish();
