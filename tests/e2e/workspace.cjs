/** The "workspace" phase of run_e2e.sh: Today, Opportunities, Projects, Correspondence and Awards in a real browser. */
const { chromium } = require('playwright');

const { check, checkErrors, tally } = require('./lib/workspace-kit.cjs');

(async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
    for (const part of ['org', 'core', 'mail', 'review']) await require(`./lib/workspace-${part}.cjs`)(browser);
    checkErrors();
  } catch (error) {
    check('phase "workspace" crashed', false, error.stack || String(error));
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
  console.log(`\nSUMMARY phase=workspace pass=${tally.pass} fail=${tally.fail} skip=0`);
  process.exit(tally.fail ? 1 : 0);
})();
