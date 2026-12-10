import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  connectorForEndpoint, getInsightReviews, getInsightReviewStats, insightReviewStats, listInsightsForReview,
  listInsightsForReviewInput, listInsightsForReviewResult, resolveInsightReview, resolveInsightReviewInput,
  submitInsightReview, submitInsightReviewInput, submitInsightReviewResult,
} from "../src/lib/insight-reviews";
import type { ToolKit } from "../src/lib/mcp/tool-kit";
import { reviewTools } from "../src/lib/mcp/tools/reviews";
import { createTestDatabase } from "./helpers/db";

type Database = Awaited<ReturnType<typeof createTestDatabase>>;
let database: Database;

/** A Supabase client stand-in whose rpc() runs the named SQL function in PGlite. */
function sqlClient(db: Database["db"]) {
  return {
    async rpc(name: string, args: Record<string, unknown> = {}) {
      const keys = Object.keys(args);
      try {
        const { rows } = await db.query<{ data: unknown }>(
          `select public.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(", ")}) as data`,
          keys.map((key) => args[key]),
        );
        return { data: rows[0].data, error: null };
      } catch (error) {
        return { data: null, error: { code: (error as { code?: string }).code, message: String(error) } };
      }
    },
    from: () => ({ insert: async () => ({ error: null }) }),
  } as unknown as SupabaseClient;
}

let sequence = 0;
async function saveInsight(slug: string, overrides: { strength?: string; caveats?: string; url?: string } = {}) {
  const story = {
    canonical_url: overrides.url ?? `https://doi.org/10.5555/${slug}`,
    title: `Insight ${slug}`,
    summary: `Abstract for ${slug}: a preregistered experiment with 120 students.`,
    domains: ["cognition", "psychology"],
    source_records: [{ source_name: "Example journal", source_origin: "https://doi.org", source_url: overrides.url ?? `https://doi.org/10.5555/${slug}`, source_title: `Paper ${slug}` }],
    ai_profile: {
      kind: "cognition",
      cognition: {
        finding: `Finding for ${slug}.`, domain: "nonverbal", practical_takeaway: `Takeaway for ${slug}.`,
        caveats: overrides.caveats ?? "Single lab sample.",
        study: { design: "experiment", sample_size: 120, peer_reviewed: true, evidence_strength: overrides.strength ?? "moderate", replication: "not_yet_replicated" },
      },
    },
  };
  const { rows: [{ result }] } = await database.db.query<{ result: { story_id: string } }>(
    "select public.upsert_ai_story($1, 'test:mcp', $2) as result", [JSON.stringify(story), `insight-${slug}-${++sequence}`],
  );
  return result.story_id;
}

const review = (storyId: string, revision: string, overrides: Partial<Record<string, string>> = {}) => submitInsightReviewInput.parse({
  story_id: storyId, content_revision: revision, source_url: "https://pubmed.ncbi.nlm.nih.gov/1/",
  independent_grade: "moderate", takeaway_supported: "yes", reason: "The abstract reports one preregistered experiment.",
  ...overrides,
});

async function revisionOf(storyId: string) {
  const listed = await listInsightsForReview(sqlClient(database.db), { limit: 10, show_original_grade: false });
  const insight = listed.insights.find(({ story_id }) => story_id === storyId);
  assert.ok(insight, "story should be listed");
  return insight.content_revision;
}

/** Test cleanup runs as the database owner: no application role may delete reviews. */
const clearReviews = () => database.db.query("delete from public.insight_reviews");

before(async () => { database = await createTestDatabase(); });
after(() => database.db.close());

test("zod schemas validate review input and output", () => {
  assert.deepEqual(listInsightsForReviewInput.parse({}), { limit: 5, show_original_grade: false });
  assert.equal(listInsightsForReviewInput.safeParse({ limit: 11 }).success, false);
  const valid = {
    story_id: crypto.randomUUID(), content_revision: "a".repeat(64), source_url: "https://example.org/paper",
    independent_grade: "insufficient_evidence", takeaway_supported: "partly", reason: "  Abstract omits the sample size.  ",
  };
  assert.equal(submitInsightReviewInput.parse(valid).reason, "Abstract omits the sample size.");
  // The connector is recorded server-side, so a client-supplied one is rejected outright.
  assert.equal(submitInsightReviewInput.safeParse({ ...valid, connector: "dashboard" }).success, false);
  assert.equal(submitInsightReviewInput.safeParse({ ...valid, source_url: "http://example.org/paper" }).success, false);
  assert.equal(submitInsightReviewInput.safeParse({ ...valid, content_revision: "abc" }).success, false);
  assert.equal(submitInsightReviewInput.safeParse({ ...valid, independent_grade: "very_strong" }).success, false);
  assert.equal(submitInsightReviewInput.safeParse({ ...valid, takeaway_supported: "maybe" }).success, false);
  assert.equal(submitInsightReviewInput.safeParse({ ...valid, reason: " " }).success, false);
  assert.equal(resolveInsightReviewInput.safeParse({ review_id: crypto.randomUUID(), resolution: "material_error" }).success, true);
  assert.equal(resolveInsightReviewInput.safeParse({ review_id: crypto.randomUUID(), resolution: "unsure" }).success, false);
  assert.equal(submitInsightReviewResult.safeParse({ status: "stale", changed: false }).success, true);
  assert.equal(submitInsightReviewResult.safeParse({ status: "rejected", changed: false }).success, false);
  assert.equal(insightReviewStats.safeParse({
    reviewed_insights: 0, reviews: 0, decided_reviews: 0, disagreements: 0, disagreement_rate: null, insufficient_evidence: 0,
    unsupported_takeaways: 0, needs_human_review: 0, human_reviewed: 0, material_errors: 0, material_error_rate: null,
  }).success, true);
  assert.equal(connectorForEndpoint("primary"), "chatgpt");
  assert.equal(connectorForEndpoint("claude"), "claude");
});

test("blind listing hides the grade, favours unreviewed insights, and duplicate submissions are idempotent", async () => {
  await database.asService(async () => {
    const client = sqlClient(database.db);
    const first = await saveInsight("blind-a");
    const second = await saveInsight("blind-b");

    const blind = await listInsightsForReview(client, { limit: 10, show_original_grade: false });
    assert.equal(blind.insights.length, 2);
    for (const insight of blind.insights) {
      assert.equal("evidence_strength" in insight.study, false);
      assert.equal("replication" in insight.study, false);
      assert.equal(insight.study.design, "experiment");
      assert.match(insight.summary, /^Abstract for/);
      assert.equal(insight.already_reviewed, false);
    }
    const { rows: [raw] } = await database.db.query<{ data: { insights: { study: object }[] } }>(
      "select public.list_insights_for_review(10, false) as data");
    assert.equal(JSON.stringify(raw.data).includes("evidence_strength"), false);
    const shown = await listInsightsForReview(client, { limit: 10, show_original_grade: true });
    assert.deepEqual(shown.insights.map(({ study }) => study.evidence_strength), ["moderate", "moderate"]);

    const revision = blind.insights.find(({ story_id }) => story_id === first)!.content_revision;
    const saved = await submitInsightReview(client, review(first, revision, { independent_grade: "weak" }), "oauth|owner", "claude");
    assert.equal(saved.status, "saved");
    assert.equal(saved.changed, true);
    assert.equal(saved.review?.original_grade, "moderate");
    assert.equal(saved.review?.disagrees, true);
    assert.equal(saved.review?.connector, "claude");

    const again = await submitInsightReview(client, review(first, revision, { independent_grade: "strong" }), "oauth|owner", "claude");
    assert.equal(again.status, "existing");
    assert.equal(again.changed, false);
    assert.equal(again.review?.id, saved.review?.id);
    assert.equal(again.review?.independent_grade, "weak");

    // The same OAuth subject on the other connector is a separate opinion.
    const otherConnector = await submitInsightReview(client, review(first, revision), "oauth|owner", "chatgpt");
    assert.equal(otherConnector.status, "saved");
    assert.notEqual(otherConnector.review?.id, saved.review?.id);

    const { rows } = await database.db.query("select 1 from public.insight_reviews where story_id = $1", [first]);
    assert.equal(rows.length, 2);
    const { rows: audits } = await database.db.query(
      "select 1 from public.audit_logs where action = 'insight_review.submitted' and metadata->>'story_id' = $1", [first]);
    assert.equal(audits.length, 2);

    // An insight already reviewed at its current revision goes to the back of the sample.
    const next = await listInsightsForReview(client, { limit: 1, show_original_grade: false });
    assert.deepEqual(next.insights.map(({ story_id }) => story_id), [second]);
    assert.equal(next.stats.reviews, 2);
    const later = await listInsightsForReview(client, { limit: 10, show_original_grade: false });
    assert.equal(later.insights.find(({ story_id }) => story_id === first)?.already_reviewed, true);

    const unknown = await submitInsightReview(client, review(crypto.randomUUID(), revision), "oauth|owner", "claude");
    assert.equal(unknown.status, "not_found");
  });
  await clearReviews();
});

test("an edit between listing and submitting is rejected as stale and saves nothing", async () => {
  await database.asService(async () => {
    const client = sqlClient(database.db);
    const storyId = await saveInsight("stale");
    const listed = await revisionOf(storyId);
    await saveInsight("stale", { caveats: "Single lab sample; effect size was small." });
    const current = await revisionOf(storyId);
    assert.notEqual(current, listed);

    const stale = await submitInsightReview(client, review(storyId, listed), "oauth|owner", "claude");
    assert.equal(stale.status, "stale");
    assert.equal(stale.changed, false);
    assert.match(stale.message ?? "", /list_insights_for_review again/);
    assert.equal((await database.db.query("select 1 from public.insight_reviews where story_id = $1", [storyId])).rows.length, 0);

    // A review of an earlier revision is flagged as not current after a later edit.
    const fresh = await submitInsightReview(client, review(storyId, current), "oauth|owner", "claude");
    assert.equal(fresh.status, "saved");
    assert.equal((await getInsightReviews(client, { storyId }))[0].is_current, true);
    await saveInsight("stale", { caveats: "Edited again after the review." });
    assert.equal((await getInsightReviews(client, { storyId }))[0].is_current, false);
  });
  await clearReviews();
});

test("stats count disagreements among decided reviews and confirmed errors among human-reviewed ones", async () => {
  await database.asService(async () => {
    const client = sqlClient(database.db);
    const empty = await getInsightReviewStats(client);
    assert.equal(empty.reviews, 0);
    assert.equal(empty.disagreement_rate, null);
    assert.equal(empty.material_error_rate, null);

    const ids = await Promise.all(["s1", "s2", "s3", "s4"].map((slug) => saveInsight(slug)));
    const revisions = await Promise.all(ids.map(revisionOf));
    const submit = (index: number, grade: string, supported = "yes", actor = "oauth|owner") =>
      submitInsightReview(client, review(ids[index], revisions[index], { independent_grade: grade, takeaway_supported: supported }), actor, "claude");
    const disagreeing = await submit(0, "weak");
    await submit(1, "insufficient_evidence", "insufficient_evidence");
    const agreeing = await submit(2, "moderate");
    await submit(3, "moderate", "no");
    await submit(0, "strong", "yes", "oauth|second");

    const resolved = await resolveInsightReview(client, { review_id: disagreeing.review!.id, resolution: "material_error", note: "Single study graded too high." }, "dashboard:owner");
    assert.deepEqual(resolved, { status: "resolved", review_id: disagreeing.review!.id, story_id: ids[0], resolution: "material_error", changed: true });
    const repeat = await resolveInsightReview(client, { review_id: disagreeing.review!.id, resolution: "material_error", note: "Single study graded too high." }, "dashboard:owner");
    assert.equal(repeat.changed, false);
    await resolveInsightReview(client, { review_id: agreeing.review!.id, resolution: "no_error" }, "dashboard:owner");
    assert.deepEqual(await resolveInsightReview(client, { review_id: crypto.randomUUID(), resolution: "no_error" }, "dashboard:owner"),
      { status: "not_found", changed: false });

    const stats = await getInsightReviewStats(client);
    assert.deepEqual(stats, {
      reviewed_insights: 4, reviews: 5,
      decided_reviews: 4, disagreements: 2, disagreement_rate: 0.5,
      insufficient_evidence: 1, unsupported_takeaways: 1,
      // Unresolved: the second grade on s1 (strong vs moderate) and the unsupported takeaway on s4.
      needs_human_review: 2,
      human_reviewed: 2, material_errors: 1, material_error_rate: 0.5,
    });
    const open = await getInsightReviews(client, { openOnly: true });
    assert.deepEqual(open.map(({ story_id, independent_grade }) => [story_id, independent_grade]).sort(),
      [[ids[0], "strong"], [ids[3], "moderate"]].sort());
    const { rows: audits } = await database.db.query<{ actor: string; metadata: unknown }>(
      "select actor, metadata from public.audit_logs where action = 'insight_review.resolved' and resource_id = $1", [disagreeing.review!.id]);
    assert.deepEqual(audits, [{ actor: "dashboard:owner", metadata: { story_id: ids[0], resolution: "material_error" } }]);

    const listed = listInsightsForReviewResult.parse((await database.db.query<{ data: unknown }>(
      "select public.list_insights_for_review(5, false) as data")).rows[0].data);
    assert.deepEqual(listed.stats, stats);
  });
});

test("members can read reviews, non-members cannot, and only the service role can write", async () => {
  const { db, asUser, asService, member, reader, nonMember } = database;
  const reviewCount = (await asService(() => db.query("select 1 from public.insight_reviews"))).rows.length;
  assert.ok(reviewCount > 0);
  const [storyId, revision] = await asService(async () => {
    const { rows: [row] } = await db.query<{ story_id: string; content_revision: string }>(
      "select story_id, content_revision from public.insight_reviews limit 1");
    return [row.story_id, row.content_revision];
  });

  for (const user of [member, reader]) {
    await asUser(user, async () => {
      assert.equal((await db.query("select 1 from public.insight_reviews")).rows.length, reviewCount);
      assert.equal((await getInsightReviewStats(sqlClient(db))).reviews, reviewCount);
      assert.ok((await getInsightReviews(sqlClient(db), { storyId })).length > 0);
    });
  }
  await asUser(nonMember, async () => {
    assert.equal((await db.query("select 1 from public.insight_reviews")).rows.length, 0);
    assert.equal((await getInsightReviewStats(sqlClient(db))).reviews, 0);
    assert.deepEqual(await getInsightReviews(sqlClient(db)), []);
  });

  for (const user of [member, nonMember]) {
    await asUser(user, async () => {
      await assert.rejects(db.query(
        `insert into public.insight_reviews (story_id, content_revision, source_url, reviewer, connector, independent_grade,
          takeaway_supported, reason, original_grade) values ($1, $2, 'https://example.org', 'x', 'dashboard', 'weak', 'yes', 'r', 'weak')`,
        [storyId, revision]), /permission denied/);
      await assert.rejects(db.query("update public.insight_reviews set resolution = 'no_error'"), /permission denied/);
      await assert.rejects(db.query(
        "select public.submit_insight_review($1, $2, 'https://example.org', 'weak', 'yes', 'r', 'x', 'dashboard')",
        [storyId, revision]), /permission denied/);
      await assert.rejects(db.query("select public.resolve_insight_review(gen_random_uuid(), 'no_error', null, 'x')"), /permission denied/);
      await assert.rejects(db.query("select public.list_insights_for_review(5, false)"), /permission denied/);
    });
  }

  // Deleting a story through the MCP delete flow removes its reviews with it.
  await asService(async () => {
    const { rows: [{ preview }] } = await db.query<{ preview: { revision: string } }>(
      "select public.mcp_workspace_delete('story', $1, null, 'test:mcp', null) as preview", [storyId]);
    const { rows: [{ deleted }] } = await db.query<{ deleted: { status: string } }>(
      "select public.mcp_workspace_delete('story', $1, null, 'test:mcp', $2) as deleted", [storyId, preview.revision]);
    assert.equal(deleted.status, "deleted");
    assert.equal((await db.query("select 1 from public.insight_reviews where story_id = $1", [storyId])).rows.length, 0);
  });
});

test("MCP tools record the connector from the endpoint and list write tools", async () => {
  assert.deepEqual(reviewTools.writeTools, ["submit_insight_review"]);
  const registered = new Map<string, { config: { inputSchema: unknown }; run: (input: unknown) => Promise<CallToolResult> }>();
  const kit = (endpoint: "primary" | "claude"): ToolKit => ({
    server: { registerTool: (name: string, config: { inputSchema: unknown }, run: (input: unknown) => Promise<CallToolResult>) => registered.set(name, { config, run }) } as unknown as ToolKit["server"],
    endpoint,
    authorized: (_scope, tool) => database.asService(() => tool(sqlClient(database.db) as never, "oauth|owner")),
    result: (data) => ({ structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] }),
    failure: (message) => ({ isError: true, content: [{ type: "text", text: message }] }),
    auditRead: async () => {},
    readScope: "intelligence:read", writeScope: "intelligence:write",
    readAnnotations: { readOnlyHint: true, openWorldHint: false },
    writeAnnotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    readSecurity: { securitySchemes: [] }, writeSecurity: { securitySchemes: [] },
  });

  for (const [endpoint, connector] of [["primary", "chatgpt"], ["claude", "claude"]] as const) {
    reviewTools.register(kit(endpoint));
    assert.deepEqual([...registered.keys()].sort(), ["list_insights_for_review", "submit_insight_review"]);
    const listed = listInsightsForReviewResult.parse((await registered.get("list_insights_for_review")!.run(
      listInsightsForReviewInput.parse({ limit: 1 }))).structuredContent);
    const [insight] = listed.insights;
    const outcome = await registered.get("submit_insight_review")!.run(
      review(insight.story_id, insight.content_revision, { source_url: `https://example.org/${endpoint}` }));
    const parsed = submitInsightReviewResult.parse(outcome.structuredContent);
    assert.equal(parsed.status, "saved");
    assert.equal(parsed.review?.connector, connector);
  }
});

test("members cannot read who wrote or resolved a review", async () => {
  const { db, asUser, reader } = database;
  await asUser(reader, async () => {
    assert.ok((await db.query("select independent_grade, connector, reason from public.insight_reviews")).rows.length > 0);
    await assert.rejects(db.query("select reviewer from public.insight_reviews"), /permission denied/);
    await assert.rejects(db.query("select resolved_by from public.insight_reviews"), /permission denied/);
    await assert.rejects(db.query("select * from public.insight_reviews"), /permission denied/);
  });
});

test("the delete preview counts a story's independent reviews", async () => {
  const { db, asService } = database;
  await asService(async () => {
    const { rows: [{ story_id, reviews }] } = await db.query<{ story_id: string; reviews: number }>(
      "select story_id, count(*)::int as reviews from public.insight_reviews group by story_id limit 1");
    const { rows: [{ preview }] } = await db.query<{ preview: { status: string; dependents: Record<string, number> } }>(
      "select public.mcp_workspace_delete('story', $1, null, 'test:preview', null) as preview", [story_id]);
    assert.equal(preview.status, "ready");
    assert.equal(preview.dependents.independent_reviews, reviews);
  });
});
