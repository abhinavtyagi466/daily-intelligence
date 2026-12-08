import { z } from "zod";
import { type Story } from "./story-schema";

export const readingPriority = z.object({
  story_id: z.uuid(), title: z.string(), priority: z.number().int(),
  label: z.string(), reason: z.string(),
});

function classify(story: Story) {
  const profile = story.ai_profile;
  if (profile?.kind === "cognition") {
    return profile.cognition.study.evidence_strength === "weak"
      ? { priority: 3, label: "Treat as tentative", reason: `Early evidence. ${profile.cognition.caveats}` }
      : { priority: 1, label: "Practise this", reason: profile.cognition.practical_takeaway };
  }
  if (profile?.kind === "paper" && profile.reading_focus) {
    return { priority: 2, label: "Start with this section", reason: profile.reading_focus };
  }
  if (profile?.kind === "technology" && profile.docs_url) {
    return { priority: 4, label: "Try the documentation", reason: "Start with the release notes or quickstart. Check supported use cases and prerequisites." };
  }
  const hosts = new Set(story.story_sources.map(({ source_url }) => new URL(source_url).hostname.replace(/^www\./, "")));
  const canonicalHost = new URL(story.canonical_url).hostname.replace(/^www\./, "");
  const hasHost = (match: (host: string) => boolean) => [...hosts, canonicalHost].some(match);

  if (hasHost((host) => host === "arxiv.org" || host.endsWith(".arxiv.org"))) {
    return { priority: 5, label: "Assess the preprint", reason: "Check the evaluation and look for a reviewed version or replication." };
  }
  if ([...hosts].some((host) => /\.(gov|gov\.in)$/.test(host))) {
    return { priority: 0, label: "Read first", reason: "A government source is linked. Read its exact scope, dates, and numbers." };
  }
  if (hosts.size >= 2) {
    return { priority: 6, label: "Cross-check", reason: "Links span multiple sites. Compare the underlying evidence and check for a shared original source." };
  }
  if (story.story_sources.length && story.story_sources.every(({ source_role }) => source_role === "citation_metadata")) {
    return { priority: 8, label: "Skim the abstract", reason: "Start with the abstract to decide whether the method or result is relevant." };
  }
  return { priority: 7, label: "Find corroboration", reason: "Find an original document or an independent source before relying on the claim." };
}

export function getReadingPriorities(stories: Story[]) {
  const ranked = stories.map((story) => ({ story_id: story.id, title: story.title, ...classify(story) }))
    .sort((a, b) => a.priority - b.priority);
  return ranked.filter(({ priority }, index) => index === 0 || ranked[index - 1].priority !== priority).slice(0, 5);
}
