# Database schema

Migrations in `supabase/migrations` apply in filename order. The first two define tables, grants, RLS, transactional persistence, run lifecycle and quotas. Later ones add profiles, analytics, patterns, story connections and record deletion. [AI frontier and cognition](supabase/migrations/20261208000100_ai_frontier_and_cognition.sql) is the current shape: it **clears all saved content**, retires jobs and market research, adds startup and cognition profiles, and registers PubMed. Four additive migrations dated `20261210` follow it: ingestion quality, insight reviews, learning reviews and research focus. They add tables, columns and functions and remove nothing.

| Relation | Purpose |
| --- | --- |
| `domains` | `ai-ml`, `startups`, `psychology`, `neuroscience`, `cognition` |
| `stories`, `story_domains` | Canonical development, its primary and additional domains, and `ai_profile`. Generated `intelligence_kind`, `intelligence_date`, `intelligence_search` and `funding_usd` |
| `sources`, `story_sources` | Registered feeds (Crossref, PubMed) and external references, with metadata revisions retained by hash |
| `research_papers` | DOI, title, authors and publication type for indexed papers |
| `story_connections` | Source-attributed links between an earlier and a later story |
| `ingestion_runs` | Source, status, timestamps, collected, created and rejected counts, plus `records_filtered`, `filter_reasons` (a JSON count per reason), `records_invalid`, `records_save_failed` and `records_noticed`. `records_rejected` holds invalid plus save-failed. On older rows `records_invalid` and `records_save_failed` are null |
| `ingestion_sweeps` | One date window per feed: query, window, saved position, matches read and total, and whether it is finished. Added by `20261216000100`, which also adds `heartbeat_at`, `sweep_id`, `pages_read` and `error_detail` to `ingestion_runs` |
| `story_notices` | A correction or retraction (`kind`) published about a saved story, with its HTTPS `notice_url`. Unique per story and URL |
| `insight_reviews` | An independent grade of a cognition insight: `content_revision` (hash of the reviewed text), `source_url`, `connector` (`chatgpt`, `claude` or `dashboard`), `independent_grade`, `takeaway_supported`, `reason`, `original_grade`, generated `disagrees`, and the operator's `resolution` (`material_error` or `no_error`) with note, resolver and time. Unique per story, revision, reviewer and connector |
| `learning_cards` | One row per user and insight: `stage` (0 to 3 waiting on the 1, 3, 7 or 21 day step, 4 learned) and `due_on`, an Asia/Kolkata calendar date that is null once learned. Private to the user |
| `learning_reviews` | Append-only record of each attempt: the user's written `attempt`, a browser-generated `token` that makes replays safe, the `outcome` (`recalled` or `again`), stages before and after, and times. Private to the user |
| `research_questions` | The pinned question with `search_terms`, `current_answer`, `next_test` and `status`. A unique index allows one `active` question |
| `question_evidence` | Saved stories linked to a question with a `stance` (`supports` or `conflicts`) and a note |
| `question_revisions` | Append-only history of answer changes with the previous and new answer, the reason and the story that prompted it |
| `audit_logs` | Append-only operation records under application roles |
| `intelligence_private.memberships` | Reader and operator access for Supabase Auth users |
| `intelligence_private.idempotency_keys` | Actor-scoped operation keys, payloads and original results, pruned after 30 days |
| `intelligence_private.mcp_rate_limits` | Current request bucket per authenticated MCP actor |

`ai_profile` is checked in the database: kinds are limited to `trend`, `technology`, `startup`, `cognition` and `paper`; a startup needs a company and a funding object with a numeric amount when given; a cognition insight needs a domain and a practical takeaway. The application validates the full shape with Zod before writing.

`stories` also gains `audience` (`general`, `clinical` or `youth`; null means not labelled yet) and `excluded_reason` (a skip reason that hides a saved record from every list, keyword search, the category counts and the pattern report). `stories` rows are only labelled or hidden by the backfill script, never deleted.

Who can read and write the new tables:

| Table | Read | Write |
| --- | --- | --- |
| `story_notices` | Dashboard members | Service role (insert only), from ingestion |
| `insight_reviews` | Dashboard members, except the `reviewer` and `resolved_by` columns, which only the service role can read | Service role: MCP `submit_insight_review` inserts, and operator server actions resolve reviews |
| `research_questions`, `question_evidence` | Dashboard members | Service role, from MCP tools and operator server actions. Evidence can also be unlinked |
| `question_revisions` | Dashboard members | Service role, insert only |
| `learning_cards`, `learning_reviews` | The signed-in user, for their own rows only | The same user, with their own session. There is no service-role or MCP path |

Deleting a story removes its notices, reviews, evidence links and learning rows with it. A question's answer history keeps its entries and clears only the story reference.

Key functions: `upsert_intelligence_story` and `upsert_ai_story` (writes), `search_ai_intelligence`, `get_ai_workspace_snapshot` (counts, funding by sector, insights by domain), `get_workspace_analytics`, `get_patterns(days, include_connections, focus)`, `start_source_ingestion` and `finish_source_ingestion`, `prune_idempotency_keys`, and `mcp_workspace_delete`.

Functions added by the `20261210` migrations:

| Function | Caller | Purpose |
| --- | --- | --- |
| `finish_source_ingestion` | Service role | Finishes a run. Now also takes filtered, filter reasons, invalid, save-failed and noticed counts. Older callers keep working |
| `save_research_paper` | Service role | Saves a screened paper and labels its audience the first time. A paper fetched again keeps its label and any exclusion |
| `set_story_classification` | Service role | Sets or clears `audience` and `excluded_reason`. Used by the backfill script |
| `record_story_notice`, `resolve_notice_targets` | Service role | Record a correction or retraction on a saved story, and find the saved stories a notice points at by DOI, PubMed ID or title |
| `insight_content_revision` | Members and service role | The hash of the text a review covers, shared by listing and submitting |
| `list_insights_for_review`, `submit_insight_review`, `resolve_insight_review` | Service role | The evidence audit writes and the blind listing |
| `get_insight_review_stats`, `get_insight_reviews` | Members and service role | Audit totals and the reviews for one story or those awaiting a human check |
| `save_learning_attempt`, `rate_learning_attempt`, `get_learning_cards`, `get_learning_overview` | Signed-in members, as themselves | Spaced review. They run with the caller's rights, so row-level security limits them to the caller's rows. They do not write `audit_logs` because `learning_reviews` is itself the record of every attempt |
| `get_research_focus` | Members and service role | The active question with evidence and revisions |
| `save_research_focus`, `link_focus_evidence`, `remove_focus_evidence`, `close_research_question` | Service role | Research focus writes |

Primary keys use UUIDs. Timestamps are `timestamptz`, presented in Asia/Kolkata. The canonical URL and normalized DOI are unique.
