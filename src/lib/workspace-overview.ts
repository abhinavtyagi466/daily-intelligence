import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { focusSummary, getResearchFocusIfReady, summarizeFocus, type ResearchFocus } from "./focus";
import { getAIPatterns } from "./patterns";
import { getReadingPriorities, readingPriority } from "./reading-priorities";
import { getAIWorkspaceSnapshot, getWorkspaceAnalytics } from "./research";
import { aiWorkspaceSnapshot, workspaceAnalytics } from "./research-schema";
import { aiKind, httpsUrl, runView, storyKind, storyView, type Story } from "./story-schema";
import { listRuns, listStories } from "./stories";
import { workspaceDay } from "./workspace-date";

export const workspaceOverviewInput = z.strictObject({ days: z.union([z.literal(7), z.literal(14), z.literal(30)]).default(14) });
export const workspaceOverviewResult = z.object({
  days: z.number().int(),
  date_ist: z.iso.date(),
  category_snapshot: aiWorkspaceSnapshot,
  activity: workspaceAnalytics,
  coverage_summary: z.array(z.string()),
  latest_ingestion: runView.nullable(),
  latest_updates: z.array(z.object({
    story_id: z.uuid(), title: z.string(), summary: z.string(), canonical_url: httpsUrl,
    kind: z.union([aiKind, z.literal("development")]), date_ist: z.iso.date(),
    is_today: z.boolean(), source_count: z.number().int().nonnegative(),
  })),
  top_funded: z.array(storyView),
  latest_insight: storyView.nullable(),
  research_focus: focusSummary.nullable(),
  reading_priorities: z.array(readingPriority),
});

/** Ranks the reading queue, putting saved stories that match the pinned question's search terms first. */
async function loadReadingPriorities(
  client: SupabaseClient, feed: Promise<{ stories: Story[] }>, focus: Promise<ResearchFocus | null>,
) {
  // The queue still works without the question if it cannot be loaded.
  const [entries, question] = await Promise.all([feed, focus.catch(() => null)]);
  // Searches the whole saved history, not just the latest records, so an older match can surface.
  const matches = question ? (await listStories(client, { query: question.search_terms, size: 8, withCount: false })).stories : [];
  return {
    question: question?.question ?? null,
    priorities: getReadingPriorities(entries.stories, question && {
      search_terms: question.search_terms, matches, linked: question.evidence.map(({ story_id }) => story_id),
    }),
  };
}

/** Starts every Command Center query at once so the page can stream each panel as it resolves. */
export function loadWorkspaceOverview(client: SupabaseClient, days: number) {
  const feed = listStories(client, { size: 12, withCount: false });
  const focus = getResearchFocusIfReady(client);
  return {
    feed,
    focus,
    reading: loadReadingPriorities(client, feed, focus),
    snapshot: getAIWorkspaceSnapshot(client, days),
    analytics: getWorkspaceAnalytics(client, days),
    patterns: getAIPatterns(client, days, false),
    runs: listRuns(client, 1),
    funded: listStories(client, { kind: "startup", sort: "funding", size: 3, withCount: false }),
    insight: listStories(client, { kind: "cognition", size: 1, withCount: false }),
  };
}

export async function getWorkspaceOverview(client: SupabaseClient, days: number) {
  const { feed, focus, reading, snapshot, analytics, patterns, runs, funded, insight } = loadWorkspaceOverview(client, days);
  const [entries, question, queue, category_snapshot, activity, report, history, startups, insights] =
    await Promise.all([feed, focus, reading, snapshot, analytics, patterns, runs, funded, insight]);
  const date_ist = workspaceDay();
  return {
    days, date_ist, category_snapshot, activity, coverage_summary: report.summary.slice(0, 2),
    latest_ingestion: history[0] ?? null,
    latest_updates: entries.stories.slice(0, 6).map((story) => {
      const date = workspaceDay(story.original_published_at ?? story.first_seen_at);
      return {
        story_id: story.id, title: story.title, summary: story.summary, canonical_url: story.canonical_url,
        kind: storyKind(story), date_ist: date, is_today: date === date_ist, source_count: story.story_sources.length,
      };
    }),
    top_funded: startups.stories,
    latest_insight: insights.stories[0] ?? null,
    research_focus: question ? summarizeFocus(question) : null,
    reading_priorities: queue.priorities,
  };
}
