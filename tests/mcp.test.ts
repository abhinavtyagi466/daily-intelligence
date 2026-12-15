import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { GET as claudeMetadata, OPTIONS as claudeMetadataOptions } from "../src/app/.well-known/oauth-protected-resource/api/mcp/claude/route";
import { OPTIONS as mcpMetadataOptions } from "../src/app/.well-known/oauth-protected-resource/api/mcp/route";
import { OPTIONS as rootMetadataOptions } from "../src/app/.well-known/oauth-protected-resource/route";
import { bearerChallenge, deleteScope, mcpConfig, readScope, verifyMcpToken, writeScope } from "../src/lib/mcp/auth";
import { handleClaudeMcp, handleMcp } from "../src/lib/mcp/handler";
import { cognitionDigest } from "../src/lib/cognition";
import { patternReport } from "../src/lib/pattern-schema";
import { briefingResult } from "../src/lib/research-schema";
import { upsertResult } from "../src/lib/story-schema";
import { workspaceContentMapResult } from "../src/lib/workspace-content-map";
import { workspaceOverviewResult } from "../src/lib/workspace-overview";

test("OAuth metadata routes accept a browser preflight", () => {
  for (const options of [rootMetadataOptions, mcpMetadataOptions, claudeMetadataOptions]) {
    const response = options();
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    assert.match(response.headers.get("Access-Control-Allow-Methods") ?? "", /\bGET\b/);
    assert.match(response.headers.get("Access-Control-Allow-Headers") ?? "", /\bMCP-Protocol-Version\b/);
  }
});

test("Claude connector challenges over HTTP and checks token audience and tool scope", async (t) => {
  const endpoint = "https://intelligence.example/api/mcp/claude";
  const issuer = "https://claude-issuer.example";
  const jwks = `${issuer}/jwks`;
  const env = {
    MCP_SERVER_URL: "https://intelligence.example/api/mcp",
    MCP_CLAUDE_OAUTH_ISSUER: issuer, MCP_CLAUDE_OAUTH_JWKS_URL: jwks,
    MCP_OAUTH_ALLOWED_SUBJECTS: "member",
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture-db.example", SUPABASE_SECRET_KEY: "fixture-service-key",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const requests: string[] = [];
  const rejectionReasons: unknown[] = [];
  t.mock.method(console, "warn", (_message: string, reason: unknown) => rejectionReasons.push(reason));
  t.mock.method(console, "info", () => {});
  const snapshot = {
    current: { from: "2026-11-16", through: "2026-11-22", stories: 2 },
    previous: { from: "2026-11-09", through: "2026-11-15", stories: 1 },
    patterns: [{ label: "AI agents", current_count: 2, previous_count: 1, evidence: [] }],
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === jwks) return Response.json({ keys: [{ ...await exportJWK(publicKey), kid: "fixture-key" }] });
    requests.push(url.pathname);
    if (url.pathname.endsWith("/consume_mcp_quota")) return Response.json(true);
    if (url.pathname.endsWith("/get_patterns")) return Response.json(snapshot);
    if (url.pathname.endsWith("/audit_logs")) return new Response(null, { status: 201 });
    throw new Error(`Unexpected test path ${url.pathname}`);
  });

  async function sign(audience: string) {
    return new SignJWT({ scope: readScope }).setProtectedHeader({ alg: "RS256", kid: "fixture-key" })
      .setSubject("member").setIssuer(issuer).setAudience(audience).setExpirationTime("1m").sign(privateKey);
  }
  function call(name: string, token?: string, origin?: string) {
    const headers = { Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origin ? { Origin: origin } : {}) };
    return handleClaudeMcp(new Request(endpoint, {
      method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }),
    }));
  }

  const metadata = await claudeMetadata().json();
  assert.equal(metadata.resource, endpoint);
  assert.deepEqual(metadata.authorization_servers, [issuer]);
  assert.ok(metadata.scopes_supported.includes(deleteScope));
  const discover = new Client({ name: "claude-connector-test", version: "1.0.0" });
  t.after(() => discover.close());
  await discover.connect(new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: (info, init) => handleClaudeMcp(new Request(info, init)),
  }));
  assert.ok((await discover.listTools()).tools.some(({ name }) => name === "get_ai_patterns"));
  const origin = "https://claude.ai";
  const preflight = await handleClaudeMcp(new Request(endpoint, {
    method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
  }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers") ?? "", /Authorization/);
  const denied = await call("get_ai_patterns", undefined, origin);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(denied.headers.get("Access-Control-Expose-Headers") ?? "", /WWW-Authenticate/);
  assert.match(denied.headers.get("WWW-Authenticate") ?? "", /resource_metadata="https:\/\/intelligence\.example\/\.well-known\/oauth-protected-resource\/api\/mcp\/claude"/);
  assert.match(denied.headers.get("WWW-Authenticate") ?? "", /scope="intelligence:read"/);
  const readToken = await sign(endpoint);
  const originDenied = await call("get_ai_patterns", readToken, "https://untrusted.example");
  assert.equal(originDenied.status, 403);
  assert.equal(originDenied.headers.get("Access-Control-Allow-Origin"), null);
  const writeDenied = await call("upsert_story", readToken);
  assert.equal(writeDenied.status, 403);
  assert.match(writeDenied.headers.get("WWW-Authenticate") ?? "", /scope="intelligence:write"/);
  const startupDenied = await call("save_startup", readToken);
  assert.equal(startupDenied.status, 403);
  assert.match(startupDenied.headers.get("WWW-Authenticate") ?? "", /scope="intelligence:write"/);
  const ingestionDenied = await call("run_neuro_ingestion", readToken);
  assert.equal(ingestionDenied.status, 403);
  const deleteDenied = await call("delete_workspace_record", readToken);
  assert.equal(deleteDenied.status, 403);
  assert.match(deleteDenied.headers.get("WWW-Authenticate") ?? "", /scope="intelligence:delete"/);
  assert.equal((await call("get_ai_patterns", await sign(env.MCP_SERVER_URL))).status, 401);
  assert.deepEqual(rejectionReasons, ["insufficient_scope", "insufficient_scope", "insufficient_scope", "insufficient_scope", "audience_mismatch"]);
  assert.deepEqual(requests, []);
  const succeeded = await call("get_ai_patterns", readToken, origin);
  assert.equal(succeeded.status, 200);
  assert.equal(succeeded.headers.get("Access-Control-Allow-Origin"), origin);
  const parsed = patternReport.parse((await succeeded.json()).result.structuredContent);
  assert.deepEqual(parsed.summary, ["Coverage of AI agents rose from 1 to 2 saved updates."]);
  assert.deepEqual(requests, ["/rest/v1/rpc/consume_mcp_quota", "/rest/v1/rpc/get_patterns", "/rest/v1/audit_logs"]);
});

test("Descope OAuth validates resource audience, issuer, expiration and the subject allowlist", async () => {
  const env = {
    NODE_ENV: "production" as const,
    MCP_SERVER_URL: "https://intelligence.example/api/mcp",
    DESCOPE_PROJECT_ID: "P123Example",
    MCP_OAUTH_ALLOWED_SUBJECTS: "member",
  };
  const config = mcpConfig(env);
  const issuer = "https://api.descope.com/v1/apps/P123Example";
  assert.ok(config?.oauth);
  assert.equal(config.oauth.issuer, issuer);
  assert.equal(config.oauth.jwks.href, "https://api.descope.com/P123Example/.well-known/jwks.json");
  assert.equal(
    bearerChallenge(config, "insufficient_scope", readScope),
    'Bearer resource_metadata="https://intelligence.example/.well-known/oauth-protected-resource/api/mcp", scope="intelligence:read", error="insufficient_scope", error_description="Sign in and grant the requested permission."',
  );
  assert.equal(mcpConfig({ ...env, MCP_OAUTH_ALLOWED_SUBJECTS: "" }), null);
  assert.equal(mcpConfig({ ...env, MCP_OAUTH_ISSUER: "https://issuer.example" }), null);
  assert.equal(mcpConfig({
    ...env, MCP_OAUTH_ISSUER: "https://issuer.example", MCP_OAUTH_JWKS_URL: "https://issuer.example/jwks",
  })?.oauth?.issuer, "https://issuer.example");

  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const key = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  async function sign(audience: string | string[], subject: string, exp = "2m", tokenIssuer = issuer) {
    return new SignJWT({ scope: readScope }).setProtectedHeader({ alg: "RS256" })
      .setSubject(subject).setAudience(audience).setIssuer(tokenIssuer).setExpirationTime(exp).sign(privateKey);
  }
  const accessToken = await sign([issuer, config.resource.href], "member");
  assert.deepEqual(await verifyMcpToken(accessToken, config.resource, config, () => key),
    { actor: "mcp:oauth:member", scopes: [readScope] });
  for (const token of [
    await sign("https://other.example/api/mcp", "member"),
    await sign(config.resource.href, "unknown"),
    await sign(config.resource.href, "member", "-1m"),
    await sign(config.resource.href, "member", "2m", "https://other.example"),
  ]) assert.equal(await verifyMcpToken(token, config.resource, config, () => key), null);
});

test("stateless MCP advertises scoped tools and denies unauthorized calls and origins", async (t) => {
  const endpoint = new URL("http://127.0.0.1:3000/api/mcp");
  const secret = "this-is-an-isolated-testing-token-0001";
  const env = {
    NODE_ENV: "development",
    MCP_SERVER_URL: endpoint.href,
    MCP_AUTH_SECRET: secret,
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
    SUPABASE_SERVICE_ROLE_KEY: "unused-test-key",
  };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const requests: string[] = [];
  const storyQueries: URLSearchParams[] = [];
  const startedSources: string[] = [];
  const storyId = "456aa6ef-188a-40cd-859e-4fe68274b22b";
  const time = new Date().toISOString().replace("Z", "+00:00");
  const domain = { code: "ai-ml", name: "AI & Machine Learning" };
  const story = {
    id: storyId, canonical_url: "https://example.test/story", title: "SDK test", summary: "A test",
    original_published_at: null, first_seen_at: time, last_updated_at: time, status: "source_reported",
    domain, story_domains: [{ is_primary: true, domain }],
    story_sources: [{
      id: "bfa93281-2677-4585-9040-b574cdf6d169", source_url: "https://example.test/story",
      source_title: "Test", published_at: null, retrieved_at: time, source_role: "submitted_reference",
      verification_status: "source_reported", source: { name: "Example" },
    }],
    research_papers: null,
  };
  const searchHit = {
    story_id: storyId, title: story.title, summary: story.summary, canonical_url: story.canonical_url,
    published_at: null, first_seen_at: time, primary_domain: domain.code, source_count: 1,
  };
  const source = { id: storyId, name: "Crossref", base_url: "https://api.crossref.org", source_type: "research_registry", enabled: true, last_successful_fetch: time };
  const run = {
    id: storyId, started_at: time, completed_at: time, execution_status: "completed",
    records_collected: 1, records_created: 1, records_rejected: 0, errors: [],
    records_filtered: 0, filter_reasons: {}, records_invalid: 0, records_save_failed: 0, records_noticed: 0, source: { name: "Crossref" },
  };
  const pubmedArticle = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID Version="1">40000001</PMID><Article>
    <Journal><Title>Emotion</Title></Journal><ArticleTitle>Faces in conversation</ArticleTitle>
    <ELocationID EIdType="doi" ValidYN="Y">10.1037/emo0001234</ELocationID>
    <Abstract><AbstractText>Listeners judged feelings from faces with modest accuracy in everyday talk.</AbstractText></Abstract>
    <PublicationTypeList><PublicationType>Journal Article</PublicationType></PublicationTypeList>
  </Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;
  let savedProfile: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname;
    const body = async () => input instanceof Request ? await input.json() : JSON.parse(String(init?.body));
    requests.push(url.hostname === "db.example.test" ? path : `${url.hostname}${path}`);
    if (url.hostname === "api.crossref.org") {
      assert.match(url.searchParams.get("filter") ?? "", /issn:2397-3374,.*issn:0028-3932/);
      return Response.json({ message: { items: [
        { DOI: "10.1234/example", title: ["Indexed paper"], type: "journal-article", ISSN: ["0028-3932"] },
      ], "total-results": 1 } });
    }
    if (url.hostname === "eutils.ncbi.nlm.nih.gov" && path.endsWith("/esearch.fcgi")) {
      assert.match(url.searchParams.get("term") ?? "", /"social cognition"\[ti\]/);
      return Response.json({ esearchresult: { count: "1", idlist: ["40000001"] } });
    }
    if (url.hostname === "eutils.ncbi.nlm.nih.gov" && path.endsWith("/efetch.fcgi")) return new Response(pubmedArticle);
    if (path.endsWith("/consume_mcp_quota")) return Response.json(true);
    if (path.endsWith("/upsert_intelligence_story") || path.endsWith("/upsert_ai_story") || path.endsWith("/save_research_paper")) {
      const { p_story } = await body();
      if (p_story.ai_profile) savedProfile = p_story.ai_profile;
      return Response.json({ story_id: storyId, operation: "inserted", status: "stored", replayed: false });
    }
    if (path.endsWith("/stories")) {
      storyQueries.push(url.searchParams);
      return Response.json([{ ...story, ...(savedProfile ? { ai_profile: savedProfile } : {}) }]);
    }
    if (path.endsWith("/search_ai_intelligence")) {
      const options = await body();
      return Response.json(options.p_kind === "startup" ? [{ ...searchHit, kind: "startup" }] : []);
    }
    if (path.endsWith("/sources")) return Response.json([source]);
    if (path.endsWith("/mcp_workspace_delete")) {
      const input = await body();
      assert.equal(input.p_id, storyId);
      assert.equal(input.p_kind, "story");
      assert.equal(input.p_actor, "mcp:local");
      if (input.p_revision === null) return Response.json({ status: "ready", title: story.title, revision: "a".repeat(64), dependents: { source_links: 1 } });
      assert.equal(input.p_revision, "a".repeat(64));
      return Response.json({ status: "deleted", title: story.title, dependents: { source_links: 1 } });
    }
    if (path.endsWith("/ingestion_sweeps")) return Response.json([]);
    if (path.endsWith("/ingestion_runs")) return Response.json([{ ...run, heartbeat_at: time }]);
    if (path.endsWith("/get_ai_workspace_snapshot")) return Response.json({ counts: { paper: 1 }, sectors: [], cognition_domains: [] });
    if (path.endsWith("/get_research_focus")) return Response.json(null);
    if (path.endsWith("/get_workspace_analytics")) return Response.json({ daily: [{ date: "2026-01-01", count: 1 }], domains: [{ ...domain, count: 1 }] });
    if (path.endsWith("/get_patterns")) return Response.json({
      current: { from: "2026-01-01", through: "2026-01-14", stories: 1 },
      previous: { from: "2025-12-18", through: "2025-12-31", stories: 0 }, patterns: [],
    });
    if (path.endsWith("/begin_source_ingestion")) {
      startedSources.push((await body()).p_source);
      return Response.json({ run_id: storyId, window_start: "2026-01-01", window_end: "2026-01-02", cursor: null, matches_read: 0, stalled_runs: 0 });
    }
    if (path.endsWith("/report_ingestion_progress")) return Response.json(true);
    if (path.endsWith("/finish_source_ingestion")) {
      const args = await body();
      assert.equal(args.p_id, storyId);
      assert.equal(args.p_status, "completed");
      assert.equal(args.p_created, 1);
      return Response.json(null);
    }
    if (path.endsWith("/prune_idempotency_keys")) return Response.json(0);
    if (path.endsWith("/save_story_connection")) return Response.json({ earlier_story_id: storyId, later_story_id: story.story_sources[0].id, changed: true });
    if (path.endsWith("/audit_logs")) return new Response(null, { status: 201 });
    throw new Error(`Unexpected test request ${url.href}`);
  });

  async function connect(token?: string) {
    const client = new Client({ name: "intelligence-tests", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch: (info, init) => handleMcp(new Request(info, init)),
      requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    });
    await client.connect(transport);
    t.after(() => client.close());
    return client;
  }

  const anonymous = await connect();
  const tools = (await anonymous.listTools()).tools;
  const writeTools = [
    "link_focus_evidence", "run_crossref_ingestion", "run_neuro_ingestion", "save_ai_update", "save_cognition_insight",
    "save_research_focus", "save_startup", "save_story_connection", "submit_insight_review", "upsert_story",
  ];
  const deleteTools = ["delete_workspace_record", "preview_workspace_delete"];
  const readTools = [
    "get_ai_patterns", "get_cognition_digest", "get_content_map", "get_daily_briefing", "get_research_focus", "get_story", "get_system_status",
    "get_workspace_overview", "list_cognition_insights", "list_ingestion_runs", "list_insights_for_review", "list_startups",
    "list_workspace_sources", "search_intelligence",
  ];
  assert.deepEqual(tools.map(({ name }) => name).sort(), [...readTools, ...writeTools, ...deleteTools].sort());
  for (const tool of tools) {
    const scope = deleteTools.includes(tool.name) ? deleteScope : writeTools.includes(tool.name) ? writeScope : readScope;
    assert.deepEqual(tool._meta?.securitySchemes, [{ type: "oauth2", scopes: [scope] }]);
  }
  const unauthorized = await anonymous.callTool({ name: "get_story", arguments: { story_id: storyId } });
  assert.equal(unauthorized.isError, true);
  assert.deepEqual(unauthorized._meta?.["mcp/www_authenticate"], [
    'Bearer error="insufficient_scope", error_description="Sign in and grant the requested permission."',
  ]);
  assert.equal((await anonymous.callTool({ name: "run_neuro_ingestion", arguments: {} })).isError, true);
  assert.deepEqual(requests, []);
  const invalidOrigin = await handleMcp(new Request(endpoint, { method: "POST", headers: { Origin: "https://evil.example" } }));
  assert.equal(invalidOrigin.status, 403);
  const invalidToken = await handleMcp(new Request(endpoint, { method: "POST", headers: { Authorization: "Bearer unknown" } }));
  assert.equal(invalidToken.status, 401);
  assert.equal(invalidToken.headers.get("WWW-Authenticate"),
    'Bearer error="invalid_token", error_description="The access token is invalid or expired."');
  const largeBody = await handleMcp(new Request(endpoint, {
    method: "POST",
    body: " ".repeat(65_537),
    headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
  }));
  assert.equal(largeBody.status, 413);

  const authorized = await connect(secret);
  const cite = (url: string, title = story.title) => [{ source_name: "Example", source_url: url, source_title: title }];
  const upsert = await authorized.callTool({
    name: "upsert_story",
    arguments: {
      canonical_url: "https://example.test/story", title: "SDK test", summary: "A test",
      domains: ["ai-ml"], idempotency_key: "mcp-test-key", source_records: cite("https://example.test/story", "Test"),
    },
  });
  assert.deepEqual(upsert.structuredContent, { story_id: storyId, operation: "inserted", status: "stored", replayed: false });
  assert.deepEqual((await authorized.callTool({ name: "get_story", arguments: { story_id: storyId } })).structuredContent, { story });
  const base = { canonical_url: story.canonical_url, title: story.title, summary: story.summary, source_records: cite(story.canonical_url) };
  assert.equal((await authorized.callTool({ name: "save_ai_update", arguments: { ...base, domains: ["ai-ml"], idempotency_key: "mcp-unlabeled" } })).isError, true);
  const before = requests.length;
  const retiredJob = await authorized.callTool({ name: "save_ai_update", arguments: {
    ...base, domains: ["ai-ml"], idempotency_key: "mcp-retired-job",
    ai_profile: { kind: "job", job: { company: "Example", requirements: ["Build"], skills: ["Python"], apply_url: story.canonical_url } },
  } });
  assert.equal(retiredJob.isError, true);
  assert.deepEqual(requests.slice(before), []);

  // Funded startups
  const startup = {
    company: "Example Robotics", sector: "Robotics", idea: "General-purpose warehouse arms",
    product: "A picking robot leased per month", problem_solved: "Warehouses cannot hire enough pickers",
    funding: { round: "series_b", amount_usd: 120_000_000, lead_investors: ["Example Capital"] },
  };
  const startupArgs = { ...base, title: "Example Robotics raises $120M", domains: ["startups", "ai-ml"], idempotency_key: "mcp-startup", startup };
  const uncited = await authorized.callTool({ name: "save_startup", arguments: { ...startupArgs, source_records: cite("https://example.test/robot") } });
  assert.equal(uncited.isError, true);
  const savedStartup = await authorized.callTool({ name: "save_startup", arguments: startupArgs });
  assert.equal(upsertResult.parse(savedStartup.structuredContent).story_id, storyId);
  assert.deepEqual(savedProfile, { kind: "startup", startup });
  const listed = await authorized.callTool({ name: "list_startups", arguments: { round: "series_b", min_funding_usd: 1_000_000 } });
  assert.deepEqual(listed.structuredContent, { stories: [{ ...story, ai_profile: { kind: "startup", startup } }] });
  const startupQuery = storyQueries.at(-1)!;
  assert.equal(startupQuery.get("intelligence_kind"), "eq.startup");
  assert.equal(startupQuery.get("ai_profile->startup->funding->>round"), "eq.series_b");
  assert.equal(startupQuery.get("funding_usd"), "gte.1000000");
  assert.match(startupQuery.get("order") ?? "", /^funding_usd\.desc\.nullslast,intelligence_date\.desc/);
  const search = await authorized.callTool({ name: "search_intelligence", arguments: { query: "warehouse", kind: "startup" } });
  assert.deepEqual(search.structuredContent, { results: [{ ...searchHit, kind: "startup" }] });
  const briefing = briefingResult.parse((await authorized.callTool({ name: "get_daily_briefing", arguments: { days: 1 } })).structuredContent);
  assert.equal(briefing.since, briefing.through);
  assert.deepEqual(briefing.startups, [{ ...searchHit, kind: "startup" }]);
  assert.deepEqual(briefing.cognition, []);

  // Human cognition
  const cognition = {
    finding: "People look away more while recalling difficult answers.", domain: "nonverbal",
    practical_takeaway: "Treat brief gaze aversion during a hard question as thinking, not evasion.",
    observable_cues: ["Looking away while answering"], caveats: "One lab sample of university students.",
    study: { design: "experiment", sample_size: 120, peer_reviewed: true, evidence_strength: "moderate", replication: "unknown" },
  };
  const savedInsight = await authorized.callTool({ name: "save_cognition_insight", arguments: {
    ...base, domains: ["cognition", "psychology"], idempotency_key: "mcp-insight", cognition,
  } });
  assert.equal(upsertResult.parse(savedInsight.structuredContent).story_id, storyId);
  assert.deepEqual(savedProfile, { kind: "cognition", cognition });
  await authorized.callTool({ name: "list_cognition_insights", arguments: { pending: true } });
  const pendingQuery = storyQueries.at(-1)!;
  assert.equal(pendingQuery.get("intelligence_kind"), "eq.paper");
  assert.equal(pendingQuery.get("domain.code"), "in.(psychology,neuroscience,cognition)");
  assert.match(pendingQuery.get("select") ?? "", /domains!primary_domain_id!inner/);
  await authorized.callTool({ name: "list_cognition_insights", arguments: { domain: "nonverbal", strength: "moderate" } });
  assert.equal(storyQueries.at(-1)!.get("ai_profile->cognition->>domain"), "eq.nonverbal");
  assert.equal(storyQueries.at(-1)!.get("ai_profile->cognition->study->>evidence_strength"), "eq.moderate");
  const digest = cognitionDigest.parse((await authorized.callTool({ name: "get_cognition_digest", arguments: {} })).structuredContent);
  assert.deepEqual(digest.domains.map(({ domain: code, insights }) => [code, insights[0].practical_takeaway]), [["nonverbal", cognition.practical_takeaway]]);

  const connection = await authorized.callTool({ name: "save_story_connection", arguments: {
    earlier_story_id: storyId, later_story_id: story.story_sources[0].id,
    evidence_url: "https://example.test/evidence", reason: "Fixture release notes attribute the change to the earlier event.",
  } });
  assert.deepEqual(connection.structuredContent, { earlier_story_id: storyId, later_story_id: story.story_sources[0].id, changed: true });

  const map = workspaceContentMapResult.parse((await authorized.callTool({ name: "get_content_map", arguments: {} })).structuredContent);
  assert.equal(map.pages.length, 13);
  assert.ok(map.pages.find(({ id }) => id === "startups")?.sections.includes("Problem solved"));
  assert.ok(map.pages.find(({ id }) => id === "cognition")?.write_tools.includes("save_cognition_insight"));
  for (const page of map.pages) {
    for (const name of page.read_tools) assert.equal(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint, true, name);
    for (const name of page.write_tools) assert.equal(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint, false, name);
  }

  const paper = { kind: "paper", technology_method: true, reading_focus: "Start with the evaluation", paper: {
    doi: "10.1234/fixture", authors: ["Test Author"], venue: "Test venue", peer_review_status: "preprint",
  } };
  const writtenPaper = await authorized.callTool({ name: "upsert_story", arguments: {
    ...base, domains: ["ai-ml"], idempotency_key: "mcp-paper-coverage", ai_profile: paper,
  } });
  assert.equal(upsertResult.parse(writtenPaper.structuredContent).story_id, storyId);
  assert.deepEqual((await authorized.callTool({ name: "get_story", arguments: { story_id: storyId } })).structuredContent, { story: { ...story, ai_profile: paper } });
  const overview = workspaceOverviewResult.parse((await authorized.callTool({ name: "get_workspace_overview", arguments: {} })).structuredContent);
  assert.equal(overview.latest_updates[0].kind, "paper");
  assert.equal(overview.reading_priorities[0].reason, paper.reading_focus);
  assert.equal(overview.activity.daily[0].count, 1);
  assert.equal(overview.top_funded.length, 1);
  const status = await authorized.callTool({ name: "get_system_status", arguments: {} });
  assert.equal(status.isError, undefined);
  assert.equal(Object.hasOwn(status.structuredContent ?? {}, "mcp"), false);

  assert.deepEqual((await authorized.callTool({ name: "list_workspace_sources", arguments: {} })).structuredContent, { sources: [source] });
  const crossrefRun = await authorized.callTool({ name: "run_crossref_ingestion", arguments: {} });
  const screened = { more: false, filtered: 0, invalid: 0, save_failed: 0, noticed: 0 };
  assert.deepEqual(crossrefRun.structuredContent, { runs: [{ status: "completed", source: "Crossref", created: 1, id: storyId, ...screened }] });
  const neuroRun = await authorized.callTool({ name: "run_neuro_ingestion", arguments: {} });
  assert.deepEqual(neuroRun.structuredContent, { runs: [
    { status: "completed", source: "PubMed", created: 1, id: storyId, ...screened },
    { status: "completed", source: "Crossref", created: 1, id: storyId, ...screened },
  ] });
  assert.deepEqual(startedSources, ["Crossref", "PubMed", "Crossref"]);
  assert.ok(requests.some((path: string) => path === "eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"));
  assert.equal(requests.filter((path) => path === "/rest/v1/rpc/prune_idempotency_keys").length, 3);
  assert.deepEqual((await authorized.callTool({ name: "list_ingestion_runs", arguments: {} })).structuredContent, { runs: [run] });
  const target = { kind: "story", id: storyId };
  const preview = await authorized.callTool({ name: "preview_workspace_delete", arguments: target });
  assert.deepEqual(preview.structuredContent, { status: "ready", title: story.title, revision: "a".repeat(64), dependents: { source_links: 1 } });
  assert.equal((await authorized.callTool({ name: "preview_workspace_delete", arguments: { kind: "market_research", id: storyId } })).isError, true);
  const deleted = await authorized.callTool({ name: "delete_workspace_record", arguments: { ...target, revision: "a".repeat(64) } });
  assert.deepEqual(deleted.structuredContent, { status: "deleted", title: story.title, dependents: { source_links: 1 } });
});
