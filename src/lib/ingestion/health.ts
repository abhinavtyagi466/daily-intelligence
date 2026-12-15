import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const stamp = z.iso.datetime({ offset: true });
export const feedHealth = z.object({
  source: z.string(),
  last_run: z.object({ status: z.enum(["running", "completed", "partial", "failed"]), started_at: stamp, heartbeat_at: stamp.nullable() }).nullable(),
  /** Finish time of the latest run that read the feed, completed or partial. */
  last_fetch: stamp.nullable(),
  /** The date window being read, or the last one finished. */
  window: z.object({
    start: z.iso.date(), end: z.iso.date(), read: z.number().int(), total: z.number().int().nullable(), complete: z.boolean(),
  }).nullable(),
});
export const feedAlert = z.object({
  source: z.string(),
  kind: z.enum(["stuck", "failed", "overdue", "setup"]),
  message: z.string(),
});
export type FeedHealth = z.output<typeof feedHealth>;
export type FeedAlert = z.output<typeof feedAlert>;

const stuckAfter = 30 * 60_000;
/** One missed daily run, with room for the scheduler's hour of drift. */
const overdueAfter = 36 * 3_600_000;

/** At most one alert per feed, the most urgent first. */
export function feedAlerts(feeds: FeedHealth[], now = Date.now()): FeedAlert[] {
  return feeds.flatMap(({ source, last_run: run, last_fetch }): FeedAlert[] => {
    if (run?.status === "running" && now - Date.parse(run.heartbeat_at ?? run.started_at) > stuckAfter) {
      return [{ source, kind: "stuck", message: `${source} has been running for over 30 minutes without progress. Start a new run to clear it.` }];
    }
    if (run?.status === "failed") return [{ source, kind: "failed", message: `The last ${source} run failed. See System Health for the reason.` }];
    if (!last_fetch || now - Date.parse(last_fetch) > overdueAfter) {
      return [{ source, kind: "overdue", message: `${source} has not been read for over 36 hours. Check that the daily schedule is running.` }];
    }
    return [];
  });
}

/** State of every active feed. A database without the reliability migration gives a setup alert, not an error. */
export async function getFeedHealth(client: SupabaseClient): Promise<{ feeds: FeedHealth[]; alerts: FeedAlert[] }> {
  const sources = await client.from("sources").select("id,name,last_successful_fetch")
    .eq("enabled", true).eq("source_type", "research_registry").order("name").limit(20);
  if (sources.error) throw new Error("Could not load research feeds");
  const list = z.array(z.object({ id: z.uuid(), name: z.string(), last_successful_fetch: stamp.nullable() })).parse(sources.data);
  const results = await Promise.all(list.map(async (source) => {
    const [run, sweep] = await Promise.all([
      client.from("ingestion_runs").select("execution_status,started_at,heartbeat_at")
        .eq("source_id", source.id).order("started_at", { ascending: false }).limit(1),
      client.from("ingestion_sweeps").select("window_start,window_end,matches_read,matches_total,completed_at")
        .eq("source_id", source.id).order("started_at", { ascending: false }).limit(1),
    ]);
    const error = run.error ?? sweep.error;
    if (error?.code === "42703" || error?.code === "PGRST205" || error?.code === "42P01") return null;
    if (error) throw new Error("Could not load feed health");
    const last = run.data?.[0];
    const window = sweep.data?.[0];
    return feedHealth.parse({
      source: source.name, last_fetch: source.last_successful_fetch,
      last_run: last ? { status: last.execution_status, started_at: last.started_at, heartbeat_at: last.heartbeat_at } : null,
      window: window ? {
        start: window.window_start, end: window.window_end, read: window.matches_read, total: window.matches_total,
        complete: window.completed_at !== null,
      } : null,
    });
  }));
  const feeds = results.filter((feed) => feed !== null);
  if (feeds.length < results.length) {
    return { feeds, alerts: [{ source: "Database", kind: "setup", message: "Ingestion is paused until migration 20261216000100 is applied." }] };
  }
  return { feeds, alerts: feedAlerts(feeds) };
}
