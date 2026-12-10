import { z } from "zod";
import { type Story } from "./story-schema";

export const readingPriority = z.object({
  story_id: z.uuid(), title: z.string(), priority: z.number().int(),
  label: z.string(), reason: z.string(),
});
export type ReadingPriority = z.output<typeof readingPriority>;

/** Saved stories that match the pinned question's search terms, from the whole history. */
export type QuestionMatches = {
  search_terms: string;
  matches: Story[];
  /** Stories already linked as evidence; they have been weighed, so they are not suggested again. */
  linked: readonly string[];
};

export const questionPriority = -1;
const maxQuestionItems = 3;
const maxItems = 5;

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

/**
 * Up to five suggestions. With a pinned question, unlinked stories matching its search terms come first,
 * labelled "For your question"; the source-based rules fill the rest, one per rule.
 */
export function getReadingPriorities(stories: Story[], question?: QuestionMatches | null): ReadingPriority[] {
  const linked = new Set(question?.linked);
  const forQuestion = (question?.matches ?? []).filter(({ id }) => !linked.has(id)).slice(0, maxQuestionItems)
    .map((story) => ({
      story_id: story.id, title: story.title, priority: questionPriority, label: "For your question",
      reason: `Matches "${question!.search_terms}". Decide whether it supports or conflicts with your answer.`,
    }));
  const taken = new Set(forQuestion.map(({ story_id }) => story_id));
  const ranked = stories.filter(({ id }) => !taken.has(id))
    .map((story) => ({ story_id: story.id, title: story.title, ...classify(story) }))
    .sort((a, b) => a.priority - b.priority);
  const byRule = ranked.filter(({ priority }, index) => index === 0 || ranked[index - 1].priority !== priority);
  return [...forQuestion, ...byRule].slice(0, maxItems);
}
