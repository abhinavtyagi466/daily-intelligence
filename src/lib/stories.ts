import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  canonicalUrl, runView, sourceView, storyView, upsertResult,
  type AIKind, type CognitionDomain, type EvidenceStrength, type FundingRound, type PaperAudience, type Story, type StoryInput,
} from "./story-schema";

const storyFields = (domainJoin = "") => `
  id,canonical_url,title,summary,original_published_at,first_seen_at,last_updated_at,status,
  domain:domains!primary_domain_id${domainJoin}(code,name),
  story_domains(is_primary,domain:domains(code,name)),
  story_sources(id,source_url,source_title,published_at,retrieved_at,source_role,verification_status,source:sources(name)),
  research_papers(doi,title,authors,publication_type,peer_review_status,paper_url),
  audience,excluded_reason,story_notices(kind,notice_url,notice_title,noted_at)
`;
const runFields = `
  id,started_at,completed_at,execution_status,records_collected,records_created,records_rejected,errors,
  records_filtered,filter_reasons,records_invalid,records_save_failed,records_noticed,source:sources(name)
`;

export class IdempotencyConflict extends Error {}
export class AITrackerMigrationRequired extends Error {}

export type ResearchPaper = { doi: string; authors: string[]; publication_type: string };

export async function upsertStory(
  client: SupabaseClient, input: StoryInput, actor: string, key?: string, paper?: ResearchPaper,
) {
  const story = {
    ...input,
    canonical_url: canonicalUrl(input.canonical_url),
    source_records: input.source_records.map((source) => ({
      ...source, source_origin: new URL(source.source_url).origin,
    })),
  };
  const args = { p_story: story, p_actor: actor, p_key: key ?? null };
  const { data, error } = input.ai_profile
    ? await client.rpc("upsert_ai_story", args)
    : await client.rpc("upsert_intelligence_story", { ...args, p_paper: paper ?? null });
  if (input.ai_profile && error?.code === "PGRST202") throw new AITrackerMigrationRequired();
  if (error?.code === "22023" && error.message.startsWith("Idempotency key")) throw new IdempotencyConflict();
  if (error) throw new Error(`Story persistence failed (${error.code || "database"})`);
  return upsertResult.parse(data);
}

export async function getStory(client: SupabaseClient, id: string) {
  const read = (fields: string) => client.from("stories").select(fields).eq("id", id).maybeSingle();
  const { data, error } = await read(`${storyFields()},ai_profile`);
  if (error) throw new Error("Could not read the story");
  return data ? storyView.parse(data) : null;
}

export type StoryListOptions = {
  query?: string;
  exactCanonicalUrl?: string;
  kind?: AIKind;
  /** Restrict to stories whose primary domain is one of these codes. */
  domainCodes?: readonly string[];
  cognitionDomain?: CognitionDomain;
  strength?: EvidenceStrength;
  round?: FundingRound;
  sector?: string;
  minFundingUsd?: number;
  /** "earliest": bootstrapped/undisclosed raises first, then smallest disclosed raise, newest first on ties. */
  sort?: "recent" | "oldest" | "funding" | "earliest";
  /**
   * Research audience label. "general" also matches unlabelled stories; "any" or omitted applies no
   * audience filter. Records excluded by screening are always hidden unless `excludedOnly` is set.
   */
  audience?: PaperAudience | "any";
  /** List only records hidden by screening (supplements, awards and similar). */
  excludedOnly?: boolean;
  page?: number;
  size?: number;
  withCount?: boolean;
};

export async function listStories(client: SupabaseClient, options: StoryListOptions = {})
: Promise<{ stories: Story[]; count: number }> {
  const size = options.size ?? 12;
  const first = ((options.page ?? 1) - 1) * size;
  const { kind, query, domainCodes } = options;
  let request = client.from("stories").select(
    `${storyFields(domainCodes?.length ? "!inner" : "")},ai_profile`,
    options.withCount === false ? undefined : { count: "exact" },
  );
  if (options.exactCanonicalUrl) request = request.eq("canonical_url", options.exactCanonicalUrl);
  if (query) request = request.textSearch("intelligence_search", query, { config: "english", type: "websearch" });
  // New Technologies also lists papers that introduce a concrete engineering method.
  if (kind === "technology") {
    request = request.or("intelligence_kind.eq.technology,and(intelligence_kind.eq.paper,ai_profile->>technology_method.eq.true)");
  } else if (kind) request = request.eq("intelligence_kind", kind);
  if (domainCodes?.length) request = request.in("domain.code", [...domainCodes]);
  if (options.cognitionDomain) request = request.eq("ai_profile->cognition->>domain", options.cognitionDomain);
  if (options.strength) request = request.eq("ai_profile->cognition->study->>evidence_strength", options.strength);
  if (options.round) request = request.eq("ai_profile->startup->funding->>round", options.round);
  if (options.sector) request = request.ilike("ai_profile->startup->>sector", `%${options.sector.replace(/[\\%_]/g, "\\$&")}%`);
  if (options.minFundingUsd) request = request.gte("funding_usd", options.minFundingUsd);
  // Every list hides records excluded by screening; only the "Filtered out" view shows them.
  if (options.excludedOnly) request = request.not("excluded_reason", "is", null);
  else request = request.is("excluded_reason", null);
  if (options.audience === "general") request = request.or("audience.is.null,audience.eq.general");
  else if (options.audience && options.audience !== "any") request = request.eq("audience", options.audience);
  if (options.sort === "funding") request = request.order("funding_usd", { ascending: false, nullsFirst: false });
  if (options.sort === "earliest") request = request.order("funding_usd", { ascending: true, nullsFirst: true });
  const response = await request.order("intelligence_date", { ascending: options.sort === "oldest" })
    .order("id").range(first, first + size - 1);
  const { data, count, error } = response;
  if (error?.code === "PGRST103" && first > 0) {
    const fallback = await listStories(client, { ...options, page: 1, size: 1 });
    return { stories: [], count: fallback.count };
  }
  if (error) throw new Error("Could not load developments");
  return { stories: z.array(storyView).parse(data), count: count ?? 0 };
}

export async function listSources(client: SupabaseClient, limit = 100) {
  const { data, error } = await client.from("sources")
    .select("id,name,base_url,source_type,enabled,last_successful_fetch")
    .order("enabled", { ascending: false }).order("name").order("id").limit(limit);
  if (error) throw new Error("Could not load sources");
  return z.array(sourceView).parse(data);
}

export async function listRuns(client: SupabaseClient, limit = 10) {
  const { data, error } = await client.from("ingestion_runs").select(runFields)
    .order("started_at", { ascending: false }).limit(limit);
  if (error) throw new Error("Could not load ingestion runs");
  return z.array(runView).parse(data);
}

/** The latest fully completed run of each active research feed, or null when a feed has none. */
export async function lastCompletedRuns(client: SupabaseClient) {
  const feeds = await client.from("sources").select("id,name")
    .eq("enabled", true).eq("source_type", "research_registry").order("name").limit(20);
  if (feeds.error) throw new Error("Could not load research feeds");
  const feedList = z.array(z.object({ id: z.uuid(), name: z.string() })).parse(feeds.data);
  return Promise.all(feedList.map(async ({ id, name }) => {
    const { data, error } = await client.from("ingestion_runs").select(runFields)
      .eq("source_id", id).eq("execution_status", "completed").order("completed_at", { ascending: false }).limit(1);
    if (error) throw new Error("Could not load ingestion runs");
    return { source: name, run: z.array(runView).parse(data)[0] ?? null };
  }));
}

export async function getDashboardMetrics(client: SupabaseClient) {
  const [stories, papers, sources, run] = await Promise.all([
    client.from("stories").select("id", { count: "exact", head: true }),
    countPapers(client),
    client.from("sources").select("id", { count: "exact", head: true }),
    // Only a fully completed run counts as successful; partial runs had invalid records or failed writes.
    client.from("ingestion_runs").select(runFields).eq("execution_status", "completed")
      .order("completed_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if ([stories, papers, sources, run].some((result) => result.error)) throw new Error("Could not load dashboard metrics");
  return {
    stories: stories.count ?? 0, papers: papers.count ?? 0, sources: sources.count ?? 0,
    lastSuccessful: run.data ? runView.parse(run.data) : null,
  };
}

async function countPapers(client: SupabaseClient) {
  const response = await client.from("stories").select("id", { count: "exact", head: true }).eq("intelligence_kind", "paper");
  if (response.status === 400) return client.from("research_papers").select("id", { count: "exact", head: true });
  return response;
}
