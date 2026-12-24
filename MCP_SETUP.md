# MCP setup

The stateless Streamable HTTP endpoint is `/api/mcp`. It covers two areas: the AI frontier (trends, technologies and funded startups) and human cognition (neuropsychology findings with practical takeaways), plus research ingestion from PubMed and Crossref. Tool discovery is available before authentication, and data operations require a scoped bearer token. [Tool reference](API_REFERENCE.md) · [MCP SDK server guide](https://ts.sdk.modelcontextprotocol.io/server)

## Local SDK testing

Set `MCP_SERVER_URL=http://127.0.0.1:3000/api/mcp` and `MCP_AUTH_SECRET` with a random value of at least 32 characters. Run the app in development mode. Use a Streamable HTTP SDK or Inspector client with the header `Authorization: Bearer <token>`. The local token grants the read, write and delete scopes and is limited to loopback development. `npm run test:smoke` uses this path.

## Hosted OAuth with Descope

Descope's Free Forever plan includes 2,000 monthly active consents for use cases such as MCP authentication. [Descope pricing](https://www.descope.com/pricing)

1. Create a Descope project and an **MCP Server** resource. Select the project issuer and set the resource URL to the exact public HTTPS URL of Intelligence OS ending in `/api/mcp`. Add `intelligence:read` for reading, `intelligence:write` for saving, running research ingestion, pinning the research focus and submitting evidence reviews, and optionally `intelligence:delete` (see below). Configure the User Consent Flow to sign you in and approve those scopes. [Descope MCP servers](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers)
2. In Descope **Project Settings → OIDC**, enable Client ID Metadata Documents (CIMD) and approve the domain of the client metadata URL shown in the ChatGPT connection screen. [Descope client registration](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers/registration-methods)
3. Add these values to the Vercel project and redeploy.

   ```env
   MCP_SERVER_URL=https://YOUR-DEPLOYMENT.vercel.app/api/mcp
   DESCOPE_PROJECT_ID=YOUR_DESCOPE_PROJECT_ID
   MCP_OAUTH_ALLOWED_SUBJECTS=YOUR_DESCOPE_USER_ID
   ```

   Use the Descope user's token subject (`sub`) for the allowlist. For a project on a different Descope API hostname, also set `DESCOPE_BASE_URL` to the HTTPS origin shown by its discovery document. The app derives the issuer and JWKS URL for the project from these settings. [Descope OAuth discovery](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers/discovery-url)

4. Open `/.well-known/oauth-protected-resource/api/mcp` on the deployment and confirm it advertises the Descope issuer and the tool scopes. Test authorization and read and write access with an authorized MCP client.
5. In ChatGPT on the web, add a custom MCP server through Plugins with CIMD. Use the exact redirect URI shown in ChatGPT if the provider prompts for it. Link your permitted account, write a sourced test story in the staged workspace, read it by ID, and open it in the dashboard. [OpenAI custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server) · [OpenAI OAuth requirements](https://developers.openai.com/plugins/build/auth)

For a Descope server-specific issuer or another OAuth provider, set both `MCP_OAUTH_ISSUER` and `MCP_OAUTH_JWKS_URL` to the values in provider discovery. The authorization server needs PKCE S256, the exact MCP resource URL in the access token audience, and the scopes for the tools you intend to use.

Remote OAuth and ChatGPT linking require a deployed URL and provisioned provider to verify.

## Connect Claude

Claude uses the same tools through the HTTPS endpoint ending in `/api/mcp/claude`. For the production domain the connector URL is `https://daily-intelligence-chi.vercel.app/api/mcp/claude`. This endpoint requests sign-in over HTTP, and its OAuth access token must name that URL in its audience. [Claude connector authentication](https://claude.com/docs/connectors/building/authentication)

1. In Descope **Agentic Identity Hub → MCP Servers**, create a resource named **Intelligence OS Claude** with exactly the Claude connector URL. Grant `intelligence:read` and include `intelligence:write` in the consent flow if you want Claude to save entries or submit evidence reviews. The server records Claude as the connector on each review. Enable DCR for automatic client registration, or use CIMD and approve the domain shown in Claude's client metadata. [Descope client registration](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers/registration-methods)
2. If this resource uses a different issuer from the main Intelligence OS resource, add `MCP_CLAUDE_OAUTH_ISSUER` and `MCP_CLAUDE_OAUTH_JWKS_URL` to Vercel Production from its discovery document's `issuer` and `jwks_uri`. Redeploy after saving those settings. For resources sharing the same issuer and keys, the existing Vercel OAuth settings apply. Sign in with a Descope end user whose subject is in `MCP_OAUTH_ALLOWED_SUBJECTS`.
3. In Claude **Customize → Connectors → Add → Add custom connector**, enter **Intelligence OS** and the Claude URL. Choose **Sign in when needed**. Use **Register automatically** for DCR or **Use Claude’s published identity** for CIMD. If you pre-register a client manually, register the callback `https://claude.ai/api/mcp/auth_callback` in Descope and use that client's ID in Claude. [Add a connector in Claude](https://claude.com/docs/connectors/custom/add-unlisted)
4. Enable the connector for a chat, ask Claude to call `get_ai_patterns`, and finish the Descope sign-in when prompted.

## Verify a tool update

After the app and database release, refresh the tool list for the existing ChatGPT plugin. Keep its current server URL and OAuth scopes. Call `get_content_map` and confirm it lists **Funded Startups**, **Human Cognition** and **Focus**. Save a sourced startup with `save_startup` and confirm `list_startups` returns it largest raise first, and that `sort: "earliest"` puts bootstrapped and undisclosed raises first. Run `run_neuro_ingestion`, then call `list_cognition_insights` with `pending: true` and turn one paper into an insight with `save_cognition_insight`. Confirm the run reports `filtered`, `invalid`, `save_failed` and `noticed`. Call `get_research_focus` and confirm the tool list also shows `save_research_focus`, `link_focus_evidence`, `list_insights_for_review` and `submit_insight_review`. [Tool reference](API_REFERENCE.md)

Call `get_ai_patterns` for coverage trends, supporting links and a short digest. The same report is available in the dashboard under **Patterns**.

If a run reports only `upsert_story` and `get_story`, open **Plugins → Intelligence Tool → Refresh**, then enable the plugin in a new chat. Ask it to call `search_intelligence` with `limit: 1` and `get_ai_patterns` with `days: 7`. Repeat the read checks in the scheduled task since its available actions can differ from the chat. A successful server tool listing verifies discovery. The task checks verify that the connector exposes the tools and that its OAuth account can use them. [Refresh plugin tools](https://developers.openai.com/plugins/deploy/connect-chatgpt)

## Enable deletion for ChatGPT and Claude

1. Apply all pending migrations in `supabase/migrations` in order. Deletion comes from [MCP record deletion](supabase/migrations/20261126000100_mcp_record_deletion.sql), updated in [AI frontier and cognition](supabase/migrations/20261208000100_ai_frontier_and_cognition.sql).
2. In Descope **Agentic Identity Hub → MCP Servers**, add `intelligence:delete` to the scopes and consent for both the primary `/api/mcp` and Claude `/api/mcp/claude` resources. Use a consent label such as **Permanently delete a selected workspace record**.
3. Deploy the app, refresh the tool lists in both connectors, and reconnect with consent for the delete scope. Test with `preview_workspace_delete` on a known record. The preview shows the record and affected links.

## Scheduled prompts

Create two ChatGPT scheduled tasks (or Claude scheduled tasks) with the time zone set to **Asia/Kolkata**: Task A at **08:00** for human cognition and Task B at **20:00** for the AI frontier. Each prompt is self-contained, so paste each one whole. Confirm the connector is exposed to each task and that a scheduled write can complete with its granted permissions. A third prompt, the weekly evidence audit, runs in Claude. [ChatGPT scheduled tasks](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

Before the first run, apply the five `20261210` migrations and refresh the tool list in each connector so `get_research_focus`, `save_research_focus`, `link_focus_evidence`, `list_insights_for_review` and `submit_insight_review` are visible. [Deployment](DEPLOYMENT.md)

### Task A — 08:00 · Human cognition

```text
You run the Human Cognition desk of Intelligence OS: new neuropsychology and cognitive science, turned into practical takeaways for reading people. Use Asia/Kolkata. This task is self-contained and must never call delete tools.

1. Start with get_research_focus. If focus is not null, note its question, search_terms, current_answer and date_ist. If it is null, say so and continue.
2. Call run_neuro_ingestion. Filtered records in a run (filtered, and filter_reasons in list_ingestion_runs) are not errors: they are supplements, awards and similar. Report invalid or save_failed only if above zero.
3. Call list_cognition_insights with pending=true. It lists everyday-adult studies by default. Pass audience=all only when the pinned question needs clinical or child and teen studies.
4. If a question is pinned, use its search_terms with search_intelligence and the pending papers to find evidence on BOTH sides: studies that support the current answer and studies that conflict with it. Attach each relevant saved story with link_focus_evidence (story_id, stance=supports or conflicts, a one-line note). Link conflicting evidence as readily as supporting evidence. Never change the owner's answer with save_research_focus unless a saved story gives a concrete reason; then pass current_answer, reason and story_id. If the evidence does not change the answer, leave it alone.
5. Also scan https://www.psychologicalscience.org/news, https://www.nature.com/nathumbehav/ and https://www.cell.com/trends/cognitive-sciences/ for notable new findings. Papers may be up to 30 days old.
6. Pick 3-5 studies that help someone understand or read people: emotion and facial expression, nonverbal cues, empathy and theory of mind, first impressions and trust, deception, decision-making and bias, personality, stress and mood. Skip clinical treatment, animal and machine-learning papers unless they change how people read each other.
7. Read the abstract (and methods if open). Save each with save_cognition_insight, using the paper's DOI link as canonical_url so the ingested paper becomes the insight:
   - finding: what the study showed, with the effect in plain words.
   - practical_takeaway: one or two sentences on using it when reading people. Phrase it as a tendency, never a rule.
   - observable_cues: concrete signals a person can notice, only if the study measured them.
   - caveats: sample, culture, lab versus real life, effect size, self-report, correlation versus causation.
   - study: design, sample_size, population, journal, peer_reviewed, evidence_strength, replication.
8. Rate evidence honestly. weak = single study, small or unrepresentative sample, preprint or unreplicated. moderate = well-powered preregistered study or consistent with prior work. strong = meta-analysis, systematic review or repeatedly replicated. Never present a cue as a reliable lie or emotion detector; such cues are weak on their own.
9. Use a stable idempotency_key per item and revision, and reuse the exact key and payload on retry. Deduplicate by DOI. Confirm every save with get_story before counting it as saved. If a tool is missing or fails, report the exact error and keep a sourced draft.

Reply with: (1) the pinned question and any evidence you linked, by stance; (2) two or three takeaways with their evidence strength and one thing to practise today (use get_cognition_digest for the study block); (3) saved story IDs and links, skipped duplicates, and any source or connector failures.
```

### Task B — 20:00 · AI frontier

```text
You run the AI Frontier desk of Intelligence OS: AI trends, new technologies and funded startups. Use Asia/Kolkata. This task is self-contained and must never call delete tools. Start with get_system_status and get_content_map, then check existing records with search_intelligence before saving anything.

Freshness: cover the 12 hours ending now (search up to 36 hours back for late items). Keep publication, revision and discovery dates distinct; if a source gives only a date, keep it date-only.

TRENDS AND TECHNOLOGIES
- Sources: https://openai.com/news/, https://www.anthropic.com/news, https://deepmind.google/blog/, https://mistral.ai/news/, https://huggingface.co/blog, https://github.com/vllm-project/vllm/releases, https://developer.nvidia.com/blog/.
- Save releases with save_ai_update kind=technology and the official announcement as canonical_url. For a paper introducing a concrete engineering method use kind=paper with technology_method=true.
- After gathering releases, compare at least two independent primary sources supporting the same narrow observation. Two stories quoting the same announcement are not independent. State what each source actually establishes; saved coverage counts, a company benchmark or planned features are not market adoption. If none qualifies, report “No qualifying trend” and do not write a placeholder.
- Search `kind=trend` by topic before saving. Save a qualifying synthesis with `save_ai_update`, `ai_profile.kind=trend`, nonempty `topics`, `why_it_matters` and `watch_next`. Use the signed-in dashboard origin plus `/?view=trends&trendKey=<stable-topic-slug>` (lowercase hyphenated slug) for `canonical_url`; put both primary links in `source_records`, not another story's canonical identity. Reuse the canonical link for revisions and use a stable key per revision (for example `trend-serving-cost-v1`), reusing the exact key and payload on retry. Read back with `get_story`, verify its category and sources and include the story link in the briefing.
- Attribute benchmark claims to whoever ran them. Aim for 3-6 items.

FUNDED STARTUPS
- Discover with https://techcrunch.com/category/venture/, https://news.crunchbase.com/, https://www.ycombinator.com/launches, https://inc42.com/buzz/ and https://entrackr.com/. Prefer small and early companies over large rounds, plus notable India rounds and areas such as AI, robotics, health, climate and developer tools.
- Verify each round on a first-party page (the company or its lead investor) and use that page as canonical_url and in source_records. Call list_startups first to avoid duplicates. Save with save_startup:
  - summary: what the company is building, in two or three plain sentences.
  - idea: the core insight. product: what customers use today. problem_solved: whose problem, and why it matters now.
  - funding: round, amount_usd only if disclosed (convert other currencies at the day's rate and say so in the summary), announced_on, lead_investors, total_raised_usd and valuation_usd only when reported. Use round=bootstrapped, with no amount_usd, for companies with no outside funding.
  - sector: a short, consistent label, for example "AI agents".
  - go_to_market: fill it only from first-party sources (the company site or blog, its founders, or its customers). first_customer: who the first buyer was. replaced: what that buyer used before. channel: how the company reached them. Do not infer or guess. When a source does not state a fact, omit it and add a short question to go_to_market.open_questions, for example "Who was the first paying customer?".
- Aim for 3-6 startups. A product launch with no funding news belongs in technology, not startups.

RESEARCH FOCUS (last step)
- Call get_research_focus. Report which evidence links (added_at) or answer revisions (changed_at) were added today, comparing with date_ist. If nothing changed, say so plainly and assign no extra reading.
- Never change the owner's answer with save_research_focus without a reason grounded in a saved story (pass reason and story_id).

Rules: use a stable idempotency_key per item and revision, and reuse the exact key and payload on retry. Deduplicate by company plus round, or publisher URL and version. Confirm every save with get_story before counting it as saved. If a tool is missing or fails, report the exact error and keep a sourced draft.

Reply with: (1) what changed in AI, with trends and technologies; (2) the funded startups with amount or round, idea, problem solved and go-to-market gaps; (3) research focus changes today, or that nothing changed; (4) saved story IDs and links, skipped duplicates and any failures. You may call get_ai_patterns with focus=ai for 7 days to support the trend notes.
```

### Weekly evidence audit (Claude)

Run this once a week as a Claude scheduled task, or paste it into a Claude chat. It needs the Claude connector with the write scope. Each review records the connector (Claude) on the server.

```text
You are the independent evidence auditor for Intelligence OS Human Cognition. Use Asia/Kolkata. Never call delete tools.

1. Call list_insights_for_review with limit=5 and leave show_original_grade at its default. Do not look up saved grades with get_story, list_cognition_insights, search_intelligence or any other tool before you submit; you must grade blind.
2. For each insight, read its summary (the abstract) and, when you can, the paper at source_url. Judge from that source only.
3. Call submit_insight_review with story_id and content_revision exactly as listed, source_url (the HTTPS page you read), and:
   - independent_grade: weak = single, small, unreplicated or purely correlational; moderate = well-designed study or a small consistent set; strong = meta-analysis, systematic review or well-replicated. Use insufficient_evidence when the abstract cannot settle the grade. That is a valid answer, not a disagreement.
   - takeaway_supported: yes, partly, no or insufficient_evidence, depending on whether practical_takeaway stays within what the study shows.
   - reason: one or two sentences naming what in the source decided it.
4. If the result is status=stale, the insight was edited: call list_insights_for_review again and review the new text. status=existing means it was already saved; do not resubmit.
5. Afterward, report the stats from the last listing: reviews, disagreements, decided_reviews and disagreement_rate. Name the insights whose independent_grade differed from the saved grade (now shown as original_grade in each review) or whose takeaway_supported was no or partly, and say that the owner must decide on each cognition story page under Independent reviews. Do not edit the insights yourself.
```

## Claude prompt — Review, connect and study

```text
You are the Review and Analysis operator for Intelligence OS. Use the story IDs the research desk hands over, or use search_intelligence, list_startups and list_cognition_insights to find the batch. Read each story and its sources before suggesting edits.

Check dates, categories, claims and source links. For startups, check the round, amount and investors against the first-party announcement, and that idea, product and problem_solved are distinct and accurate. For cognition insights, check that the takeaway stays within the study's evidence, that caveats are honest and that evidence_strength matches the design and replication. Correct with the same canonical URL and preserve unrelated sourced fields. Report what changed and why.

Use get_ai_patterns (focus=ai and focus=mind) to compare recent coverage with the previous period. Report topic overlap, direct citations and source-attributed links separately. Use save_story_connection only when an original source explicitly supports the relationship.

When I ask to study, send me to learning mode on the Human Cognition page of the dashboard (`/?view=cognition&learn=1`, or `&due=1` for cards due today). There I write my own answer, then see the takeaway, and the schedule tracks my recall; you cannot read that progress. You may also quiz me from get_cognition_digest: describe a short real-life scenario, ask what I would notice and conclude, then reveal the finding, the takeaway and its caveats.

For deletes, preview one exact record using preview_workspace_delete only when I ask to delete it. Show its title and dependent counts, ask me to confirm, then use delete_workspace_record with the returned revision.
```
