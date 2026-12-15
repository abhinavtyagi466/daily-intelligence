import { z } from "zod";
import { feedAlert, feedHealth } from "./ingestion/health";
import { aiKind, cognitionDomain, domains, httpsUrl, runView, storyCategory } from "./story-schema";

const timestamp = z.iso.datetime({ offset: true });
const domain = z.enum(domains);

export const searchIntelligenceInput = z.strictObject({
  query: z.string().trim().max(200).default(""),
  domains: z.array(domain).max(domains.length).default([]),
  kind: storyCategory.optional(),
  start_date: z.iso.date().optional(),
  end_date: z.iso.date().optional(),
  limit: z.number().int().min(1).max(25).default(10),
}).refine(({ start_date, end_date }) => !start_date || !end_date || start_date <= end_date, {
  message: "The end date must be on or after the start date", path: ["end_date"],
});

export const searchIntelligenceResult = z.object({
  story_id: z.uuid(), title: z.string(), summary: z.string(), canonical_url: httpsUrl,
  published_at: timestamp.nullable(), first_seen_at: timestamp, primary_domain: domain,
  source_count: z.number().int().nonnegative(),
  kind: storyCategory.optional(),
});

export const briefingResult = z.object({
  since: z.iso.date(), through: z.iso.date(),
  trends: z.array(searchIntelligenceResult),
  technologies: z.array(searchIntelligenceResult),
  startups: z.array(searchIntelligenceResult),
  cognition: z.array(searchIntelligenceResult),
  papers: z.array(searchIntelligenceResult),
});

export const aiWorkspaceSnapshot = z.object({
  counts: z.partialRecord(aiKind, z.number().int().nonnegative()),
  sectors: z.array(z.object({ name: z.string(), count: z.number().int().nonnegative(), funding_usd: z.number().nonnegative() })),
  cognition_domains: z.array(z.object({ domain: cognitionDomain, count: z.number().int().nonnegative() })),
});

export const workspaceAnalytics = z.object({
  daily: z.array(z.object({ date: z.iso.date(), count: z.number().int().nonnegative() })),
  domains: z.array(z.object({ code: domain, name: z.string(), count: z.number().int().nonnegative() })),
});

export const systemStatus = z.object({
  database: z.literal("reachable"),
  developments: z.number().int().nonnegative(),
  research_papers: z.number().int().nonnegative(),
  registered_sources: z.number().int().nonnegative(),
  latest_ingestion: runView.nullable(),
  /** Finish time of the latest fully completed run (partial runs do not count). */
  last_successful_ingestion: timestamp.nullable(),
  /** The latest fully completed run of each active research feed. */
  last_completed_by_feed: z.array(z.object({ source: z.string(), run_id: z.uuid().nullable(), completed_at: timestamp.nullable() })),
  /** Reading position of each active feed, and anything that needs attention. */
  feeds: z.array(feedHealth),
  alerts: z.array(feedAlert),
});

export type WorkspaceAnalytics = z.output<typeof workspaceAnalytics>;
export type AIWorkspaceSnapshot = z.output<typeof aiWorkspaceSnapshot>;
