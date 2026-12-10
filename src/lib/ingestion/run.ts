import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { canonicalUrl, upsertResult } from "../story-schema";
import { createServiceClient } from "../supabase/service";
import { classifyRecord, noticeDetails, targetKeys, type RecordFacts, type SkipReason } from "./classify";
import { crossref, type SourceAdapter } from "./crossref";
import { pubmed } from "./pubmed";

export type IngestionCounts = {
  /** Records screened out (supplements, awards, front matter, corrections to unsaved papers, no DOI). Not errors. */
  filtered: number;
  /** Records that could not be read or failed validation. */
  invalid: number;
  /** Records that were valid but could not be written. */
  save_failed: number;
  /** Corrections or retractions recorded on papers already saved. */
  noticed: number;
};

export type IngestionOutcome =
  | { status: "busy"; source: string }
  | ({ status: "completed" | "partial" | "failed"; source: string; created: number; id: string } & IngestionCounts);

const resolved = z.array(z.object({ key: z.string(), story_id: z.uuid() }));

/** Saved story IDs for the works that notices point at, keyed like `targetKeys`. */
async function savedTargets(client: SupabaseClient, facts: RecordFacts[]) {
  const targets = facts.flatMap((item) => noticeDetails(item)?.targets ?? []);
  const dois = [...new Set(targets.flatMap(({ doi }) => doi ? [doi.toLowerCase()] : []))];
  const pmids = [...new Set(targets.flatMap(({ pmid }) => pmid ? [pmid] : []))];
  const titles = [...new Set(targets.flatMap(({ title }) => targetKeys({ title }).map((key) => key.slice("title:".length))))];
  if (!dois.length && !pmids.length && !titles.length) return new Map<string, string>();
  const { data, error } = await client.rpc("resolve_notice_targets", {
    p_dois: dois, p_doi_urls: dois.map((doi) => canonicalUrl(`https://doi.org/${doi}`)), p_pmids: pmids, p_titles: titles,
  });
  if (error) throw new Error("Could not check notices against saved papers");
  return new Map(resolved.parse(data).map(({ key, story_id }) => [key, story_id]));
}

async function recordNotice(client: SupabaseClient, storyId: string, kind: string, url: string, title: string | null, actor: string) {
  const { error } = await client.rpc("record_story_notice", {
    p_story_id: storyId, p_kind: kind, p_notice_url: url, p_notice_title: title, p_actor: actor,
  });
  if (error) throw new Error("Could not record the notice");
}

type ItemResult = "created" | "stored" | "noticed" | "invalid" | "save_failed" | { filtered: SkipReason };

/**
 * One recorded run of a feed. Records are screened before saving: kept papers get an audience label,
 * notices attach to the saved paper they correct, and the rest are filtered with a reason.
 * Only fetch errors, invalid records and failed writes make a run partial or failed.
 */
export async function runIngestion(
  client: SupabaseClient, adapter: SourceAdapter, actor: string, { days, pages }: { days: number; pages: number },
): Promise<IngestionOutcome> {
  const { data, error } = await client.rpc("start_source_ingestion", { p_source: adapter.name, p_actor: actor });
  if (error) throw new Error("Could not start ingestion");
  if (!data) return { status: "busy", source: adapter.name };
  const id = z.uuid().parse(data);
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const dateWindow = { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
  const errors: string[] = [];
  const reasons: Partial<Record<SkipReason, number>> = {};
  const counts: IngestionCounts = { filtered: 0, invalid: 0, save_failed: 0, noticed: 0 };
  let cursor: string | undefined;
  let collected = 0;
  let created = 0;
  let stored = 0;
  let fetched = false;

  async function keep(record: unknown, facts: RecordFacts): Promise<ItemResult> {
    const decision = classifyRecord(facts);
    if (decision.action === "skip") return { filtered: decision.reason };
    if (decision.action !== "keep") return "save_failed";
    let normalized;
    try {
      normalized = adapter.normalize(record);
    } catch {
      return "invalid";
    }
    const { story, paper } = normalized;
    const saved = await client.rpc("save_research_paper", {
      p_story: {
        ...story,
        canonical_url: canonicalUrl(story.canonical_url),
        source_records: story.source_records.map((source) => ({ ...source, source_origin: new URL(source.source_url).origin })),
      },
      p_paper: paper, p_audience: decision.audience, p_actor: actor,
    });
    if (saved.error) return "save_failed";
    const result = upsertResult.parse(saved.data);
    try {
      for (const notice of decision.notices) await recordNotice(client, result.story_id, notice.kind, notice.url, null, actor);
    } catch {
      return "save_failed";
    }
    return result.operation === "inserted" ? "created" : "stored";
  }

  async function notice(facts: RecordFacts, targets: ReadonlyMap<string, string> | null): Promise<ItemResult> {
    if (!targets) return "save_failed";
    const decision = classifyRecord(facts, targets);
    if (decision.action === "skip") return { filtered: decision.reason };
    if (decision.action !== "notice") return "save_failed";
    try {
      for (const storyId of decision.storyIds) {
        await recordNotice(client, storyId, decision.kind, decision.noticeUrl, decision.noticeTitle, actor);
      }
      return "noticed";
    } catch {
      return "save_failed";
    }
  }

  function tally(results: PromiseSettledResult<ItemResult>[]) {
    for (const outcome of results) {
      const value = outcome.status === "fulfilled" ? outcome.value : "save_failed";
      if (typeof value === "object") {
        counts.filtered++;
        reasons[value.filtered] = (reasons[value.filtered] ?? 0) + 1;
      } else if (value === "created" || value === "stored") {
        stored++;
        if (value === "created") created++;
      } else counts[value]++;
    }
  }

  for (let page = 0; page < pages; page++) {
    let result;
    try {
      result = await adapter.fetchUpdates({ ...dateWindow, cursor });
    } catch {
      errors.push(`${adapter.name} could not return the requested page. Try again later.`);
      break;
    }
    fetched = true;
    collected += result.items.length;
    const readable: { record: unknown; facts: RecordFacts }[] = [];
    for (const record of result.items) {
      try {
        readable.push({ record, facts: adapter.inspect(record) });
      } catch {
        counts.invalid++;
      }
    }
    // Papers first, so a correction can attach to a paper saved from the same page.
    const notices = readable.filter(({ facts }) => noticeDetails(facts));
    tally(await Promise.allSettled(readable.filter((item) => !notices.includes(item)).map(({ record, facts }) => keep(record, facts))));
    if (notices.length) {
      const targets = await savedTargets(client, notices.map(({ facts }) => facts)).catch(() => null);
      tally(await Promise.allSettled(notices.map(({ facts }) => notice(facts, targets))));
    }
    if (!result.cursor) break;
    cursor = result.cursor;
  }

  if (counts.invalid) errors.push(`${counts.invalid} record(s) could not be read: missing fields or failed validation.`);
  if (counts.save_failed) errors.push(`${counts.save_failed} record(s) could not be saved.`);
  // Failed means nothing usable came of it: every record that passed screening was invalid or could
  // not be saved. Filtered records alone never turn that into a partial success.
  const saved = stored + counts.noticed > 0;
  const nothingToSave = counts.invalid + counts.save_failed === 0;
  const status = errors.length === 0 ? "completed" : fetched && (collected === 0 || saved || nothingToSave) ? "partial" : "failed";
  const finished = await client.rpc("finish_source_ingestion", {
    p_id: id, p_actor: actor, p_status: status, p_collected: collected, p_created: created,
    p_rejected: counts.invalid + counts.save_failed, p_errors: errors,
    p_filtered: counts.filtered, p_filter_reasons: reasons, p_invalid: counts.invalid,
    p_save_failed: counts.save_failed, p_noticed: counts.noticed,
  });
  if (finished.error) throw new Error("Could not finalize ingestion");
  // Housekeeping: consumed idempotency keys expire after 30 days. Failure here never fails the run.
  await client.rpc("prune_idempotency_keys", { p_days: 30 });
  return { status, source: adapter.name, created, id, ...counts };
}

/** Followed journals on Crossref: cognition, social and affective science, plus one AI venue. */
export function ingestCrossref(actor: string) {
  return runIngestion(createServiceClient(), crossref, actor, { days: 60, pages: 3 });
}

/** Recent human studies on PubMed about emotion, social cognition, nonverbal cues and decision-making. */
export function ingestPubmed(actor: string) {
  return runIngestion(createServiceClient(), pubmed, actor, { days: 30, pages: 2 });
}

/** Both research feeds, one recorded run each. */
export async function ingestNeuroResearch(actor: string) {
  const runs: IngestionOutcome[] = [];
  for (const run of [ingestPubmed, ingestCrossref]) runs.push(await run(actor));
  return runs;
}
