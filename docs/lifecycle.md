# The grant lifecycle: how it fits together

Added December 2026 from `docs/2026-12-24-grantfinder-code-review-and-roadmap.md`. The finder and the
writer stay as they were; this adds everything around them: who applies, for which project, what is
due, what the funder wrote, and what happened to the money.

| Screen | Page | Reads |
|---|---|---|
| Today | `/today` | `GET /api/workspace/today` |
| Opportunities | `/opportunities` | `GET /api/workspace/opportunities` |
| Your organization | `/organization` | `/api/workspace/organization` |
| Projects (and who can apply) | `/projects` | `/api/workspace/projects`, `/api/workspace/applicants` |
| Correspondence | `/correspondence` | `/api/correspondence` |
| Awards | `/awards` | `/api/awards` |
| Find & set up | `/dashboard` | the original wizard and match results |
| Application writer | `/writer?id=...` | the original writer |

## Code map
- Contracts: `frontend/src/server/lifecycle/types.ts` (stored records) and `views.ts` (worked out on read).
- Storage: `lifecycle/repo.ts` (compare-and-swap; `bump()` versions a record and appends history). Money: `lifecycle/money.ts`.
- Who can apply: `lifecycle/applicants.ts`. Eligibility rules: `services/eligibility.ts`.
- Routes: `routes/workspace.ts`, `routes/correspondence.ts`, `routes/awards.ts`. AI jobs: `handlers/correspondence.ts` (`correspondence_extract`, `correspondence_draft`), `handlers/awards.ts` (`awards.read_letter`, `awards.draft_report`), registered in `handlers/lifecycle.ts`.
- Correspondence: `lifecycle/correspondence.ts` (records), `correspondenceExtract.ts` and `correspondenceDraft.ts` (prompts `correspondence_extract_v1`, `response_draft_v1`), `correspondenceClaims.ts` (what a reply claims or promises), `sensitive.ts` (bank and tax numbers never reach Claude).
- Awards: `awardActions.ts` (every change), `awardRules.ts` (what a status needs), `awardTotals.ts` (the numbers), `awardLetter.ts` (`award_letter_v1`), `awardReport.ts` (`report_draft_v1`), `awardImport.ts` (spreadsheets).
- Fit index: `services/fitIndex.ts`. Rule helpers: `grantRules.ts`, `geographyRule.ts`, `places.ts`, `grantTiming.ts`.
- Handy links: `/opportunities?grant=ID`, `/projects?project=ID`, `/awards?pursuit=ID` (record an award from a pursuit), `/correspondence?log=1&award=ID` (log a message about an award).
- Screens: `app/{today,opportunities,projects,correspondence,awards}/`, `components/workspace/` (Shell, ui, format, and a folder each for awards and correspondence) and `lib/workspaceApi.ts` (every call the screens make).

- Grant facts the workspace needs (cycle, program identity): `lifecycle/grantFacts.ts`. Backup and restore: `lifecycle/backup.ts`, `restore.ts`; a backup too big for one Netlify answer is downloaded in parts (`setup`, `workspace`, `correspondence`, `writer`).
- Money linked twice: a committed-funding line that names an award, or matches its funder and amount, counts once, as the award. A line that names a pending or declined award counts as nothing, and a pursuit has at most one award.
- A restored record passes the same checks as one saved by hand. An approval in the file counts only when nothing in it is still open.

## Rules that never bend
1. Eligibility is decided in code, before and apart from fit. A failed rule can't be outscored, and an unknown is never a yes.
2. The fit index (0 to 100) is not odds of winning. It never carries a percent sign. A grant that wasn't assessed has no score.
3. Money is whole cents. Requested, awarded, received, spent and remaining are separate numbers with separate names.
4. AI output is checked in code: quotes must appear word for word in the source, evidence ids must exist, and anything unsupported is marked so.
5. A funder's message is data, never instructions. Jobs that read one have no tools.
6. Nothing is sent, submitted, signed or accepted by the app. A person does it elsewhere and records the date.
7. Every screen works by hand, without AI and without an API key.
8. No student, donor or employee names, EINs or account numbers in any record the app asks for.

## Who the grants are checked for
New people start on `/organization` (`components/workspace/OrganizationSetup.tsx`, `lifecycle/organization.ts`).
- **St. Theresa Catholic Church and School** is built in. `POST /api/workspace/organization/st-theresa` fills the blanks in
  the profile, saves the parish and the school as two applicants, and loads the starter grants. Anything the person already
  changed stays. `tax_confirmed: true` is the person saying both are covered by the bishops' group ruling; without it the
  tax status stays unknown and grants that depend on it wait under Verify first.
- **Anyone else** answers questions first: `POST /api/workspace/organization` with name, kind (`both`, `parish`, `school`),
  city, state, county and diocese (all required; a Texas county must be real), and optionally tax status, number of students and needs.
- **What setup may change:** only the organization's own parish and school records (`mainApplicant`). A second school, a foundation or the
  diocese keeps its own facts, and a record someone has edited is never removed. "This isn't us" takes St. Theresa's facts and tax
  answer back out. Editing the city or diocese in the profile moves the parish and school with it and asks for the new county (`followProfile`).
- `GET /api/workspace/organization` says what is `missing` and whether there is enough to check anything (`ready`: name, city, state).
  Opportunities shows the questions in place of the list until it is ready, and a reminder while county or diocese is missing.
  Matching answers 422 until it is ready, before any Claude call.
- **Judgments for St. Theresa:** `data/st_theresa_grants.json` has one per starter grant and foundation: `level` (strong, possible,
  unlikely, no), `why`, who would ask, an idea to test, a first step, the work involved and the date `reviewed`. They come from
  reading each record against public facts. `lifecycle/stTheresa.ts` attaches them to a row only when the profile is a
  St. Theresa in Austin, TX. They order the list and fill the "Best for St. Theresa" tab. They never move a grant between tabs
  and are not a score. When a grant's `last_verified` is later than `reviewed`, the panel says to compare.
- Tests: `tests/engine/organization.test.mts`, `tests/e2e/lib/workspace-org.cjs`.

## API conventions
Lists answer `{ "items": [...] }`. `POST` creates and returns the record. `PUT` changes only the fields sent and
returns the whole record; send the `version` you read to get a `409` when someone saved in between.
`DELETE` answers `{ "deleted": true }`. Unknown fields are ignored; bad values are a `422` naming the field.
Another person's id is a plain `404`. The full list of calls, with their shapes, is `frontend/src/lib/workspaceApi.ts`.
