# Deployment

1. Create an isolated Supabase staging project and disable public Auth sign-ups. Review the migration files. Use the CLI to preview pending migrations with `supabase db push --dry-run --remote="$SUPABASE_DB_URL"`, then apply them with `supabase db push --remote="$SUPABASE_DB_URL"`. [Supabase environments and migrations](https://supabase.com/docs/guides/deployment/database-migrations)
2. Provision a confirmed operator and a reader. Use SQL Editor to grant workspace membership as described in [README](README.md).
3. Import the repository as a Next.js project in Vercel. Use a supported Node.js version of at least 22. Set variables for the intended environment and deploy. The dashboard page defines a 60-second function limit for manual ingestion. [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration)
4. Verify signed-out redirects, operator ingestion, reader access, and source details on staging. Configure OAuth and verify the hosted read and write paths separately. [MCP setup](MCP_SETUP.md)
5. For production, review the migration plan against the production Supabase project, apply the approved migrations, configure production-specific secrets and OAuth resource URL, then repeat the authenticated checks.

> **Content reset.** Migration `20261208000100_ai_frontier_and_cognition` deletes all saved stories, papers, connections, ingestion runs and audit history, and drops the market research table. Users and memberships are kept. Take a backup first if you may need the old data: `supabase db dump --data-only --remote="$SUPABASE_DB_URL" -f backup.sql`.

## Repair the migration history first

Migrations applied through the SQL Editor are not recorded in Supabase's migration history. `supabase db push` then treats them as pending, including `20261208000100`, which clears all content. Do this once before any `db push`, and keep `AUTO_RELEASE` off until step 4 is clean.

1. Back up to a folder outside this repository, and check that both files have content.

   ```sh
   supabase db dump --remote="$SUPABASE_DB_URL" -f ../intelligence-os-backup/schema.sql
   supabase db dump --data-only --remote="$SUPABASE_DB_URL" -f ../intelligence-os-backup/data.sql
   ```

2. Compare the recorded history with the files. This only reads.

   ```sh
   supabase migration list --remote="$SUPABASE_DB_URL"
   ```

3. For each version missing from the remote column, confirm that its tables and functions exist, then record it. This edits the history table only and runs no migration. Never list a version that has not been applied.

   ```sh
   supabase migration repair <versions> --status applied --remote="$SUPABASE_DB_URL"
   ```

4. Preview. The only pending file may be one you have not applied yet, such as `20261216000100`. If anything else is listed, stop.

   ```sh
   supabase db push --dry-run --remote="$SUPABASE_DB_URL"
   ```

## Migration for ingestion reliability

Apply `20261216000100_ingestion_reliability.sql` **before** deploying the code that uses it. It is additive and the previous release keeps working on it. If the code goes first, the dashboard shows "Ingestion is paused" and no run starts. To undo it, deploy the previous release, then run `supabase/rollback/20261216000100_ingestion_reliability.sql`. Set `CRON_SECRET` in Vercel before deploying.

## Migrations for the focus, review, learning and ingestion release

Apply these five migrations in this order. They are additive: they add columns, tables and functions and delete nothing.

1. `20261210000100_ingestion_quality.sql`
2. `20261210000200_insight_reviews.sql`
3. `20261210000300_learning_reviews.sql`
4. `20261210000400_research_focus.sql`
5. `20261210000500_screening_and_delete_preview.sql` (needs the tables from 1 to 4)

**Apply all five before deploying the app.** The new code selects columns that migration 1 adds, so if it goes live first, every dashboard page and MCP read tool fails and ingestion runs cannot finish. The other order is safe: the previous release keeps working on the migrated database. If Vercel deploys automatically on push, run the migrations before you push.

**Rolling back.** Once a startup has been saved with `go_to_market` or the `bootstrapped` round, the previous release cannot read that record and its startup lists fail. Roll forward with a fix, or remove those fields from the affected records first.

Use either method.

- **Supabase SQL Editor.** Paste each file as its own query and run them one at a time in the order above.
- **CLI.** `supabase db push --dry-run --remote="$SUPABASE_DB_URL"` to preview, then `supabase db push --remote="$SUPABASE_DB_URL"`. The release workflow does this for production.

If the app is deployed before a migration, the matching MCP tools return a message asking you to apply it, rather than failing silently.

### Backfill existing papers

After migration 1, label the papers already saved. Run the dry run first and read what it would change, then apply. The script reads `.env.local` for the service credentials and never deletes records. [Ingestion pipeline](INGESTION_PIPELINE.md#backfill-for-existing-records)

```sh
node --conditions=react-server --env-file-if-exists=.env.local --import tsx scripts/classify-existing.ts
node --conditions=react-server --env-file-if-exists=.env.local --import tsx scripts/classify-existing.ts --apply
```

## Region experiment

Vercel functions run in `iad1` (US East) and the Supabase database is in Sydney (`ap-southeast-2`), so each database call crosses the Pacific. `scripts/bench-latency.mjs` (`npm run bench:latency`) measures whether running the functions in Sydney (`syd1`) is faster. It sends one request at a time and reports p50 and p95. It never prints or saves the secrets.

1. Sign in to the production dashboard. In browser DevTools, open Application, then Cookies, and copy the Supabase auth cookie or cookies (`sb-…-auth-token`, including every chunk) as one header string: `name1=value1; name2=value2`.
2. Set the secrets in the shell only, never in a file or a flag. In PowerShell: `$env:BENCH_COOKIE = '…'; $env:BENCH_MCP_TOKEN = '…'`. Without a credential, that group of requests is skipped.
3. Measure the current deployment: `npm run bench:latency -- --url https://<prod-domain> --label iad1 --json iad1.json`. The output must say `function iad1`. Keep the JSON out of git.
4. Make a Sydney preview without touching production. Run `git switch -c region-syd1`, add a `vercel.json` containing `{"regions": ["syd1"]}`, commit it, and push the branch. Do not merge it.
5. Wait for Vercel's preview deployment. Its environment variables must match production. Sign in on the preview host and use that cookie if the benchmark is redirected to login.
6. From the same machine and network: `npm run bench:latency -- --url https://<preview-url> --label syd1 --json syd1.json`. The output must say `function syd1`.
7. Compare: `npm run bench:latency -- --compare iad1.json syd1.json`. For cold-start samples, add `--cold 5 --idle-minutes 15` to both runs.
8. If Sydney is faster, merge the `vercel.json` change. Otherwise delete the branch.

## Deploy app and database together

The [release workflow](.github/workflows/release.yml) runs lint, tests and a Next.js build. The production job pulls Vercel's production settings and builds its artifact, previews and applies pending Supabase migrations, deploys that artifact, and checks the login page and MCP discovery on the production domain.

1. In GitHub **Settings → Environments**, create a `production` environment and add `SUPABASE_DB_URL` (the production Postgres owner connection string, preferably the session pooler URL), `VERCEL_TOKEN`, `VERCEL_ORG_ID`, and `VERCEL_PROJECT_ID` as secrets. Set the `PRODUCTION_URL` environment variable to the stable HTTPS origin, for example `https://daily-intelligence-chi.vercel.app`. The Vercel project keeps the application's Supabase and MCP environment variables. [Vercel with GitHub Actions](https://vercel.com/kb/guide/how-can-i-use-github-actions-with-vercel)
2. If production was provisioned through SQL Editor, compare the Supabase migration history against the live schema. Record only the versions you have confirmed are already applied. For the original two migrations, run the commands below from an authenticated shell using the production database connection. Leave the new [research workspace migration](supabase/migrations/20261122000300_research_workspace.sql) pending if you have yet to apply it. [Supabase migration history](https://supabase.com/docs/guides/deployment/database-migrations)

   ```sh
   supabase migration list --remote="$SUPABASE_DB_URL"
   supabase migration repair 20261122000100 20261122000200 --status applied --remote="$SUPABASE_DB_URL" --yes
   supabase db push --dry-run --remote="$SUPABASE_DB_URL"
   ```

3. Run **Actions → Intelligence OS release → Run workflow** on `main` for the first coordinated release. After it passes, set the GitHub **repository** variable `AUTO_RELEASE=true` and merge a `vercel.json` change that sets `git.deploymentEnabled.main` to `false`. Later pushes to `main` release through the workflow. Vercel previews can continue using their own Supabase project. [Vercel Git deployment configuration](https://vercel.com/docs/project-configuration/git-configuration)
4. In the existing ChatGPT Intelligence Tool plugin, refresh its tool list after release. Use the same MCP URL and OAuth scopes. Call `get_content_map`, save a sourced startup with `save_startup`, run `run_neuro_ingestion`, and confirm both appear in the matching dashboard sections. [MCP setup](MCP_SETUP.md)

### Release checklist

- [ ] Review migration SQL and confirm the target project.
- [ ] Confirm staged login, live PubMed and Crossref ingestion and source display.
- [ ] Confirm hosted OAuth discovery, consent, read scope and write scope.
- [ ] Confirm an MCP-written story appears in the dashboard.
- [ ] Confirm a saved startup shows idea, product, problem solved and funding, and sorts by largest raise.
- [ ] Confirm a cognition insight shows its evidence badge, takeaway and caveats, and learning mode hides the takeaway.
- [ ] Confirm all five `20261210` migrations are applied and the backfill dry run has been reviewed.
- [ ] Confirm System Health shows filtered, invalid and save-failed counts, and an all-filtered run is `completed`.
- [ ] Confirm `get_research_focus`, `list_insights_for_review` and the Focus page work after the tool list refresh.
- [ ] Confirm the Patterns dashboard and `get_ai_patterns` show matching counts for each focus (AI, cognition, everything).
- [ ] Confirm Claude signs in to its MCP resource and can call `get_ai_patterns`. [Claude connector setup](MCP_SETUP.md#connect-claude)
- [ ] Confirm activity counts and 7-, 14-, and 30-day filters at phone width.
