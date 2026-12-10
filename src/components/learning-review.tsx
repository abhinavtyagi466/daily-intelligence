import { CalendarCheck } from "lucide-react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getLearningOverview, type LearningOverview } from "@/lib/learning";
import { cognitionHref } from "./cognition-feed";

const dueHref = cognitionHref({ learn: true, due: true });
const plural = (count: number, word: string) => `${count.toLocaleString("en-IN")} ${word}${count === 1 ? "" : "s"}`;

/** Share of ratings in the last 30 days that were "Recalled it", or null before any rating. */
function recallRate({ rated_30d, recalled_30d }: LearningOverview) {
  return rated_30d ? `Recalled ${Math.round((recalled_30d / rated_30d) * 100)}% of ${plural(rated_30d, "review")} in 30 days` : null;
}

/** Insights the signed-in user is due to recall today. */
export async function DueReviewsPanel({ client, compact = false }: { client: SupabaseClient; compact?: boolean }) {
  let overview: LearningOverview;
  try {
    overview = await getLearningOverview(client);
  } catch (error) {
    console.error("Could not load due reviews", error instanceof Error ? error.message : error);
    return null;
  }
  const started = overview.cards > 0 || overview.open_attempts > 0;
  const rate = recallRate(overview);

  if (!started && !overview.due_count) {
    if (compact) return null;
    return (
      <section className="panel mind-panel learning-strip">
        <p><CalendarCheck size={16} aria-hidden="true" /> Test yourself: <Link href={cognitionHref({ learn: true })}>turn on learning mode</Link>, write
          your own answer to each insight, and it will come back for review on a schedule.</p>
      </section>
    );
  }

  if (compact) {
    return (
      <section className="panel mind-panel learning-strip" aria-label="Reviews due today">
        <p>
          <CalendarCheck size={16} aria-hidden="true" />
          {overview.due_count
            ? <><strong>{plural(overview.due_count, "insight")} due for review today</strong> <Link href={dueHref}>Review now</Link></>
            : <span>No reviews due today</span>}
          {rate && <span className="muted">{rate}</span>}
        </p>
      </section>
    );
  }

  return (
    <section className="panel mind-panel" aria-labelledby="due-reviews-title">
      <div className="panel-heading">
        <h2 id="due-reviews-title"><CalendarCheck size={17} /> Due today</h2>
        {overview.due_count ? <Link href={dueHref}>Review {plural(overview.due_count, "insight")}</Link> : null}
      </div>
      {overview.due.length ? (
        <ul className="list compact-list">
          {overview.due.slice(0, 12).map((card) => (
            <li key={card.story_id}>
              <Link href={`${dueHref}#insight-${card.story_id}`}>{card.title}</Link>
              <span className="muted">{card.due_on < overview.today ? "Overdue" : "Due today"}</span>
            </li>
          ))}
        </ul>
      ) : <p className="panel-note">Nothing due today.</p>}
      <p className="panel-note learning-summary">
        {plural(overview.cards, "insight")} started, {overview.learned.toLocaleString("en-IN")} learned.{rate ? ` ${rate}.` : ""}
      </p>
    </section>
  );
}
