import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { GET } from "../src/app/api/cron/ingest/[feed]/route";
import { feedAlerts, getFeedHealth, type FeedHealth } from "../src/lib/ingestion/health";
import { feeds } from "../src/lib/ingestion/run";

const now = Date.parse("2026-12-16T03:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const feed = (extra: Partial<FeedHealth>): FeedHealth => ({
  source: "PubMed", last_run: { status: "completed", started_at: ago(60), heartbeat_at: ago(59) }, last_fetch: ago(59), window: null, ...extra,
});

test("alerts name stuck, failed and overdue feeds and stay quiet for healthy ones", () => {
  const kinds = (extra: Partial<FeedHealth>) => feedAlerts([feed(extra)], now).map(({ kind }) => kind);
  const running = (started: number, heartbeat: number | null) =>
    ({ last_run: { status: "running" as const, started_at: ago(started), heartbeat_at: heartbeat === null ? null : ago(heartbeat) } });
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds(running(31, null)), ["stuck"]);
  assert.deepEqual(kinds(running(31, 31)), ["stuck"]);
  assert.deepEqual(kinds(running(45, 2)), [], "Still making progress");
  assert.deepEqual(kinds(running(29, null)), []);
  assert.deepEqual(kinds({ last_run: { status: "failed", started_at: ago(5), heartbeat_at: ago(5) } }), ["failed"]);
  assert.deepEqual(kinds({ last_fetch: ago(37 * 60) }), ["overdue"]);
  assert.deepEqual(kinds({ last_run: null, last_fetch: null }), ["overdue"]);
});

test("feed health on a database without the migration is a setup alert, not a crash", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.endsWith("/sources")) return Response.json([{ id: "00000000-0000-4000-8000-000000000001", name: "PubMed", last_successful_fetch: null }]);
    return Response.json({ code: pathname.endsWith("/ingestion_runs") ? "42703" : "PGRST205", message: "missing" }, { status: 400 });
  });
  const health = await getFeedHealth(createClient("https://db.example.test", "test-key", { auth: { persistSession: false } }));
  assert.deepEqual(health.alerts.map(({ kind }) => kind), ["setup"]);
});

test("the scheduled endpoint needs its secret, and every feed is on the schedule", async (t) => {
  const previous = process.env.CRON_SECRET;
  t.after(() => { if (previous === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previous; });
  const fetched = t.mock.method(globalThis, "fetch", async () => { throw new Error("No request may be made"); });
  const call = (name: string, authorization?: string) => GET(
    new Request(`https://app.example.test/api/cron/ingest/${name}`, { headers: authorization ? { Authorization: authorization } : {} }),
    { params: Promise.resolve({ feed: name }) },
  ).then(({ status }) => status);
  const secret = "s".repeat(32);
  delete process.env.CRON_SECRET;
  assert.equal(await call("pubmed", "Bearer undefined"), 503);
  process.env.CRON_SECRET = "short";
  assert.equal(await call("pubmed", "Bearer short"), 503);
  process.env.CRON_SECRET = secret;
  assert.equal(await call("pubmed"), 401);
  assert.equal(await call("pubmed", `Bearer ${secret}x`), 401);
  assert.equal(await call("toString", `Bearer ${secret}`), 404);
  assert.equal(fetched.mock.callCount(), 0);

  const { crons } = JSON.parse(await readFile("vercel.json", "utf8")) as { crons: { path: string }[] };
  assert.deepEqual(crons.map(({ path }) => path).sort(), Object.keys(feeds).map((name) => `/api/cron/ingest/${name}`).sort());
});

test("a scheduled run records one feed and reports a failure as an error", async (t) => {
  const env = { CRON_SECRET: "s".repeat(32), NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test", SUPABASE_SECRET_KEY: "test" };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  t.mock.method(console, "error", () => {});
  let healthy = true;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.crossref.org") return Response.json({ message: { items: [], "total-results": 0 } });
    if (url.pathname.endsWith("/begin_source_ingestion")) {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual([body.p_source, body.p_actor], ["Crossref", "cron:daily"]);
      if (!healthy) return Response.json({ code: "PGRST202", message: "missing" }, { status: 404 });
      return Response.json({ run_id: "00000000-0000-4000-8000-000000000001", window_start: "2026-01-01", window_end: "2026-01-02", cursor: null, matches_read: 0, stalled_runs: 0 });
    }
    return Response.json(true);
  });
  const call = () => GET(new Request("https://app.example.test/api/cron/ingest/crossref", { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }),
    { params: Promise.resolve({ feed: "crossref" }) });
  const ok = await call();
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).run.status, "completed");
  healthy = false;
  assert.equal((await call()).status, 500);
});
