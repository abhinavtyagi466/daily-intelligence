import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { patternSnapshot, storyConnectionSaved, type PatternFocus, type PatternReport, type StoryConnectionInput } from "./pattern-schema";

export class StoryConnectionError extends Error {}

export async function getAIPatterns(
  client: SupabaseClient, days: number, includeConnections = true, focus: PatternFocus = "all",
): Promise<PatternReport> {
  const { data, error } = await client.rpc("get_patterns", {
    p_days: days, p_include_connections: includeConnections, p_focus: focus,
  });
  if (error) throw new Error("Could not load coverage patterns");

  const snapshot = patternSnapshot.parse(data);
  const summary = snapshot.patterns.slice(0, 4).map(({ label, current_count, previous_count }) => {
    if (current_count === previous_count) return `Coverage of ${label} held steady at ${current_count} saved updates in each period.`;
    const movement = current_count > previous_count ? "rose" : "fell";
    return `Coverage of ${label} ${movement} from ${previous_count} to ${current_count} saved updates.`;
  });
  return { ...snapshot, summary };
}

export async function saveStoryConnection(client: SupabaseClient, input: StoryConnectionInput, actor: string) {
  const { data, error } = await client.rpc("save_story_connection", {
    p_earlier: input.earlier_story_id, p_later: input.later_story_id,
    p_evidence_url: input.evidence_url, p_reason: input.reason, p_actor: actor,
  });
  if (error?.code === "22023") throw new StoryConnectionError("Use two existing stories in chronological order.");
  if (error) throw new Error("Could not save the story connection");
  return storyConnectionSaved.parse(data);
}
