/**
 * In-process test harness for the GrantFinder engine (frontend/src/server).
 *
 * Calls the real request handler directly (no browser, no Next.js build),
 * with a mock Claude server, a throwaway data folder, and guest sign-in.
 *
 *   cd ~/grantfinder/frontend && npx tsx ../tests/engine/<area>.test.mts
 *
 * Jobs run in-process exactly as they do in `npm run dev`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { todayIso } from '../../frontend/src/server/deadlines.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '..', '..');

// ---------------------------------------------------------------------------
// Environment (must run before the engine is imported)
// ---------------------------------------------------------------------------

export function setupEnv(name: string, extra: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `grantfinder-${name}-`));
  Object.assign(process.env, {
    GRANTFINDER_DATA_DIR: dir,
    GRANTFINDER_STORE: 'fs',
    GRANTFINDER_FILE_LOGS: '0',
    GRANTFINDER_LOG_STDOUT: process.env.VERBOSE ? '1' : '0',
    GRANTFINDER_TEST_MODE: '1',
    ALLOW_GUEST_LOGIN: 'true',
    SECRET_KEY: 'test-secret-key-0123456789-abcdefghijklmnopqrstuvwxyz',
    CLAUDE_MODEL: 'claude-sonnet-5-5',
    ...extra,
  });
  pinToday();
  return dir;
}

/**
 * "Today" for the whole suite. GRANTFINDER_TODAY=YYYY-MM-DD (honored by the engine's
 * deadlines.todayIso() in test mode) pretends it is another day, so the suites can prove they
 * don't depend on the calendar:
 *
 *   cd ~/grantfinder && GRANTFINDER_TODAY=2028-11-20 bash tests/engine/run_all.sh
 *
 * Without it, today's real date is pinned when the suite starts, so a run that crosses
 * midnight can't compute expectations for one day and get the engine's answers for the next.
 * Tests compute deadlines from deadlines.todayIso()/addDaysIso(), never from fixed dates.
 */
function pinToday(): void {
  const forced = (process.env.GRANTFINDER_TODAY || '').trim();
  if (!forced) {
    process.env.GRANTFINDER_TODAY = todayIso();
    return;
  }
  const [y, m, d] = forced.split('-').map(Number);
  const real = /^\d{4}-\d{2}-\d{2}$/.test(forced) && new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === forced;
  if (!real) throw new Error(`GRANTFINDER_TODAY must be a real date as YYYY-MM-DD (got "${forced}")`);
  process.env.GRANTFINDER_TODAY = forced;
  if (todayIso() !== forced) throw new Error(`the engine ignored GRANTFINDER_TODAY=${forced} (is GRANTFINDER_TEST_MODE=1 set?)`);
}

// ---------------------------------------------------------------------------
// Mock Claude
// ---------------------------------------------------------------------------

export interface MockClaude {
  url: string;
  stop(): void;
  requests(): Promise<Array<{ prompt_id: string; prompt: string; key_suffix: string; tools: string[]; turns: number; max_tokens: number }>>;
  reset(): Promise<void>;
  fail(promptId: string, status?: number, type?: string, times?: number): Promise<void>;
  fixtures(map: Record<string, unknown>): Promise<void>;
  delay(promptId: string, ms: number): Promise<void>;
}

let mockProcess: ChildProcess | null = null;

/** A port nothing uses. (A random one can be taken, or be one of the ports fetch refuses, such as 4045 and 4190.) */
async function freePort(): Promise<number> {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => probe.once('listening', resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export async function startMock(givenPort?: number): Promise<MockClaude> {
  const port = givenPort ?? (await freePort());
  const url = `http://127.0.0.1:${port}`;
  mockProcess = spawn(process.execPath, [path.join(repoRoot, 'tests', 'mock-claude', 'server.mjs'), '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock Claude did not start')), 10000);
    mockProcess!.stdout!.on('data', (chunk) => {
      if (String(chunk).includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    mockProcess!.on('exit', (code) => reject(new Error(`mock Claude exited (${code})`)));
  });
  process.env.GRANTFINDER_CLAUDE_BASE_URL = url;
  // What Netlify's AI Gateway injects into deployed functions. The engine must ignore both
  // (every call still has to reach the mock with the person's own key).
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/netlify-ai-gateway-decoy';
  process.env.ANTHROPIC_AUTH_TOKEN = 'netlify-ai-gateway-decoy-token';
  const post = (p: string, body: unknown) =>
    fetch(`${url}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return {
    url,
    stop: () => mockProcess?.kill(),
    requests: async () => (await fetch(`${url}/__requests`)).json(),
    reset: async () => {
      await post('/__reset', {});
    },
    fail: async (promptId, status = 529, type = 'overloaded_error', times = 1) => {
      await post('/__fail', { prompt_id: promptId, status, type, times });
    },
    fixtures: async (map) => {
      await post('/__fixtures', map);
    },
    delay: async (promptId, ms) => {
      await post('/__delay', { prompt_id: promptId, ms });
    },
  };
}

process.on('exit', () => mockProcess?.kill());

// ---------------------------------------------------------------------------
// Calling the engine
// ---------------------------------------------------------------------------

type Handler = (req: Request) => Promise<Response>;
let handler: Handler | null = null;

async function engine(): Promise<Handler> {
  if (!handler) {
    const mod = await import('../../frontend/src/server/app.ts');
    handler = mod.handleRequest as Handler;
  }
  return handler;
}

export interface ApiResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
  text: string;
  headers: Headers;
  bytes: Uint8Array;
}

export interface ApiOptions {
  token?: string;
  json?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
}

export async function api(method: string, urlPath: string, options: ApiOptions = {}): Promise<ApiResult> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: BodyInit | undefined;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  } else if (options.form) {
    body = options.form;
  }
  const request = new Request(`http://localhost:3000${urlPath}`, { method, headers, body });
  const response = await (await engine())(request);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  // Direct job mode (GRANTFINDER_JOB_MODE=direct): like the website, start the
  // job with POST /api/jobs/{id}/run right away, without waiting for it.
  const started = data as { job_id?: string; run?: string } | null;
  if ((response.status === 202 || response.status === 409) && started?.run === 'direct' && started.job_id) {
    const runHeaders: Record<string, string> = {};
    if (options.token) runHeaders.authorization = `Bearer ${options.token}`;
    void (await engine())(new Request(`http://localhost:3000/api/jobs/${started.job_id}/run`, { method: 'POST', headers: runHeaders })).catch(() => {});
  }
  return { status: response.status, data, text, headers: response.headers, bytes };
}

/**
 * Like the website: when a route answers 202 {job_id}, poll the job and
 * return {status: 200, data: result} or {status: error.status, data: {detail}}.
 * A result carrying __continue (a long step done in parts) is followed the
 * same way the website follows it.
 */
export async function call(method: string, urlPath: string, options: ApiOptions = {}, timeoutMs = 90000): Promise<ApiResult & { jobId?: string }> {
  const first = await api(method, urlPath, options);
  if (first.status !== 202 || !first.data?.job_id) return first;
  const jobId: string = first.data.job_id;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const poll = await api('GET', `/api/jobs/${jobId}`, { token: options.token });
    if (poll.status !== 200) return { ...poll, jobId };
    if (poll.data.status === 'done') {
      const next = poll.data.result?.__continue;
      if (next?.path) return call('POST', next.path, { token: options.token, json: next.body ?? {} }, timeoutMs);
      return { ...poll, status: 200, data: poll.data.result, jobId };
    }
    if (poll.data.status === 'failed') return { ...poll, status: poll.data.error?.status ?? 500, data: { detail: poll.data.error?.detail }, jobId };
  }
  throw new Error(`job ${jobId} for ${method} ${urlPath} did not finish in ${timeoutMs}ms`);
}

export async function guest(): Promise<string> {
  const result = await api('POST', '/api/auth/guest');
  if (result.status !== 200) throw new Error(`guest sign-in failed: ${result.status} ${result.text}`);
  return result.data.access_token;
}

export async function saveKey(token: string, key = 'sk-ant-test-key-0000'): Promise<void> {
  const result = await api('POST', '/api/auth/api-key', { token, json: { api_key: key } });
  if (result.status !== 200) throw new Error(`saving API key failed: ${result.status} ${result.text}`);
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const results: Array<{ name: string; ok: boolean; detail?: string }> = [];

export function check(name: string, ok: boolean, detail?: unknown): boolean {
  const text = detail === undefined ? undefined : typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 600);
  results.push({ name, ok, detail: text });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && text ? `\n      ${text}` : ''}`);
  return ok;
}

/** Print the summary and exit non-zero when anything failed. */
export function finish(): never {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  mockProcess?.kill();
  process.exit(failed.length ? 1 : 0);
}
