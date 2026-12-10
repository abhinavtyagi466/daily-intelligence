import { z } from "zod";
import { planBackfill, type SavedStory } from "../src/lib/ingestion/backfill";
import { skipReasonLabels } from "../src/lib/ingestion/classify";
import { paperAudience } from "../src/lib/story-schema";
import { createServiceClient } from "../src/lib/supabase/service";

/**
 * Screens papers already saved with the same rules the research feeds now use, and reports what would be
 * labelled, noticed or excluded. Dry run by default. --apply writes audience labels and exclusion reasons only;
 * it never deletes a record and never records notices.
 *
 *   node --conditions=react-server --env-file-if-exists=.env.local --import tsx scripts/classify-existing.ts [--apply]
 */
const apply = process.argv.includes("--apply");
const actor = "script:classify-existing";
const pageSize = 500;

const row = z.object({
  id: z.uuid(), title: z.string(), summary: z.string(), canonical_url: z.string(), intelligence_kind: z.string(),
  audience: paperAudience.nullable(), excluded_reason: z.string().nullable(),
  research_papers: z.object({ doi: z.string(), publication_type: z.string() }).nullable(),
});

async function loadStories(client: ReturnType<typeof createServiceClient>) {
  const stories: SavedStory[] = [];
  for (let first = 0; ; first += pageSize) {
    const { data, error } = await client.from("stories")
      .select("id,title,summary,canonical_url,intelligence_kind,audience,excluded_reason,research_papers(doi,publication_type)")
      .order("id").range(first, first + pageSize - 1);
    if (error) throw new Error(`Could not read stories (${error.code || "database"}). Is the ingestion quality migration applied?`);
    const page = z.array(row).parse(data);
    stories.push(...page.map(({ intelligence_kind, research_papers, ...story }) => ({
      ...story, kind: intelligence_kind, doi: research_papers?.doi ?? null, publication_type: research_papers?.publication_type ?? null,
    })));
    if (page.length < pageSize) return stories;
  }
}

void (async () => {
  const client = createServiceClient();
  const stories = await loadStories(client);
  const titles = new Map(stories.map(({ id, title }) => [id, title]));
  const plans = planBackfill(stories);
  const totals = new Map<string, number>();
  const short = (text: string) => text.length > 90 ? `${text.slice(0, 89)}…` : text;

  for (const { id, title, decision, change } of plans) {
    const label = decision.action === "keep" ? `keep:${decision.audience}`
      : decision.action === "skip" ? `skip:${decision.reason}` : `notice:${decision.kind}`;
    totals.set(label, (totals.get(label) ?? 0) + 1);
    if (decision.action === "keep" && decision.audience === "general" && !change) continue;
    const detail = decision.action === "skip" ? skipReasonLabels[decision.reason]
      : decision.action === "notice" ? `about ${decision.storyIds.map((target) => `"${short(titles.get(target) ?? target)}" (${target})`).join(", ")}`
      : decision.audience;
    process.stdout.write(`${change ? "CHANGE" : "same  "} ${label.padEnd(30)} ${id}  ${short(title)}\n         ${detail}\n`);
  }

  const changes = plans.filter((plan) => plan.change);
  process.stdout.write(`\n${plans.length} saved papers screened.\n`);
  for (const [label, total] of [...totals].sort()) process.stdout.write(`  ${label.padEnd(30)} ${total}\n`);
  process.stdout.write(`${changes.length} would change.\n`);
  if (!apply) {
    process.stdout.write("Dry run: nothing was written. Re-run with --apply to write labels and exclusions (no deletes).\n");
    return;
  }
  let written = 0;
  for (const { id, change } of changes) {
    const { error } = await client.rpc("set_story_classification", {
      p_story_id: id, p_audience: change!.audience, p_excluded_reason: change!.excluded_reason, p_actor: actor,
    });
    if (error) process.stderr.write(`Could not update ${id} (${error.code || "database"})\n`);
    else written++;
  }
  process.stdout.write(`Applied ${written} of ${changes.length} changes.\n`);
  if (written < changes.length) process.exitCode = 1;
})().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
