import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { McpEndpoint } from "./mcp/auth";
import { cognitionDomain, evidenceStrength, httpsUrl, replicationStatus, studyDesign } from "./story-schema";

/** Raised when the insight reviews migration has not been applied yet. */
export class InsightReviewsMigrationRequired extends Error {}

export const reviewGrade = z.enum(["weak", "moderate", "strong", "insufficient_evidence"]);
export const takeawaySupport = z.enum(["yes", "partly", "no", "insufficient_evidence"]);
export const reviewConnector = z.enum(["chatgpt", "claude", "dashboard"]);
export const reviewResolution = z.enum(["material_error", "no_error"]);
export type ReviewGrade = z.output<typeof reviewGrade>;
export type TakeawaySupport = z.output<typeof takeawaySupport>;
export type ReviewConnector = z.output<typeof reviewConnector>;
export type ReviewResolution = z.output<typeof reviewResolution>;

export const reviewGradeLabels: Record<ReviewGrade, string> = {
  weak: "Weak", moderate: "Moderate", strong: "Strong", insufficient_evidence: "Can't tell from the abstract",
};
export const takeawaySupportLabels: Record<TakeawaySupport, string> = {
  yes: "Supported", partly: "Partly supported", no: "Not supported", insufficient_evidence: "Can't tell",
};
export const connectorLabels: Record<ReviewConnector, string> = { chatgpt: "ChatGPT", claude: "Claude", dashboard: "Dashboard" };

const contentRevision = z.string().regex(/^[0-9a-f]{64}$/, "Pass content_revision exactly as listed");
const storedDate = z.iso.datetime({ offset: true });

export const listInsightsForReviewInput = z.strictObject({
  limit: z.number().int().min(1).max(10).default(5),
  show_original_grade: z.boolean().default(false),
});
/** The connector is never accepted from the client: it is recorded from the endpoint that was called. */
export const submitInsightReviewInput = z.strictObject({
  story_id: z.uuid(),
  content_revision: contentRevision,
  source_url: httpsUrl,
  independent_grade: reviewGrade,
  takeaway_supported: takeawaySupport,
  reason: z.string().trim().min(1).max(1000),
});
export const resolveInsightReviewInput = z.strictObject({
  review_id: z.uuid(),
  resolution: reviewResolution,
  note: z.string().trim().max(1000).optional(),
});
export type SubmitInsightReviewInput = z.output<typeof submitInsightReviewInput>;
export type ResolveInsightReviewInput = z.output<typeof resolveInsightReviewInput>;

const rate = z.number().min(0).max(1).nullable();
export const insightReviewStats = z.object({
  reviewed_insights: z.number().int().nonnegative(),
  reviews: z.number().int().nonnegative(),
  decided_reviews: z.number().int().nonnegative(),
  disagreements: z.number().int().nonnegative(),
  disagreement_rate: rate,
  insufficient_evidence: z.number().int().nonnegative(),
  unsupported_takeaways: z.number().int().nonnegative(),
  needs_human_review: z.number().int().nonnegative(),
  human_reviewed: z.number().int().nonnegative(),
  material_errors: z.number().int().nonnegative(),
  material_error_rate: rate,
});
export type InsightReviewStats = z.output<typeof insightReviewStats>;

export const insightForReview = z.object({
  story_id: z.uuid(),
  content_revision: contentRevision,
  title: z.string(),
  summary: z.string(),
  source_url: httpsUrl,
  domain: cognitionDomain,
  finding: z.string(),
  practical_takeaway: z.string(),
  caveats: z.string(),
  observable_cues: z.array(z.string()).optional(),
  study: z.object({
    design: studyDesign,
    sample_size: z.number().int().positive().optional(),
    population: z.string().optional(),
    peer_reviewed: z.boolean(),
    journal: z.string().optional(),
    evidence_strength: evidenceStrength.optional(),
    replication: replicationStatus.optional(),
  }),
  already_reviewed: z.boolean(),
});
export const listInsightsForReviewResult = z.object({ insights: z.array(insightForReview), stats: insightReviewStats });
export type InsightForReview = z.output<typeof insightForReview>;

const savedReview = z.object({
  id: z.uuid(),
  story_id: z.uuid(),
  content_revision: contentRevision,
  source_url: httpsUrl,
  connector: reviewConnector,
  independent_grade: reviewGrade,
  takeaway_supported: takeawaySupport,
  reason: z.string(),
  original_grade: evidenceStrength,
  disagrees: z.boolean(),
  resolution: reviewResolution.nullable(),
  resolution_note: z.string().nullable(),
  resolved_at: storedDate.nullable(),
  created_at: storedDate,
});
export const submitInsightReviewResult = z.object({
  status: z.enum(["saved", "existing", "stale", "not_found"]),
  changed: z.boolean(),
  review: savedReview.optional(),
  message: z.string().optional(),
});
export type SubmitInsightReviewResult = z.output<typeof submitInsightReviewResult>;

export const insightReview = savedReview.extend({ story_title: z.string(), is_current: z.boolean() });
export type InsightReview = z.output<typeof insightReview>;

export const resolveInsightReviewResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("resolved"), review_id: z.uuid(), story_id: z.uuid(), resolution: reviewResolution, changed: z.boolean(),
  }),
  z.object({ status: z.literal("not_found"), changed: z.literal(false) }),
]);

/** ChatGPT reaches the primary endpoint and Claude its own; both carry the same OAuth subject. */
export function connectorForEndpoint(endpoint: McpEndpoint): ReviewConnector {
  return endpoint === "claude" ? "claude" : "chatgpt";
}

function check(error: { code?: string } | null, message: string) {
  if (!error) return;
  if (error.code === "PGRST202" || error.code === "42883" || error.code === "42P01") throw new InsightReviewsMigrationRequired(message);
  throw new Error(message);
}

export async function listInsightsForReview(client: SupabaseClient, input: z.output<typeof listInsightsForReviewInput>) {
  const { data, error } = await client.rpc("list_insights_for_review", { p_limit: input.limit, p_show_grade: input.show_original_grade });
  check(error, "Could not list insights for review");
  return listInsightsForReviewResult.parse(data);
}

const submitMessages: Partial<Record<SubmitInsightReviewResult["status"], string>> = {
  saved: "Review saved.",
  existing: "This review was already saved; nothing changed.",
  stale: "The insight changed after it was listed. Nothing was saved. Call list_insights_for_review again and review the new text.",
  not_found: "No cognition insight with an evidence grade has this story_id.",
};

export async function submitInsightReview(
  client: SupabaseClient, input: SubmitInsightReviewInput, actor: string, connector: ReviewConnector,
): Promise<SubmitInsightReviewResult> {
  const { data, error } = await client.rpc("submit_insight_review", {
    p_story_id: input.story_id, p_content_revision: input.content_revision, p_source_url: input.source_url,
    p_independent_grade: input.independent_grade, p_takeaway_supported: input.takeaway_supported,
    p_reason: input.reason, p_actor: actor, p_connector: connector,
  });
  check(error, "Could not save the insight review");
  const saved = submitInsightReviewResult.parse(data);
  return { ...saved, message: submitMessages[saved.status] };
}

export async function resolveInsightReview(client: SupabaseClient, input: ResolveInsightReviewInput, actor: string) {
  const { data, error } = await client.rpc("resolve_insight_review", {
    p_review_id: input.review_id, p_resolution: input.resolution, p_note: input.note ?? null, p_actor: actor,
  });
  check(error, "Could not resolve the insight review");
  return resolveInsightReviewResult.parse(data);
}

export async function getInsightReviewStats(client: SupabaseClient) {
  const { data, error } = await client.rpc("get_insight_review_stats");
  check(error, "Could not load insight review totals");
  return insightReviewStats.parse(data);
}

export async function getInsightReviews(
  client: SupabaseClient, options: { storyId?: string; openOnly?: boolean; limit?: number } = {},
) {
  const { data, error } = await client.rpc("get_insight_reviews", {
    p_story_id: options.storyId ?? null, p_open_only: options.openOnly ?? false, p_limit: options.limit ?? 20,
  });
  check(error, "Could not load insight reviews");
  return z.array(insightReview).parse(data);
}
