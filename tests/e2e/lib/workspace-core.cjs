/**
 * Browser checks for the workspace: Today, Opportunities, Projects, backup and restore, and where sign-in lands.
 * Run by run_e2e.sh as part of the "workspace" phase. Each file signs in as its own new guest.
 */
const { ARTIFACTS, BASE, MOCK, check, iso, monthDay, open, person, step } = require('./workspace-kit.cjs');
const fs = require('fs');
module.exports = async (browser) => {
  const u = await person(browser);
  let p = await open(browser, u);
  await step('empty', p, async () => {
    await p.goto(BASE + '/');
    await p.waitForURL('**/organization');
    check('a new person is asked who they are', await p.getByRole('heading', { name: 'Which organization are you working for?' }).waitFor().then(() => true));
    for (const x of ['today', 'opportunities', 'projects']) {
      await p.goto(BASE + '/' + x, { waitUntil: 'networkidle' });
      await p.screenshot({ path: `${ARTIFACTS}/workspace-real-empty-${x}-1440.png`, fullPage: true });
    }
    check('empty projects', await p.getByText('No projects yet').isVisible());
  });
  await u
    .api('PUT', '/api/processing/profile', { organization_name: 'St. Example', organization_type: 'both', city: 'Austin', state: 'TX', has_school: true })
    .then((r) => check('profile', r.status === 200, r));
  const seeded = await u.api('POST', '/api/discovery/seed');
  check('seed', seeded.status === 200, seeded);
  await step('landing', p, async () => {
    const seen = [];
    p.on('framenavigated', (x) => seen.push(new URL(x.url()).pathname));
    await p.goto(BASE + '/');
    await p.waitForURL('**/today');
    check('profile lands on today, no setup flash', !seen.includes('/dashboard') && !seen.includes('/organization'), seen.join());
    await p.getByText('Finish setting up').waitFor();
  });
  await step('applicant', p, async () => {
    await p.goto(BASE + '/projects#applicants');
    await p.getByRole('button', { name: /Check and save St. Example \(school\)/ }).click();
    await p.getByLabel('Tax status').selectOption('501c3_group_exemption');
    await p.getByLabel('How you know').fill('IRS 12-3456789');
    await p.getByLabel('County', { exact: true }).fill('Travis');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText(/tax ID \(EIN\)/).waitFor();
    check('EIN refused, form kept', (await p.getByLabel('County', { exact: true }).inputValue()) === 'Travis');
    await p.getByLabel('How you know').fill('Letter in the office');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByRole('dialog').waitFor({ state: 'detached' });
    await p.waitForTimeout(400);
    const a = (await u.api('GET', '/api/workspace/applicants')).data.items;
    check('both applicants kept', a.length === 2 && a.some((x) => x.county === 'Travis'), a);
  });
  let prj;
  await step('project', p, async () => {
    await p.goto(BASE + '/projects');
    await p.getByRole('button', { name: 'New project' }).first().click();
    await p.getByRole('button', { name: /STEM, AI/ }).click();
    check('prompts shown', await p.getByText('Questions a funder will ask').isVisible());
    await p.getByLabel('Total cost').fill('42,000.50');
    await p.getByLabel('Who applies').selectOption({ label: 'St. Example (school)' });
    await p.getByRole('button', { name: 'Create project' }).click();
    await p.getByText('Added: STEM').waitFor();
    prj = (await u.api('GET', '/api/workspace/projects')).data.items[0];
    check('cents exact', prj.total_cost_cents === 4200050 && prj.tags.length === 4 && !!prj.description, prj);
    await p.getByRole('button', { name: 'STEM, AI and digital learning' }).click();
    await p.getByRole('button', { name: 'Add a funding source' }).click();
    await p.getByLabel('Where it comes from').fill('Parish budget');
    await p.getByLabel('Amount', { exact: true }).fill('2000.50');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByRole('button', { name: 'Edit Parish budget' }).waitFor();
    check('gap updates', (await p.getByRole('dialog').innerText()).includes('$40,000'));
    // someone else saves
    await p.getByRole('button', { name: 'Edit details' }).click();
    await p.getByLabel('Name', { exact: true }).fill('My typed name');
    await u.api('PUT', '/api/workspace/projects/' + prj.id, { readiness: 'approved', name: 'Other name' });
    await p.getByRole('button', { name: 'Save details' }).click();
    await p.getByRole('button', { name: /Load the latest/ }).click();
    await p.getByText(/changed by both of you: Name/).waitFor();
    check(
      '409 keeps typing',
      (await p.getByLabel('Name', { exact: true }).inputValue()) === 'My typed name' && (await p.getByLabel('Readiness').inputValue()) === 'approved',
    );
    await p.getByRole('button', { name: 'Save details' }).click();
    await p.getByRole('heading', { name: 'My typed name' }).waitFor();
    check('saved after reload', true);
  });
  let row;
  await step('opps', p, async () => {
    await p.goto(BASE + '/opportunities');
    await p.getByRole('tab').first().waitFor();
    const v = (await u.api('GET', '/api/workspace/opportunities')).data;
    const labels = await p.getByRole('tab').allInnerTexts();
    check(
      'tab counts equal engine',
      [v.counts.pursue, v.counts.verify, v.counts.watch, v.counts.not_eligible].every((c, i) => labels[i].trim().endsWith(String(c))),
      [labels, v.counts],
    );
    await p.goto(BASE + '/opportunities?lane=verify&project=' + prj.id);
    await p.locator('tbody tr').first().waitFor();
    const rows = (await u.api('GET', '/api/workspace/opportunities?project_id=' + prj.id)).data.rows;
    row = rows.find((r) => r.project_ids.includes(prj.id) && r.lane !== 'not_eligible');
    await p.goto(BASE + `/opportunities?grant=${row.grant_id}`);
    const d = p.getByRole('dialog');
    await d.getByRole('button', { name: 'Start a pursuit' }).click();
    check('project suggested', (await d.getByLabel('For which project?').inputValue()) === prj.id);
    await d.getByRole('button', { name: 'Start the pursuit' }).click();
    await d.getByText('For My typed name').waitFor();
    check('pursuit shows in panel', true);
    await d.getByRole('button', { name: /Change stage/ }).click();
    await d.getByLabel('Move it to').selectOption('selected');
    await d.getByRole('button', { name: 'Save the stage' }).click();
    await d.getByText('Decided to apply').waitFor();
    await d.getByRole('button', { name: /Plan next step/ }).click();
    await d.getByLabel('Next step').last().fill('Ask the pastor');
    await d.getByLabel('Due').fill(iso(4));
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await d.getByText(`Ask the pastor, by ${monthDay(4)}`).waitFor();
    await d.getByRole('button', { name: /Change stage/ }).click();
    await d.getByLabel('Move it to').selectOption('submitted');
    await d.getByLabel('Date submitted').fill(iso(-1));
    await d.getByLabel('Amount requested').fill('5,000');
    await d.getByRole('button', { name: 'Save the stage' }).click();
    await d.getByText(/asking \$5,000/).waitFor();
    await d.getByRole('button', { name: /Change stage/ }).click();
    await d.getByLabel('Move it to').selectOption('declined');
    await d.getByLabel('Date of the decision').fill(iso(0));
    await d.getByLabel('What did the funder say?').fill('Too many requests');
    await d.getByRole('button', { name: 'Save the stage' }).click();
    await d.getByText('Declined by funder').waitFor();
    check('stage path works on the engine', true);
    await p.keyboard.press('Escape');
    await p.goto(BASE + '/opportunities?lane=verify');
    const b = p.locator('tbody button').first();
    await b.focus();
    const nm = await b.innerText();
    await p.keyboard.press('Enter');
    await p.getByRole('dialog').waitFor();
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    check('focus returns to the row', (await p.evaluate(() => document.activeElement.innerText)) === nm);
    await b.click();
    await p.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await p.getByRole('button', { name: 'Dismiss this grant' }).click();
    await p.getByRole('tab', { name: /Dismissed 1/ }).waitFor();
    await p.getByRole('button', { name: 'Undo' }).click();
    await p.getByRole('tab', { name: /Dismissed/ }).waitFor({ state: 'detached' });
    check(
      'dismiss and undo persist',
      (await u.api('GET', '/api/workspace/opportunities')).data.rows.every((r) => !r.dismissed),
    );
    await p.getByLabel(/Search grants/).fill('foundation');
    await p.waitForTimeout(500);
    await p.getByRole('button', { name: 'Clear filters' }).click();
    await p.waitForTimeout(200);
    check('clear empties search', (await p.getByLabel(/Search grants/).inputValue()) === '');
    for (const w of [0, 1]) {
      await p.getByRole('button', { name: 'Add by hand' }).click();
      await p.getByLabel('Grant name').fill('Hand Grant é');
      await p.getByLabel('Funder', { exact: true }).last().fill('Example Fund');
      await p.getByLabel(/Funder's page/).fill('example.org/x');
      await p.getByRole('button', { name: 'Add it' }).click();
      await p.getByRole('dialog', { name: /Hand Grant/ }).waitFor();
      if (!w) {
        check('manual source reads right', (await p.getByRole('dialog').innerText()).includes('by hand'));
        await p.screenshot({ path: ARTIFACTS + '/workspace-real-hand-1440.png' });
      } else check('duplicate says so', (await p.getByText('was already in your list').count()) === 1);
      await p.keyboard.press('Escape');
    }
    await p.goto(BASE + `/opportunities?lane=__proto__&sort=constructor&grant=nope`);
    await p.getByText('no longer in your list').waitFor();
    check('junk address is safe', true);
    await p.goto(BASE + '/opportunities?project=nope');
    await p.getByRole('button', { name: 'Show grants for every project' }).click();
    await p.locator('tbody tr, [role=tab]').first().waitFor();
    check('unknown project has a way out', !p.url().includes('project='));
    // A grant outside the default Pursue tab, so the tab has to follow the grant.
    const toVerify = (await u.api('GET', '/api/workspace/opportunities')).data.rows.find((r) => r.lane === 'verify' && !r.dismissed);
    await p.goto(BASE + '/opportunities?grant=' + toVerify.grant_id);
    await p.getByRole('dialog').waitFor();
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    check(
      'grant link shows its own tab',
      (await p.locator('[role=tab][data-state=active]').innerText()).startsWith('Verify') && p.url().includes('lane=verify'),
      p.url(),
    );
    await p.goto(BASE + `/opportunities?grant=${rows.find((r) => r.lane === 'pursue' || r.lane === 'verify').grant_id}`);
    await p.getByRole('button', { name: 'Start the application' }).click();
    await p.waitForURL(/writer\?id=/);
    await p.getByRole('link', { name: 'Workspace' }).waitFor();
    check('application opens in the writer', true);
  });
  await step('today', p, async () => {
    const t = (await u.api('POST', '/api/workspace/tasks', { title: 'Linked task', due_date: iso(2), link_kind: 'project', link_id: prj.id })).data;
    const s = (await u.api('POST', '/api/workspace/tasks', { title: 'Loose task', due_date: iso(-4) })).data;
    await p.goto(BASE + '/today?task=' + s.id);
    const li = p.locator('li', { hasText: 'Loose task' });
    await li.waitFor();
    check('task link highlights', /inset/.test(await li.getAttribute('class')));
    check('linked task opens project', (await p.getByRole('link', { name: 'Open project: Linked task' }).getAttribute('href')) === '/projects?project=' + prj.id);
    await p.getByRole('button', { name: 'Mark done: Linked task' }).click();
    await p.getByText('Done: Linked task').waitFor();
    await p.getByRole('button', { name: 'Undo' }).click();
    await p.getByRole('button', { name: 'Mark done: Linked task' }).waitFor();
    check('done and undo', true);
    await p.getByLabel('Add a task').last().fill('Spring thing');
    await p.getByLabel('Due (optional)').fill(iso(98));
    await p.keyboard.press('Enter');
    await p.getByRole('heading', { name: /Later tasks/ }).waitFor();
    check('far task shows under Later', (await p.getByRole('button', { name: 'Mark done: Spring thing' }).count()) === 1);
    await p.getByRole('button', { name: 'Change: Spring thing' }).click();
    await p.getByLabel('Due', { exact: true }).fill(iso(1));
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.locator('section[aria-label="This week"]').getByText('Spring thing').waitFor();
    check('date change moves it', true);
    await p.getByRole('button', { name: 'Change: Spring thing' }).click();
    await p.getByRole('button', { name: 'Remove task' }).click();
    await p.getByText('Removed: Spring thing').waitFor();
    await p.getByRole('button', { name: 'Undo' }).click();
    await p.getByRole('button', { name: 'Mark done: Spring thing' }).waitFor();
    check('remove and undo', true);
  });
  await step('backup', p, async () => {
    await p.goto(BASE + '/projects');
    const w = p.waitForEvent('download');
    await p.getByRole('button', { name: 'Download a backup' }).click();
    const d = await w;
    await d.saveAs(ARTIFACTS + '/b.json');
    const txt = fs.readFileSync(ARTIFACTS + '/b.json', 'utf8');
    check('compact backup', !txt.includes('\n') && JSON.parse(txt).format === 'grantfinder-backup');
    const v = await person(browser);
    const q = await open(browser, v);
    await q.goto(BASE + '/projects');
    await q.setInputFiles('input[type=file]', ARTIFACTS + '/b.json');
    await q.getByText('What b.json would do').waitFor();
    await q.screenshot({ path: ARTIFACTS + '/workspace-real-restore-1440.png', fullPage: true });
    await q.getByRole('button', { name: 'Restore these' }).click();
    await q.getByText(/^Restored\./).waitFor();
    check('restored to another account', (await v.api('GET', '/api/workspace/projects')).data.items.length === 1);
    await q.route('**/api/workspace/backup', (r) => r.fulfill({ status: 413, contentType: 'application/json', body: '{"detail":"big"}' }));
    const got = [];
    q.on('download', (x) => got.push(x.suggestedFilename()));
    await q.getByRole('button', { name: 'Download a backup' }).click();
    await q.getByText(/Saved 4 files/).waitFor();
    await q.waitForTimeout(500);
    check('413 gives four parts', got.length === 4, got);
    const part = (await u.api('GET', '/api/workspace/backup?part=workspace')).data;
    const z = await person(browser);
    const zp = await open(browser, z);
    fs.writeFileSync(ARTIFACTS + '/part.json', JSON.stringify(part));
    await zp.goto(BASE + '/projects');
    await zp.setInputFiles('input[type=file]', ARTIFACTS + '/part.json');
    await zp.getByText('What part.json would do').waitFor();
    await zp.screenshot({ path: ARTIFACTS + '/workspace-part.png', fullPage: true });
    check('a part is accepted', true);
  });
  await step('shots', p, async () => {
    for (const w of [1440, 768, 390])
      for (const th of ['dark', 'light']) {
        const q = await open(browser, u, { width: w, height: w === 390 ? 844 : 900, theme: th });
        for (const [nm, x] of [
          ['today', '/today'],
          ['opps', '/opportunities?lane=verify'],
          ['opp-panel', '/opportunities?grant=' + row.grant_id],
          ['projects', '/projects'],
          ['project-panel', '/projects?project=' + prj.id],
        ]) {
          await q.goto(BASE + x, { waitUntil: 'networkidle' });
          await q.waitForTimeout(200);
          const o = await q.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (o > 0) check(`overflow ${nm} ${w}`, false, String(o));
          await q.screenshot({ path: `${ARTIFACTS}/workspace-real-${nm}-${w}-${th}.png`, fullPage: /today|projects/.test(nm) });
        }
        await q.context().close();
      }
  });
};
