# Intelligence OS

A private research workspace built with Next.js, Supabase and the official MCP SDK. It follows two areas:

- **AI frontier.** AI trends, new technologies, and recently funded startups, each with its idea, product, the problem it solves, and a summary of what it is building.
- **Human cognition.** New findings in neuropsychology and cognitive science. Each entry carries the finding, the strength of its evidence, and a practical takeaway for reading people better.

Research papers arrive automatically from PubMed and followed Crossref journals. Each record is screened before it is saved: supplements, awards, front matter and records without a DOI are filtered out, corrections and retractions are attached to the paper they concern, and clinical and child or teen studies are kept and labelled. Claude or ChatGPT, connected over MCP, researches startups and trends and turns new papers into cognition insights. The dashboard shows everything with sources, patterns over time and system health.

Four features sit on top of that:

- **Research focus.** One pinned question at a time, with search terms, your current answer, the next test, saved stories that support or conflict with it, and a history of answer changes. The research agent reads it first and links evidence on both sides.
- **Learning mode.** On Human Cognition you write your own answer, then the takeaway is shown next to it and you rate your recall. Cards come back after 1, 3, 7 and 21 days. Progress is private to each signed-in user.
- **Evidence audit.** A second model re-grades saved insights from the abstract without seeing the saved grade. The dashboard shows the disagreement rate, and an operator confirms whether each disagreement was a real error.
- **Startup go-to-market.** Startups can record the first customer, what it replaced and the channel, only from first-party sources, plus a `bootstrapped` round and an earliest-stage sort.

## Pages

| Page | What it shows |
| --- | --- |
| Command Center | Totals, the pinned research question, cards due today, top funded startups, the latest takeaway on reading people, coverage briefing, activity and funding by sector |
| Focus | The pinned research question: search terms, current answer, next test, supporting and conflicting evidence, and the answer history. Operators edit it |
| AI Trends, New Technologies | Source-backed AI observations and releases |
| Funded Startups | Largest disclosed raises, cards with idea, product, problem solved, go-to-market, round and investors, sortable by largest raise, date, or smallest and undisclosed raises first |
| Human Cognition | Insights by domain (emotion, nonverbal cues, social cognition, decision-making and more), with an evidence badge, observable cues, caveats, a learning mode with a Due today panel, an Evidence audit panel, and new papers awaiting a takeaway. Papers awaiting a takeaway show general-audience studies by default; add `&audience=all` to include clinical and child or teen studies |
| Research Papers | AI and cognition papers, filterable by area and by study population (general, clinical, children and teens, or filtered out) |
| Patterns | Topic trends across periods, focused on AI, cognition or both |
| All Updates, Source Explorer, System Health | Everything saved, its sources and ingestion runs. System Health shows filtered, invalid and save-failed records separately, and the last fully completed run per feed |

## Local setup

1. Use Node.js 22 or newer and a Docker-compatible runtime. From this directory, run `npm ci` and `npx supabase start`. The CLI applies the versioned migrations to its local database. [Supabase local development](https://supabase.com/docs/guides/local-development)
2. Copy `.env.example` to `.env.local`. Fill in the local API URL, publishable key and server-only secret key from `npx supabase status`. Set `MCP_SERVER_URL=http://127.0.0.1:3000/api/mcp` and put a random development token of at least 32 characters in `MCP_AUTH_SECRET`. [Environment variables](ENVIRONMENT_VARIABLES.md)
3. In local Supabase Studio at `http://127.0.0.1:54323`, create a confirmed email/password Auth user. In the SQL Editor, grant that user access using their Auth UUID.

   ```sql
   insert into intelligence_private.memberships (user_id, role)
   values ('YOUR_AUTH_USER_UUID'::uuid, 'operator')
   on conflict (user_id) do update set role = excluded.role;
   ```

4. Run `npm run dev` and open `http://127.0.0.1:3000`. Sign in and select **Run Research Now** to fetch PubMed and journal papers, then open **Human Cognition** or **Research Papers**. Use `reader` instead of `operator` for a read-only dashboard user.

## Verification and deployment

- Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` for repository checks.
- Run `npm run test:source` for the live PubMed and Crossref adapters and `npm run test:smoke` for the complete local browser, Supabase and MCP flow. [Testing](TESTING.md)
- Review the migrations before applying them to a hosted database. The five `20261210` migrations are additive. **Migration `20261208000100` deletes all saved content** (stories, papers, connections, runs and audit history) to start the new focus from a clean slate. Back up first if you need any of it. [Database schema](DATABASE_SCHEMA.md) · [Deployment](DEPLOYMENT.md)
- Set `CRON_SECRET` so the daily ingestion schedule can run. [Ingestion pipeline](INGESTION_PIPELINE.md#schedule)
- Configure an OAuth provider, connect Claude or ChatGPT, and set up the scheduled research prompt. [MCP setup](MCP_SETUP.md)
