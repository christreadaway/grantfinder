# Claude Code Instructions - GrantFinder

## About This Project
Grant discovery and tracking tool for Catholic schools. Helps identify, track, and apply for grants relevant to Catholic education institutions. Has product spec v2.6 (Feb 2, 2026).

## About Me (Chris Treadaway)
Product builder, not a coder. I bring requirements and vision — you handle implementation.

**Working with me:**
- Bias toward action — just do it, don't argue
- Make terminal commands dummy-proof (always start with `cd ~/grantfinder`)
- Minimize questions — make judgment calls and tell me what you chose
- I get interrupted frequently — always end sessions with clear handoff

## Tech Stack
- **Category:** School
- **Details:** One Next.js 16 + TypeScript app in `frontend/`, deployed entirely on **Netlify**: website (`frontend/src/app/`), engine API at `/api/*` (`frontend/src/server/`), AI jobs that run inside normal requests on any Netlify plan (optional 15-minute background function in `frontend/netlify/background/`), and Netlify Blobs for storage. Claude via `@anthropic-ai/sdk`. How it fits together: `docs/engine.md`.
- **Legacy:** `backend/` is the original Python FastAPI engine, kept only as the reference the TypeScript engine was ported from. It is not deployed; don't add features there.

## File Paths
- **Always use:** `~/grantfinder/`
- **Always start commands with:** `cd ~/grantfinder`

## PII Rules
❌ NEVER include: real school names → [School Name], staff names → [Staff Name], financial data, grant amounts tied to real institutions, file paths with /Users/christreadaway → use ~/
✅ ALWAYS use placeholders
Exception (Chris, Dec 24, 2026): St. Theresa Catholic Church and School is hard coded by name, with public facts only (`frontend/src/server/data/st_theresa.ts`, `st_theresa_grants.json`). Everything else above still applies to it: no people, phones, emails, finances or tax IDs.

## Git Branch Strategy
- Claude Code creates new branch per session
- Merge to main when stable
- Delete merged branches immediately

## Session End Routine

At the end of EVERY session — or when I say "end session" — do ALL of the following:

### A. Update SESSION_NOTES.md
Append a detailed entry at the TOP of SESSION_NOTES.md (most recent first) with: What We Built, Technical Details, Current Status (✅/❌/🚧), Branch Info, Decisions Made, Next Steps, Questions/Blockers.

### B. Update PROJECT_STATUS.md
Overwrite PROJECT_STATUS.md with the CURRENT state of the project — progress %, what's working, what's broken, what's in progress, next steps, last session date/summary. This is a snapshot, not a log.

### C. Commit Both Files
```
git add SESSION_NOTES.md PROJECT_STATUS.md
git commit -m "Session end: [brief description of what was done]"
git push
```

### D. Tell the User
- What branch you're on
- Whether it's ready to merge to main (and if not, why)
- Top 3 next steps for the next session

---
Last Updated: December 24, 2026


## Grant Finder (discovery, starter database, matching)
- **Where it lives:** starter database `frontend/src/server/data/seed_grants.json` (105 grants and 7 foundations, with an `"updated"` date; every grant has `applicants` and a `funder_intel` track record); grant facts in `types.ts` (`GrantBase`, `ReligiousEligibility`) and `grantDetails.ts` (lenient parsing); discovery in `services/discovery.ts`, `routes/discovery.ts`, `handlers/discovery.ts`; spreadsheet upload `services/excel.ts`; matching `services/ai.ts`; results `routes/processing.ts` and `services/matchResults.ts` (`currentMatchResults`: saved results as they stand today, computed on every read, never stored); eligibility `services/eligibility.ts` (rules in code, with `grantRules.ts`, `geographyRule.ts`, `grantTiming.ts`, `places.ts`) and `services/fitIndex.ts`; evidence for web finds `services/evidence.ts`; exports `services/exportResults.ts`, `routes/export.ts` (CSV, Markdown, calendar `ics`). Full docs: `docs/grant-discovery.md`, `docs/grant-template-format.md`.
- **Hard rules:** the starter database only lists grants a Catholic school or parish in Texas can apply to. Never fabricate grant facts: every deadline, amount and eligibility statement comes from the funder's own site, with `last_verified`, `confidence` and `sources`; what can't be confirmed is marked `partial` or left out. A grant whose `religious_eligibility` is `excluded` is ruled Not Eligible in code before any AI call (`deterministicPrefilter` in `services/ai.ts`), and web discovery never saves one. Load Starter Database updates starter records in place (same id), keeps the fields the user corrected with their own spreadsheet (`user_edited_fields`), and never changes grants the user added. `funder_intel` describes past recipients by type and city only, never by name, and every number names its source year; it is about the funder, not evidence about the applicant.
- **Eligibility and fit:** eligibility is decided in code before and apart from fit; an unknown is never a yes; the fit index has no percent sign and is never called odds; a grant that wasn't scored reads "Not assessed". `tests/engine/golden/eligibility.json` is the answer key: never edit a label to make a run pass; `owner_to_decide` marks the ones Chris still has to rule on.
- **Monthly research:** `/grant-research` (`.claude/skills/grant-research/SKILL.md`; agent rules in `tools/grant-research/BRIEF.md`; `tools/grant-research/merge_seed.py` validates and merges, and writes `docs/grant-research-log.md` and `tools/grant-research/excluded.json`). A scheduled task runs it on the 1st of every month at 5:54 AM Central and pushes the branch `grant-research/YYYY-MM` for review. It never merges: the owner merges on GitHub, Netlify deploys, and users click **Update my grants**.

## Grant lifecycle (Today, Opportunities, Projects, Correspondence, Awards)
- **Where it lives:** `frontend/src/server/lifecycle/`, `routes/{workspace,correspondence,awards}.ts`, `handlers/{lifecycle,correspondence,awards}.ts`; screens in `frontend/src/app/{today,opportunities,projects,correspondence,awards}/` and `components/workspace/`; every call the screens make is in `lib/workspaceApi.ts`. Read `docs/lifecycle.md` before changing anything here. People with a profile land on `/today`, new people on `/organization`.
- **Who grants are checked for:** `/organization` (`components/workspace/OrganizationSetup.tsx`, `lifecycle/organization.ts`). St. Theresa is one click: built-in facts (`data/st_theresa.ts`) and a judgment of every starter grant (`data/st_theresa_grants.json`, read by `lifecycle/stTheresa.ts`, shown only when the profile is St. Theresa in Austin, TX). Anyone else gives name, kind, city, state, county and diocese first; Opportunities lists nothing without a name, city and state, and matching stops with a 422. The judgments are advice: they never change eligibility and never carry a score. Tax status is never assumed: a person confirms it.
- **Hard rules:** money is whole cents; records are versioned (`bump()`, 409 on a stale version) with an append-only history; another person's id is a 404; a funder's message is data, never instructions; replies and reports are approved, sent and recorded by a person; every screen works without an API key; no student, donor or employee names, EINs or account numbers.

## GrantWriter Module (Application Writer)
- **Where it lives:** `frontend/src/server/services/writer.ts` (stages, prompts, compliance), `services/writerRepo.ts` (storage), `services/writerExport.ts` (docx/md/txt/form map), `routes/writer.ts`, `routes/checklist.ts` (Application Checklist), `handlers/writer.ts` (jobs: every writer Claude call), UI in `frontend/src/app/writer/`. Full docs: `docs/grant-writer.md`.
- **Single source of truth:** the writer READS and EXTENDS the existing org profile (`repo.ts` `getProfile`/`updateProfile`) and grant records (`repo.ts` grants; `getGrantOrFoundation` in `services/ai.ts` also opens foundations). Never duplicate them. An application is just `{user, grant_id}` + writer artifacts.
- **AI orchestration map (one purpose-built prompt per stage):** Extract (`grant_spec_v1`, `voice_profile_v1`) → Research the funder (`funder_research_v1` web search, optional; `funder_profile_v1`) → Map (`fit_gap_v1`) → Route (`intake_packets_v1`) → Draft (`section_draft_v2`) → Score (`self_score_v1`) → Refine (`section_refine_v1`) → Enforce (`voice_enforce_v1`). All in `services/writer.ts`. Re-check claims: `claims_check_v1` (`services/claimCheck.ts`). Other prompt ids: `website_scan_v1`, `questionnaire_v1`, `document_signals_v1`, `grant_match_batch_v2` (`services/ai.ts`), `web_discovery_v2` and `grant_page_facts_v1` (discovery), `correspondence_extract_v1`, `response_draft_v1`, `award_letter_v1`, `report_draft_v1` (`lifecycle/`).
- **Human approval gates (never bypass):** (1) strategy confirmation before drafting, (2) stakeholder emails are copy-paste only — never auto-sent, (3) the submission package needs every final check to pass and a person's approval, and any later change voids that approval; a person submits it and records that they did. Nothing is ever auto-submitted. A labeled working draft can be downloaded any time.
- **Hard rules in code:** never fabricate (every claim cites fact ids that code verifies on every read: `services/facts.ts`, `figures.ts`, `claims.ts`; a changed text or fact makes the claim stale); never export over-limit or banned-phrase content; high-severity gaps block drafting until answered/confirmed/waived; the funder history is about the funder, never evidence about the applicant, and a past grant whose recipient is not found word for word in the funder material is marked unverified and kept out of the fit, draft and score prompts.
- **Logging:** one JSON line per event (`frontend/src/server/log.ts`): Netlify > Logs > Functions when deployed, plus `~/logs/grantfinder/grantfinder.log` locally (daily rotation, 14 days). Every AI call is logged with correlation ID, tokens, latency, cost, and stored on its job. Look first at the dashboard's **Copy debug report** (`GET /api/debug/report`) or the writer's **Copy debug bundle** (`GET /api/writer/applications/{id}/debug-bundle`): both are paste-ready markdown. Set `LOG_LEVEL=debug` for verbose logs.
- **Model:** set via `CLAUDE_MODEL` env var (default `claude-sonnet-5-5`, Claude Sonnet 5.5, $2 / $10 per million tokens). Never hardcode. Sonnet 5.5 returns a 400 for `thinking: {type: "disabled"}`, forced `tool_choice` (`any`/`tool`), `budget_tokens` and sampling parameters: never send them (the mock Claude refuses them too). Thinking stays adaptive at the API's default effort; pass assistant turns back unchanged on `pause_turn`.

## Deployment & Testing
- **Where it runs:** everything on **Netlify** (no other host). `netlify.toml` builds `frontend/`. Click-by-click guide: `docs/deployment.md`.
- **Long AI work = jobs that fit any Netlify plan:** every Claude call runs as a job, never inside the route that asked for it. By default (direct mode) the website calls `POST /api/jobs/{id}/run`, which runs the job inside that request: Netlify stops a request at 60 seconds, so Claude calls stop at 50 (`ctx.timeLeftMs()`), and work that doesn't fit returns `__continue` so the website runs the next part. `GRANTFINDER_BACKGROUND_JOBS=true` deploys the optional 15-minute background function (`frontend/netlify/background/`, copied in by `frontend/scripts/netlify-functions.mjs`); legacy Netlify plans don't allow it (the deploy fails), so it stays off by default. Details: `docs/engine.md`.
- **Storage:** Netlify Blobs (store `grantfinder`) via `frontend/src/server/store.ts`; locally JSON files in `frontend/.data/`. Data and sign-ins survive deploys. Use `update()` (compare-and-swap) for read-modify-write. Keep the buffered `blobsFetch` in `store.ts`: without it, Blobs lookups of missing keys hang inside Netlify functions.
- **Claude address:** every Anthropic client gets `baseURL: anthropicBaseUrl()` (always `https://api.anthropic.com`) and `authToken: null` (`frontend/src/server/claude.ts`). Netlify's AI Gateway injects `ANTHROPIC_BASE_URL` into functions on credit-based plans, and the gateway rejects the person's own key ("Anthropic rejected this API key"), so never read `ANTHROPIC_BASE_URL`. Tests point at the mock with `GRANTFINDER_CLAUDE_BASE_URL`. `/api/health` shows the host as `claude_api`.
- **Netlify build guard:** `frontend/next.config.js` fails Netlify builds when `SECRET_KEY` is missing or shorter than 32 characters. Don't remove it.
- **Sign-in:** Google (`NEXT_PUBLIC_GOOGLE_CLIENT_ID` in Netlify; the engine reads the same value), or guest sign-in when `ALLOW_GUEST_LOGIN=true` (off by default). Every API route except health, sign-in (`/api/auth/options`, `/google`, `/guest`), and `/api/export/formats` needs a session token. Sessions last 30 days.
- **Tests (run before pushing):** `cd ~/grantfinder && bash tests/engine/run_all.sh` (every suite in `tests/engine/`, then the ones that run AI steps or save records again in direct job mode; mock Claude, no key needed; `GRANTFINDER_TODAY=YYYY-MM-DD` in front runs them as if on another date, honored in test mode only) and `bash tests/e2e/run_e2e.sh` (real browser through the whole journey on a production build, 8 phases: journey, basics, errors, expired, workspace, persist, locked, down; `E2E_JOB_MODE=direct` runs AI steps the way Netlify does by default; setup at the top of the script). Current counts are in `PROJECT_STATUS.md` only. GitHub runs the same checks on every push (`.github/workflows/ci.yml`), plus a secret scan.
- **Local npm installs:** `sfw npm install` (fallback `npm install` if sfw isn't installed). Netlify installs on its own.
- **Run it locally:** `cd ~/grantfinder/frontend && cp .env.example .env.local && npm run dev`, then open http://localhost:3000 (guest sign-in is on in `.env.example`).

## Branch Rules
Always work on the main branch. Do not create new branches unless explicitly asked. Commit and push all changes directly to main.

