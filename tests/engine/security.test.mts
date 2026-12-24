/**
 * Security regressions from the review: DNS rebinding, private address
 * ranges, zip bombs, CSV formulas, API keys in logs and errors; what logs and
 * debug reports may say; and, for every route the router lists, sign-in and
 * other people's ids.
 *
 *   cd ~/grantfinder/frontend && npx tsx ../tests/engine/security.test.mts
 */
import dnsCallback from 'node:dns';
import dnsPromises from 'node:dns/promises';
import zlib from 'node:zlib';

import { api, check, finish, guest, saveKey, setupEnv, startMock } from './helpers.mts';

setupEnv('security');
delete process.env.GRANTFINDER_ALLOW_LOCAL_FETCH; // real SSRF protection for this suite
const mock = await startMock();
const { checkUrl, fetchPage } = await import('../../frontend/src/server/net.ts');
const { saveMatchResults } = await import('../../frontend/src/server/repo.ts');

// --- 1. DNS rebinding: public address at check time, loopback at connect time
const realPromiseLookup = dnsPromises.lookup;
const realCallbackLookup = dnsCallback.lookup;
(dnsPromises as unknown as { lookup: unknown }).lookup = async (host: string, options: unknown) =>
  host === 'rebind.example' ? [{ address: '93.184.216.34', family: 4 }] : (realPromiseLookup as (h: string, o: unknown) => unknown)(host, options);
(dnsCallback as unknown as { lookup: unknown }).lookup = (host: string, options: unknown, callback: (e: Error | null, a: unknown, f?: number) => void) => {
  if (host === 'rebind.example') {
    const list = [{ address: '127.0.0.1', family: 4 }];
    return (options as { all?: boolean })?.all ? callback(null, list) : callback(null, '127.0.0.1', 4);
  }
  return (realCallbackLookup as unknown as (h: string, o: unknown, c: unknown) => void)(host, options, callback);
};
const rebound = await fetchPage(`http://rebind.example:${new URL(mock.url).port}/v1/models`);
check('DNS rebinding to 127.0.0.1 is blocked at connect time', !rebound.ok && /private or local/i.test(rebound.error || ''), rebound);
(dnsPromises as unknown as { lookup: unknown }).lookup = realPromiseLookup;
(dnsCallback as unknown as { lookup: unknown }).lookup = realCallbackLookup;

// --- 2. Private / reserved ranges, including IPv6 forms that embed IPv4
for (const url of [
  'http://198.18.0.1/', 'http://224.0.0.1/', 'http://240.0.0.1/', 'http://255.255.255.255/',
  'http://[fec0::1]/', 'http://[2002:7f00:1::]/', 'http://[64:ff9b::7f00:1]/', 'http://[::7f00:1]/',
  'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/', 'http://10.1.2.3/', 'http://localhost/',
  'http://[64:ff9b:1::7f00:1]/', 'http://[::ffff:0:7f00:1]/', 'http://[2001::1]/', 'http://[2001:db8::1]/', 'http://192.88.99.1/', 'http://2130706433/', 'http://0x7f.1/',
]) {
  const result = await checkUrl(url);
  check(`blocked: ${url}`, !result.ok, result);
}
check('a public IP literal is allowed', (await checkUrl('http://8.8.8.8/')).ok);

// --- 3. Malformed API keys are refused before they are stored
const token = await guest();
const spaced = await api('POST', '/api/auth/api-key', { token, json: { api_key: 'sk-ant-api03-abc\ndef-123' } });
check('key with a line break -> 400 hidden characters', spaced.status === 400 && /hidden characters/.test(spaced.data.detail), spaced.data);
const zeroWidth = await api('POST', '/api/auth/api-key', { token, json: { api_key: 'sk-ant-api03-abc​def-123' } });
check('key with a zero-width space -> 400', zeroWidth.status === 400, zeroWidth.data);
await saveKey(token);

// --- 4. Keys never reach a log line
const captured: string[] = [];
const realLog = console.log;
process.env.GRANTFINDER_LOG_STDOUT = '1';
console.log = (line: unknown) => captured.push(String(line));
const { logger } = await import('../../frontend/src/server/log.ts');
logger.info('test_event', { detail: 'header was sk-ant-api03-SECRETSECRETSECRET-xyz', note: 'sk-ant-api03-SECRETSECRETSECRET-xyz' });
console.log = realLog;
process.env.GRANTFINDER_LOG_STDOUT = '0';
check('log lines redact API keys', captured.some((line) => line.includes('sk-ant-[redacted]')) && !captured.some((line) => line.includes('SECRETSECRET')), captured);

// --- 5. Zip bombs are refused before exceljs/mammoth unzip them
function zipWith(name: string, payload: Buffer): Buffer {
  const deflated = zlib.deflateRawSync(payload);
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(deflated.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(deflated.length, 20);
  central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const dirOffset = local.length + nameBuf.length + deflated.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12);
  eocd.writeUInt32LE(dirOffset, 16);
  return Buffer.concat([local, nameBuf, deflated, central, nameBuf, eocd]);
}
const bomb = zipWith('word/document.xml', Buffer.alloc(200 * 1024 * 1024, 0x20));
check('the test bomb is small on disk', bomb.length < 1024 * 1024, bomb.length);
const docForm = new FormData();
docForm.append('file', new Blob([bomb]), 'bomb.docx');
const docBomb = await api('POST', '/api/processing/upload-document', { token, form: docForm });
check('a .docx zip bomb -> 400 too large, no job', docBomb.status === 400 && /more than 120 MB/.test(docBomb.data.detail), docBomb.data);
const xlsForm = new FormData();
xlsForm.append('file', new Blob([zipWith('xl/worksheets/sheet1.xml', Buffer.alloc(200 * 1024 * 1024, 0x20))]), 'bomb.xlsx');
const xlsBomb = await api('POST', '/api/grants/upload', { token, form: xlsForm });
check('an .xlsx zip bomb -> 400 too large', xlsBomb.status === 400 && /more than 120 MB/.test(xlsBomb.data.detail), xlsBomb.data);
const junkForm = new FormData();
junkForm.append('file', new Blob([Buffer.from('not a zip at all, just text pretending')]), 'fake.docx');
const junk = await api('POST', '/api/processing/upload-document', { token, form: junkForm });
check('a fake .docx -> 400 from the parser (not a crash)', junk.status === 400 && /Word document/.test(junk.data.detail), junk.data);

// --- 6. CSV formulas starting with "-" are neutralized
const me = (await api('GET', '/api/auth/me', { token })).data;
const now = new Date().toISOString();
await saveMatchResults({
  session_id: 'match_20261014T000000000Z_deadbeef',
  user_id: me.id,
  profile_id: 'p',
  total_grants_evaluated: 1,
  matches: [{
    grant_id: 'g1', grant_name: '-2+3+cmd|calc', funder: '=HYPERLINK("x")', amount: '$1', deadline: 'Rolling', url: 'https://x.org',
    contact: '@me', category: 'mixed', geo_qualified: 'Yes', score: 50, score_tier: 'possible',
    score_breakdown: { eligibility_fit: 50, need_alignment: 50, capacity_signals: 50, timing: 50, completeness: 50 },
    explanation: 'ok', evidence: [], is_shortlisted: false,
  }],
  excellent_matches: 0, good_matches: 0, possible_matches: 1, weak_matches: 0, not_eligible: 0,
  created_at: now, expires_at: now,
});
const csv = await api('POST', '/api/export', { token, json: { session_id: 'match_20261014T000000000Z_deadbeef', format: 'csv', include_all_matches: true } });
check('CSV neutralizes cells starting with -, =, @', csv.status === 200 && csv.text.includes("'-2+3") && csv.text.includes("'=HYPERLINK") && csv.text.includes("'@me"), csv.text.slice(0, 400));

// --- 7. Anthropic spending limits fail clearly, with no fallback results
for (const [key, label] of [['sk-ant-spendcap-test-1', 'monthly spend cap (429)'], ['sk-ant-userlimit-test-1', 'user-set spend limit (400)']]) {
  const t = await guest();
  await saveKey(t, key);
  const q = await api('POST', '/api/discovery/seed', { token: t });
  void q;
  let result = await api('POST', '/api/processing/generate-questionnaire', { token: t });
  if (result.status === 202) {
    for (let i = 0; i < 300; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const poll = await api('GET', `/api/jobs/${result.data.job_id}`, { token: t });
      if (poll.data.status === 'done' || poll.data.status === 'failed') {
        result = poll;
        break;
      }
    }
  }
  check(
    `${label} -> step fails with the billing page named`,
    result.data?.status === 'failed' && /spending (cap|limit)/.test(result.data.error?.detail) && /settings\/billing/.test(result.data.error?.detail),
    result.data,
  );
}

// A hostile page can't freeze the engine: the HTML parser's time grows with the square of the
// nesting depth (88 seconds for 1 MB of nested <div>s) and then overflows the stack.
{
  const { htmlToText } = await import('../../frontend/src/server/net.ts');
  const timed = (html: string) => {
    const started = Date.now();
    const result = htmlToText(html, 'https://funder.example/a');
    return { ...result, ms: Date.now() - started };
  };
  const nested = timed(`<body><a href="/apply">Apply</a>${'<div>'.repeat(200_000)}Deadline May 1${'</div>'.repeat(200_000)}</body>`);
  check('200,000 nested tags -> read in under 3 seconds, text and links kept',
    nested.ms < 3000 && nested.text.includes('Deadline May 1') && nested.links[0] === 'https://funder.example/apply', { ms: nested.ms, links: nested.links });
  for (const [name, piece] of [['unclosed comments', '<!-- '], ['unclosed scripts', '<script> '], ['unclosed links', '<a href="/x" '], ['nested bold and paragraphs', '<b><p>'], ['bare angle brackets', '< ']] as const) {
    const result = timed(`Hello ${piece.repeat(300_000)}`);
    check(`1 to 4 MB of ${name} -> read in under 3 seconds`, result.ms < 3000 && result.text.startsWith('Hello'), { ms: result.ms });
  }
  const ordinary = timed(`<nav>Menu</nav><ul>${'<li>Item<p>Text<br>'.repeat(5000)}</ul><script>var a = '<div>';</script><a href="/b#x">Next</a>`);
  check('an ordinary long page with unclosed <li> and <p> still goes through the parser (menus left out)',
    !ordinary.text.includes('Menu') && !ordinary.text.includes('var a') && ordinary.links[0] === 'https://funder.example/b', ordinary.links);
}

{
  const t = await guest();
  const bad = await api('GET', '/api/jobs/%zz', { token: t });
  check('a broken escape in an id -> 404, not a crash', bad.status === 404, bad);
}

// --- 8. Redaction: secrets and personal details go, ids and counts stay
const { redactField, redactReport, redactText } = await import('../../frontend/src/server/redact.ts');
const { runJob, createJob, jobKey } = await import('../../frontend/src/server/jobs.ts');
const { kv, update } = await import('../../frontend/src/server/store.ts');
const { newBase, saveNewRecord, updateItems } = await import('../../frontend/src/server/lifecycle/repo.ts');
const { getRouter } = await import('../../frontend/src/server/app.ts');

const jwt = `eyJ${'a'.repeat(20)}.${'b'.repeat(30)}.${'c'.repeat(20)}`;
for (const [label, secret] of [
  ['an API key', 'sk-ant-api03-ABCDEFGHIJ'],
  ['a bearer token', `Bearer ${jwt}`],
  ['a bare session token', jwt],
  ['an email', 'pat.o’example+x@parish.example.org'],
  ['an email in a web address', 'pat%40example.org'],
  ['a phone number', '(512) 555-0142'],
  ['a dotted phone number', '512.555.0142'],
  ['an international phone number', '+15125550142'],
  ['a tax id', '74-1234567'],
  ['a password setting', 'password=hunter2hunter2'],
  ['a website address', 'https://www.st-example.example/our-staff?name=Pat'],
  ['a home folder', '/Users/patexample/grantfinder'],
  ['a quoted file name', '"Pat Example letter.pdf"'],
  ['what the person searched for', `Search 'Pat Example leaky roof': 10 results`],
  ['the same in a progress line', 'Searching Grants.gov for "pat example leaky roof" (1 of 2)...'],
  ['a mistyped school address', "Couldn't find a website at www.patexample.org (check the address for typos)"],
  ['a quoted name', '"St. Example School"'],
  ['the start of an answer', 'It began: Dear Pat, our school'],
  ['text JSON.parse choked on', `Unexpected token 'D', "Dear Pat, "... is not valid JSON`],
]) {
  const cleaned = redactText(`before ${secret} after`);
  const core = secret.replace(/^(Bearer |password=|Search '|Searching Grants\.gov for "|Couldn't find a website at |It began: |Unexpected token )/, '').slice(0, 14);
  check(`redacted: ${label}`, cleaned.startsWith('before ') && !cleaned.includes(core) && !/[Pp]at\b|patexample|hunter2|0142/.test(cleaned) && redactText(cleaned) === cleaned, cleaned);
}
for (const kept of [
  'job_20261224T170354Z_ab12cd34', 'corr_0123456789ab', '2026-12-24T17:03:54.123Z', 'section_draft_v1 claude-sonnet-5-5 ok 1234ms in=5125550142 out=310',
  'awd_00112233445566aa', 'HTTP 429: Claude rate limit reached for your API key. Wait a minute and try again.', 'Query parameter "limit" must be a whole number.',
  'https://api.anthropic.com/v1/messages', 'node_modules/next@16.4.1/dist/server.js:12:34', 'Drafted and saved 2 of 4 sections', '$0.0123 after 3 attempt(s)',
]) check(`kept: ${kept.slice(0, 60)}`, redactText(kept) === kept, redactText(kept));

const cyclic: Record<string, unknown> = { count: 3 };
cyclic.self = cyclic;
check('a log field that contains itself is cut off, not a crash', JSON.stringify(redactField('extra', cyclic)).length < 2000);
const slowest = ['a'.repeat(300_000), '"'.repeat(100_000), 'a.'.repeat(100_000), '1-'.repeat(100_000), 'https://'.repeat(30_000), 'a@'.repeat(100_000), ' "a'.repeat(60_000), 'Start: '.repeat(30_000), 'Unexpected token '.repeat(10_000)].map((text) => {
  const started = Date.now();
  redactText(text);
  return Date.now() - started;
});
check('huge hostile lines are cleaned quickly', Math.max(...slowest) < 2000, slowest);

const terms = { organizations: ['St. Example Catholic School', 'Holy'], people: ['Fr. Pat Sampleton', 'Robin Grant'], content: ['Our enrollment fell from 212 to 187 students after the 2023 flood closed the gym.'] };
const cleanedReport = redactReport(
  'Read saint-example_catholic-school.test. SAINT EXAMPLE parish. Pat  Sampleton and Sampleton said enrollment fell from 212 to 187 students after the. Grant spec: yes. Holy Cross.',
  terms,
);
check(
  "a report loses the person's names however they are written, and their own words even when cut short",
  !/example|sampleton|enrollment|212/i.test(cleanedReport) && cleanedReport.includes('Grant spec: yes') && cleanedReport.includes('[private text]'),
  cleanedReport,
);

// --- 9. The debug report, the debug bundle and every log line, end to end
const owner = await guest();
const ownerId = (await api('GET', '/api/auth/me', { token: owner })).data.id as string;
await saveKey(owner);
await api('POST', '/api/discovery/seed', { token: owner });
const MARKS = ['Quillfeather', 'Zebulon', 'Marzipan', 'quillfeather.example', '555-0177', 'OWNERWORD'];
const leaks = (text: string) => MARKS.filter((mark) => text.toLowerCase().includes(mark.toLowerCase()));
const PRIVATE = 'Zebulon wrote that the OWNERWORD roof leaks over the second grade room every single winter';
await api('PUT', '/api/profile', {
  token: owner,
  json: {
    organization_name: 'St. Quillfeather Catholic School', organization_type: 'school', city: 'Austin', state: 'TX', principal_name: 'Dr. Zebulon Marzipan',
    website_url: 'https://www.quillfeather.example', free_form_notes: PRIVATE, evidence: [{ id: 'ev1', claim: PRIVATE, source: 'letter.pdf' }],
    team_members: [{ name: 'Zebulon Marzipan', role: 'Principal' }],
  },
});
const ids = { grant: (await api('GET', '/api/grants', { token: owner })).data as Array<{ id: string }> };
const grantId = (Array.isArray(ids.grant) ? ids.grant : (ids.grant as { grants: Array<{ id: string }> }).grants)[0].id;
const app = await api('POST', '/api/writer/applications', { token: owner, json: { grant_id: grantId } });
const appId = (app.data.id ?? app.data.application?.id) as string;

const now9 = new Date().toISOString();
const applicant = { ...newBase('applicants'), name: 'St. Quillfeather Catholic School', kind: 'school', tax_status: 'unknown', tax_status_basis: null, fiscal_sponsor: null, city: 'Austin', state: 'TX', county: 'Travis', service_counties: [], diocese: null, signer_role: null, sam_registered: 'unknown', notes: null };
const project = { ...newBase('projects'), name: 'Quillfeather roof', applicant_id: applicant.id, description: PRIVATE, tags: [], purpose: 'secular', beneficiaries: null, need: null, outcomes: null, total_cost_cents: 100, committed: [], start_date: null, end_date: null, readiness: 'idea', owner_role: null, status: 'active', notes: null };
const pursuit = { ...newBase('pursuits'), key: 'k', grant_id: grantId, grant_name: 'Example Grant', funder: 'Example Funder', cycle: 'rolling', applicant_id: applicant.id, project_id: project.id, application_id: null, award_id: null, stage: 'preparing', reason: null, owner_role: null, priority: 'normal', hours_estimate: null, requested_cents: null, submitted_on: null, submission_receipt: null, decision_on: null, next_step: null, next_step_due: null, notes: PRIVATE };
const task = { ...newBase('tasks'), title: 'OWNERWORD call Zebulon', detail: null, due_date: null, owner_role: null, status: 'open', done_at: null, link_kind: null, link_id: null, origin_key: null };
const message = {
  ...newBase('correspondence'), direction: 'incoming', funder: 'Example Funder', subject: 'About OWNERWORD', counterpart: 'Zebulon Marzipan <z@quillfeather.example>', message_date: '2026-12-01', body: PRIVATE,
  attachments: [], category: 'clarification', status: 'new', response_due: null, owner_role: null, grant_id: null, pursuit_id: null, application_id: null, award_id: null, reply_to_id: null,
  items: [{ id: 'q1', kind: 'question', text: 'Why OWNERWORD?', quote: PRIVATE, due_date: null, owner_role: null, answer: null, status: 'open', task_id: null }],
  drafts: [{ id: 'd1', created_at: now9, origin: 'manual', body: 'OWNERWORD reply', claims: [{ id: 'c1', text: 'OWNERWORD', evidence_ids: [], supported: false, kind: 'fact', confirmed: false }], unanswered: [], approved_at: null }], sent_on: null, sent_note: null,
};
const award = {
  ...newBase('awards'), title: 'OWNERWORD award', funder: 'Example Funder', external_id: null, grant_id: null, pursuit_id: null, application_id: null, applicant_id: null, project_id: null, renews_id: null, status: 'active',
  requested_cents: null, awarded_cents: 5000, match_required_cents: null, decision_on: null, term_start: null, term_end: null, purpose: null, conditions: [], owner_role: null, budget: [{ id: 'b1', category: 'Books', approved_cents: 5000 }],
  payments: [{ id: 'p1', label: 'First', expected_cents: 5000, expected_on: null, received_cents: null, received_on: null, condition: null }],
  expenses: [{ id: 'e1', spent_on: '2026-12-01', description: 'Books', budget_line_id: 'b1', amount_cents: 100, fund: 'grant', proof: null, reconciled: false }], metrics: [],
  reports: [{ id: 'r1', kind: 'final', title: 'Final', due_date: null, requirements: null, status: 'not_started', draft: null, claims: [], approved_at: null, submitted_on: null, receipt: null }],
  amendments: [{ id: 'm1', requested_on: null, description: 'More time', status: 'requested', decided_on: null, changes: {}, previous: null }], renewal_on: null, closed_on: null, source_note: null, notes: null,
};
await updateItems(ownerId, 'applicants', () => [applicant] as never);
await updateItems(ownerId, 'projects', () => [project] as never);
await updateItems(ownerId, 'pursuits', () => [pursuit] as never);
await updateItems(ownerId, 'tasks', () => [task] as never);
await saveNewRecord(ownerId, 'correspondence', message as never);
await saveNewRecord(ownerId, 'awards', award as never);

const lines: string[] = [];
const real = { log: console.log, warn: console.warn, error: console.error };
process.env.GRANTFINDER_LOG_STDOUT = '1';
console.log = console.warn = console.error = (line: unknown) => lines.push(String(line));
const failing = await createJob(ownerId, 'writer.draft', {}, { applicationId: appId });
await update(jobKey(ownerId, failing.id), (job) => ({
  ...(job as object), status: 'failed', finished_at: now9, started_at: now9,
  error: { status: 502, detail: `Couldn't use "Zebulon Marzipan.pdf" from https://www.quillfeather.example/staff for St. Quillfeather School (reference ${failing.id})` },
  error_debug: `SyntaxError: Unexpected token 'Z', "${PRIVATE.slice(0, 20)}"... is not valid JSON\n    at parse (/Users/zebulon/grantfinder/x.ts:1:2)`,
  notes: [`${now9} section_draft_v1: answer could not be used (stop_reason=end_turn, 900 chars). It began: ${PRIVATE}`, `${now9} Asked about ${PRIVATE.slice(8, 75)}`, `${now9} Call (512) 555-0177 or z@quillfeather.example`],
  progress: 'Reading https://www.quillfeather.example/ ...',
  ai_calls: [{ correlation_id: 'corr_x', stage: 'draft', prompt_id: 'section_draft_v1', model: 'm', input_tokens: 11, output_tokens: 22, web_searches: 0, latency_ms: 33, cost_estimate_usd: 0.01, status: 'error', error: 'Claude is overloaded right now.', timestamp: now9 }],
}) as never);
// A real job that fails while quoting private text, a rejected request, an upload and a crash.
const crash = await createJob(ownerId, 'no.such_job', {});
await runJob(ownerId, crash.id);
await api('DELETE', `/api/writer/applications/${appId}/funder-profile/files/${encodeURIComponent('Zebulon Marzipan 555-0177.pdf')}`, { token: owner });
const upload = new FormData();
upload.append('file', new Blob(['not a pdf']), 'Quillfeather Marzipan.pdf');
await api('POST', '/api/processing/upload-document', { token: owner, form: upload });
logger.error('job_failed', { job_id: failing.id, status: 502, error: new Error(`failed on "${PRIVATE}" at https://www.quillfeather.example`), answer_preview: PRIVATE, filename: 'Zebulon.pdf', detail: 'Name "St. Quillfeather" is taken; write z@quillfeather.example', nested: { subject: PRIVATE, ms: 12 } });
const debugReport = await api('GET', '/api/debug/report', { token: owner });
Object.assign(console, real);
process.env.GRANTFINDER_LOG_STDOUT = '0';

check('the debug report has none of the private words', debugReport.status === 200 && leaks(debugReport.text).length === 0, [leaks(debugReport.text), debugReport.text.split('\n').filter((line) => leaks(line).length)]);
check(
  'the debug report still has ids, counts, prompt ids, error kinds and timings',
  [failing.id, appId, 'section_draft_v1', 'HTTP 502', 'overloaded', 'in=11 out=22', '33ms', 'is not valid JSON', 'x.ts:1:2'].every((part) => debugReport.text.includes(part)),
  debugReport.text,
);
check(
  'the debug report counts lifecycle records by state',
  ['- Applicants: 1 (tax status unknown 1)', '- Projects: 1 (active 1)', '- Pursuits: 1 (preparing 1)', '- Tasks: 1 (open 1)', '- Messages: 1 (new 1)', '- Awards: 1 (active 1)'].every((line) => debugReport.text.includes(line)),
  debugReport.text.slice(0, 1500),
);
check('the debug report says how old the grant database is', /- Starter database edition: \d{4}-\d{2}-\d{2}, -?\d+ days ago \| your grants: newest check /.test(debugReport.text), debugReport.text.slice(0, 1200));
check('the debug report has the last error in each area', /## Last error in each area\n\n(- (writer|no): .*\n){2}/.test(debugReport.text) && debugReport.text.includes('after section_draft_v1 failed'), debugReport.text.slice(0, 2500));
const bundle = (await api('GET', `/api/writer/applications/${appId}/debug-bundle`, { token: owner })).data?.bundle_markdown ?? '';
check('the debug bundle has none of the private words', bundle.length > 0 && leaks(bundle).length === 0, bundle.split('\n').filter((line: string) => leaks(line).length));
check('the debug bundle still has ids, counts, prompt ids and errors', [failing.id, appId, '| section_draft_v1 | 11 | 22 | 33 |', 'HTTP 502', 'overloaded'].every((part) => bundle.includes(part)), bundle);
await kv().set(`life/${ownerId}/tasks`, 'damaged');
const damaged = await api('GET', '/api/debug/report', { token: owner });
await updateItems(ownerId, 'tasks', () => [task] as never);
check('a damaged record does not break the report', damaged.status === 200 && damaged.text.includes('- Tasks: COULD NOT BE READ (the saved list is damaged)') && leaks(damaged.text.replace(/OWNERWORD/gi, '')).length === 0, damaged.text.slice(0, 1200));

const logText = lines.join('\n');
check('there were log lines to look at', lines.length > 8, lines.length);
check('no log line has the private words', leaks(logText).length === 0, lines.filter((line) => leaks(line).length));
check('log lines keep the event, ids and sizes', logText.includes(failing.id) && /"filename":"\[file \.pdf, \d+ chars\]"/.test(logText) && /"nested":\{"subject":"\[\d+ chars\]","ms":12\}/.test(logText), lines.slice(-3));

// --- 10. Every route the router lists: signed out, a bad token, and another person's ids
const PUBLIC = new Set(['GET /api/health', 'GET /api/auth/options', 'POST /api/auth/google', 'POST /api/auth/guest', 'GET /api/export/formats']);
const routes = getRouter().list();
const fill = (pattern: string, value: (key: string, index: number) => string) => {
  let index = 0;
  return pattern.replace(/:([A-Za-z]+)/g, (_, key: string) => encodeURIComponent(value(key, index++)));
};
const bodyFor = (method: string) => (method === 'GET' || method === 'DELETE' ? {} : { json: {} });
const open: string[] = [];
for (const { method, pattern } of routes) {
  if (PUBLIC.has(`${method} ${pattern}`)) continue;
  const url = fill(pattern, () => 'x');
  const signedOut = await api(method, url, bodyFor(method));
  const forged = await api(method, url, { token: jwt, ...bodyFor(method) });
  if (signedOut.status !== 401 || forged.status !== 401) open.push(`${method} ${pattern}: ${signedOut.status}/${forged.status}`);
}
check(`every route needs a sign-in (${routes.length - PUBLIC.size} of ${routes.length} listed)`, open.length === 0, open);
check('the public list names only routes that exist', [...PUBLIC].every((name) => routes.some((r) => `${r.method} ${r.pattern}` === name)));

// The owner's real id for the first :param of each family. A new family of routes needs a line here.
const session = 'match_20261014T000000000Z_0wner000';
await saveMatchResults({ session_id: session, user_id: ownerId, profile_id: 'p', total_grants_evaluated: 0, matches: [], excellent_matches: 0, good_matches: 0, possible_matches: 0, weak_matches: 0, not_eligible: 0, created_at: now9, expires_at: '2099-01-01T00:00:00.000Z' });
const OWNED: Array<[string, string]> = [
  ['/api/jobs/', failing.id], ['/api/grants/', grantId], ['/api/processing/match-results/', session], ['/api/processing/shortlist/', grantId],
  ['/api/writer/applications/', appId], ['/api/workspace/opportunities/', grantId], ['/api/workspace/applicants/', applicant.id], ['/api/workspace/projects/', project.id],
  ['/api/workspace/pursuits/', pursuit.id], ['/api/workspace/tasks/', task.id], ['/api/correspondence/', message.id], ['/api/awards/', award.id],
];
/** Real ids inside those records, by the path word before them. */
const INNER: Record<string, string> = { items: 'q1', drafts: 'd1', claims: 'c1', payments: 'p1', expenses: 'e1', reports: 'r1', amendments: 'm1', budget: 'b1' };
/** Enough valid fields that a request is judged on whose record it is, not on its body. */
const BODY = {
  title: 'x', name: 'x', body: 'x', subject: 'x', funder: 'x', kind: 'final', status: 'open', confirmed: true, answer: 'x', answers: { q: 'x' }, instruction: 'x', reason: 'x', shortlist: true, format: 'md', draft: 'x', text: 'x',
  label: 'x', description: 'x', expected_cents: 1, amount_cents: 1, spent_on: '2026-12-01', fund: 'grant', sent_on: '2026-12-01', submitted_on: '2026-12-01', closed_on: '2026-12-01', due_date: null, key: 'x', current_draft: 'x',
};
const intruder = await guest();
await saveKey(intruder);
const ownerData = async () => {
  const keys = (await kv().list('')).filter((key) => key.includes(ownerId));
  return JSON.stringify(await Promise.all(keys.map(async (key) => [key, await kv().get(key)])));
};
const beforeIntruder = await ownerData();
const unmapped: string[] = [];
const exposed: string[] = [];
let tried = 0;
for (const { method, pattern } of routes.filter((r) => r.pattern.includes(':'))) {
  const owned = OWNED.find(([prefix]) => pattern.startsWith(`${prefix}:`));
  if (!owned) {
    unmapped.push(`${method} ${pattern}`);
    continue;
  }
  const before = (key: string) => pattern.split('/')[pattern.split('/').indexOf(`:${key}`) - 1];
  const at = (first: string) => fill(pattern, (key, index) => (index === 0 ? first : (INNER[before(key)] ?? 'x')));
  const upload = () => {
    const form = new FormData();
    form.append('file', new Blob(['hello there']), 'x.txt');
    return form;
  };
  const isUpload = /upload$|attachments$|import$/.test(pattern);
  const send = (url: string) => api(method, url, { token: intruder, ...(method === 'GET' || method === 'DELETE' ? {} : isUpload ? { form: upload() } : { json: BODY }) });
  const theirs = await send(at(owned[1]));
  const madeUp = await send(at('no_such_id'));
  tried += 1;
  // A body the route refuses first (422) is fine only when a made-up id gets the very same answer.
  const refused = theirs.status === 404 || (theirs.status === 422 && madeUp.status === 422 && theirs.data?.detail === madeUp.data?.detail);
  if (!refused || theirs.status !== madeUp.status || leaks(theirs.text).length) exposed.push(`${method} ${pattern}: ${theirs.status} (made-up id: ${madeUp.status}) ${theirs.text.slice(0, 120)}`);
}
check('every route with an id has a sample record in this test (add new families to OWNED)', unmapped.length === 0, unmapped);
check(`another person's id is a 404 on every route (${tried} tried)`, tried > 15 && exposed.length === 0, exposed);
const crossed: string[] = [];
for (const [method, pattern, json] of [
  ['POST', '/api/writer/applications', { grant_id: grantId }],
  ['POST', '/api/export', { session_id: session, format: 'csv' }],
  ['POST', '/api/workspace/pursuits', { grant_id: grantId, project_id: project.id }],
] as const) {
  if (!routes.some((r) => r.method === method && r.pattern === pattern)) continue;
  const result = await api(method, pattern, { token: intruder, json });
  if (result.status !== 404) crossed.push(`${method} ${pattern}: ${result.status} ${result.text.slice(0, 120)}`);
}
check("another person's id inside a request body is a 404 too", crossed.length === 0, crossed);
const seen: string[] = [];
for (const { method, pattern } of routes.filter((r) => r.method === 'GET' && !r.pattern.includes(':'))) {
  const result = await api(method, `${pattern}?project_id=${project.id}&session_id=${session}`, { token: intruder });
  if (leaks(result.text).length || result.text.includes(project.id) || result.status >= 500) seen.push(`${pattern}: ${result.status}`);
}
check("no list shows another person's records", seen.length === 0, seen);
check("nothing the intruder sent changed the owner's records", (await ownerData()) === beforeIntruder);

mock.stop();
finish();
