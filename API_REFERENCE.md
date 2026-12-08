# API reference

| Path | Method | Purpose |
| --- | --- | --- |
| `/api/mcp` | POST | MCP initialization, tool discovery and calls |
| `/api/mcp/claude` | POST | Same MCP tools with Claude's HTTP OAuth challenge |
| `/.well-known/oauth-protected-resource/api/mcp` | GET | OAuth protected resource metadata |
| `/.well-known/oauth-protected-resource/api/mcp/claude` | GET | OAuth protected resource metadata for Claude |
| `/.well-known/oauth-protected-resource` | GET | Equivalent root metadata for discovery |

## Workspace content map

Call `get_content_map` before planning updates across pages. It returns paths, displayed sections, tool names and the workflow for each page. Requires `intelligence:read` and accepts an empty object.

| Page | Content and how to populate it | Read back |
| --- | --- | --- |
| Command Center `/` | Totals, top funded startups, latest cognition takeaway, coverage briefing, reading priorities, activity and funding by sector. All derive from saved records. | `get_workspace_overview` |
| AI Trends `/?view=trends` | `save_ai_update` with `kind=trend`, summary, topics, implications and what to watch next. | `get_ai_patterns`, `search_intelligence`, `get_story` |
| New Technologies `/?view=technologies` | `save_ai_update` with `kind=technology`. Papers with `technology_method: true` also appear here. | `search_intelligence`, `get_story` |
| Funded Startups `/?view=startups` | `save_startup` with idea, product, problem solved, sector and funding. Sorted by largest disclosed raise or date. | `list_startups`, `search_intelligence`, `get_story` |
| Human Cognition `/?view=cognition` | `save_cognition_insight` with finding, domain, practical takeaway, cues, caveats and study evidence. `run_neuro_ingestion` fetches papers awaiting a takeaway. | `list_cognition_insights`, `get_cognition_digest`, `get_story` |
| Research Papers `/?view=papers` | Ingested and submitted papers, filterable by AI or cognition. | `search_intelligence`, `get_story` |
| Patterns `/?view=patterns` | Topic counts and co-occurrence, focused on AI, cognition or both. `save_story_connection` for source-attributed links. | `get_ai_patterns`, `get_story` |
| All Updates `/?view=stories` | All saved stories with category, date and references. | `search_intelligence`, `get_story` |
| Source Explorer `/?view=sources` | Registered feeds and cited origins. | `list_workspace_sources` |
| System Health `/?view=health` | Ingestion run timing, outcomes, counts and errors. | `list_ingestion_runs`, `get_system_status` |
| Story Detail `/stories/{story_id}` | Title, summary, sources and the startup or cognition details. | `get_story` |
| Login `/login` | Supabase Auth and administrator-managed membership. | Dashboard sign-in |

### `get_workspace_overview`

Requires `intelligence:read`. Choose `days` of `7`, `14`, or `30` (default 14). Returns category totals, startup funding by sector, insight counts by domain, activity series, coverage summary, latest updates, `top_funded` startups, `latest_insight`, reading priorities and the recent run.

### `list_workspace_sources`

Requires `intelligence:read`. Accepts `limit` from 1 to 100 (default 100). Returns source names, origins, type, active status and last successful fetch time.

### `run_neuro_ingestion`, `run_crossref_ingestion` and `list_ingestion_runs`

`run_neuro_ingestion` requires `intelligence:write` and an empty object. It fetches PubMed, then the followed Crossref journals, and returns `{ runs: [{ source, status, id, created }] }` with one entry per feed. `run_crossref_ingestion` runs only Crossref and returns the same shape. A feed that is already running returns `busy`. `list_ingestion_runs` requires `intelligence:read` and accepts `limit` from 1 to 30 (default 10). If a client times out, check the run history before retrying. [Ingestion pipeline](INGESTION_PIPELINE.md)

### `upsert_story`

Requires `intelligence:write`. Send `canonical_url`, `title`, `summary`, optional ISO 8601 `published_at`, an array of distinct `domains` with the primary first, one to ten `source_records`, and an `idempotency_key`. Each source record takes `source_name`, `source_url`, `source_title` and optional `published_at`. URLs use HTTPS. Domain codes are `ai-ml`, `startups`, `psychology`, `neuroscience` and `cognition`.

Returns `story_id`, `operation`, `status` and `replayed`. The URL identifies the story. A new key can update it. Retrying the same key with the same payload returns the original result; a different payload with that key returns an error.

Add `ai_profile` to classify the update. Each kind accepts optional `topics`, `why_it_matters` and `watch_next`.

| `ai_profile.kind` | Additional fields |
| --- | --- |
| `trend` | Use `watch_next` for a signal to monitor. |
| `technology` | Optional HTTPS `docs_url`. |
| `startup` | Required `startup` object (see `save_startup`). |
| `cognition` | Required `cognition` object (see `save_cognition_insight`). |
| `paper` | Optional HTTPS `code_url`, `reading_focus`, and a `paper` object with `doi`, `authors`, `venue`, `publication_type`, and `peer_review_status` (`preprint`, `peer_reviewed`, `unknown`). `technology_method: true` also lists it under New Technologies. |

### `save_ai_update`

Requires `intelligence:write`. Same fields as `upsert_story` with a required `ai_profile`. To categorize an existing update, read it with `get_story`, then reuse its canonical URL with a fresh idempotency key.

### `save_startup` and `list_startups`

`save_startup` requires `intelligence:write`. Send the base `upsert_story` fields with `startup` in place of `ai_profile`, plus optional `topics`, `why_it_matters` and `watch_next`. The funding announcement `canonical_url` must appear in `source_records`. Use `summary` for what the company is building.

| `startup` field | Value |
| --- | --- |
| `company`, `sector` | Name and a short, consistent sector label |
| `idea`, `product`, `problem_solved` | The core insight, what customers use today, and whose problem it solves and why |
| `funding.round` | `pre_seed`, `seed`, `series_a` … `series_d`, `series_e_plus`, `growth`, `debt`, `grant`, `other` |
| `funding.amount_usd` | Disclosed amount in USD. Omit when undisclosed. |
| `funding.announced_on`, `lead_investors`, `total_raised_usd`, `valuation_usd` | Optional, when reported |
| `website`, `founders`, `hq`, `founded` | Optional |

`list_startups` requires `intelligence:read`. Optional `query`, `sector`, `round`, `min_funding_usd`, `sort` (`funding`, the default, or `recent`) and `limit` (1–25, default 12).

### `save_cognition_insight`, `list_cognition_insights` and `get_cognition_digest`

`save_cognition_insight` requires `intelligence:write`. Send the base `upsert_story` fields with `cognition` in place of `ai_profile`. Cite the study (preferably its DOI link) as `canonical_url` and in `source_records`. Reusing an ingested paper's DOI turns that paper into the insight.

| `cognition` field | Value |
| --- | --- |
| `finding` | What the study showed, in plain words |
| `domain` | `emotion`, `nonverbal`, `social_cognition`, `decision_making`, `memory_attention`, `personality`, `deception_trust`, `stress_wellbeing`, `brain_mechanisms` |
| `practical_takeaway` | How to use it when reading or understanding people, within the evidence |
| `observable_cues` | Optional, up to 8 concrete signals |
| `caveats` | Required limits: sample, culture, setting, effect size |
| `study` | `design` (`meta_analysis`, `systematic_review`, `rct`, `experiment`, `longitudinal`, `cross_sectional`, `neuroimaging`, `case_study`, `review`, `other`), `peer_reviewed`, `evidence_strength` (`weak`, `moderate`, `strong`), optional `sample_size`, `population`, `journal`, and `replication` (`replicated`, `mixed`, `not_yet_replicated`, `failed_replication`, default `unknown`) |

`list_cognition_insights` requires `intelligence:read`. Filter by `domain`, `strength` or `query`. Set `pending: true` to list ingested psychology and neuroscience papers that have no takeaway yet. `get_cognition_digest` requires `intelligence:read`; it takes `days` (1–90, default 30) and `per_domain` (1–5, default 2) and returns the latest insights grouped by domain plus the number of papers awaiting a takeaway.

### `get_story`

Requires `intelligence:read`. Send `story_id` as a UUID. Returns the saved development, domains, source records, and startup, cognition or paper details when present.

### `search_intelligence`

Requires `intelligence:read`. Optionally send `query` to search titles, summaries, topics, companies, investors, findings and takeaways. Filter with `kind` (`trend`, `technology`, `startup`, `cognition`, `paper`, or `development`), `domains`, inclusive `start_date` and `end_date` in `YYYY-MM-DD` (Asia/Kolkata), and `limit` from 1 to 25 (default 10).

### `get_daily_briefing`

Requires `intelligence:read`. Send `days` from 1 to 30 (default 7). Returns up to four saved entries each for trends, technologies, startups, cognition insights and papers in the IST date window.

### `get_ai_patterns`

Requires `intelligence:read`. Send `days` from 1 to 30 (default 7) and `focus` (`all` by default, `ai`, or `mind`). Compares the current IST period, including today, with the preceding period of the same length. Topics cover AI (agents, inference, retrieval, reasoning, evaluation, training, multimodal, infrastructure, open models, startup funding) and cognition (emotion, nonverbal communication, social cognition, decision-making, memory and attention, personality, deception and trust, stress, brain mechanisms). A topic needs two saved stories in either period. The report also returns `topic_connections` and `story_connections` (citations and source-attributed links).

### `save_story_connection`

Requires `intelligence:write`. Send `earlier_story_id`, `later_story_id`, an HTTPS `evidence_url` and a short `reason`, using an original source that explicitly attributes the later development to the earlier one. A repeated request with the same evidence returns `changed: false`.

### `preview_workspace_delete` and `delete_workspace_record`

Both require `intelligence:delete`. Preview the exact record with `kind` and `id`, show the returned title and dependent counts to the user, then use the same target and `revision` after the user confirms. A stale revision returns `changed`. A repeated delete returns `not_found`. Deletes are audited.

| Kind | Target and effect |
| --- | --- |
| `story` | Story UUID. Its citations, paper metadata, domain assignments and story connections are removed with it. |
| `story_connection` | Earlier story UUID as `id` and later story UUID as `related_id`. |
| `story_source` | Citation UUID returned by `get_story`. A story must keep at least one citation. |
| `submitted_source` | Unused submitted-source UUID from `list_workspace_sources`. Feeds and sources in use are excluded. |

### `get_system_status`

Requires `intelligence:read`. Send an empty object to read workspace totals, database reachability, the latest ingestion status and the last successful ingestion time.
