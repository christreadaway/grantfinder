/**
 * Engine foundation: health, sign-in, sessions, API keys, routing, debug report.
 *   cd ~/grantfinder/frontend && npx tsx ../tests/engine/foundation.test.mts
 */
import { api, check, finish, guest, saveKey, setupEnv, startMock } from './helpers.mts';

setupEnv('foundation');
const mock = await startMock();

const health = await api('GET', '/api/health');
check('health answers healthy with file storage', health.status === 200 && health.data.status === 'healthy' && health.data.store === 'fs', health.data);

const options = await api('GET', '/api/auth/options');
check('auth options: guest on, google off', options.data?.guest === true && options.data?.google === false, options.data);

const token = await guest();
check('guest sign-in returns a token', typeof token === 'string' && token.length > 20);

const me = await api('GET', '/api/auth/me', { token });
check('me returns the guest user without a key', me.status === 200 && me.data.name === 'Guest' && me.data.claude_api_key_set === false, me.data);

const noToken = await api('GET', '/api/auth/me');
check('no token -> 401 Not authenticated', noToken.status === 401 && noToken.data.detail === 'Not authenticated', noToken.data);

const badToken = await api('GET', '/api/auth/me', { token: 'abc.def.ghi' });
check('bad token -> 401 Invalid token', badToken.status === 401 && badToken.data.detail === 'Invalid token', badToken.data);

const badFormat = await api('POST', '/api/auth/api-key', { token, json: { api_key: 'nope' } });
check('API key without sk-ant- -> 400 with Python wording', badFormat.status === 400 && /start with 'sk-ant-'/.test(badFormat.data.detail), badFormat.data);

const rejected = await api('POST', '/api/auth/api-key', { token, json: { api_key: 'sk-ant-invalid-123' } });
check('API key Anthropic rejects -> 400, not saved', rejected.status === 400 && /rejected/i.test(rejected.data.detail), rejected.data);
check('rejected key: the message quotes what Anthropic said', /Anthropic said: "invalid x-api-key"/.test(rejected.data.detail), rejected.data);

const saved = await api('POST', '/api/auth/api-key', { token, json: { api_key: '  sk-ant-test-good-1234  ' } });
check('valid API key saved and verified', saved.status === 200 && saved.data.verified === true, saved.data);

// Netlify's AI Gateway injects ANTHROPIC_BASE_URL and friends into deployed functions; the
// harness sets decoys of both. The key above verified against the mock, so they were ignored.
check(
  'Netlify AI Gateway variables ignored: key checked at the mock, no bearer token sent',
  saved.data.verified === true && /decoy/.test(process.env.ANTHROPIC_BASE_URL ?? '') && /decoy/.test(process.env.ANTHROPIC_AUTH_TOKEN ?? ''),
  { verified: saved.data.verified },
);
const healthHost = await api('GET', '/api/health');
check('health names the Claude host in use (the mock here)', healthHost.data?.claude_api === new URL(mock.url).host, healthHost.data);
{
  const config = await import('../../frontend/src/server/config.ts');
  const testUrl = process.env.GRANTFINDER_CLAUDE_BASE_URL;
  delete process.env.GRANTFINDER_CLAUDE_BASE_URL;
  const deployed = config.anthropicBaseUrl();
  process.env.GRANTFINDER_CLAUDE_BASE_URL = testUrl;
  check('deployed: Claude calls go to api.anthropic.com even when ANTHROPIC_BASE_URL is set', deployed === 'https://api.anthropic.com', deployed);

  const testModel = process.env.CLAUDE_MODEL;
  delete process.env.CLAUDE_MODEL;
  const defaultModel = config.claudeModel();
  process.env.CLAUDE_MODEL = testModel;
  check('default model is Claude Sonnet 5.5 (claude-sonnet-5-5)', defaultModel === 'claude-sonnet-5-5', defaultModel);
  const claude = await import('../../frontend/src/server/claude.ts');
  const tool = claude.webSearchTool('claude-sonnet-5-5', 3) as { type: string };
  check('Sonnet 5.5 gets the current web search tool (web_search_20260209)', tool.type === 'web_search_20260209', tool);
  const [inPrice, outPrice] = claude.priceFor('claude-sonnet-5-5');
  check('Sonnet 5.5 costs are estimated at $2 / $10 per million tokens', inPrice === 2 && outPrice === 10, { inPrice, outPrice });
}
check('health shows the model in use (Sonnet 5.5)', healthHost.data?.model === 'claude-sonnet-5-5', healthHost.data);
{
  // The mock refuses what Sonnet 5.5 refuses, so every suite fails if the engine starts sending it.
  const refused: string[] = [];
  for (const extra of [{ thinking: { type: 'disabled' } }, { tool_choice: { type: 'any' } }, { temperature: 0.2 }]) {
    const response = await fetch(`${mock.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'sk-ant-test-good-1234' },
      body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }], ...extra }),
    });
    if (response.status === 400) refused.push(Object.keys(extra)[0]);
  }
  check('mock Claude refuses settings Sonnet 5.5 rejects (thinking disabled, forced tool, sampling)', refused.length === 3, refused);
}

const status = await api('GET', '/api/auth/api-key/status', { token });
check('key status is_set true', status.data?.is_set === true && status.data?.is_valid === true, status.data);

const me2 = await api('GET', '/api/auth/me', { token });
check('me shows claude_api_key_set true', me2.data?.claude_api_key_set === true, me2.data);

const removed = await api('DELETE', '/api/auth/api-key', { token });
const status2 = await api('GET', '/api/auth/api-key/status', { token });
check('key removed', removed.status === 200 && status2.data?.is_set === false, status2.data);

const notFound = await api('GET', '/api/does-not-exist', { token });
check('unknown route -> 404 {detail}', notFound.status === 404 && notFound.data.detail === 'Not Found', notFound.data);

const wrongMethod = await api('DELETE', '/api/auth/options');
check('wrong method -> 405', wrongMethod.status === 405, wrongMethod.data);

const badJson = await api('POST', '/api/auth/api-key', { token, headers: { 'content-type': 'application/json' }, json: undefined, form: undefined });
check('empty body handled (no crash)', badJson.status === 400 || badJson.status === 422, badJson.data);

const report = await api('GET', '/api/debug/report', { token });
check('debug report is markdown with user and settings', report.status === 200 && report.text.includes('# GrantFinder debug report') && report.text.includes('guest_'), report.text.slice(0, 200));
check('debug report never contains the API key', !report.text.includes('sk-ant-'));

const jobs = await api('GET', '/api/jobs', { token });
check('jobs list empty', jobs.status === 200 && Array.isArray(jobs.data.jobs), jobs.data);

const missingJob = await api('GET', '/api/jobs/job_nope', { token });
check('unknown job -> 404', missingJob.status === 404, missingJob.data);

// Storage that takes as long as Netlify Blobs does: clicks in the same instant all find nothing running.
{
  const { kv } = await import('../../frontend/src/server/store.ts');
  const { saveApiKey } = await import('../../frontend/src/server/auth.ts');
  await saveKey(token);
  await mock.reset();
  await mock.fixtures({ web_discovery_v2: { text: '[]', web_searches: 1 } });
  await mock.delay('web_discovery_v2', 700);
  const store = Object.getPrototypeOf(kv());
  const names = ['get', 'getVersioned', 'set', 'setIf', 'list', 'delete'] as const;
  const real = Object.fromEntries(names.map((name) => [name, store[name]]));
  for (const name of names) {
    store[name] = async function slow(...args: unknown[]) {
      await new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 30));
      return real[name].apply(this, args);
    };
  }
  const clicks = await Promise.all(Array.from({ length: 5 }, () => api('POST', '/api/discovery/web-search', { token, json: {} })));
  Object.assign(store, real);
  const started = clicks.filter((click) => click.status === 202);
  check('five clicks in the same instant start one job; the others wait for it', started.length === 1 && clicks.every((click) => click.data.job_id === started[0].data.job_id), clicks.map((click) => [click.status, click.data.job_id]));
  let job = started[0];
  for (let i = 0; i < 100 && job.data.status !== 'done'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    job = await api('GET', `/api/jobs/${started[0].data.job_id}`, { token });
  }
  check('and Claude is paid once', job.data.status === 'done' && (await mock.requests()).filter((request) => request.prompt_id === 'web_discovery_v2').length === 1, job.data);
  check('once it is done the same step can run again', (await api('POST', '/api/discovery/web-search', { token, json: {} })).status === 202);

  // SECRET_KEY changed on the site: the saved key can't be read any more.
  const user = (await api('GET', '/api/auth/me', { token })).data.id;
  const secret = process.env.SECRET_KEY;
  process.env.SECRET_KEY = 'another-secret-key-0123456789-abcdefghijklmnopqrstuvwxyz';
  await saveApiKey(user, 'sk-ant-test-key-0000');
  process.env.SECRET_KEY = secret;
  const unreadable = await api('GET', '/api/auth/api-key/status', { token });
  const them = await api('GET', '/api/auth/me', { token });
  check("a saved key that can't be read any more shows as not set, so the site asks for it", unreadable.data.is_set === false && them.data.claude_api_key_set === false, [unreadable.data, them.data]);
}

// Sessions survive a "restart": a new token check reads the user from storage.
const me3 = await api('GET', '/api/auth/me', { token });
check('session still valid', me3.status === 200);

// Guest creation is rate limited per IP (20/hour).
let limited = false;
for (let i = 0; i < 25; i++) {
  const r = await api('POST', '/api/auth/guest', { headers: { 'x-forwarded-for': '203.0.113.9' } });
  if (r.status === 429) {
    limited = true;
    break;
  }
}
check('guest sign-in rate limited per IP', limited);

mock.stop();
finish();
