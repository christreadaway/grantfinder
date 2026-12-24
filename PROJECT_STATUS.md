# GrantFinder - Project Status

**Last updated:** 2026-12-24
**Branch:** `claude/exciting-albattani-0jer1z`, pushed to `main` on Dec 24
**Hosting:** Netlify only, on any plan.

## Overall Progress: ~97% (built and tested with a stand-in for Claude; real use is the remaining proof)

## What's Working
- **St. Theresa is built in.** One click sets up the parish and the school (Austin, Travis County, Diocese of Austin) from public facts and loads the starter grants. All 105 grants and 7 foundations carry a judgment: Start here (10), Worth a look, Long shot, or Skip it, each with the reason, who would ask, an idea to test and a first step.
- **Everyone else is asked first:** name, kind, city, state, county, diocese, tax status. No grant is listed or matched until there is enough to check it against.
- **Today:** what is due across grants, replies, reports and payments. **Opportunities:** every grant sorted by whether you can apply (Pursue now, Verify first, Watch, Not eligible), with each rule and its source. **Projects:** real needs with costs, committed money and gaps, and who can apply. **Correspondence:** funder messages with what they ask for, and replies drafted, checked and approved by a person. **Awards:** money requested, awarded, received and spent, conditions, reports, renewals, spreadsheet import.
- **Eligibility is decided in code**, apart from fit. An unknown is never a yes. The fit index is out of 100 and is not odds.
- **Starter database:** 105 grants and 7 foundations, 91 grants re-checked on funders' sites on Dec 24, 8 new. Web finds are leads until the funder's own page confirms them.
- **Application writer:** every claim must be backed by a saved fact, checked in code; a changed fact makes the claim stale; budgets must add up; attachments are tracked; the package needs a person's approval and any later change voids it.
- **Backup and restore** of everything, and a light theme on every page.
- **Logging:** one JSON line per event, every AI call logged with cost, and "Copy debug report" on every screen.

## Tests
- Engine: `cd ~/grantfinder && bash tests/engine/run_all.sh` : all 4,280 checks pass (both job modes), also when run as if on Feb 10, 2027 and Nov 20, 2028
- Browser: `cd ~/grantfinder && bash tests/e2e/run_e2e.sh` : all 714 checks pass in 8 phases, on a production build, in both job modes
- The browser run also measures the contrast of all text on every screen it visits, in both themes.

## What's Broken
- The monthly research task can't push (403): this repository isn't authorized for it. See Next Steps 3.

## Known Limits
- AI steps are tested against a mock Claude. Quality with the real one is not proven yet.
- Statements without a figure, date or name need a person to read them: code can't tell whether "a beloved school" is true.
- Strict evidence rules can leave a true web fact unconfirmed. It then waits under Verify first.
- The St. Theresa judgments rest on public pages. The parish's own website refuses automated reading, so it was not read.
- 6 starter grants could not be re-checked on Dec 24 and keep their October date.
- Not built (on purpose, for now): several people with roles on one account, a connected mailbox, an encrypted file vault, scheduled web discovery.
- Guest work lives in one browser. Use Google sign-in to reach it from another computer.

## Next Steps
1. Sign in, pick St. Theresa, and confirm the tax status with the diocese.
2. Add 3 to 5 real projects with costs. Everything after that (matching, the writer, deadlines) gets better with them.
3. Give the monthly research task push access to this repository before January 1.

## Questions for the owner
- Is St. Theresa the unnamed Austin "parish and parish school" that won a 2026 Faith and AI grant (DELTA Partner Program)? If so, that grant's judgment should change.
- Three answers in the eligibility key are the owner's call (`owner_to_decide` in `tests/engine/golden/eligibility.json`): S03 and S06 (may a grant last checked over 45 days ago be pursued, or re-checked first?) and S19 (watch it, or verify it?). The engine takes the careful answer for now.

## Last Session (Dec 24, 2026)
Turned the outside review into the grant lifecycle (Today, Opportunities, Projects, Correspondence, Awards), moved eligibility into rules in code, made the writer prove its claims, re-checked the starter database, built in St. Theresa with a judgment of every grant, and had separate reviewers try to break each part.
