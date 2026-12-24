/** Shared pieces of the "workspace" phase: a person with a session, a browser page for them, checks, and dates relative to today. */
const ARTIFACTS = process.env.E2E_ARTIFACTS;
const BASE = process.env.E2E_BASE_URL;
const MOCK = process.env.E2E_MOCK_URL;

const { hardToRead } = require('./readable.cjs');
const unreadable = new Map();
let screens = 0;

const tally = { pass: 0, fail: 0 };
function check(name, ok, detail) {
  tally[ok ? 'pass' : 'fail'] += 1;
  const more = ok || detail === undefined ? '' : ` :: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 500)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} [workspace] ${name}${more}`);
}

/** The engine reads "today" in US Central time; so do these checks. */
function day(offset) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date;
}
const iso = (offset) => day(offset).toISOString().slice(0, 10);
const monthDay = (offset) => day(offset).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/** A new guest, with a direct line to the engine as that person. */
async function person() {
  const token = (await (await fetch(`${BASE}/api/auth/guest`, { method: 'POST' })).json()).access_token;
  const api = async (method, path, body) => {
    const response = await fetch(BASE + path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  return { token, api };
}

const pageErrors = [];
async function open(browser, who, { width = 1440, height = 900, theme = 'dark', clipboard = false, touch = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    timezoneId: 'America/Chicago',
    reducedMotion: 'reduce',
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
    ...(clipboard ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
  });
  await context.addInitScript(
    ([token, look]) => {
      if (sessionStorage.getItem('e2e')) return;
      localStorage.setItem('auth_token', token);
      localStorage.setItem('grantfinder_theme', look);
      sessionStorage.setItem('e2e', '1');
    },
    [who.token, theme],
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|\[GrantFinder\]/.test(message.text())) pageErrors.push(message.text().slice(0, 300));
  });
  return page;
}

/** One stretch of the journey. A crash is one failed check with a screenshot, and the next stretch still runs. */
async function step(name, page, run) {
  try {
    await run();
    if (!page.isClosed()) {
      for (const line of await hardToRead(page)) unreadable.set(line.replace(/"[^"]*" /, ''), `[${name}] ${line}`);
      screens += 1;
    }
  } catch (error) {
    check(`${name}: finished without getting stuck`, false, error.message);
    await page.screenshot({ path: `${ARTIFACTS}/FAIL-workspace-${name}.png`, fullPage: true }).catch(() => {});
  }
}
const checkErrors = () => {
  check('no unexpected browser console or page errors', pageErrors.length === 0, pageErrors.slice(0, 4));
  for (const line of unreadable.values()) console.log(`  hard to read: ${line}`);
  check(`text on every screen is readable, dark and light (${screens} screens)`, screens > 5 && unreadable.size === 0, `${unreadable.size} kinds of hard-to-read text, listed above`);
};

module.exports = { ARTIFACTS, BASE, MOCK, check, checkErrors, iso, monthDay, open, person, step, tally };
