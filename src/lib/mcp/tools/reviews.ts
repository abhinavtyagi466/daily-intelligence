import "server-only";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  connectorForEndpoint, InsightReviewsMigrationRequired, listInsightsForReview, listInsightsForReviewInput,
  listInsightsForReviewResult, submitInsightReview, submitInsightReviewInput, submitInsightReviewResult,
} from "../../insight-reviews";
import type { ToolKit, ToolModule } from "../tool-kit";

const migrationMessage = "Apply the insight reviews migration to enable the evidence audit.";

/** Evidence audit: independent reviews of saved cognition insights. */
export const reviewTools: ToolModule = {
  writeTools: ["submit_insight_review"],
  register(kit: ToolKit) {
    const guarded = async (run: () => Promise<CallToolResult>) => {
      try {
        return await run();
      } catch (error) {
        if (error instanceof InsightReviewsMigrationRequired) return kit.failure(migrationMessage);
        throw error;
      }
    };

    kit.server.registerTool("list_insights_for_review", {
      title: "Start an evidence audit of cognition insights",
      description: "Use for the weekly evidence audit of Human Cognition. Returns a small sample of saved insights (default 5, max 10), preferring ones with no independent review of their current text, each with its abstract (summary), finding, practical takeaway, caveats, study details and source_url, plus the audit totals so far. The saved evidence grade is hidden so you grade blind: do not look it up with get_story, list_cognition_insights or any other tool before you submit. For each insight, read the abstract or open source_url, then call submit_insight_review with story_id and content_revision exactly as returned. Set show_original_grade=true only when the user asks to see the saved grades, and never for an audit.",
      inputSchema: listInsightsForReviewInput,
      outputSchema: listInsightsForReviewResult,
      annotations: kit.readAnnotations,
      _meta: kit.readSecurity,
    }, (input) => kit.authorized(kit.readScope, (client, actor) => guarded(async () => {
      const listed = await listInsightsForReview(client, input);
      await kit.auditRead(client, actor, "insight_reviews.listed", "workspace");
      return kit.result(listed);
    })));

    kit.server.registerTool("submit_insight_review", {
      title: "Record an independent evidence review",
      description: "Record your independent second opinion on one insight from list_insights_for_review. Judge only from the abstract or the paper at source_url, not from the saved grade or other saved records. independent_grade: weak for a single, small, unreplicated or purely correlational study; moderate for a well-designed study or a small consistent set; strong for a meta-analysis, systematic review or well-replicated finding. Use insufficient_evidence when the abstract cannot settle the grade: it is a valid answer and does not count as a disagreement. takeaway_supported: whether the practical takeaway stays within what the study shows (yes, partly, no, or insufficient_evidence). reason: one or two sentences naming what in the source decided it. source_url: the HTTPS page you actually read. Pass content_revision unchanged. If the insight was edited after it was listed the result is stale and nothing is saved: list again. Submitting the same review twice returns the first one with changed=false. The response shows the saved grade once your review is recorded.",
      inputSchema: submitInsightReviewInput,
      outputSchema: submitInsightReviewResult,
      annotations: { ...kit.writeAnnotations, destructiveHint: false },
      _meta: kit.writeSecurity,
    }, (input) => kit.authorized(kit.writeScope, (client, actor) => guarded(async () =>
      kit.result(await submitInsightReview(client, input, actor, connectorForEndpoint(kit.endpoint))),
    )));
  },
};
