# Changelog

## Unreleased

### Phase 1: ingestion reliability

- Fixed runs left as "running" when their result could not be recorded, the cause of the PubMed outage from 11 to 15 December 2026.
- PubMed and Crossref are read to the end of each date window from a saved position. Before, PubMed stopped at 40 records and Crossref at 30.
- Crossref articles are selected by registration date, so an article published earlier but registered late is no longer missed.
- Feeds run independently, with a heartbeat, a time limit, and retries that back off.
- Added a daily schedule inside the app, protected by `CRON_SECRET`.
- Added stuck, failed and overdue alerts, and reading progress in System Health and `get_system_status`.
- Needs migration `20261216000100`, which has a rollback script.

### Phone layout

- Sticky title bar with search, one-row totals, swipeable filters, and cards that keep detail behind a tap.
