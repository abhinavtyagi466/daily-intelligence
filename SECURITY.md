# Security

Supabase Auth verifies dashboard identity. Readers and operators share a private workspace, with a database membership required for RLS-protected reads. The operator server action checks membership before calling the ingestion service. Privileged database functions are restricted to the service role. Anonymous and dashboard sessions have no direct write privileges.

The MCP server validates HTTPS OAuth JWT signatures, issuer, resource audience, expiration, scopes and subject allowlist. It uses a database-backed limit of 60 tool calls per minute per actor. The transport rejects bodies over 64 KiB and validates supplied Origin headers. Discovery exposes tool schemas. Data calls require authorization.

URLs supplied to MCP are stored as references. Network ingestion only uses the configured PubMed (NCBI E-utilities) and Crossref APIs. Dashboard rendering escapes text, and referenced claims are labeled source-reported. Database operations use parameterized RPC inputs and audit successful writes and reads. The service-role key and OAuth credentials belong in server-side configuration.

Learning progress is private to each signed-in dashboard user. Its tables allow a member to read and write only rows where `user_id` is their own `auth.uid()`, and the service role has no grant on them. No MCP tool exposes it. MCP identifies the caller by OAuth subject, which is not a dashboard user, so the server cannot tell whose progress to return, and a connector with the read scope would otherwise see every user's answers.

An evidence review records which connector wrote it, ChatGPT or Claude, from the endpoint that was called. `submit_insight_review` does not accept a connector from the client, so a model cannot claim to be the other one. A review is bound to the insight's content hash and is rejected as stale if the insight changed. The saved grade is hidden from `list_insights_for_review` unless asked for, so the reviewer grades blind.

Dashboard writes for the research focus and for resolving an evidence review go through server actions. Each action checks that the caller has the operator role in `intelligence_private.memberships` before it uses the service client. Readers can see the focus and the reviews but cannot change them. Focus answer changes are kept in an append-only history.
