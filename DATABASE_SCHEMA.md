# Database schema

Migrations in `supabase/migrations` apply in filename order. The first two define tables, grants, RLS, transactional persistence, run lifecycle and quotas. Later ones add profiles, analytics, patterns, story connections and record deletion. [AI frontier and cognition](supabase/migrations/20261208000100_ai_frontier_and_cognition.sql) is the current shape: it **clears all saved content**, retires jobs and market research, adds startup and cognition profiles, and registers PubMed.

| Relation | Purpose |
| --- | --- |
| `domains` | `ai-ml`, `startups`, `psychology`, `neuroscience`, `cognition` |
| `stories`, `story_domains` | Canonical development, its primary and additional domains, and `ai_profile`. Generated `intelligence_kind`, `intelligence_date`, `intelligence_search` and `funding_usd` |
| `sources`, `story_sources` | Registered feeds (Crossref, PubMed) and external references, with metadata revisions retained by hash |
| `research_papers` | DOI, title, authors and publication type for indexed papers |
| `story_connections` | Source-attributed links between an earlier and a later story |
| `ingestion_runs` | Source, status, timestamps, collected, created and rejected counts |
| `audit_logs` | Append-only operation records under application roles |
| `intelligence_private.memberships` | Reader and operator access for Supabase Auth users |
| `intelligence_private.idempotency_keys` | Actor-scoped operation keys, payloads and original results, pruned after 30 days |
| `intelligence_private.mcp_rate_limits` | Current request bucket per authenticated MCP actor |

`ai_profile` is checked in the database: kinds are limited to `trend`, `technology`, `startup`, `cognition` and `paper`; a startup needs a company and a funding object with a numeric amount when given; a cognition insight needs a domain and a practical takeaway. The application validates the full shape with Zod before writing.

Key functions: `upsert_intelligence_story` and `upsert_ai_story` (writes), `search_ai_intelligence`, `get_ai_workspace_snapshot` (counts, funding by sector, insights by domain), `get_workspace_analytics`, `get_patterns(days, include_connections, focus)`, `start_source_ingestion` and `finish_source_ingestion`, `prune_idempotency_keys`, and `mcp_workspace_delete`.

Primary keys use UUIDs. Timestamps are `timestamptz`, presented in Asia/Kolkata. The canonical URL and normalized DOI are unique.
