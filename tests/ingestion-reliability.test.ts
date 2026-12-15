import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import type { SourceAdapter } from "../src/lib/ingestion/crossref";
import { crossref } from "../src/lib/ingestion/crossref";
import { FeedError, fetchWithRetry } from "../src/lib/ingestion/fetch";
import { pubmed } from "../src/lib/ingestion/pubmed";
import { ingestAllFeeds, runIngestion } from "../src/lib/ingestion/run";
import { createTestDatabase, rpcClient } from "./helpers/db";

let env: Awaited<ReturnType<typeof createTestDatabase>>;
before(async () => { env = await createTestDatabase(); });
after(() => env.db.close());
beforeEach(async () => { await env.db.exec("delete from ingestion_runs; delete from ingestion_sweeps"); });

const record = (n: number) => ({
  type: "journal-article", ISSN: ["0010-0277"], DOI: `10.5555/reliability.${n}`, title: [`Judging faces in everyday settings ${n}`],
  abstract: "<jats:p>Adults judged faces with modest accuracy in everyday settings.</jats:p>",
});

/** A feed of numbered pages. The cursor is the page number, as a real feed's position would be. */
function paged(pages: unknown[][], { query = "fixture", failAt }: { query?: string; failAt?: () => number | undefined } = {}) {
  const read: number[] = [];
  const adapter: SourceAdapter = {
    name: "Crossref", query: () => query, inspect: crossref.inspect, normalize: crossref.normalize,
    async fetchUpdates({ cursor = "0" }) {
      const page = Number(cursor);
      if (failAt?.() === page) throw new FeedError("Crossref returned HTTP 503 after several attempts");
      read.push(page);
      return { items: pages[page], total: pages.flat().length, cursor: page + 1 < pages.length ? String(page + 1) : undefined };
    },
  };
  return { adapter, read };
}

const ingest = (adapter: SourceAdapter, options: { maxPages?: number; broken?: string[] } = {}) => env.asService(() =>
  runIngestion(rpcClient(env.db, options.broken), adapter, "test:reliability", { days: 30, maxPages: options.maxPages }));
type Run = { id: string; execution_status: string; completed_at: Date | null; errors: string[]; records_collected: number; records_created: number; pages_read: number; error_detail: unknown[] };
const runs = async () => (await env.db.query<Run>("select * from ingestion_runs order by started_at")).rows;
type Sweep = { cursor: string | null; matches_read: number; matches_total: number | null; stalled_runs: number; completed_at: Date | null; superseded: boolean; window: string };
const sweeps = async () => (await env.db.query<Sweep>(`select *, window_start - (now() at time zone 'UTC')::date || '..' ||
  (window_end - (now() at time zone 'UTC')::date) as window from ingestion_sweeps order by started_at`)).rows;

test("December outage: when the result cannot be recorded, the run is closed at once with its real counts", async () => {
  const { adapter } = paged([[record(1), record(2)]]);
  const outcome = await ingest(adapter, { broken: ["finish_source_ingestion"] });
  assert.equal(outcome.status, "partial");
  const [run] = await runs();
  assert.equal(run.execution_status, "partial");
  assert.ok(run.completed_at, "The run must not stay running");
  assert.deepEqual([run.records_collected, run.records_created], [2, 2]);
  assert.deepEqual(run.errors, ["Could not record the result of the run."]);

  // The feed is usable again immediately, not after a timeout.
  assert.equal((await ingest(paged([[record(3)]]).adapter)).status, "completed");
});

test("December outage: the same failure before anything is saved closes the run as failed", async () => {
  const outcome = await ingest(paged([[record(4)]]).adapter, { broken: ["save_research_paper", "report_ingestion_progress", "finish_source_ingestion"] });
  assert.equal(outcome.status, "failed");
  const [run] = await runs();
  assert.equal(run.execution_status, "failed");
  assert.deepEqual(run.errors, ["Could not record ingestion progress."]);
});

test("a database without the new migration is refused before a run is started", async () => {
  await assert.rejects(ingest(paged([[record(5)]]).adapter, { broken: ["begin_source_ingestion"] }), /Apply migration 20261216000100/);
  assert.equal((await runs()).length, 0);
});

test("one feed failing never stops another", async (t) => {
  for (const [name, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test", SUPABASE_SECRET_KEY: "test" })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  t.mock.method(console, "error", () => {});
  const finished: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.crossref.org") return Response.json({ message: { items: [], "total-results": 0 } });
    if (url.hostname !== "db.example.test") throw new Error("PubMed should not be reached");
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.pathname.endsWith("/begin_source_ingestion")) {
      if (body.p_source === "PubMed") return Response.json({ code: "XX000", message: "broken" }, { status: 500 });
      return Response.json({ run_id: "00000000-0000-4000-8000-000000000001", window_start: "2026-01-01", window_end: "2026-01-02", cursor: null, matches_read: 0, stalled_runs: 0 });
    }
    if (url.pathname.endsWith("/finish_source_ingestion")) finished.push(body.p_status);
    return Response.json(true);
  });
  const outcomes = await ingestAllFeeds("test:independent");
  assert.deepEqual(outcomes.map(({ source, status }) => [source, status]), [["PubMed", "unavailable"], ["Crossref", "completed"]]);
  assert.deepEqual(finished, ["completed"]);
});

test("a window larger than one run is read to the end across runs, without gaps or repeats", async () => {
  const { adapter, read } = paged([[record(10), record(11)], [record(12), record(13)], [record(14)]]);
  const first = await ingest(adapter, { maxPages: 1 });
  assert.deepEqual([first.status, "more" in first && first.more], ["completed", true]);
  let [sweep] = await sweeps();
  assert.deepEqual([sweep.cursor, sweep.matches_read, sweep.matches_total, sweep.completed_at], ["1", 2, 5, null]);
  const second = await ingest(adapter);
  assert.equal("more" in second && second.more, false);
  assert.deepEqual(read, [0, 1, 2]);
  [sweep] = await sweeps();
  assert.deepEqual([sweep.matches_read, sweep.matches_total], [5, 5]);
  assert.ok(sweep.completed_at);
  assert.equal(sweep.window, "-30..-1", "A window only holds finished days");

  // The next window overlaps the last one by three days instead of starting over.
  await ingest(paged([[record(14)]]).adapter);
  assert.deepEqual((await sweeps()).map(({ window }) => window), ["-30..-1", "-4..-1"]);
  // A changed query is a different search, so it gets a full window of its own.
  await ingest(paged([[record(15)]], { query: "another" }).adapter);
  assert.equal((await sweeps()).at(-1)?.window, "-30..-1");
});

test("a fetch failure keeps the position, and the next run resumes from it", async () => {
  let down: number | undefined = 1;
  const { adapter, read } = paged([[record(20)], [record(21)]], { failAt: () => down });
  assert.equal((await ingest(adapter)).status, "partial");
  assert.match((await runs())[0].errors[0], /HTTP 503 .*continues from the same place/);
  assert.equal((await sweeps())[0].cursor, "1");
  down = undefined;
  assert.equal((await ingest(adapter)).status, "completed");
  assert.deepEqual(read, [0, 1]);
});

test("a page that will not save is retried by two more runs, then passed over and named", async () => {
  const { adapter, read } = paged([[record(30)], [record(31)]]);
  const broken = { broken: ["save_research_paper"], maxPages: 1 };
  for (const expected of [[null, 1], [null, 2], ["1", 0]]) {
    assert.equal((await ingest(adapter, broken)).status, "failed");
    const [sweep] = await sweeps();
    assert.deepEqual([sweep.cursor, sweep.stalled_runs], expected);
  }
  assert.deepEqual(read, [0, 0, 0]);
  assert.deepEqual((await runs())[0].error_detail, [{ record: "10.5555/reliability.30", stage: "save" }]);
});

test("a killed run expires five minutes after its last heartbeat, and a live one is left alone", async () => {
  await env.asService(async () => {
    const begin = async (source: string) => (await env.db.query<{ run: { run_id: string } | null }>(
      "select public.begin_source_ingestion($1, 'test', 'fixture', 30) as run", [source])).rows[0].run;
    const killed = await begin("PubMed");
    await env.db.query("update ingestion_runs set started_at = now() - interval '40 minutes', heartbeat_at = now() - interval '4 minutes' where id = $1", [killed!.run_id]);
    assert.equal(await begin("PubMed"), null, "A recent heartbeat means the run is alive, however long ago it started");
    await env.db.query("update ingestion_runs set heartbeat_at = now() - interval '6 minutes' where id = $1", [killed!.run_id]);
    assert.ok(await begin("Crossref"), "Another feed starting also clears it");
    const { rows } = await env.db.query<{ execution_status: string; errors: string[] }>("select execution_status, errors from ingestion_runs where id = $1", [killed!.run_id]);
    assert.deepEqual(rows, [{ execution_status: "failed", errors: ["Run expired before reporting completion."] }]);
    // The expired process finds out it lost its place and must stop.
    const { rows: [late] } = await env.db.query<{ ok: boolean }>(
      "select public.report_ingestion_progress($1, true, null, 1, 1, 1, 1, 0, 0, '{}', 0, 0, 0, '[]') as ok", [killed!.run_id]);
    assert.equal(late.ok, false);
  });
});

test("sweeps are readable by members only and writable by the server only", async () => {
  await ingest(paged([[record(40)]]).adapter);
  const read = () => env.db.query("select id from ingestion_sweeps");
  assert.equal((await env.asUser(env.member, read)).rows.length, 1);
  assert.equal((await env.asUser(env.nonMember, read)).rows.length, 0);
  await assert.rejects(env.asUser(env.member, () => env.db.query("update ingestion_sweeps set cursor = 'x'")), /permission denied/);
  await assert.rejects(env.asUser(env.member, () => env.db.query("select public.expire_stale_ingestion_runs()")), /permission denied/);
});

test("the migration can be rolled back and applied again", async () => {
  const name = "20261216000100_ingestion_reliability.sql";
  await env.db.exec(await readFile(`supabase/rollback/${name}`, "utf8"));
  assert.equal((await env.db.query("select 1 from information_schema.columns where table_name = 'ingestion_runs' and column_name = 'heartbeat_at'")).rows.length, 0);
  await env.db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
  assert.equal((await ingest(paged([[record(50)]]).adapter)).status, "completed");
});

test("requests back off on 429 and 5xx, obey the deadline, and never leak the URL", async (t) => {
  const url = new URL("https://feed.example.test/?api_key=secret");
  const answers = [429, 503, 200];
  let calls = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: answers[calls++] ?? 500 }));
  assert.equal((await fetchWithRetry(url, "Feed", { baseDelay: 1 })).status, 200);
  assert.equal(calls, 3);
  await assert.rejects(fetchWithRetry(url, "Feed", { baseDelay: 1 }), (error: Error) =>
    error instanceof FeedError && error.message === "Feed returned HTTP 500 after several attempts");
  assert.equal(calls, 7);
  await assert.rejects(fetchWithRetry(url, "Feed", { deadline: Date.now() + 50 }), FeedError);
  assert.equal(calls, 8, "No retry starts past the deadline");
  mock.mock.mockImplementation(async () => new Response(null, { status: 429, headers: { "Retry-After": "120" } }));
  await assert.rejects(fetchWithRetry(url, "Feed"), /asked to retry later/);
  mock.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(fetchWithRetry(url, "Feed"), /HTTP 404/);
});

test("PubMed continues after the last ID read and reports articles it listed but did not return", async (t) => {
  const ids = Array.from({ length: 120 }, (_, index) => String(40_000_000 + index));
  const article = (id: string) => `<PubmedArticle><MedlineCitation><PMID Version="1">${id}</PMID></MedlineCitation></PubmedArticle>`;
  let listed = [...ids].reverse();
  let withheld = "";
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    if (input.pathname.endsWith("esearch.fcgi")) return Response.json({ esearchresult: { count: String(listed.length), idlist: listed } });
    return new Response(input.searchParams.get("id")!.split(",").filter((id) => id !== withheld).map(article).join(""));
  });
  const window = { startDate: "2026-01-01", endDate: "2026-01-30" };
  const read: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await pubmed.fetchUpdates({ ...window, cursor });
    read.push(...page.items.map((item) => (item as { pmid: string }).pmid));
    assert.equal(page.total, listed.length);
    cursor = page.cursor;
    // A record disappearing from the part already read must not shift the next page.
    if (++pages === 1) listed = listed.filter((id) => id !== ids[0]);
  } while (cursor);
  assert.deepEqual(read, ids);
  withheld = ids[5];
  listed = [...ids];
  assert.deepEqual((await pubmed.fetchUpdates(window)).missing, [ids[5]]);
});

test("Crossref reads whole days in slices, shortening a slice that is too full", async (t) => {
  // 60 records on each of 10 days; a 7-day slice holds 420, above the 200 one request returns.
  const slices: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    const filter = input.searchParams.get("filter") ?? "";
    const [from, until] = ["from-created-date", "until-created-date"].map((name) => Date.parse(new RegExp(`${name}:([\\d-]+)`).exec(filter)![1]));
    const total = ((until - from) / 86_400_000 + 1) * 60;
    const rows = Number(input.searchParams.get("rows"));
    if (rows && total <= rows) slices.push(`${new Date(from).toISOString().slice(8, 10)}-${new Date(until).toISOString().slice(8, 10)}`);
    return Response.json({ message: { items: Array(Math.min(rows, total)).fill({}), "total-results": total } });
  });
  let cursor: string | undefined;
  let read = 0;
  let total: number | undefined;
  do {
    const page = await crossref.fetchUpdates({ startDate: "2026-01-01", endDate: "2026-01-10", cursor });
    total ??= page.total;
    read += page.items.length;
    cursor = page.cursor;
  } while (cursor);
  assert.deepEqual([read, total], [600, 600]);
  assert.deepEqual(slices, ["01-03", "04-06", "07-09", "10-10"]);
});
