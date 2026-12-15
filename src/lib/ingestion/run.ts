import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalUrl, upsertResult } from "../story-schema";
import { createServiceClient } from "../supabase/service";
import { classifyRecord, noticeDetails, targetKeys, type RecordFacts, type SkipReason } from "./classify";
import { crossref, type SourceAdapter } from "./crossref";
import { FeedError } from "./fetch";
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
  /** The run could not even be recorded, for example because the database is unreachable. */
  | { status: "unavailable"; source: string }
  | ({ status: "completed" | "partial" | "failed"; source: string; created: number; id: string; more: boolean } & IngestionCounts);

const started = z.object({
  run_id: z.uuid(), window_start: z.iso.date(), window_end: z.iso.date(), cursor: z.string().nullable(),
  matches_read: z.number().int(), stalled_runs: z.number().int(),
});
type ErrorDetail = { record: string; stage: "read" | "save" };

/** Requests stop after this long, leaving the rest of the 60-second function limit to save and finish. */
const requestBudget = 40_000;
/** No new page starts after this long. */
const pageBudget = 30_000;
const parallelSaves = 8;
const detailLimit = 50;
/** A page whose records keep failing to save is retried by this many runs, then passed over and reported. */
const pageTries = 3;

/** Like Promise.allSettled over `work(item)`, with at most `parallelSaves` in flight. */
async function settle<T, R>(items: T[], work: (item: T) => Promise<R>) {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallelSaves, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      [results[index]] = await Promise.allSettled([work(items[index])]);
    }
  }));
  return results;
}

/**
 * Closes a run whose normal finish failed. Writes the table directly: the usual reason is a missing or
 * changed database function, so this must not depend on one.
 */
async function closeRun(client: SupabaseClient, id: string, status: "partial" | "failed", errors: string[]) {
  try {
    const { error } = await client.from("ingestion_runs")
      .update({ execution_status: status, completed_at: new Date().toISOString(), errors })
      .eq("id", id).eq("execution_status", "running");
    if (error) console.error("Could not close a failed ingestion run", error.code);
  } catch {
    console.error("Could not close a failed ingestion run");
  }
}

/** A reason a started run stopped, worded for System Health. */
class RunError extends Error {}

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

/** The DOI or PMID of a record that failed to parse, when it has a recognizable one. */
function identify(record: unknown) {
  const { DOI, pmid } = (record ?? {}) as { DOI?: unknown; pmid?: unknown };
  return typeof DOI === "string" ? DOI : typeof pmid === "string" ? pmid : "unknown";
}

type ItemResult = "created" | "stored" | "noticed" | "invalid" | "save_failed" | { filtered: SkipReason };

/**
 * One recorded run of a feed. It continues the feed's open sweep page by page until the window is fully
 * read or time runs out, saving its position after every page; the next run carries on from there.
 * Records are screened before saving: kept papers get an audience label, notices attach to the saved paper
 * they correct, and the rest are filtered with a reason. Only fetch errors, invalid records and failed
 * writes make a run partial or failed. Once started, a run is always closed, whatever goes wrong.
 */
export async function runIngestion(
  client: SupabaseClient, adapter: SourceAdapter, actor: string,
  { days, maxPages = Infinity }: { /** Length of the first window. */ days: number; maxPages?: number },
): Promise<IngestionOutcome> {
  const began = Date.now();
  const { data, error } = await client.rpc("begin_source_ingestion", {
    p_source: adapter.name, p_actor: actor, p_days: days,
    p_query_key: createHash("sha256").update(adapter.query()).digest("hex"),
  });
  if (error) throw new Error(error.code === "PGRST202" ? "Apply migration 20261216000100 before running ingestion" : "Could not start ingestion");
  if (!data) return { status: "busy", source: adapter.name };
  const sweep = started.parse(data);
  const id = sweep.run_id;
  const detail: ErrorDetail[] = [];
  const errors: string[] = [];
  const reasons: Partial<Record<SkipReason, number>> = {};
  const counts: IngestionCounts = { filtered: 0, invalid: 0, save_failed: 0, noticed: 0 };
  let cursor = sweep.cursor ?? undefined;
  let more = true;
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

  function tally(items: { facts: RecordFacts }[], results: PromiseSettledResult<ItemResult>[]) {
    for (const [index, outcome] of results.entries()) {
      const value = outcome.status === "fulfilled" ? outcome.value : "save_failed";
      if (value === "invalid" || value === "save_failed") {
        note(items[index].facts.doi ?? items[index].facts.url, value === "invalid" ? "read" : "save");
      }
      if (typeof value === "object") {
        counts.filtered++;
        reasons[value.filtered] = (reasons[value.filtered] ?? 0) + 1;
      } else if (value === "created" || value === "stored") {
        stored++;
        if (value === "created") created++;
      } else counts[value]++;
    }
  }

  function note(record: string, stage: ErrorDetail["stage"]) {
    if (detail.length < detailLimit) detail.push({ record: record.slice(0, 200), stage });
  }

  async function readPages() {
    for (let page = 0; more && page < maxPages && (page === 0 || Date.now() - began < pageBudget); page++) {
      let result;
      try {
        result = await adapter.fetchUpdates({
          startDate: sweep.window_start, endDate: sweep.window_end, cursor, deadline: began + requestBudget,
        });
      } catch (problem) {
        errors.push(problem instanceof FeedError ? `${problem.message}. The next run continues from the same place.`
          : `${adapter.name} could not return the requested page. The next run continues from the same place.`);
        return;
      }
      fetched = true;
      const missing = result.missing ?? [];
      const pageMatches = result.items.length + missing.length;
      const failedBefore = counts.save_failed;
      collected += pageMatches;
      counts.invalid += missing.length;
      for (const record of missing) note(record, "read");
      const readable: { record: unknown; facts: RecordFacts }[] = [];
      for (const record of result.items) {
        try {
          readable.push({ record, facts: adapter.inspect(record) });
        } catch {
          counts.invalid++;
          note(identify(record), "read");
        }
      }
      // Papers first, so a correction can attach to a paper saved from the same page.
      const notices = readable.filter(({ facts }) => noticeDetails(facts));
      const papers = readable.filter((item) => !notices.includes(item));
      tally(papers, await settle(papers, ({ record, facts }) => keep(record, facts)));
      if (notices.length) {
        const targets = await savedTargets(client, notices.map(({ facts }) => facts)).catch(() => null);
        tally(notices, await settle(notices, ({ facts }) => notice(facts, targets)));
      }

      // A record that could not be saved keeps the sweep on this page, so it is retried instead of lost.
      const unsaved = counts.save_failed > failedBefore;
      const advance = !unsaved || (page === 0 && sweep.stalled_runs >= pageTries - 1);
      const progress = await client.rpc("report_ingestion_progress", {
        p_id: id, p_advance: advance, p_cursor: result.cursor ?? null, p_page_matches: pageMatches, p_total: result.total ?? null,
        p_collected: collected, p_created: created, p_rejected: counts.invalid + counts.save_failed,
        p_filtered: counts.filtered, p_filter_reasons: reasons, p_invalid: counts.invalid,
        p_save_failed: counts.save_failed, p_noticed: counts.noticed, p_error_detail: detail,
      });
      if (progress.error) throw new RunError("Could not record ingestion progress");
      if (progress.data !== true) throw new RunError("The run expired while it was still working");
      if (!advance) return;
      more = result.cursor !== undefined;
      cursor = result.cursor;
    }
  }

  try {
    await readPages();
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
    if (finished.error) throw new RunError("Could not record the result of the run");
    // Housekeeping: consumed idempotency keys expire after 30 days. Failure here never fails the run.
    await client.rpc("prune_idempotency_keys", { p_days: 30 });
    return { status, source: adapter.name, created, id, more, ...counts };
  } catch (problem) {
    const message = problem instanceof RunError ? problem.message : "The run stopped unexpectedly";
    console.error("Ingestion run stopped", adapter.name, message);
    const status = stored + counts.noticed > 0 ? "partial" : "failed";
    await closeRun(client, id, status, [...errors, `${message}.`]);
    return { status, source: adapter.name, created, id, more, ...counts };
  }
}

/** Every research feed, with the days its first window covers. Later windows follow on from the last one. */
export const feeds = {
  /** Recent human studies about emotion, social cognition, nonverbal cues and decision-making. */
  pubmed: { adapter: pubmed, days: 30 },
  /** Followed journals: cognition, social and affective science, plus one AI venue. */
  crossref: { adapter: crossref, days: 60 },
} satisfies Record<string, { adapter: SourceAdapter; days: number }>;
export type Feed = keyof typeof feeds;

/** Runs one feed. Never throws, so a broken feed cannot stop another. */
export async function ingestFeed(feed: Feed, actor: string): Promise<IngestionOutcome> {
  const { adapter, days } = feeds[feed];
  try {
    return await runIngestion(createServiceClient(), adapter, actor, { days });
  } catch (error) {
    console.error("Ingestion could not start", adapter.name, error instanceof Error ? error.message : "Error");
    return { status: "unavailable", source: adapter.name };
  }
}

/** All research feeds side by side, one independent recorded run each. */
export function ingestAllFeeds(actor: string) {
  return Promise.all((Object.keys(feeds) as Feed[]).map((feed) => ingestFeed(feed, actor)));
}
