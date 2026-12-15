# Ingestion pipeline

A daily schedule, **Run Research Now** (Command Center or Human Cognition) and the MCP tool `run_neuro_ingestion` read two feeds, each as its own independent run in System Health:

- **PubMed** (`src/lib/ingestion/pubmed.ts`). Searches articles added in the last 30 days whose titles match social cognition, emotion and face perception, nonverbal cues, empathy and theory of mind, deception and trust, first impressions, persuasion and related topics. It excludes clinical, animal and machine-learning work. The search is title-based because new articles are not MeSH-indexed for months. Reads every match through NCBI E-utilities, 50 at a time, and keeps the abstract. Override the query with `PUBMED_QUERY`. [E-utilities](https://www.ncbi.nlm.nih.gov/books/NBK25501/)
- **Crossref** (`src/lib/ingestion/crossref.ts`). Follows Nature Human Behaviour, Psychological Science, Cognition, Emotion, JPSP, Trends in Cognitive Sciences, Neuropsychologia, Social Cognitive and Affective Neuroscience, and TACL for AI. Reads every article registered in the last 60 days, a week at a time, and uses the abstract when the publisher shares one. Override the journals with `CROSSREF_ISSNS`. [Crossref REST API tips](https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/)

Each paper is saved under its DOI link with psychology, neuroscience or AI domains, so it appears in Research Papers and in **Human Cognition → New research awaiting a takeaway**. The research agent then reads pending papers (`list_cognition_insights` with `pending: true`) and saves an insight on the same DOI, which turns the paper into a cognition entry.

## Reading every match

A feed is read in **sweeps**. A sweep is a fixed window of finished UTC days: 30 for PubMed and 60 for Crossref the first time, then from three days before the last window ended. The position is saved after every page in `ingestion_sweeps`, so a run that reaches its time limit (30 seconds of new pages) or loses the feed leaves the rest for the next run. System Health shows how many matches of the window have been read. Changing `PUBMED_QUERY` or `CROSSREF_ISSNS` starts a new full window.

- PubMed continues after the last PMID read. Crossref continues from the next registration day. Neither position shifts when records are added.
- When a record cannot be saved, the sweep stays on that page and the next run retries it. After three runs the page is passed over and the record stays listed in the run's `error_detail`.
- An article PubMed lists but does not return counts as invalid and is listed in `error_detail`.

## Schedule

`vercel.json` calls `/api/cron/ingest/pubmed` and `/api/cron/ingest/crossref` once a day between 01:00 and 02:00 UTC (06:30 to 07:30 IST). Each request needs `Authorization: Bearer $CRON_SECRET`, which Vercel adds when that variable is set. Without it the endpoint answers 503 and nothing runs. Once this works, remove the ingestion step from any Claude or ChatGPT scheduled task.

## When something goes wrong

- A started run is always closed. If its result cannot be recorded through the usual database function, the run is closed by a direct update with its real counts.
- A run whose process dies stops sending its per-page heartbeat. The next run of any feed marks it failed five minutes after the last heartbeat.
- The Command Center, System Health and `get_system_status` raise an alert when a feed is stuck (30 minutes without progress), failed, or not read for 36 hours. There is no email alert.
- Requests are tried up to four times, waiting 1, 2 and 4 seconds or what the feed asks for, up to 10 seconds.

## Classification

Every fetched record is classified in `src/lib/ingestion/classify.ts` before it is saved. There are three outcomes.

- **Keep.** The record is saved as a paper with an audience label. `general` is the default. `clinical` is set when the title or abstract names a patient group or diagnosis. `youth` is set for children, infants, adolescents and similar. Clinical wins when both apply. Clinical and youth studies that reach the classifier are kept and labelled, not dropped. The PubMed query itself still leaves out clinical terms.
- **Skip.** The record is not research and is not saved. The reason is one of `supplement`, `award_or_announcement`, `front_matter`, `correction_untracked` (a correction or retraction for a paper not saved here) or `missing_doi`. Title rules match the start of the title, so an article that only mentions an award is kept.
- **Notice.** A correction or retraction whose target paper is saved. It is recorded in `story_notices` on that paper and no new paper is created. Notices are processed after the papers on the same page, so a correction can attach to a paper saved in the same run. A paper that carries its own correction notice is kept.

Skipped records are counted as filtered, not as errors.

## Run counts and status

| Run field | Meaning |
| --- | --- |
| `records_collected`, `records_created` | Fetched and newly saved |
| `records_filtered`, `filter_reasons` | Skipped records, and a count per skip reason |
| `records_invalid` | Records that could not be read or failed validation |
| `records_save_failed` | Records that could not be saved |
| `records_noticed` | Corrections or retractions recorded on saved papers |
| `records_rejected` | Invalid plus save-failed. Older runs have only this count |

A run is `completed` when it has no errors, including a run where every record was filtered. It is `partial` when the feed answered but something went wrong along the way: a later page could not be fetched, or some records were invalid or failed to save while at least one was saved. It is `failed` when no page could be fetched, or when every record that passed screening was invalid or could not be saved; filtered records do not turn that into a partial success. Only invalid records, save failures and fetch errors produce errors. System Health shows filtered, invalid and save-failed counts separately and the last fully completed run of each feed. A `partial` run does not count as the last successful run. The source's own `last_successful_fetch` time, shown in Source Explorer, is still updated by `completed` and `partial` runs.

## Audience in the dashboard and MCP

The awaiting-a-takeaway queue and `list_cognition_insights` with `pending: true` show `general` papers by default, including papers saved before screening. Add `&audience=all` to the Human Cognition URL, or pass `audience` of `clinical`, `youth` or `all` over MCP, to see the others. The Research Papers page has a Study population filter that also offers Filtered out, which lists records hidden by an exclusion reason.

## Backfill for existing records

`scripts/classify-existing.ts` applies the same rules to papers already saved. Apply migration `20261210000100` first. The default run is a dry run that prints what would change.

```sh
node --conditions=react-server --env-file-if-exists=.env.local --import tsx scripts/classify-existing.ts
node --conditions=react-server --env-file-if-exists=.env.local --import tsx scripts/classify-existing.ts --apply
```

`--apply` writes audience labels and exclusion reasons only. It never deletes a record and never records notices. Records that would be skipped get an `excluded_reason`. An excluded record is hidden from every list, keyword search, the category counts and the pattern report; only the Filtered out choice on the Research Papers page shows it. Fetching the same paper again keeps its audience label and its exclusion.

A partial run preserves successful writes. Each run also prunes idempotency keys older than 30 days.

Use `npm run test:source` to read both live windows in full, without saving anything, and confirm that no match is missed.
