import "server-only";

import { z } from "zod";
import { createServiceClient } from "../supabase/service";
import { upsertStory } from "../stories";
import { crossref, type SourceAdapter } from "./crossref";
import { pubmed } from "./pubmed";

export type IngestionOutcome =
  | { status: "busy"; source: string }
  | { status: "completed" | "partial" | "failed"; source: string; created: number; id: string };

async function ingest(adapter: SourceAdapter, actor: string, { days, pages }: { days: number; pages: number }): Promise<IngestionOutcome> {
  const client = createServiceClient();
  const { data, error } = await client.rpc("start_source_ingestion", { p_source: adapter.name, p_actor: actor });
  if (error) throw new Error("Could not start ingestion");
  if (!data) return { status: "busy", source: adapter.name };
  const id = z.uuid().parse(data);
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const dateWindow = { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
  const errors: string[] = [];
  let cursor: string | undefined;
  let collected = 0;
  let created = 0;
  let stored = 0;
  let rejected = 0;
  let fetched = false;

  for (let page = 0; page < pages; page++) {
    try {
      const result = await adapter.fetchUpdates({ ...dateWindow, cursor });
      fetched = true;
      collected += result.items.length;
      const outcomes = await Promise.allSettled(result.items.map(async (record) => {
        const { story, paper } = adapter.normalize(record);
        return upsertStory(client, story, actor, undefined, paper);
      }));
      for (const outcome of outcomes) {
        if (outcome.status === "fulfilled") {
          stored++;
          if (outcome.value.operation === "inserted") created++;
        } else {
          rejected++;
        }
      }
      if (!result.cursor) break;
      cursor = result.cursor;
    } catch {
      errors.push(`${adapter.name} could not return the requested page. Try again later.`);
      break;
    }
  }

  if (rejected) errors.push(`${rejected} record(s) were skipped: missing DOI, failed validation or could not be saved.`);
  const status = errors.length === 0 ? "completed" : fetched && (collected === 0 || stored > 0) ? "partial" : "failed";
  const finished = await client.rpc("finish_source_ingestion", {
    p_id: id, p_actor: actor, p_status: status, p_collected: collected,
    p_created: created, p_rejected: rejected, p_errors: errors,
  });
  if (finished.error) throw new Error("Could not finalize ingestion");
  // Housekeeping: consumed idempotency keys expire after 30 days. Failure here never fails the run.
  await client.rpc("prune_idempotency_keys", { p_days: 30 });
  return { status, source: adapter.name, created, id };
}

/** Followed journals on Crossref: cognition, social and affective science, plus one AI venue. */
export function ingestCrossref(actor: string) {
  return ingest(crossref, actor, { days: 60, pages: 3 });
}

/** Recent human studies on PubMed about emotion, social cognition, nonverbal cues and decision-making. */
export function ingestPubmed(actor: string) {
  return ingest(pubmed, actor, { days: 30, pages: 2 });
}

/** Both research feeds, one recorded run each. */
export async function ingestNeuroResearch(actor: string) {
  const runs: IngestionOutcome[] = [];
  for (const run of [ingestPubmed, ingestCrossref]) runs.push(await run(actor));
  return runs;
}
