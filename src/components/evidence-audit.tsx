import type { SupabaseClient } from "@supabase/supabase-js";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import {
  connectorLabels, getInsightReviews, getInsightReviewStats, InsightReviewsMigrationRequired, reviewGradeLabels,
  takeawaySupportLabels, type InsightReview, type InsightReviewStats,
} from "@/lib/insight-reviews";
import { indianDate } from "./research-feed";
import { ReviewResolveForm } from "./review-resolve-form";

const count = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString("en-IN")} ${value === 1 ? one : many}`;
const percent = (rate: number) => rate.toLocaleString("en-IN", { style: "percent", maximumFractionDigits: 0 });
const savedGrade = (grade: InsightReview["original_grade"]) => reviewGradeLabels[grade].toLowerCase();

async function loadAudit(client: SupabaseClient) {
  try {
    const [stats, open] = await Promise.all([getInsightReviewStats(client), getInsightReviews(client, { openOnly: true, limit: 8 })]);
    return { stats, open };
  } catch (error) {
    if (!(error instanceof InsightReviewsMigrationRequired)) console.error("Could not load the evidence audit");
    return null;
  }
}

function auditSentences(stats: InsightReviewStats) {
  const lines = [`A second model has reviewed ${count(stats.reviewed_insights, "insight")} (${count(stats.reviews, "review")}).`];
  lines.push(stats.decided_reviews
    ? `Its grade differed from the saved one in ${stats.disagreements.toLocaleString("en-IN")} of ${count(stats.decided_reviews, "graded review")} (${percent(stats.disagreement_rate ?? 0)}).`
    : "It has not been able to grade any insight from its abstract yet.");
  if (stats.insufficient_evidence) lines.push(`${count(stats.insufficient_evidence, "review")} said the abstract was not enough to grade. These do not count as disagreements.`);
  if (stats.unsupported_takeaways) lines.push(`${count(stats.unsupported_takeaways, "review")} said the takeaway goes beyond what the study shows.`);
  lines.push(stats.human_reviewed
    ? `You checked ${count(stats.human_reviewed, "review")} and confirmed ${count(stats.material_errors, "real error")} (${percent(stats.material_error_rate ?? 0)}).`
    : "You have not checked any reviews yet.");
  return lines;
}

function reviewFlags(review: InsightReview) {
  return [
    review.disagrees && `Saved as ${savedGrade(review.original_grade)}, second opinion ${reviewGradeLabels[review.independent_grade].toLowerCase()}`,
    review.takeaway_supported === "no" && "Takeaway not supported",
  ].filter(Boolean).join(" · ");
}

/** Evidence audit summary for the Human Cognition page. */
export async function EvidenceAuditPanel({ client }: { client: SupabaseClient; role: "reader" | "operator" }) {
  const audit = await loadAudit(client);
  if (!audit) return null;
  const { stats, open } = audit;
  return (
    <section className="panel mind-panel" aria-labelledby="evidence-audit-title">
      <div className="panel-heading">
        <h2 id="evidence-audit-title"><ShieldCheck size={17} /> Evidence audit</h2>
        {stats.reviews > 0 && <span className="muted">{count(stats.needs_human_review, "review")} to check</span>}
      </div>
      {stats.reviews === 0 ? (
        <p className="panel-note">No independent reviews yet. To start an audit, ask Claude to call list_insights_for_review and grade each insight from its abstract.</p>
      ) : (
        <>
          <ul className="audit-summary">{auditSentences(stats).map((line) => <li key={line}>{line}</li>)}</ul>
          {open.length ? (
            <ul className="list compact-list" aria-label="Reviews waiting for your check">
              {open.map((review) => (
                <li key={review.id}>
                  <Link href={`/stories/${review.story_id}#independent-reviews`} prefetch={false}>{review.story_title}</Link>
                  <span className="muted">{reviewFlags(review)} · {connectorLabels[review.connector]} · {indianDate.format(new Date(review.created_at))}</span>
                </li>
              ))}
            </ul>
          ) : <p className="panel-note">No disagreements are waiting for your check.</p>}
        </>
      )}
    </section>
  );
}

/** The "Independent reviews" section on a cognition insight's detail page. */
export async function IndependentReviews({ client, storyId, operator }: { client: SupabaseClient; storyId: string; operator: boolean }) {
  let reviews: InsightReview[];
  try {
    reviews = await getInsightReviews(client, { storyId, limit: 20 });
  } catch (error) {
    if (!(error instanceof InsightReviewsMigrationRequired)) console.error("Could not load independent reviews");
    return null;
  }
  return (
    <section className="panel detail-panel mind-panel" id="independent-reviews" aria-labelledby="independent-reviews-title">
      <div className="panel-heading"><h2 id="independent-reviews-title"><ShieldCheck size={17} /> Independent reviews</h2>
        <span className="muted">{reviews.length.toLocaleString("en-IN")}</span></div>
      {reviews.length ? (
        <ul className="feed">
          {reviews.map((review) => (
            <li key={review.id} className="insight-review">
              <div className="feed-meta">
                <span className="domain-tag">{connectorLabels[review.connector]}</span>
                <span>{indianDate.format(new Date(review.created_at))}</span>
                <span className={review.is_current ? "muted" : "review-outdated"}>{review.is_current ? "Reviewed the current text" : "Reviewed an earlier version"}</span>
                {review.resolution && <span className={review.resolution === "material_error" ? "review-error" : "muted"}>
                  {review.resolution === "material_error" ? "Confirmed error" : "Checked: no error"}</span>}
              </div>
              <dl className="entry-information entry-facts">
                <div><dt>Second opinion</dt><dd>{reviewGradeLabels[review.independent_grade]}{review.independent_grade === "insufficient_evidence" ? "" : " evidence"} (saved as {savedGrade(review.original_grade)}){review.disagrees ? " · differs" : ""}</dd></div>
                <div><dt>Takeaway</dt><dd>{takeawaySupportLabels[review.takeaway_supported]}</dd></div>
                <div><dt>Reason</dt><dd>{review.reason} <a href={review.source_url} target="_blank" rel="noreferrer">Source read</a></dd></div>
                {review.resolution_note && <div><dt>Your note</dt><dd>{review.resolution_note}</dd></div>}
              </dl>
              {operator && <ReviewResolveForm reviewId={review.id} resolution={review.resolution} note={review.resolution_note} />}
            </li>
          ))}
        </ul>
      ) : <p className="panel-note">No independent reviews yet. Ask Claude to call list_insights_for_review to audit insights.</p>}
    </section>
  );
}
