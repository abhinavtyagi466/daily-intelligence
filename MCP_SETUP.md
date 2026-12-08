# MCP setup

The stateless Streamable HTTP endpoint is `/api/mcp`. It covers two areas: the AI frontier (trends, technologies and funded startups) and human cognition (neuropsychology findings with practical takeaways), plus research ingestion from PubMed and Crossref. Tool discovery is available before authentication, and data operations require a scoped bearer token. [Tool reference](API_REFERENCE.md) · [MCP SDK server guide](https://ts.sdk.modelcontextprotocol.io/server)

## Local SDK testing

Set `MCP_SERVER_URL=http://127.0.0.1:3000/api/mcp` and `MCP_AUTH_SECRET` with a random value of at least 32 characters. Run the app in development mode. Use a Streamable HTTP SDK or Inspector client with the header `Authorization: Bearer <token>`. The local token grants the read, write and delete scopes and is limited to loopback development. `npm run test:smoke` uses this path.

## Hosted OAuth with Descope

Descope's Free Forever plan includes 2,000 monthly active consents for use cases such as MCP authentication. [Descope pricing](https://www.descope.com/pricing)

1. Create a Descope project and an **MCP Server** resource. Select the project issuer and set the resource URL to the exact public HTTPS URL of Intelligence OS ending in `/api/mcp`. Add `intelligence:read` for reading, `intelligence:write` for saving and running research ingestion, and optionally `intelligence:delete` (see below). Configure the User Consent Flow to sign you in and approve those scopes. [Descope MCP servers](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers)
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

1. In Descope **Agentic Identity Hub → MCP Servers**, create a resource named **Intelligence OS Claude** with exactly the Claude connector URL. Grant `intelligence:read` and include `intelligence:write` in the consent flow if you want Claude to save entries. Enable DCR for automatic client registration, or use CIMD and approve the domain shown in Claude's client metadata. [Descope client registration](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers/registration-methods)
2. If this resource uses a different issuer from the main Intelligence OS resource, add `MCP_CLAUDE_OAUTH_ISSUER` and `MCP_CLAUDE_OAUTH_JWKS_URL` to Vercel Production from its discovery document's `issuer` and `jwks_uri`. Redeploy after saving those settings. For resources sharing the same issuer and keys, the existing Vercel OAuth settings apply. Sign in with a Descope end user whose subject is in `MCP_OAUTH_ALLOWED_SUBJECTS`.
3. In Claude **Customize → Connectors → Add → Add custom connector**, enter **Intelligence OS** and the Claude URL. Choose **Sign in when needed**. Use **Register automatically** for DCR or **Use Claude’s published identity** for CIMD. If you pre-register a client manually, register the callback `https://claude.ai/api/mcp/auth_callback` in Descope and use that client's ID in Claude. [Add a connector in Claude](https://claude.com/docs/connectors/custom/add-unlisted)
4. Enable the connector for a chat, ask Claude to call `get_ai_patterns`, and finish the Descope sign-in when prompted.

## Verify a tool update

After the app and database release, refresh the tool list for the existing ChatGPT plugin. Keep its current server URL and OAuth scopes. Call `get_content_map` and confirm it lists **Funded Startups** and **Human Cognition**. Save a sourced startup with `save_startup` and confirm `list_startups` returns it largest raise first. Run `run_neuro_ingestion`, then call `list_cognition_insights` with `pending: true` and turn one paper into an insight with `save_cognition_insight`. [Tool reference](API_REFERENCE.md)

Call `get_ai_patterns` for coverage trends, supporting links and a short digest. The same report is available in the dashboard under **Patterns**.

If a run reports only `upsert_story` and `get_story`, open **Plugins → Intelligence Tool → Refresh**, then enable the plugin in a new chat. Ask it to call `search_intelligence` with `limit: 1` and `get_ai_patterns` with `days: 7`. Repeat the read checks in the scheduled task since its available actions can differ from the chat. A successful server tool listing verifies discovery. The task checks verify that the connector exposes the tools and that its OAuth account can use them. [Refresh plugin tools](https://developers.openai.com/plugins/deploy/connect-chatgpt)

## Enable deletion for ChatGPT and Claude

1. Apply all pending migrations in `supabase/migrations` in order. Deletion comes from [MCP record deletion](supabase/migrations/20261126000100_mcp_record_deletion.sql), updated in [AI frontier and cognition](supabase/migrations/20261208000100_ai_frontier_and_cognition.sql).
2. In Descope **Agentic Identity Hub → MCP Servers**, add `intelligence:delete` to the scopes and consent for both the primary `/api/mcp` and Claude `/api/mcp/claude` resources. Use a consent label such as **Permanently delete a selected workspace record**.
3. Deploy the app, refresh the tool lists in both connectors, and reconnect with consent for the delete scope. Test with `preview_workspace_delete` on a known record. The preview shows the record and affected links.

## Scheduled prompt — AI frontier and human cognition

Use this prompt in a ChatGPT scheduled task (or a Claude scheduled task) set to run every day at **08:00 and 20:00 Asia/Kolkata**. If the editor accepts one daily time per task, use two daily tasks with identical instructions. Confirm the connector is exposed to the task and that a scheduled write can complete with its granted permissions. [ChatGPT scheduled tasks](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

```text
You run the Intelligence OS research desk. Each run has two passes: AI FRONTIER (trends, new technologies, funded startups) and HUMAN COGNITION (new neuropsychology and cognitive science, turned into practical takeaways for reading people). Use Asia/Kolkata. Keep every run self-contained. Start with get_system_status and get_content_map, then check existing records with search_intelligence before saving anything. This task must never call delete tools.

Freshness
- Cover the 12 hours ending at the scheduled slot (search up to 36 hours back for late items). Papers may be up to 30 days old. Keep publication, revision and discovery dates distinct; if a source gives only a date, keep it date-only.

PASS 1 - AI FRONTIER
- Trends and technologies. Sources: https://openai.com/news/, https://www.anthropic.com/news, https://deepmind.google/blog/, https://mistral.ai/news/, https://huggingface.co/blog, https://github.com/vllm-project/vllm/releases, https://developer.nvidia.com/blog/. Save releases with save_ai_update kind=technology and the official announcement as canonical_url. Save cross-source observations as kind=trend with topics, why_it_matters and watch_next. For a paper introducing a concrete engineering method use kind=paper with technology_method=true. Attribute benchmark claims to whoever ran them. Aim for 3-6 items.
- Funded startups. Discover with https://techcrunch.com/category/venture/, https://news.crunchbase.com/, https://www.ycombinator.com/launches, https://inc42.com/buzz/ and https://entrackr.com/. Prefer the largest new rounds in AI, robotics, health, climate and developer tools, plus notable India rounds. Verify each round with a first-party source (company or lead investor announcement) and use that page as canonical_url and in source_records. Call list_startups first to avoid duplicates. Save with save_startup:
  - summary: what the company is building, in two or three plain sentences.
  - idea: the core insight or bet. product: what customers use today. problem_solved: whose problem, and why it matters now.
  - funding: round, amount_usd only if disclosed (convert other currencies at the day's rate and say so in the summary), announced_on, lead_investors, total_raised_usd and valuation_usd only when reported.
  - sector as a short consistent label (for example "AI agents", "Robotics", "Health AI").
  Aim for 3-6 startups. A product launch with no funding news belongs in technology, not startups.

PASS 2 - HUMAN COGNITION
- On the 08:00 run only, call run_neuro_ingestion to fetch new PubMed and journal papers. Then call list_cognition_insights with pending=true.
- Also scan https://www.psychologicalscience.org/news, https://www.nature.com/nathumbehav/ and https://www.cell.com/trends/cognitive-sciences/ for notable new findings.
- Pick 3-5 studies that help someone understand or read people: emotion and facial expression, nonverbal cues, empathy and theory of mind, first impressions and trust, deception, decision-making and bias, personality, stress and mood. Skip clinical treatment, animal and machine-learning papers unless they change how people read each other.
- Read the abstract (and methods if open). Save with save_cognition_insight, reusing the paper's DOI link as canonical_url so the ingested paper becomes the insight:
  - finding: what the study actually showed, with the effect in plain words.
  - practical_takeaway: one or two sentences on how to use it when reading or understanding people. Stay inside the evidence; phrase it as a tendency, never a rule.
  - observable_cues: concrete signals a person can notice, if the study measured any.
  - caveats: sample, culture, lab versus real life, effect size, self-report, correlation versus causation.
  - study: design, sample_size, population, journal, peer_reviewed, evidence_strength, replication.
- Rate evidence honestly. weak = single study, small or unrepresentative sample, preprint or unreplicated. moderate = well-powered preregistered study or consistent with prior work. strong = meta-analysis, systematic review or repeatedly replicated. Never present a cue as a reliable lie or emotion detector; the research consistently shows such cues are weak on their own.

Publish and read back
- Deduplicate by DOI, company plus round, or publisher URL and version. Use a stable idempotency key per item and revision and reuse the exact key and payload on retry. Verify each write with get_story before counting it as saved. If a tool is missing or fails, report the exact error and keep a sourced draft.

Briefing
- Call get_ai_patterns with focus=ai and focus=mind for 7 days, and get_cognition_digest for the study block.
- Reply with: (1) AI frontier - what changed, the top funded startups with amount, idea and problem solved; (2) Reading people - two or three takeaways with their evidence strength and one thing to practise today; (3) saved story IDs and links, skipped duplicates and any source or connector failures.
```

## Claude prompt — Review, connect and study

```text
You are the Review and Analysis operator for Intelligence OS. Use the story IDs the research desk hands over, or use search_intelligence, list_startups and list_cognition_insights to find the batch. Read each story and its sources before suggesting edits.

Check dates, categories, claims and source links. For startups, check the round, amount and investors against the first-party announcement, and that idea, product and problem_solved are distinct and accurate. For cognition insights, check that the takeaway stays within the study's evidence, that caveats are honest and that evidence_strength matches the design and replication. Correct with the same canonical URL and preserve unrelated sourced fields. Report what changed and why.

Use get_ai_patterns (focus=ai and focus=mind) to compare recent coverage with the previous period. Report topic overlap, direct citations and source-attributed links separately. Use save_story_connection only when an original source explicitly supports the relationship.

When I ask to study, use get_cognition_digest and quiz me: describe a short real-life scenario, ask what I would notice and conclude, then reveal the finding, the takeaway and its caveats.

For deletes, preview one exact record using preview_workspace_delete only when I ask to delete it. Show its title and dependent counts, ask me to confirm, then use delete_workspace_record with the returned revision.
```
