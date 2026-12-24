/**
 * Browser checks for the workspace: funder correspondence and awards, with and without an API key, by mouse and by keyboard.
 * Run by run_e2e.sh as part of the "workspace" phase. Each file signs in as its own new guest.
 */
const { ARTIFACTS, BASE, MOCK, check, iso, monthDay, open, person, step } = require('./workspace-kit.cjs');
module.exports = async (browser) => {
  await fetch(`${MOCK}/__reset`, { method: 'POST' });
  const me = await person(browser);
  const page = await open(browser, me, { width: 1280, theme: 'light', clipboard: true });
  const ctx = page.context();
  const api = async (...call) => (await me.api(...call)).data;
  const btn = (name, exact = true) => page.getByRole('button', { name, exact: typeof name === 'string' ? exact : undefined });
  const see = async (text, name = String(text)) => {
    try {
      await page.getByText(text).first().waitFor();
      check(name, true);
    } catch {
      check(`sees: ${name}`, false);
    }
  };
  const LETTER = `Example Community Foundation\nThe Example Community Foundation is pleased to award St. Example School $30,000 for its Reading Program Grant, agreement no. EX-2024-118. You requested $50,000.\nThe term runs from July 1, 2024 through June 30, 2025. The funds may be used only for books and tutoring in grades K-5.\n$20,000 will be paid on August 15, 2024 and $10,000 will be paid after the interim report is accepted.\nThe school must show $5,000 in matching funds before payment.\nAn interim report is due January 15, 2025, and a final report is due 30 days after the term ends.\nBudget. Books: $18,000. Tutoring: $12,000. We expect at least 150 students served.`;
  const EMAIL = `Dear St. Example School,\n\nOur board liked your reading lab request. Please send a revised budget request of no more than $18,500.\nHow many students will use the reading lab each week? Who will supervise the lab after school?\n\nThe program office`;

  await step('mail-nokey', page, async () => {
    await page.goto(`${BASE}/correspondence`);
    await see('No messages yet');
    await btn('Log a message').first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save the message' }).click();
    await see('Enter the funder this message');
    const d = page.getByRole('dialog');
    await d.getByLabel('Funder', { exact: true }).fill('Example Foundation');
    await d.getByLabel('Subject').fill('Your reading lab request');
    await d.getByLabel('Message', { exact: true }).fill(EMAIL);
    await d.getByLabel('Reply due').fill(iso(9));
    await d.getByLabel('Owner').fill('Principal');
    await page.keyboard.press('Escape');
    await see('Discard what you typed?');
    await btn('Keep editing').click();
    check('typed text kept', (await d.getByLabel('Subject').inputValue()) === 'Your reading lab request');
    await d.getByRole('button', { name: 'Save the message' }).click();
    await page.waitForURL(/id=cor_/);
    await see('Original message');
    await see('needs a Claude API key');
    await btn('Add one').click();
    await page.getByLabel('What do they need?').fill('Who signs?');
    await btn('Add').click();
    await see('Who signs?');
    await page.getByLabel('Our answer').fill('The pastor signs.');
    await btn('Save').click();
    await see('Answered');
    // by hand reply with a promise
    await btn('Write it myself').click();
    await page.getByLabel('Reply', { exact: true }).fill('Thank you.\n\nWe will send the budget next week.');
    await btn('Save the draft').click();
    await see('Commitment');
    await btn('Approve this reply').click();
    await see("This reply can't be approved yet");
    await see(/Confirm you agree to this promise/);
    await page.screenshot({ path: `${ARTIFACTS}/workspace-refused.png`, fullPage: true });
    await page.getByLabel('We agree to do this.').check();
    await page.waitForTimeout(500);
    await btn('Approve this reply').click();
    await btn('Copy the reply').waitFor();
    await btn('Copy the reply').click();
    await see(/Copied\. Paste it/);
    check('clipboard', /We will send the budget/.test(await page.evaluate(() => navigator.clipboard.readText())));
    await btn('Edit it').click();
    await page.getByLabel('Reply', { exact: true }).fill('Thank you.');
    await btn('Save the draft').click();
    await btn('Approve this reply').click();
    await btn('I sent it').click();
    await see(/Recorded as sent on/);
    await see('Reply sent');
    await page.getByText('Earlier drafts').click();
  });
  await step('mail-ai', page, async () => {
    await api('POST', '/api/auth/api-key', { api_key: 'sk-ant-test-key-0000' });
    const m = await api('POST', '/api/correspondence', { funder: 'Example Foundation', subject: 'Lab', body: EMAIL, message_date: iso(-2) });
    await fetch(`${MOCK}/__delay`, { method: 'POST', body: JSON.stringify({ ms: 4000, prompt_id: 'correspondence_extract_v1' }) });
    await page.goto(`${BASE}/correspondence?id=${m.id}`);
    await btn('Find the questions').click();
    await see('Reading the message.');
    await page.getByRole('link', { name: 'Awards' }).click();
    await page.waitForURL(/awards/);
    await page.goBack();
    await see('Reading the message.', 'progress after coming back');
    await page.reload();
    await see('Reading the message.', 'progress after reload');
    await see('How many students will use the reading lab each week?');
    await page.getByText('Request', { exact: true }).waitFor();
    await btn('Show in the message').first().click();
    await page.locator('mark').first().waitFor();
    await fetch(`${MOCK}/__delay`, { method: 'POST', body: JSON.stringify({ ms: 0 }) });
    const a = page.getByLabel('Our answer');
    await a.nth(0).fill('18,000 dollars');
    await a.nth(1).fill('140 students a week');
    await btn('Save').nth(0).click();
    await page.waitForTimeout(800);
    check('second typed answer survives first save', (await page.getByLabel('Our answer').first().inputValue()) === '140 students a week');
    await btn('Save').nth(0).click();
    await page.waitForTimeout(600);
    await btn('Not needed').first().click();
    await see('Not needed');
    await btn('Draft a reply').click();
    await see('What this reply claims');
    await page.screenshot({ path: `${ARTIFACTS}/workspace-draft.png`, fullPage: true });
    check('unanswered or blanks listed', await page.getByText('Before you approve').count());
    // conflict
    await btn('Edit details').click();
    await page.getByRole('dialog').getByLabel('Owner').fill('Pastor');
    const cur = await api('GET', `/api/correspondence/${m.id}`);
    await api('PUT', `/api/correspondence/${m.id}`, { response_due: iso(20), version: cur.version });
    await btn('Save').last().click();
    await see(/changed somewhere else/);
    await btn('Load the latest version').click();
    await page.waitForTimeout(700);
    check('typed owner kept', (await page.getByRole('dialog').getByLabel('Owner').inputValue()) === 'Pastor');
    check('their date shown', (await page.getByRole('dialog').getByLabel('Reply due').inputValue()) === iso(20));
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(700);
    const after = await api('GET', `/api/correspondence/${m.id}`);
    check('both changes saved', after.owner_role === 'Pastor' && after.response_due === iso(20), after.owner_role);
    await btn('Close without a reply').click();
    await btn('Reopen').click();
    await btn('Close without a reply').waitFor();
  });
  await step('mail-replied', page, async () => {
    const m = await api('POST', '/api/correspondence', { funder: 'Example Foundation', subject: 'Quick one', body: 'Please confirm receipt.' });
    await page.goto(`${BASE}/correspondence?id=${m.id}`);
    await btn('I already replied').click();
    await page.getByRole('dialog').getByLabel('Message', { exact: true }).fill('Received, thank you.');
    await btn('Save the message').click();
    await see('Your reply is saved as its own message');
    await btn('Reopen').waitFor();
    // file only
    await page.goto(`${BASE}/correspondence`);
    await btn('Log a message').first().click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Funder', { exact: true }).fill('F');
    await d.getByLabel('Subject').fill('Letter file');
    await page
      .locator('#log-file')
      .setInputFiles({ name: 'letter.txt', mimeType: 'text/plain', buffer: Buffer.from('We would like to visit in spring. Please suggest two dates.') });
    await btn('Save the message').click();
    await see('We would like to visit in spring');
    await btn('Delete').click();
    await btn('Delete the message').click();
    await page.waitForURL(/correspondence$/);
    await page.getByRole('button', { name: /^Show/ }).click();
    await see('Quick one');
    check('deleted one gone', (await page.getByText('Letter file').count()) === 0);
  });
  await step('award-letter', page, async () => {
    await page.goto(`${BASE}/awards`);
    await see('No awards yet');
    await btn('From a letter').first().click();
    await page.getByLabel('Letter or agreement').fill(LETTER);
    await btn('Read the letter').click();
    await see('Check what the letter says');
    await see('Payments in the letter');
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${ARTIFACTS}/workspace-letter.png` });
    await btn('Save the award').click();
    await page.waitForURL(/id=awd_/);
    await see('Reading Program Grant');
    await see('$30,000');
  });
  let id = '';
  await step('award-work', page, async () => {
    id = (await api('GET', '/api/awards')).items[0].id;
    await page.goto(`${BASE}/awards?id=${id}`);
    await see('Payments from the funder');
    await btn('Edit', true).first().click();
    await page.getByRole('dialog').getByLabel('Status').selectOption('active');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await see(/condition is not met yet/i);
    await btn('Cancel').click();
    await btn('Discard').click();
    await page.locator('#conditions input[type=checkbox]').first().click();
    await page.locator('#conditions').getByText('Met', { exact: true }).waitFor();
    await btn('Edit', true).first().click();
    await page.getByRole('dialog').getByLabel('Status').selectOption('active');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Active', { exact: true }).first().waitFor();
    await btn(/^Record .* as received/)
      .first()
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await btn('Add an expense').click();
    let d = page.getByRole('dialog');
    await d.getByLabel('What it was for').fill('Books');
    await d.getByLabel('Amount').fill('19,000.50');
    await d.getByLabel('Date spent').fill('2024-10-01');
    await d.getByLabel('Budget line').selectOption({ label: 'Books' });
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await d.waitFor({ state: 'detached' });
    await see('$1,000.50 over');
    await btn('Edit Books').first().click();
    d = page.getByRole('dialog');
    await d.getByLabel(/Why spending differs/).fill('Paper prices rose');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await d.waitFor({ state: 'detached' });
    await see('Paper prices rose');
    await btn('Add a result').click();
    d = page.getByRole('dialog');
    await d.getByLabel('What is measured').fill('Teachers trained');
    await d.getByLabel('Measured', { exact: true }).fill('6');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await see(/Say where the measured result came from/);
    await d.getByLabel(/Where the measurement/).fill('Sign-in sheets');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await d.waitFor({ state: 'detached' });
    await btn('Add a change').click();
    d = page.getByRole('dialog');
    await d.getByLabel(/What you are asking for/).fill('More time');
    await d.getByLabel('New end of term').fill('2025-09-30');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await d.waitFor({ state: 'detached' });
    await btn('Funder approved it').click();
    await see('The award will change to match:');
    await btn('Approved, apply the change').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await see(/Sep 30, 2025/);
    const a = await api('GET', `/api/awards/${id}`);
    check('amendment applied', a.term_end === '2025-09-30' && a.amendments[0].previous.term_end === '2025-06-30');
    check('budget intact', a.budget.length === 2 && a.budget[0].variance_reason);
  });
  await step('award-report', page, async () => {
    id ||= (await api('GET', '/api/awards')).items[0].id;
    await page.goto(`${BASE}/awards?id=${id}`);
    await btn(/^Open .*nterim/)
      .first()
      .click();
    await btn('Draft it from the record').click();
    await page.getByLabel('Report draft').waitFor();
    await btn('Approve this report').click();
    await see("This report can't be approved yet");
    await see(/Still to fill in/i);
    await page.getByLabel('Report draft').fill('We trained 6 teachers.\n\nWe served 500 students.\n\nWe will send photos in May.');
    await btn('Save the draft').click();
    await see('Nothing in the record backs this');
    await see(/Teachers trained: 6/);
    await page.screenshot({ path: `${ARTIFACTS}/workspace-report.png`, fullPage: true });
    for (const l of ['I checked this and it is true.', 'We agree to do this.']) {
      const c = page.getByLabel(l);
      if (await c.count()) {
        await c.first().click();
        await page.waitForTimeout(700);
        check(`confirm saved: ${l}`, await c.first().isChecked());
      }
    }
    await btn('Approve this report').click();
    await btn('Copy the report').waitFor();
    await page.getByLabel(/Receipt/).fill('Portal 1234');
    await btn('I submitted it').click();
    await see(/Receipt: Portal 1234/);
    const a = await api('GET', `/api/awards/${id}`);
    check(
      'submitted',
      a.reports.some((r) => r.status === 'submitted' && r.receipt === 'Portal 1234'),
    );
  });
  await step('award-close', page, async () => {
    id ||= (await api('GET', '/api/awards')).items[0].id;
    await page.goto(`${BASE}/awards?id=${id}`);
    await btn('Delete', true).click();
    await btn('Delete the award').click();
    await see(/can't be deleted/);
    await btn('Cancel').click();
    await btn('Close', true).first().click();
    await btn('Close the award').click();
    await see('Still open on this award');
    await page.screenshot({ path: `${ARTIFACTS}/workspace-close.png` });
    await page.getByLabel('Why it can be closed now').fill('Funder agreed');
    await btn('Close it anyway').click();
    await btn('Reopen').waitFor();
    await see('Closed', 'closed');
    check('locked', (await btn('Add an expense').count()) === 0);
    await btn('Edit', true).first().click();
    await page.getByRole('dialog').getByLabel('Notes').fill('Archived');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await see('Archived');
    await btn('Reopen').click();
    await btn('Reopen it').click();
    await btn('Add an expense').waitFor();
    await btn('Start a renewal').click();
    await btn('Start the renewal').click();
    await see('Waiting for a decision');
    await see('Renews');
  });
  await step('award-import', page, async () => {
    await page.goto(`${BASE}/awards`);
    await btn('From a spreadsheet').click();
    await page
      .locator('#import-file')
      .setInputFiles({
        name: 'a.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'Award name,Funder,Award number,Status,Requested,Awarded,Term start,Term end\nLibrary Grant,Sample Fund,,active,,"$5,000",2026-01-01,\nReading Program Grant,Example Community Foundation,EX-2024-118,active,,30000,,\n,Sample Fund,,,,,,\nBad money,Sample Fund,,active,,about 5k,,\n',
        ),
      });
    await see(/1 award ready to add/);
    await page.screenshot({ path: `${ARTIFACTS}/workspace-import.png` });
    await btn('Add 1 award').click();
    await see('1 award added');
    await btn('Done').click();
    await see('Library Grant');
    await page.getByLabel('Funder').selectOption('Sample Fund');
    await see(/1 of \d awards/);
    await page.locator('a', { hasText: 'Library Grant' }).click();
    await page.getByRole('link', { name: 'Log a message' }).click();
    await page.getByRole('dialog').getByLabel('Subject').fill('About the library');
    await page.getByRole('dialog').getByLabel('Message', { exact: true }).fill('Hello');
    await page.getByRole('dialog').getByLabel('Award', { exact: true }).waitFor();
    await btn('Save the message').click();
    await page.waitForURL(/id=cor_/);
    await see('Sample Fund');
    await page.getByRole('link', { name: 'Library Grant' }).click();
    await see('About the library');
    await btn('Delete', true).click();
    await btn('Delete the award').click();
    await page.waitForURL(/awards$/);
  });
  await step('missing', page, async () => {
    await page.goto(`${BASE}/awards?id=nope`);
    await see('Award not found');
    await page.goto(`${BASE}/correspondence?id=cor_nope`);
    await see(/not found/i);
  });
  await step('trouble', page, async () => {
    await api('POST', '/api/auth/api-key', { api_key: 'sk-ant-test-key-0000' });
    await ctx.route('**/api/correspondence', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"Storage is busy. Try again."}' }));
    await page.goto(`${BASE}/correspondence`);
    await see('Storage is busy. Try again.');
    await ctx.unroute('**/api/correspondence');
    await btn(/again|retry/i)
      .first()
      .click();
    await btn('Log a message').first().waitFor();
    // keyboard only
    await btn('Log a message').first().focus();
    await page.keyboard.press('Enter');
    const d = page.getByRole('dialog');
    await d.waitFor();
    const tab = async (label) => {
      for (let i = 0; i < 20; i++) {
        if (await d.getByLabel(label, { exact: true }).evaluate((e) => e === document.activeElement)) return;
        await page.keyboard.press('Tab');
      }
      throw new Error(`tab never reached ${label}`);
    };
    await tab('Funder');
    await page.keyboard.type('Keyboard Fund');
    await tab('Subject');
    await page.keyboard.type('Typed by keyboard');
    await tab('Message');
    await page.keyboard.type('Hello there.');
    await ctx.route('**/api/correspondence', (r) => (r.request().method() === 'POST' ? r.abort() : r.continue()));
    await btn('Save the message').click();
    await d.getByRole('alert').waitFor();
    check('text kept after a failed save', (await d.getByLabel('Subject').inputValue()) === 'Typed by keyboard');
    await ctx.unroute('**/api/correspondence');
    // upload fails, then retry
    await page.locator('#log-file').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('Attached words for the test.') });
    await ctx.route('**/attachments', (r) => r.abort());
    await btn('Save the message').click();
    await page.waitForTimeout(1500);
    check(
      'the error is on screen',
      await d
        .getByRole('alert')
        .first()
        .evaluate((e) => {
          const r = e.getBoundingClientRect();
          return r.top > 0 && r.bottom < innerHeight - 90;
        }),
    );
    await ctx.unroute('**/attachments');
    const retry = d.getByRole('button', { name: /upload|again|save/i }).last();
    if (await d.count()) await retry.click();
    await see('a.txt');
    check('no duplicate after retry', (await api('GET', '/api/correspondence')).items.filter((m) => m.subject === 'Typed by keyboard').length === 1);
    // unsaved award form + conflict
    const a = await api('POST', '/api/awards', { title: 'Conflict Grant', funder: 'Sample Fund', awarded_cents: 100000, status: 'active' });
    await page.goto(`${BASE}/awards?id=${a.id}`);
    await btn('Edit', true).first().click();
    const e = page.getByRole('dialog');
    await e.getByLabel('Notes').fill('Mine');
    await api('PUT', `/api/awards/${a.id}`, { purpose: 'Theirs', version: a.version });
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    await see(/changed somewhere else/);
    await btn('Load the latest version').click();
    await page.waitForTimeout(700);
    check('award: typed kept', (await e.getByLabel('Notes').inputValue()) === 'Mine');
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    await e.waitFor({ state: 'detached' });
    const b = await api('GET', `/api/awards/${a.id}`);
    check('award: both kept', b.notes === 'Mine' && b.purpose === 'Theirs', [b.notes, b.purpose]);
    // AI failure
    await fetch(`${MOCK}/__fail`, {
      method: 'POST',
      body: JSON.stringify({ prompt_id: 'correspondence_extract_v1', status: 400, type: 'invalid_request_error', times: 5 }),
    });
    const m = await api('POST', '/api/correspondence', { funder: 'F', subject: 'Fails', body: 'Please answer.' });
    await page.goto(`${BASE}/correspondence?id=${m.id}`);
    await btn('Find the questions').click();
    await page.getByRole('alert').filter({ hasText: /./ }).first().waitFor();
    await page.waitForTimeout(500);
    check('can try again', await btn('Find the questions').isEnabled());
    // phone, nothing scrolls sideways
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/awards', '/correspondence', `/awards?id=${a.id}`, `/correspondence?id=${m.id}`]) {
      await page.goto(BASE + path);
      await page.waitForTimeout(700);
      check(`no sideways scroll ${path}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    // unnamed controls
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll('main button, main input:not([type=hidden]):not([aria-hidden]), main select, main textarea')]
        .filter((e) => !(e.innerText?.trim() || e.getAttribute('aria-label') || e.labels?.length || e.getAttribute('aria-labelledby')))
        .map((e) => e.outerHTML.slice(0, 120)),
    );
    check('every control is named', unnamed.length === 0, unnamed);
  });

  await fetch(`${MOCK}/__reset`, { method: 'POST' });
};
