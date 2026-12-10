import type { PaperAudience } from "../story-schema";
import { audienceOf, classifyRecord, targetKeys, type ClassifyDecision } from "./classify";

/** A saved story as the backfill reads it. */
export type SavedStory = {
  id: string;
  title: string;
  summary: string;
  canonical_url: string;
  kind: string;
  audience: PaperAudience | null;
  excluded_reason: string | null;
  doi: string | null;
  publication_type: string | null;
};

export type BackfillPlan = {
  id: string;
  title: string;
  decision: ClassifyDecision;
  /** Values to write with --apply, or null when the story already has them. */
  change: { audience: PaperAudience | null; excluded_reason: string | null } | null;
};

// Summaries the feeds write when a source has no abstract; they say nothing about the study.
const placeholder = /^New (article|[a-z -]+) in .+\.( The publisher did not share an abstract with Crossref; open the DOI to read it\.)?$/;

function doiOf(story: SavedStory) {
  if (story.doi) return story.doi.toLowerCase();
  const match = /^https:\/\/doi\.org\/(.+)$/.exec(story.canonical_url);
  try {
    return match ? decodeURIComponent(match[1]).toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs the feed classifier over saved papers. Notices are matched against every saved story by DOI and title.
 * Kept papers get an audience label; screened-out records and notices get an exclusion reason (they stay saved).
 */
export function planBackfill(stories: SavedStory[]): BackfillPlan[] {
  const saved = new Map<string, string>();
  for (const story of stories) {
    for (const key of targetKeys({ doi: doiOf(story), title: story.title })) if (!saved.has(key)) saved.set(key, story.id);
  }
  return stories.filter(({ kind }) => kind === "paper").map((story) => {
    const abstract = placeholder.test(story.summary) ? "" : story.summary;
    const classified = classifyRecord({
      title: story.title,
      abstract,
      publicationTypes: story.publication_type ? [story.publication_type.toLowerCase()] : [],
      doi: doiOf(story),
      url: story.canonical_url,
      updates: [],
      noticesOnSelf: [],
    }, new Map([...saved].filter(([, id]) => id !== story.id)));
    // Papers saved over MCP (arXiv and similar) are keyed by URL, not DOI; a missing DOI never hides them.
    const decision: ClassifyDecision = classified.action === "skip" && classified.reason === "missing_doi"
      ? { action: "keep", audience: audienceOf(story.title, abstract), notices: [] } : classified;
    const next = decision.action === "keep" ? { audience: decision.audience, excluded_reason: null }
      : { audience: story.audience, excluded_reason: decision.action === "notice" ? "correction_notice" : decision.reason };
    const unchanged = next.audience === story.audience && next.excluded_reason === story.excluded_reason;
    return { id: story.id, title: story.title, decision, change: unchanged ? null : next };
  });
}
