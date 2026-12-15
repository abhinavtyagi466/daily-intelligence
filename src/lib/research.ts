import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { aiWorkspaceSnapshot, searchIntelligenceResult, workspaceAnalytics, type searchIntelligenceInput } from "./research-schema";
import { getFeedHealth } from "./ingestion/health";
import { getDashboardMetrics, lastCompletedRuns, listRuns } from "./stories";

export async function searchIntelligence(client: SupabaseClient, input: z.output<typeof searchIntelligenceInput>) {
  const { data, error } = await client.rpc("search_ai_intelligence", {
    p_query: input.query,
    p_domains: input.domains,
    p_start: input.start_date ?? null,
    p_end: input.end_date ?? null,
    p_limit: input.limit,
    p_kind: input.kind ?? null,
  });
  if (error) throw new Error("Could not search developments");
  return z.array(searchIntelligenceResult).parse(data);
}

export async function getAIWorkspaceSnapshot(client: SupabaseClient, days: number) {
  const { data, error } = await client.rpc("get_ai_workspace_snapshot", { p_days: days });
  if (error) throw new Error("Could not load workspace counts");
  return aiWorkspaceSnapshot.parse(data);
}

export async function getWorkspaceAnalytics(client: SupabaseClient, days: number) {
  const { data, error } = await client.rpc("get_workspace_analytics", { p_days: days });
  if (error) throw new Error("Could not load workspace analytics");
  return workspaceAnalytics.parse(data);
}

/** Totals and ingestion state. Reaching this code over MCP already proves the server is up. */
export async function getSystemStatus(client: SupabaseClient) {
  const [metrics, runs, feeds, health] = await Promise.all([
    getDashboardMetrics(client), listRuns(client, 1), lastCompletedRuns(client), getFeedHealth(client),
  ]);
  return {
    database: "reachable" as const,
    developments: metrics.stories,
    research_papers: metrics.papers,
    registered_sources: metrics.sources,
    latest_ingestion: runs[0] ?? null,
    last_successful_ingestion: metrics.lastSuccessful?.completed_at ?? null,
    last_completed_by_feed: feeds.map(({ source, run }) => ({ source, run_id: run?.id ?? null, completed_at: run?.completed_at ?? null })),
    ...health,
  };
}
