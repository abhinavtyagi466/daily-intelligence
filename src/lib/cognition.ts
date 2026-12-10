import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { cognitionDomain, cognitionDomainLabels, evidenceStrength, mindDomains } from "./story-schema";
import { listStories } from "./stories";
import { workspaceDay } from "./workspace-date";

export const cognitionDigestInput = z.strictObject({
  days: z.number().int().min(1).max(90).default(30),
  per_domain: z.number().int().min(1).max(5).default(2),
});

export const cognitionDigest = z.object({
  since: z.iso.date(),
  through: z.iso.date(),
  awaiting_takeaway: z.number().int().nonnegative(),
  domains: z.array(z.object({
    domain: cognitionDomain,
    label: z.string(),
    insights: z.array(z.object({
      story_id: z.uuid(),
      title: z.string(),
      finding: z.string(),
      practical_takeaway: z.string(),
      observable_cues: z.array(z.string()),
      evidence_strength: evidenceStrength,
      caveats: z.string(),
    })),
  })),
});

/** Latest insights grouped by domain, for a short study session on reading people. */
export async function getCognitionDigest(client: SupabaseClient, days: number, perDomain: number) {
  const through = workspaceDay();
  const since = workspaceDay(new Date(Date.now() - (days - 1) * 86_400_000).toISOString());
  const [insights, pending] = await Promise.all([
    listStories(client, { kind: "cognition", size: 60, withCount: false }),
    // Counts the same general-audience queue the dashboard and list_cognition_insights(pending) show.
    listStories(client, { kind: "paper", domainCodes: mindDomains, audience: "general", size: 1 }),
  ]);
  const domains = new Map<z.output<typeof cognitionDomain>, z.output<typeof cognitionDigest>["domains"][number]["insights"]>();
  for (const story of insights.stories) {
    if (story.ai_profile?.kind !== "cognition") continue;
    if (workspaceDay(story.original_published_at ?? story.first_seen_at) < since) continue;
    const { cognition } = story.ai_profile;
    const list = domains.get(cognition.domain) ?? [];
    if (list.length >= perDomain) continue;
    list.push({
      story_id: story.id, title: story.title, finding: cognition.finding,
      practical_takeaway: cognition.practical_takeaway, observable_cues: cognition.observable_cues ?? [],
      evidence_strength: cognition.study.evidence_strength, caveats: cognition.caveats,
    });
    domains.set(cognition.domain, list);
  }
  return {
    since, through, awaiting_takeaway: pending.count,
    domains: [...domains].map(([domain, list]) => ({ domain, label: cognitionDomainLabels[domain], insights: list })),
  };
}
