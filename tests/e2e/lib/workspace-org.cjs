/** Browser checks for who grants are checked for: St. Theresa in one click, any other parish or school by answering first. */
const { ARTIFACTS, BASE, check, open, person, step } = require('./workspace-kit.cjs');

const shot = (page, name) => page.screenshot({ path: `${ARTIFACTS}/org-${name}.png`, fullPage: true });
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

module.exports = async (browser) => {
  const u = await person(browser);
  const p = await open(browser, u);
  await step('org-choice', p, async () => {
    await p.goto(BASE + '/opportunities');
    await p.getByRole('heading', { name: 'Which organization are you working for?' }).waitFor();
    check('Opportunities asks who it is for before listing anything', (await p.getByRole('tab').count()) === 0);
    await shot(p, 'choice-1440');
  });
  await step('org-st-theresa', p, async () => {
    await p.getByRole('button', { name: 'Use St. Theresa' }).click();
    await p.getByRole('tab', { name: /Best for St. Theresa/ }).waitFor();
    check('it opens on the grants that suit St. Theresa', (await p.getByRole('tab', { name: /Best for St. Theresa/ }).getAttribute('aria-selected')) === 'true');
    check('it says whose facts were used', await p.getByText(/Checked for St. Theresa Catholic Church and School in Austin, Travis County, TX/).isVisible());
    const levels = await p.locator('tbody tr').evaluateAll((rows) => rows.map((row) => (/Start here/.test(row.innerText) ? 0 : /Worth a look/.test(row.innerText) ? 1 : 9)));
    check('Start here comes first, then Worth a look', levels.length > 30 && levels.every((x, i) => x < 9 && (!i || x >= levels[i - 1])), levels.join(''));
    await shot(p, 'st-theresa-best-1440');
    await p.getByRole('button', { name: /^Kenedy Memorial Foundation Grants/ }).click();
    const panel = p.getByRole('dialog');
    await panel.getByText('Is it right for St. Theresa?').waitFor();
    check('the reason, the idea and the first step are there', (await panel.getByText('An idea to test').isVisible()) && (await panel.getByText('First step', { exact: true }).isVisible()));
    check('eligibility is still shown on its own', await panel.getByText('Can you apply?').isVisible());
    await p.screenshot({ path: `${ARTIFACTS}/org-st-theresa-panel.png` });
    await p.keyboard.press('Escape');
    check('closing the panel stays on the same tab', (await p.getByRole('tab', { name: /Best for St. Theresa/ }).getAttribute('aria-selected')) === 'true');
  });
  await step('org-tax', p, async () => {
    const count = async () => Number((await p.getByRole('tab', { name: /Verify first/ }).innerText()).replace(/\D/g, ''));
    const before = await count();
    await p.getByRole('link', { name: 'Confirm it' }).click();
    await p.waitForURL('**/organization');
    check('nothing to save until the box is ticked', await p.getByRole('button', { name: 'Save the tax status' }).isDisabled());
    await p.getByLabel(/501\(c\)\(3\) under/).check();
    await p.getByRole('button', { name: 'Save the tax status' }).click();
    await p.waitForURL('**/opportunities');
    await p.getByRole('tab', { name: /Verify first/ }).waitFor();
    check('confirming the tax ruling settles grants that waited on it', (await count()) < before, `${before} then ${await count()}`);
    await p.goto(BASE + '/today');
    await p.getByText('Finish setting up').waitFor();
    check('Today moves on to the first project', await p.getByRole('link', { name: /Add your first project/ }).isVisible());
  });

  const w = await person(browser);
  await step('org-wrong-pick', p, async () => {
    const m = await open(browser, w);
    await m.goto(BASE + '/organization');
    await m.getByRole('button', { name: 'Use St. Theresa' }).click();
    await m.getByRole('tab', { name: /Best for St. Theresa/ }).waitFor();
    await m.goto(BASE + '/organization');
    await m.getByRole('button', { name: /This isn't us/ }).click();
    check('picking St. Theresa by mistake can be undone, from a blank form', (await m.getByLabel('Name of your parish or school').inputValue()) === '' && (await m.getByLabel('City').inputValue()) === '');
    await m.getByLabel('Name of your parish or school').fill('[Parish Name]');
    await m.getByLabel('What are you looking for grants for?').selectOption('both');
    await m.getByLabel('City').fill('Houston');
    await m.getByLabel('State', { exact: true }).fill('TX');
    await m.getByLabel('County').fill('Harris');
    await m.getByLabel('Diocese').fill('Archdiocese of Galveston-Houston');
    await m.getByRole('button', { name: 'Check grants for us' }).click();
    await m.getByText(/Checked for \[Parish Name\] in Houston, Harris County, TX/).waitFor();
    check('and no St. Theresa advice is left', (await m.getByRole('tab', { name: /St. Theresa/ }).count()) === 0);
    await m.close();
  });

  const v = await person(browser);
  const q = await open(browser, v, { width: 390, height: 844, touch: true, theme: 'light' });
  await step('org-other', q, async () => {
    await q.goto(BASE + '/organization');
    await q.getByRole('button', { name: 'Tell us about yours' }).click();
    check('the questions fit a phone', await wide(q));
    await shot(q, 'questions-390-light');
    await q.getByRole('button', { name: 'Check grants for us' }).click();
    check('nothing is saved while answers are missing', (await v.api('GET', '/api/workspace/organization')).data.ready === false);
    await q.getByLabel('Name of your parish or school').fill('[Parish Name]');
    await q.getByLabel('What are you looking for grants for?').selectOption('parish');
    check('a parish is not asked for students', (await q.getByLabel(/Number of students/).count()) === 0);
    await q.getByLabel('City').fill('Houston');
    await q.getByLabel('State', { exact: true }).fill('TX');
    await q.getByLabel('County').fill('Haris');
    await q.getByLabel('Diocese').fill('Archdiocese of Galveston-Houston');
    await q.getByLabel('Teacher training').check();
    await q.getByRole('button', { name: 'Check grants for us' }).click();
    await q.getByText(/isn't a county we know/).waitFor();
    check('a misspelled county is explained and the answers stay', (await q.getByLabel('City').inputValue()) === 'Houston');
    await q.getByLabel('County').fill('Harris');
    await q.getByRole('button', { name: 'Check grants for us' }).click();
    await q.waitForURL('**/opportunities');
    await q.getByRole('tab', { name: /Pursue now/ }).waitFor();
    check('no St. Theresa advice for anyone else', (await q.getByText(/St. Theresa/).count()) === 0);
    check('it says whose facts were used', await q.getByText(/Checked for \[Parish Name\] in Houston, Harris County, TX/).isVisible());
    check('the list fits a phone', await wide(q));
    await shot(q, 'other-list-390-light');
  });
  await step('org-missing', q, async () => {
    const w = await person(browser);
    await w.api('PUT', '/api/processing/profile', { organization_name: '[School Name]', organization_type: 'school', city: 'Waco', state: 'TX' });
    await w.api('POST', '/api/discovery/seed');
    const z = await open(browser, w);
    await z.goto(BASE + '/opportunities');
    await z.getByText(/Your county and diocese are missing/).waitFor();
    await shot(z, 'missing-1440');
    await z.getByRole('link', { name: 'Add them' }).click();
    await z.getByRole('heading', { name: 'Still needed: county and diocese' }).waitFor();
    check('what is known is filled in already', (await z.getByLabel('City').inputValue()) === 'Waco');
    await z.getByLabel('County').fill('McLennan');
    await z.getByLabel('Diocese').fill('Diocese of Austin');
    await z.getByRole('button', { name: 'Check grants for us' }).click();
    await z.waitForURL('**/opportunities');
    await z.getByText(/Checked for \[School Name\] in Waco, McLennan County, TX/).waitFor();
    check('the reminder goes away once answered', (await z.getByText(/missing, so some/).count()) === 0);
    await z.context().close();
  });
  await p.context().close();
  await q.context().close();
};
