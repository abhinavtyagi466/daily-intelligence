# Ingestion pipeline

**Run Research Now** (Command Center or Human Cognition) and the MCP tool `run_neuro_ingestion` fetch two feeds, each recorded as its own run in System Health:

- **PubMed** (`src/lib/ingestion/pubmed.ts`). Searches articles added in the last 30 days whose titles match social cognition, emotion and face perception, nonverbal cues, empathy and theory of mind, deception and trust, first impressions, persuasion and related topics. It excludes clinical, animal and machine-learning work. The search is title-based because new articles are not MeSH-indexed for months. Fetches up to two pages of 20 through NCBI E-utilities and keeps the abstract. Override the query with `PUBMED_QUERY`. [E-utilities](https://www.ncbi.nlm.nih.gov/books/NBK25501/)
- **Crossref** (`src/lib/ingestion/crossref.ts`). Follows Nature Human Behaviour, Psychological Science, Cognition, Emotion, JPSP, Trends in Cognitive Sciences, Neuropsychologia, Social Cognitive and Affective Neuroscience, and TACL for AI. Fetches up to three pages of ten from the last 60 days and uses the abstract when the publisher shares one. Override the journals with `CROSSREF_ISSNS`. [Crossref REST API tips](https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/)

Each paper is saved under its DOI link with psychology, neuroscience or AI domains, so it appears in Research Papers and in **Human Cognition → New research awaiting a takeaway**. Records without a DOI are skipped and counted as rejected. The research agent then reads pending papers (`list_cognition_insights` with `pending: true`) and saves an insight on the same DOI, which turns the paper into a cognition entry.

Adapters retry a transient failure once and back off on rate limits. A partial run preserves successful writes. A stale run is marked failed by the next run after five minutes. Each run also prunes idempotency keys older than 30 days.

Use `npm run test:source` to check both live feeds without saving anything.
