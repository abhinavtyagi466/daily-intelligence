# Architecture

Next.js App Router renders the private dashboard using the logged-in Supabase session. A session refresh proxy runs before dashboard requests. RLS consults a private membership table on each database read. The database is shared by workspace members, with operator access required for manual ingestion.

Content is a single `stories` table. A JSON `ai_profile` selects the page: `trend`, `technology`, `startup`, `cognition` or `paper`. Generated columns derive the kind, date, full-text search vector and, for startups, the disclosed funding amount used for sorting. Startups carry company, idea, product, problem solved, sector and funding round. Cognition insights carry the finding, domain, practical takeaway, observable cues, caveats and study evidence (design, sample, peer review, strength, replication).

Research ingestion (PubMed and Crossref adapters) and MCP writes share a server-only persistence service. A PL/pgSQL function commits the story, domain assignments, source references, paper metadata when available, and audit event in one transaction. Canonical URLs identify developments, so saving a cognition insight on an ingested paper's DOI turns that paper into the insight while keeping its bibliographic record. Actor-scoped idempotency keys allow safe retries and reject conflicting reuse; consumed keys expire after 30 days.

The MCP server creates one SDK transport per request and returns JSON. Stateless transport fits Vercel's function model and avoids session storage. Production clients use OAuth bearer tokens from an external authorization server, so the application can verify identity, audience and scopes without operating an OAuth issuer.

Ingestion runs are bounded server actions. PostgreSQL records each feed's run separately and prevents two operators from collecting the same feed concurrently.
