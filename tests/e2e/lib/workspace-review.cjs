/**
 * Browser checks for the rough edges of the workspace: typing that must not be lost, Back, an ended sign-in,
 * missing records, very long names, both themes, a phone, a keyboard and paper. Its own guests, "workspace" phase.
 */
const fs = require('fs');
const path = require('path');

const { ARTIFACTS, BASE, check, iso, open, person, step } = require('./workspace-kit.cjs');

const AXE = fs.readFileSync(path.join(__dirname, '../../../frontend/node_modules/axe-core/axe.min.js'), 'utf8');
const LONG = 'Averyveryverylongunbrokennamethatneverendsandneverhasaspaceinitanywhereatallreally';
const violations = async (page) => {
  await page.evaluate(AXE);
  return page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'] })).violations.map((v) => `${v.id}: ${v.nodes[0].target}`));
};
const luminance = `(color) => {
  const canvas = document.createElement('canvas').getContext('2d');
  canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1);
  const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}`;

module.exports = async (browser) => {
  const who = await person();
  const make = async (kind, body) => {
    const made = await who.api('POST', `/api/workspace/${kind}`, body);
    if (made.status >= 300) check(`setup: ${kind}`, false, made);
    return made.data;
  };
  await who.api('PUT', '/api/processing/profile', { organization_name: 'St. Example School', organization_type: 'school', city: 'Austin', state: 'TX', has_school: true });
  const project = await make('projects', { name: 'Reading corner', total_cost_cents: 99999999999 });
  await make('projects', { name: LONG, total_cost_cents: 99999999999 });
  await make('tasks', { title: 'First task', due_date: iso(1) });
  await make('tasks', { title: 'Second task', due_date: iso(2) });
  const award = (await who.api('POST', '/api/awards', { title: 'Reading award', funder: 'Example Foundation', status: 'active', awarded_cents: 500000 })).data;
  const p = await open(browser, who);
  const asked = [];
  let answer = false;
  p.on('dialog', (dialog) => {
    asked.push(dialog.type());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  const panel = p.getByRole('dialog');

  await step('unsaved', p, async () => {
    await p.goto(`${BASE}/projects`);
    await p.getByRole('button', { name: 'Reading corner' }).click();
    await panel.getByRole('button', { name: 'Edit details' }).click();
    await panel.getByLabel('Name', { exact: true }).fill('Typed and not saved');
    await p.keyboard.press('Escape');
    check('Escape with typing asks, and No keeps it', asked.length === 1 && (await panel.getByLabel('Name', { exact: true }).inputValue()) === 'Typed and not saved', asked);
    await p.evaluate(() => window.history.back());
    await p.waitForTimeout(500);
    check('Back with typing asks once, and No keeps it', asked.length === 2 && (await panel.getByLabel('Name', { exact: true }).inputValue()) === 'Typed and not saved', asked);
    answer = true;
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await panel.waitFor({ state: 'detached' });
    check('Yes closes it, asked once', asked.length === 3, asked);
    await p.getByRole('button', { name: 'Reading corner' }).click();
    await panel.waitFor();
    await p.goBack();
    await panel.waitFor({ state: 'detached' });
    check('Back closes a panel and stays on the screen, without asking', new URL(p.url()).pathname === '/projects' && asked.length === 3, [p.url(), asked]);
    await p.goForward();
    await panel.waitFor();
    check('Forward opens it again', true);
    await p.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await p.getByRole('button', { name: 'New project' }).click();
    await panel.getByRole('button').filter({ hasText: /STEM, AI/ }).click();
    await panel.getByLabel('Name', { exact: true }).fill('Half a project');
    answer = false;
    await panel.getByRole('button', { name: 'Pick a different starting point' }).click();
    check('changing the starting point asks before dropping typing', asked.length === 4 && (await panel.getByLabel('Name', { exact: true }).inputValue()) === 'Half a project', asked);
    answer = true;
    await p.reload();
    check('a reload with typing asks', asked.at(-1) === 'beforeunload', asked);
  });

  await step('keyboard', p, async () => {
    await p.goto(`${BASE}/projects?project=${project.id}`);
    const add = panel.getByRole('button', { name: 'Add a funding source' });
    await add.focus();
    await p.keyboard.press('Enter');
    await panel.getByRole('button', { name: 'Cancel' }).press('Enter');
    await p.waitForTimeout(200);
    check('closing an inline form returns the keyboard to its button', (await p.evaluate(() => document.activeElement.textContent)).includes('Add a funding source'));
    await p.goto(`${BASE}/today`);
    await p.getByRole('button', { name: 'Mark done: First task' }).press('Enter');
    await p.getByText('Done: First task').waitFor();
    await p.waitForTimeout(200);
    check('after Mark done the keyboard is on the next row', (await p.evaluate(() => document.activeElement.textContent)).includes('Second task'));
    check('the page has its own name', (await p.title()) === 'Today | GrantFinder', await p.title());
  });

  await step('missing', p, async () => {
    for (const [query, kind] of [['project=prj_gone', 'project'], ['pursuit=pur_gone', 'pursuit']]) {
      await p.goto(`${BASE}/projects?${query}`);
      await p.getByText(`That ${kind} is no longer in your list.`).waitFor();
      check(`a link to a deleted ${kind} says so`, true);
    }
    await p.getByRole('button', { name: 'OK', exact: true }).click();
    check('and OK clears it', !p.url().includes('pursuit'));
  });

  await step('long', p, async () => {
    for (const width of [1280, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await p.goto(`${BASE}/projects`);
      await p.locator('tbody tr').first().waitFor();
      const spill = await p.evaluate(() => [...document.querySelectorAll('tbody td')].filter((cell) => cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.innerText.slice(0, 30)));
      check(`${width}: long names and large amounts stay in their column`, spill.length === 0, spill);
    }
    await p.setViewportSize({ width: 640, height: 450 });
    const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('200% zoom: nothing runs off the side', over <= 0, over);
  });

  await step('look', p, async () => {
    for (const theme of ['dark', 'light']) {
      const q = await open(browser, who, { theme });
      // Before any app code runs, the page already has the saved theme.
      await q.route('**/_next/static/**/*.js', (route) => route.abort());
      await q.goto(`${BASE}/today`, { waitUntil: 'commit' });
      await q.waitForSelector('body', { state: 'attached' });
      check(`${theme}: the first paint is already ${theme}`, (await q.evaluate(() => document.documentElement.classList.contains('light'))) === (theme === 'light'));
      await q.unroute('**/_next/static/**/*.js');
      await q.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
      const edge = await q.evaluate(`(() => { const l = ${luminance}; const box = document.querySelector('main input'); const s = getComputedStyle(box); const a = l(s.borderTopColor), b = l(s.backgroundColor); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); })()`);
      check(`${theme}: the edge of a text box is 3:1 or better`, edge >= 3, edge);
      const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await fresh.addInitScript((look) => localStorage.setItem('grantfinder_theme', look), theme);
      const front = await fresh.newPage();
      await front.goto(`${BASE}/`, { waitUntil: 'networkidle' });
      const found = await violations(front);
      check(`${theme}: sign-in has readable buttons and headings in order`, found.length === 0, found);
      await front.screenshot({ path: `${ARTIFACTS}/workspace-signin-${theme}.png`, fullPage: true });
      await fresh.close();
      await q.context().close();
    }
  });

  await step('phone', p, async () => {
    const q = await open(browser, who, { width: 390, height: 844, touch: true });
    for (const at of ['/today', '/opportunities', '/projects', '/correspondence', '/awards', `/awards?id=${award.id}`]) {
      await q.goto(BASE + at, { waitUntil: 'networkidle' });
      const report = await q.evaluate(() => {
        const small = [...document.querySelectorAll('main button, main select, main input:not([type=checkbox]):not([type=file]), header button, nav a')].filter((el) => {
          const box = el.getBoundingClientRect();
          return box.width && getComputedStyle(el).visibility !== 'hidden' && box.height < 43.5;
        });
        return { over: document.documentElement.scrollWidth - window.innerWidth, small: small.map((el) => `${el.innerText || el.ariaLabel || el.id} ${Math.round(el.getBoundingClientRect().height)}`) };
      });
      check(`phone ${at.split('?id')[0]}${at.includes('?id') ? ' record' : ''}: fits, and controls are big enough for a thumb`, report.over <= 0 && report.small.length === 0, report);
      await q.screenshot({ path: `${ARTIFACTS}/workspace-touch-${at.replace(/\W+/g, '-').slice(0, 14)}-390.png`, fullPage: true });
    }
    await q.context().close();
  });

  await step('paper', p, async () => {
    await p.setViewportSize({ width: 820, height: 1100 });
    await p.goto(`${BASE}/awards?id=${award.id}`, { waitUntil: 'networkidle' });
    await p.emulateMedia({ media: 'print' });
    const paper = await p.evaluate(`(() => { const l = ${luminance}; return { paper: l(getComputedStyle(document.body).backgroundColor), buttons: [...document.querySelectorAll('button, header, nav')].filter((el) => el.offsetParent !== null).map((el) => el.innerText.slice(0, 30)), text: document.body.innerText.includes('Reading award') }; })()`);
    check('a printed award is dark on white, with no menu or buttons', paper.paper > 0.9 && paper.text && paper.buttons.length === 0, paper);
    await p.screenshot({ path: `${ARTIFACTS}/workspace-print-award.png`, fullPage: true });
    await p.emulateMedia({ media: 'screen' });
    await p.setViewportSize({ width: 1440, height: 900 });
  });

  await step('ended', p, async () => {
    const q = await open(browser, who);
    q.on('dialog', (dialog) => void dialog.accept());
    await q.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
    await q.getByRole('textbox', { name: 'Add a task' }).fill('Call the diocese');
    await q.route('**/api/workspace/tasks', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"Invalid token"}' }));
    await q.getByRole('button', { name: 'Add task' }).click();
    await q.getByText(/Your sign-in ended, so this was not saved/).waitFor();
    check('an ended sign-in keeps the page and the typing', new URL(q.url()).pathname === '/today' && (await q.getByRole('textbox', { name: 'Add a task' }).inputValue()) === 'Call the diocese', q.url());
    await q.unroute('**/api/workspace/tasks');
    const other = await person();
    await q.evaluate((token) => localStorage.setItem('auth_token', token), other.token);
    await q.getByRole('button', { name: 'Add task' }).click();
    await q.waitForTimeout(700);
    const leaked = (await other.api('GET', '/api/workspace/tasks')).data.items;
    check('someone else signing in does not receive it', leaked.length === 0 && (await q.getByRole('textbox', { name: 'Add a task' }).inputValue()) === 'Call the diocese', leaked);
    await q.evaluate((token) => localStorage.setItem('auth_token', token), who.token);
    await q.getByRole('button', { name: 'Add task' }).click();
    await q.getByText('Added: Call the diocese').waitFor();
    check('the same person signing in again can save it', (await who.api('GET', '/api/workspace/tasks')).data.items.some((task) => task.title === 'Call the diocese'));
    await q.context().close();
  });

  await step('shared', p, async () => {
    // Two people, one after the other, in the same tab without a reload.
    const first = await person();
    const key = { api_key: 'sk-ant-test-key-0000' };
    await first.api('POST', '/api/auth/api-key', key);
    const q = await open(browser, first);
    q.on('dialog', (dialog) => void dialog.accept());
    await q.goto(`${BASE}/awards`, { waitUntil: 'networkidle' });
    await q.getByRole('button', { name: 'From a letter' }).first().click();
    const letter = () => q.getByRole('dialog').locator('textarea').first();
    await letter().fill('We are pleased to award you a grant.');
    await q.keyboard.press('Escape');
    await q.getByRole('dialog').waitFor({ state: 'detached' });
    await q.getByRole('button', { name: 'From a letter' }).first().click();
    check('a pasted letter is still there after closing the window', (await letter().inputValue()).startsWith('We are pleased'));
    await q.keyboard.press('Escape');
    await q.getByRole('link', { name: 'Account and sign out' }).click();
    await q.getByRole('button', { name: 'Sign out' }).click();
    await q.getByRole('button', { name: /guest/i }).first().click();
    await q.waitForURL('**/dashboard');
    const token = await q.evaluate(() => localStorage.getItem('auth_token'));
    await fetch(`${BASE}/api/auth/api-key`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(key) });
    await q.getByRole('link', { name: 'Workspace' }).first().click();
    await q.getByRole('link', { name: 'Awards', exact: true }).click();
    await q.getByRole('button', { name: 'From a letter' }).first().click();
    check('the next person signing in does not see it', (await letter().inputValue()) === '', await letter().inputValue());
    await q.context().close();
  });

  await step('twice', p, async () => {
    await p.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
    await p.getByRole('textbox', { name: 'Add a task' }).fill('Only once');
    await p.route('**/api/workspace/tasks', async (route) => {
      await new Promise((done) => setTimeout(done, 600));
      await route.continue();
    });
    await p.getByRole('button', { name: 'Add task' }).dblclick();
    await p.getByText('Added: Only once').waitFor();
    await p.unroute('**/api/workspace/tasks');
    const saved = (await who.api('GET', '/api/workspace/tasks')).data.items.filter((task) => task.title === 'Only once');
    check('a double click on a slow connection adds one task', saved.length === 1, saved.length);
  });
  await p.context().close();
};
