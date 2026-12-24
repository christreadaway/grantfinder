/**
 * Who grants are checked for: St. Theresa (built in) and everyone else (asked first).
 *   cd ~/grantfinder/frontend && npx tsx ../tests/engine/organization.test.mts
 */
import { readFileSync } from 'node:fs';

import { api, check, finish, guest, saveKey, setupEnv, startMock } from './helpers.mts';

setupEnv('organization');
const mock = await startMock();
const { isStTheresa, adviceFor } = await import('../../frontend/src/server/lifecycle/stTheresa.ts');
const preset = await import('../../frontend/src/server/data/st_theresa.ts');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const read = (name: string): Any => JSON.parse(readFileSync(new URL(`../../frontend/src/server/data/${name}`, import.meta.url), 'utf8'));
const O = '/api/workspace/organization';
const LIST = '/api/workspace/opportunities';
const person = async () => {
  const token = await guest();
  return {
    token,
    get: (path: string) => api('GET', path, { token }),
    post: (path: string, json: unknown = {}) => api('POST', path, { token, json }),
    put: (path: string, json: unknown) => api('PUT', path, { token, json }),
  };
};
const applicants = async (who: Awaited<ReturnType<typeof person>>): Promise<Any[]> => (await who.get('/api/workspace/applicants')).data.items;

// --- The judgments themselves ----------------------------------------------------------
const seed = read('seed_grants.json');
const advice: Any[] = read('st_theresa_grants.json');
const seedNames = new Set([...seed.grants.map((g: Any) => g.grant_name), ...seed.foundations.map((f: Any) => f.foundation_name)]);
check('every judgment is about a grant in the starter database', advice.every((a) => seedNames.has(a.grant_name)), advice.filter((a) => !seedNames.has(a.grant_name)).map((a) => a.grant_name));
check('no grant is judged twice', new Set(advice.map((a) => `${a.grant_name}|${a.funder}`)).size === advice.length);
check('levels, applicants and effort are known words', advice.every((a) => ['strong', 'possible', 'unlikely', 'no'].includes(a.level) && ['school', 'parish', 'teachers', 'families', 'diocese'].includes(a.for) && ['low', 'medium', 'high'].includes(a.effort)));
check('every judgment says why, and one worth pursuing says how to start', advice.every((a) => a.why.length > 20 && (a.level === 'strong' || a.level === 'possible' ? a.idea && a.first_step : a.idea === null)));
check('an idea is an option, never a claimed need', advice.every((a) => !a.idea || /^If /.test(a.idea)), advice.filter((a) => a.idea && !/^If /.test(a.idea)).map((a) => a.idea));
const text = JSON.stringify([advice, preset.PROFILE, preset.APPLICANTS]);
check('no emails, phone numbers or tax IDs', !/[\w.]+@[\w.]+\.\w+|\(\d{3}\)\s*\d{3}|\b\d{3}-\d{3}-\d{4}\b|\b\d{2}-\d{7}\b/.test(text));
check('the built-in facts leave people and needs out', !('pastor_name' in preset.PROFILE) && !('principal_name' in preset.PROFILE) && !('facility_needs' in preset.PROFILE) && !('program_needs' in preset.PROFILE));

const at = (organization_name: string, city = 'Austin', state = 'TX') => isStTheresa({ organization_name, city, state });
check('St. Theresa is recognized however it is typed', at('St. Theresa Catholic Church and School') && at('Saint Theresa School', 'austin ', 'Texas') && at("St Theresa's Catholic School"));
check('a different St. Theresa is not', !at('St. Theresa Catholic School', 'Houston') && !at('St. Theresa Catholic School', 'Austin', 'MN') && !at('St. Teresa Catholic School') && !at('St. Example') && !isStTheresa(null));
check('a grant checked since the judgment is marked', adviceFor({ ...seed.grants[0], last_verified: '2027-02-01' })?.outdated === true && adviceFor(seed.grants[0])?.outdated === false);
check('a grant added by hand has no judgment', adviceFor({ grant_name: 'Something new', funder: 'Someone' } as Any) === null);

// --- A new person ----------------------------------------------------------------------
const chris = await person();
let r = await chris.get(O);
check('nothing is known about a new person', r.status === 200 && !r.data.ready && r.data.missing.length === 5 && r.data.kind === null, r.data);
r = await chris.get(LIST);
check('the grant list says it can not check anything yet', r.data.organization.ready === false, r.data.organization);
r = await chris.get('/api/workspace/today');
check('Today asks about the organization first', r.data.setup[0].href === '/organization' && !r.data.setup[0].done, r.data.setup);

// --- St. Theresa -----------------------------------------------------------------------
r = await chris.post(`${O}/st-theresa`, { tax_confirmed: 'yes' });
check('tax_confirmed must be true or false', r.status === 422, r);
r = await chris.post(`${O}/st-theresa`, {});
check('one click fills in everything but the tax status', r.status === 200 && r.data.ready && r.data.st_theresa && !r.data.missing.length && r.data.tax_known === false, r.data);
let who = await applicants(chris);
check('the parish and the school can both apply', who.length === 2 && who.every((a) => a.county === 'Travis' && a.state === 'TX' && a.city === 'Austin' && a.diocese === 'Diocese of Austin' && !a.derived), who);
check('they go by their own names', who.map((a) => a.name).sort().join() === 'St. Theresa Catholic Church,St. Theresa Catholic School', who.map((a) => a.name));
check('tax status is not assumed', who.every((a) => a.tax_status === 'unknown' && !a.tax_status_basis), who);
const loose = (await chris.get(LIST)).data;
check('the starter grants came with it', loose.rows.length > 90 && loose.rows.every((row: Any) => row.advice), loose.rows.filter((row: Any) => !row.advice).map((row: Any) => row.grant_name));
check('grants that need the tax status wait for it', loose.rows.some((row: Any) => row.lane === 'verify' && row.decision.rules.some((rule: Any) => rule.rule === 'tax_status' && rule.outcome === 'unknown')));

r = await chris.post(`${O}/st-theresa`, { tax_confirmed: true });
who = await applicants(chris);
check('confirming the ruling records how it is known', r.data.tax_known && who.length === 2 && who.every((a) => a.tax_status === '501c3_group_exemption' && /Confirmed at setup/.test(a.tax_status_basis)), who);
const list = (await chris.get(LIST)).data;
check('confirming it moves grants out of Verify first', list.counts.verify < loose.counts.verify && list.counts.pursue > loose.counts.pursue, [loose.counts, list.counts]);
check('setting up twice adds nothing twice', list.rows.length === loose.rows.length);
const strong = list.rows.filter((row: Any) => row.advice.level === 'strong');
check('no grant recommended first is ruled out by the rules', strong.length >= 5 && strong.every((row: Any) => row.lane !== 'not_eligible'), strong.map((row: Any) => [row.grant_name, row.lane]));
const ruledOut = list.rows.filter((row: Any) => row.lane === 'not_eligible' && ['strong', 'possible'].includes(row.advice.level));
check('no grant worth a look is ruled out by the rules', ruledOut.length === 0, ruledOut.map((row: Any) => row.grant_name));
check('a grant judged wrong for St. Theresa says to skip it', list.rows.filter((row: Any) => row.advice.level === 'no' && row.lane !== 'not_eligible').every((row: Any) => row.next_action.startsWith('Skip it')));
const lane = list.rows.filter((row: Any) => row.lane === 'pursue').map((row: Any) => ['strong', 'possible', 'unlikely', 'no'].indexOf(row.advice.level));
check('each tab opens with the best suited', lane.every((rank: number, i: number) => !i || rank >= lane[i - 1]), lane);
check('the judgment never carries a score', list.rows.every((row: Any) => row.fit === null && !('score' in row.advice)));

// Someone's own edits stay.
const school = who.find((a) => a.kind === 'school');
r = await chris.put(`/api/workspace/applicants/${school.id}`, { name: 'St. Theresa School, Inc.', county: 'Williamson', version: school.version });
check('they rename the school', r.status === 200, r);
const mine = (await chris.get('/api/profile')).data;
r = await chris.put('/api/profile', { ...mine, student_count: 400 });
check('they correct the number of students', r.status === 200, r);
await chris.post(`${O}/st-theresa`, { tax_confirmed: true });
who = await applicants(chris);
check('running it again keeps what the person changed', who.some((a) => a.name === 'St. Theresa School, Inc.' && a.county === 'Williamson') && (await chris.get('/api/profile')).data.student_count === 400, [who.map((a) => [a.name, a.county]), (await chris.get('/api/profile')).data]);

// --- St. Theresa, already typed in by hand with facts missing ---------------------------
const typed = await person();
await typed.put('/api/profile', { organization_name: 'St Theresa Catholic School', organization_type: 'both', city: 'Austin', state: 'Texas' });
r = await typed.get(O);
check('a hand-typed St. Theresa is recognized, with what is missing', r.data.st_theresa && r.data.missing.join() === 'county,diocese' && r.data.ready, r.data);
r = await typed.post(`${O}/st-theresa`, {});
check('and filled in without renaming it', !r.data.missing.length && r.data.name === 'St Theresa Catholic School', r.data);

// --- Anyone else -----------------------------------------------------------------------
const other = await person();
const full = { name: '[Parish Name]', kind: 'both', city: 'Houston', state: 'Texas', county: 'Harris County', diocese: 'Archdiocese of Galveston-Houston', student_count: 220, tax_status: 'unknown', needs: ['Teacher training'] };
for (const field of ['name', 'kind', 'city', 'state', 'county', 'diocese'] as const) {
  const { [field]: _gone, ...rest } = full;
  void _gone;
  r = await other.post(O, rest);
  check(`${field} is asked for before anything is checked`, r.status === 422 && String(r.data.detail).includes(field), r);
}
check('and nothing was saved', !(await other.get(O)).data.ready && (await other.get(LIST)).data.rows.length === 0);
r = await other.post(O, { ...full, county: 'Haris' });
check('a misspelled Texas county is caught', r.status === 422 && /county/.test(r.data.detail), r);
r = await other.post(O, { ...full, state: 'Texico' });
check('a state must be real', r.status === 422 && /state/.test(r.data.detail), r);
r = await other.post(O, { ...full, tax_status: 'yes' });
check('a tax status must be one of the choices', r.status === 422, r);
r = await other.post(O, { ...full, student_count: -4 });
check('a number of students can not be negative', r.status === 422, r);
r = await other.post(O, full);
check('the answers are saved', r.status === 200 && r.data.ready && !r.data.missing.length && !r.data.st_theresa && r.data.state === 'TX' && !r.data.tax_known, r.data);
const houston = (await other.get(LIST)).data;
check('nobody else sees St. Theresa judgments', houston.rows.length > 90 && houston.rows.every((row: Any) => row.advice === null));
const laneOf = (view: Any, name: RegExp) => view.rows.find((row: Any) => name.test(row.grant_name))?.lane;
check('the same grant lands differently for each', laneOf(houston, /^Burkitt Foundation/) !== 'not_eligible' && laneOf(list, /^Burkitt Foundation/) === 'not_eligible', [laneOf(houston, /^Burkitt/), laneOf(list, /^Burkitt/)]);
check('an Austin-only grant is ruled out in Houston', laneOf(houston, /^Advancing Our Mission/) === 'not_eligible', laneOf(houston, /^Advancing/));
const profile = (await other.get('/api/profile')).data;
check('what they need is kept for matching', profile.program_needs.includes('Teacher training') && profile.student_count === 220 && profile.has_school === true, profile);
r = await other.post(`${O}/st-theresa`, {});
check('another organization is never turned into St. Theresa', r.status === 409 && (await other.get(O)).data.name === '[Parish Name]', r);

r = await other.post(O, { ...full, kind: 'school', name: '[School Name]', county: 'Harris', tax_status: '501c3_own' });
who = await applicants(other);
check('answering again updates it', r.data.kind === 'school' && r.data.tax_known && who.length === 1 && who[0].name === '[School Name]' && who.some((a) => a.kind === 'school' && a.tax_status === '501c3_own'), [r.data, who]);

const school2 = await person();
r = await school2.post(O, { ...full, kind: 'school', name: '[School Name]' });
who = await applicants(school2);
check('a school on its own is one applicant', who.length === 1 && who[0].kind === 'school' && who[0].county === 'Harris County', who);

// --- Matching asks too -----------------------------------------------------------------
const bare = await person();
await saveKey(bare.token);
r = await bare.put('/api/profile', { organization_name: '[Parish Name]', organization_type: 'parish', city: '', state: '' });
check('a profile can start with just a name', r.status === 200, r);
await bare.post('/api/discovery/seed');
r = await bare.post('/api/processing/match-grants');
check('matching asks for the place first', r.status === 422 && /city and state/.test(r.data.detail), r);

check('signing in is required', (await api('GET', O)).status === 401 && (await api('POST', `${O}/st-theresa`, { json: {} })).status === 401);
mock.stop();
finish();
