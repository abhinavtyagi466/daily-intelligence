# Architecture

Next.js App Router renders the private dashboard using the logged-in Supabase session. A session refresh proxy runs before dashboard requests. RLS consults a private membership table on each database read. The database is shared by workspace members, with operator access required for manual ingestion.

Content is a single `stories` table. A JSON `ai_profile` selects the page: `trend`, `technology`, `startup`, `cognition` or `paper`. Generated columns derive the kind, date, full-text search vector and, for startups, the disclosed funding amount used for sorting. Startups carry company, idea, product, problem solved, sector and funding round. Cognition insights carry the finding, domain, practical takeaway, observable cues, caveats and study evidence (design, sample, peer review, strength, replication).

Research ingestion (PubMed and Crossref adapters) and MCP writes share a server-only persistence service. A PL/pgSQL function commits the story, domain assignments, source references, paper metadata when available, and audit event in one transaction. Canonical URLs identify developments, so saving a cognition insight on an ingested paper's DOI turns that paper into the insight while keeping its bibliographic record. Actor-scoped idempotency keys allow safe retries and reject conflicting reuse; consumed keys expire after 30 days.

The MCP server creates one SDK transport per request and returns JSON. Stateless transport fits Vercel's function model and avoids session storage. Production clients use OAuth bearer tokens from an external authorization server, so the application can verify identity, audience and scopes without operating an OAuth issuer.

Ingestion runs are bounded server actions. PostgreSQL records each feed's run separately and prevents two operators from collecting the same feed concurrently.

MCP tools for the larger features live in modules under `src/lib/mcp/tools/`: `reviews.ts` for the evidence audit and `focus.ts` for the research focus. `src/lib/mcp/tool-kit.ts` defines the `ToolKit` a module receives (the server, the calling endpoint, the scope and quota check, result and failure helpers, and the read and write annotations) and the `ToolModule` shape, which lists the module's write tools. `src/lib/mcp/handler.ts` registers the modules and adds their write tools to the write-scope set, so a new module cannot skip the scope check. The older tools stay in the handler.

Data belongs either to the workspace or to a person. Stories, ingestion runs, notices, insight reviews and the research focus are shared by every dashboard member. Dashboard members read them with their own session under RLS. The service role writes them: MCP tools, ingestion and operator server actions do the writing, and the server actions check for the operator role first. Learning progress (`learning_cards` and `learning_reviews`) is per user. It is read and written with the signed-in member's own session, and RLS limits every row to `auth.uid()`. The service role is not used for it. MCP has no learning tool because it identifies a caller by OAuth subject, not by dashboard user, so it cannot tell whose progress to show.

An evidence review is tied to a hash of the insight's text (`insight_content_revision`). Editing the insight makes earlier reviews stale. Due dates for learning cards are Asia/Kolkata calendar dates.
