# Testing

Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. Automated tests apply the SQL migrations to ephemeral PostgreSQL 17 through PGlite, test RLS grants, transactional persistence, idempotency and key expiry, run locks, rate limits, startup and cognition profile validation, funding order and pattern focus. They also exercise the official MCP client and transport against an isolated REST stub with mocked PubMed and Crossref responses.

Test files added with the `20261210` release:

| File | What it covers |
| --- | --- |
| `tests/ingestion.test.ts` | Screening skips awards and supplements, labels clinical and youth studies, records correction notices, reports filtered, invalid and save-failed counts apart, finishes an all-filtered run as `completed`, filters PubMed records without a DOI, keeps legacy run reports working, and checks the default and `audience` queue |
| `tests/insight-reviews.test.ts` | Review schemas, blind listing, idempotent submits, stale rejection after an edit, disagreement and material error rates, read and write access by role, and the connector recorded from the MCP endpoint |
| `tests/ingestion-reliability.test.ts` | Runs close when their result cannot be recorded, feeds fail independently, windows are read to the end across runs, unsaved pages are retried, dead runs expire, requests back off, and the migration rolls back |
| `tests/ingestion-schedule.test.ts` | Stuck, failed and overdue alerts, the scheduled endpoint's secret, and one schedule per feed |
| `tests/learning.test.ts` | The 1, 3, 7 and 21 day schedule, reset on "again", one attempt per token, Asia/Kolkata midnight, privacy between users, refusal of non-members, and cleanup when an insight is deleted |
| `tests/focus.test.ts` | One active question, the reason required for an answer change and its revision, re-linking evidence, member and service-role access, deleting a story, reading priorities with and without a question, and input schemas |
| `tests/startups.test.ts` | `go_to_market` and `bootstrapped` validation and the earliest-stage sort order |
| `tests/bench-latency.test.ts` | The latency script: percentiles, region parsing, hidden secrets, JSON output, login redirects, comparison and usage errors. It runs against a local server and needs no network |

`tests/helpers/db.ts` builds the shared PGlite database with every migration applied. It provides an operator, a reader and a non-member, and helpers to act as a signed-in user or as the service role.

Run `npm run test:source` to fetch and normalize real PubMed and Crossref records. This requires public network access and writes no application data.

## Full local smoke test

1. Run a local Supabase stack with the migrations and provision a test operator. [Setup](README.md)
2. Start the app using `npm run dev` with the local MCP URL and development token.
3. Install the Playwright Chromium browser with `npx playwright install chromium`, or set `SMOKE_BROWSER_CHANNEL` to an installed Chrome or Edge channel.
4. Set `SMOKE_EMAIL` and `SMOKE_PASSWORD` in the test shell or untracked `.env.local`. Run `npm run test:smoke`.

The smoke test signs in, runs live PubMed and Crossref ingestion, reads a paper via MCP, writes a sourced story and checks its dashboard detail. It signs out at the end. Use an isolated local project because the test adds a record. Verify hosted OAuth with an authorized client separately.
