import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { PGlite } from "@electric-sql/pglite";
import { crossref, type SourceAdapter } from "../src/lib/ingestion/crossref";
import { pubmed } from "../src/lib/ingestion/pubmed";
import { runIngestion } from "../src/lib/ingestion/run";
import { runView } from "../src/lib/story-schema";
import { listStories } from "../src/lib/stories";
import { createTestDatabase } from "./helpers/db";

let env: Awaited<ReturnType<typeof createTestDatabase>>;
before(async () => { env = await createTestDatabase(); });
after(() => env.db.close());

/** The slice of the Supabase client the runner uses, answered by PGlite: `rpc` with named arguments. */
function rpcClient(db: PGlite) {
  return {
    async rpc(name: string, args: Record<string, unknown>) {
      const keys = Object.keys(args);
      try {
        const { rows } = await db.query<{ data: unknown }>(
          `select public.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(", ")}) as data`,
          keys.map((key) => args[key]),
        );
        return { data: rows[0]?.data ?? null, error: null };
      } catch (error) {
        return { data: null, error: { code: (error as { code?: string }).code ?? "", message: String(error) } };
      }
    },
  } as unknown as SupabaseClient;
}

/** A feed that serves fixed pages instead of calling the network. */
function serving(adapter: SourceAdapter, ...pages: unknown[][]): SourceAdapter {
  let page = 0;
  return {
    name: adapter.name, inspect: adapter.inspect, normalize: adapter.normalize,
    async fetchUpdates() {
      const items = pages[page++] ?? [];
      return { items, cursor: page < pages.length ? String(page) : undefined };
    },
  };
}

function ingest(adapter: SourceAdapter) {
  return env.asService(() => runIngestion(rpcClient(env.db), adapter, "test:ingestion", { days: 30, pages: 3 }));
}

async function runRow(id: string) {
  const { rows } = await env.db.query<Record<string, unknown>>(`
    select r.*, (select row_to_json(s) from (select name from sources where id = r.source_id) s) as source
    from ingestion_runs r where id = $1`, [id]);
  return runView.parse({ ...rows[0], started_at: new Date(rows[0].started_at as Date).toISOString(),
    completed_at: new Date(rows[0].completed_at as Date).toISOString() });
}

async function story(url: string) {
  const { rows } = await env.db.query<{ id: string; title: string; audience: string | null; excluded_reason: string | null }>(
    "select id, title, audience, excluded_reason from stories where canonical_url = $1", [url]);
  return rows[0];
}

// Live examples Crossref typed as journal-article.
const journal = { type: "journal-article", ISSN: ["0022-3514"], published: { "date-parts": [[2026, 11, 20]] } };
const supplement = {
  ...journal, DOI: "10.1037/pspp0000560.supp",
  title: ["Supplemental Material for Reciprocal Effects Between Loneliness and Self-Esteem Across Adulthood"],
};
const relatedSupplement = {
  ...journal, DOI: "10.1037/pspp0000561.supp",
  title: ["Supplemental Material for Reciprocal Effects Between Loneliness and Social Support"],
  relation: { "is-supplement-to": [{ "id-type": "doi", id: "10.1037/pspp0000561", "asserted-by": "subject" }] },
};
const award = { ...journal, ISSN: ["0010-0277"], DOI: "10.1016/j.cognition.2026.106400", title: ["Cognition outstanding reviewer awards - 2026"] };
const clinical = {
  ...journal, ISSN: ["0010-0277"], DOI: "10.1016/j.cognition.2026.106401",
  title: ["The Building Blocks of Cooperation in Schizophrenia: Evidence from Joint Action"],
  abstract: "<jats:p>People with schizophrenia and matched healthy controls completed a joint action task.</jats:p>",
};
const youth = {
  ...journal, ISSN: ["0010-0277"], DOI: "10.1016/j.cognition.2026.106402",
  title: ["Developmental Changes in the Precision of Children's Representations of Number"],
};
const corrected = {
  ...journal, ISSN: ["1528-3542"], DOI: "10.1037/emo0001234", title: ["Reading micro expressions in conversation"],
  abstract: "<jats:p>Listeners judged feelings from faces with modest accuracy in everyday conversation.</jats:p>",
};
const correction = {
  ...journal, ISSN: ["1528-3542"], DOI: "10.1037/emo0001300", title: ["Correction to Rao et al. (2026)"],
  "update-to": [{ DOI: "10.1037/EMO0001234", type: "correction", label: "Correction", updated: { "date-parts": [[2026, 12, 1]] } }],
};
const untrackedCorrection = {
  ...journal, ISSN: ["1528-3542"], DOI: "10.1037/emo0001301", title: ["Correction to “A paper this workspace never saved”"],
  "update-to": [{ DOI: "10.1037/emo0000999", type: "correction" }],
};

test("screening skips the award and supplements, labels clinical and youth studies, and records a correction notice", async () => {
  const outcome = await ingest(serving(crossref, [supplement, relatedSupplement, award, correction, clinical, youth, corrected]));
  if (outcome.status === "busy") throw new Error("The feed should not be busy");
  assert.equal(outcome.status, "completed");
  assert.deepEqual({ created: outcome.created, filtered: outcome.filtered, invalid: outcome.invalid, save_failed: outcome.save_failed, noticed: outcome.noticed },
    { created: 3, filtered: 3, invalid: 0, save_failed: 0, noticed: 1 });

  const run = await runRow(outcome.id);
  assert.equal(run.execution_status, "completed");
  assert.deepEqual(run.errors, []);
  assert.deepEqual(run.filter_reasons, { supplement: 2, award_or_announcement: 1 });
  assert.deepEqual([run.records_collected, run.records_created, run.records_filtered, run.records_invalid, run.records_save_failed, run.records_rejected, run.records_noticed],
    [7, 3, 3, 0, 0, 0, 1]);

  for (const skipped of [supplement, relatedSupplement, award, correction]) {
    assert.equal(await story(`https://doi.org/${skipped.DOI}`), undefined, skipped.title[0]);
  }
  assert.equal((await story("https://doi.org/10.1016/j.cognition.2026.106401")).audience, "clinical");
  const child = await story("https://doi.org/10.1016/j.cognition.2026.106402");
  assert.equal(child.audience, "youth");
  assert.equal(child.excluded_reason, null, "Child-development research stays accessible");

  const original = await story("https://doi.org/10.1037/emo0001234");
  assert.deepEqual([original.audience, original.excluded_reason], ["general", null]);
  const { rows: notices } = await env.db.query("select story_id, kind, notice_url, notice_title from story_notices");
  assert.deepEqual(notices, [{
    story_id: original.id, kind: "correction", notice_url: "https://doi.org/10.1037/emo0001300", notice_title: "Correction to Rao et al. (2026)",
  }]);

  // Seeing the same notice again neither duplicates it nor fails the run.
  const repeat = await ingest(serving(crossref, [correction, untrackedCorrection]));
  assert.equal(repeat.status, "completed");
  assert.equal((await runRow((repeat as { id: string }).id)).filter_reasons.correction_untracked, 1);
  assert.equal((await env.db.query("select 1 from story_notices")).rows.length, 1);

  // Members can read notices; people without a membership cannot.
  assert.equal((await env.asUser(env.member, () => env.db.query("select id from story_notices"))).rows.length, 1);
  assert.equal((await env.asUser(env.nonMember, () => env.db.query("select id from story_notices"))).rows.length, 0);
});

test("an all-filtered run finishes completed with its counts, and the record is not a failure", async () => {
  const outcome = await ingest(serving(crossref, [supplement, award], [relatedSupplement, untrackedCorrection]));
  assert.equal(outcome.status, "completed");
  const run = await runRow((outcome as { id: string }).id);
  assert.equal(run.execution_status, "completed");
  assert.deepEqual(run.errors, []);
  assert.deepEqual([run.records_collected, run.records_created, run.records_filtered, run.records_invalid, run.records_save_failed, run.records_rejected],
    [4, 0, 4, 0, 0, 0]);
  assert.deepEqual(run.filter_reasons, { supplement: 2, award_or_announcement: 1, correction_untracked: 1 });
  const { rows } = await env.db.query<{ metadata: Record<string, unknown> }>(
    "select metadata from audit_logs where action = 'ingestion.completed' and resource_id = $1", [run.id]);
  assert.deepEqual(rows[0].metadata, { filtered: 4, invalid: 0, save_failed: 0, noticed: 0 });
});

test("an invalid record still makes the run partial, and filtered records are reported apart from it", async () => {
  const fresh = { ...journal, ISSN: ["0956-7976"], DOI: "10.1177/09567976261234567", title: ["Faces we trust at a glance"] };
  const outcome = await ingest(serving(crossref, [{ DOI: "invalid", title: ["Broken"], type: "journal-article" }, supplement, fresh]));
  assert.equal(outcome.status, "partial");
  const run = await runRow((outcome as { id: string }).id);
  assert.deepEqual([run.records_collected, run.records_created, run.records_filtered, run.records_invalid, run.records_save_failed, run.records_rejected],
    [3, 1, 1, 1, 0, 1]);
  assert.deepEqual(run.errors, ["1 record(s) could not be read: missing fields or failed validation."]);
});

test("PubMed articles without a DOI are filtered, and a retraction notice on a kept article is recorded", async () => {
  const article = (pmid: string, extra = "", doi = `<ELocationID EIdType="doi" ValidYN="Y">10.1037/emo00${pmid.slice(-4)}</ELocationID>`) =>
    `<MedlineCitation><PMID Version="1">${pmid}</PMID><Article><Journal><Title>Emotion</Title></Journal>
    <ArticleTitle>Gaze cues in group conversation ${pmid}</ArticleTitle>${doi}
    <Abstract><AbstractText>Adults followed gaze more often when a speaker paused mid-sentence.</AbstractText></Abstract>
    <PublicationTypeList><PublicationType>Journal Article</PublicationType></PublicationTypeList></Article>${extra}</MedlineCitation>`;
  const { parsePubmedArticle } = await import("../src/lib/ingestion/pubmed");
  const retracted = parsePubmedArticle(article("41000001",
    `<CommentsCorrectionsList><CommentsCorrections RefType="RetractionIn"><RefSource>Emotion. 2026.</RefSource><PMID Version="1">41000099</PMID></CommentsCorrections></CommentsCorrectionsList>`));
  const noDoi = parsePubmedArticle(article("41000002", "", ""));
  const outcome = await ingest(serving(pubmed, [retracted, noDoi]));
  assert.equal(outcome.status, "completed");
  const run = await runRow((outcome as { id: string }).id);
  assert.deepEqual(run.filter_reasons, { missing_doi: 1 });
  const { rows } = await env.db.query<{ kind: string; notice_url: string; title: string }>(`
    select n.kind, n.notice_url, s.title from story_notices n join stories s on s.id = n.story_id where n.kind = 'retraction'`);
  assert.deepEqual(rows, [{ kind: "retraction", notice_url: "https://pubmed.ncbi.nlm.nih.gov/41000099/", title: "Gaze cues in group conversation 41000001" }]);
});

test("legacy run reports keep working and classification writes never delete", async () => {
  await env.asService(async () => {
    const { rows: [run] } = await env.db.query<{ id: string }>("select public.start_source_ingestion('PubMed', 'test:legacy') as id");
    await env.db.query("select public.finish_source_ingestion($1, 'test:legacy', 'partial', 3, 2, 1, '[\"skipped\"]')", [run.id]);
    const { rows } = await env.db.query("select records_rejected, records_invalid, records_save_failed, records_filtered, filter_reasons from ingestion_runs where id = $1", [run.id]);
    assert.deepEqual(rows, [{ records_rejected: 1, records_invalid: null, records_save_failed: null, records_filtered: 0, filter_reasons: {} }]);

    const target = await story("https://doi.org/10.1016/j.cognition.2026.106402");
    const classify = (audience: string | null, reason: string | null) => env.db.query<{ changed: boolean }>(
      "select public.set_story_classification($1, $2, $3, 'test:script') as changed", [target.id, audience, reason]);
    assert.equal((await classify("youth", "supplement")).rows[0].changed, true);
    assert.equal((await classify("youth", "supplement")).rows[0].changed, false);
    assert.deepEqual(await story("https://doi.org/10.1016/j.cognition.2026.106402"), { ...target, excluded_reason: "supplement" });
    await assert.rejects(classify("adults", null), /Invalid audience/);
    await classify("youth", null);
  });
  await assert.rejects(env.asUser(env.member, () => env.db.query(
    "select public.set_story_classification(gen_random_uuid(), 'general', null, 'test')")), /permission denied/);
});

test("the learning queue lists general papers by default and hides screened-out records", async (t) => {
  const queries: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    queries.push(new URL(input instanceof Request ? input.url : input).searchParams);
    return Response.json([]);
  });
  const client = createClient("https://db.example.test", "test-key", { auth: { persistSession: false } });
  await listStories(client, { kind: "paper", audience: "general", withCount: false });
  await listStories(client, { kind: "paper", audience: "any", withCount: false });
  await listStories(client, { kind: "paper", audience: "youth", withCount: false });
  await listStories(client, { kind: "paper", excludedOnly: true, withCount: false });
  await listStories(client, { kind: "startup", withCount: false });
  const [general, any, youthOnly, excluded, unscreened] = queries;
  assert.equal(general.get("excluded_reason"), "is.null");
  assert.equal(general.get("or"), "(audience.is.null,audience.eq.general)");
  assert.deepEqual([any.get("excluded_reason"), any.get("audience"), any.get("or")], ["is.null", null, null]);
  assert.equal(youthOnly.get("audience"), "eq.youth");
  assert.equal(excluded.get("excluded_reason"), "not.is.null");
  // With no audience option, screened-out records are still hidden; only the audience label is unfiltered.
  assert.deepEqual([unscreened.get("excluded_reason"), unscreened.get("audience")], ["is.null", null]);
  assert.match(general.get("select") ?? "", /story_notices\(kind,notice_url,notice_title,noted_at\)/);
});

test("fetching a saved paper again keeps its label and its exclusion", async () => {
  await env.asService(async () => {
    const url = "https://doi.org/10.1037/refetch0000001";
    const paper = JSON.stringify({
      canonical_url: url, title: "A paper fetched twice", summary: "Adults judged trust from faces.", domains: ["psychology"],
      source_records: [{ source_name: "Crossref", source_origin: "https://api.crossref.org", source_url: "https://api.crossref.org/works/10.1037/refetch0000001", source_title: "A paper fetched twice" }],
    });
    const meta = JSON.stringify({ doi: "10.1037/refetch0000001", authors: [], publication_type: "journal-article" });
    const savePaper = (audience: string) => env.db.query<{ result: { story_id: string; operation: string } }>(
      "select public.save_research_paper($1::jsonb, $2::jsonb, $3, 'test:refetch') as result", [paper, meta, audience]);
    const { rows: [{ result }] } = await savePaper("general");
    assert.equal(result.operation, "inserted");
    await env.db.query("select public.set_story_classification($1, 'youth', 'supplement', 'test:script')", [result.story_id]);

    await savePaper("general");
    const { rows } = await env.db.query("select audience, excluded_reason from public.stories where id = $1", [result.story_id]);
    assert.deepEqual(rows, [{ audience: "youth", excluded_reason: "supplement" }]);

    // Hidden records stay out of keyword search and the category counts.
    const found = await env.db.query("select * from public.search_ai_intelligence('fetched twice', '{}', null, null, 5, null)");
    assert.equal(found.rows.length, 0);
    await env.db.query("select public.set_story_classification($1, 'youth', null, 'test:script')", [result.story_id]);
    const shown = await env.db.query("select * from public.search_ai_intelligence('fetched twice', '{}', null, null, 5, null)");
    assert.equal(shown.rows.length, 1);
  });
});
