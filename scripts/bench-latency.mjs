// Sequential latency benchmark for one deployment, plus a side-by-side compare of two saved runs.
// Plain Node 20+, no dependencies. Secrets come from env vars only and are never printed or saved.
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const HELP = `Usage:
  node scripts/bench-latency.mjs --url <base-url> --label <name> [options]
  node scripts/bench-latency.mjs --compare a.json b.json

Options:
  --url <url>            Base URL (or BENCH_URL env var)
  --label <name>         Name for this run, e.g. iad1 or syd1
  --runs <n>             Warm requests per target after one discarded warm-up (default 20)
  --cold <n>             Also take n cold-start samples (default 0 = off)
  --idle-minutes <m>     Idle minutes before each cold sample (default 15; used with --cold)
  --timeout <seconds>    Per-request timeout (default 30)
  --json <file>          Save results (no secrets) to a JSON file
  --compare <a> <b>      Compare two saved runs; prints p50 and p95 difference
  --help                 Show this text

Environment (never pass secrets as flags; they are never printed or saved):
  BENCH_COOKIE           Owner session cookie header value, e.g. "sb-xxx-auth-token=..."
  BENCH_MCP_TOKEN        Bearer token for /api/mcp
  Groups without a credential are skipped. With neither, /login is measured.

Statistics: percentiles use the nearest-rank method on sorted samples
(rank = ceil(p/100 * n)). Requests are strictly one at a time.

Worked example (current site vs. a preview deployment in syd1, same database):
  BENCH_COOKIE='...' BENCH_MCP_TOKEN='...' \\
    node scripts/bench-latency.mjs --url https://prod.example.com --label iad1 --json iad1.json
  BENCH_COOKIE='...' BENCH_MCP_TOKEN='...' \\
    node scripts/bench-latency.mjs --url https://preview.example.vercel.app --label syd1 --json syd1.json
  node scripts/bench-latency.mjs --compare iad1.json syd1.json

Exit codes: 0 ok, 1 measurement failed (bad status, redirect to /login, timeout), 2 usage error.`;

/** Nearest-rank percentile of a numeric array (p in 0..100). */
export function percentile(values, p) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

export function summarize(values) {
  if (!values.length) return null;
  return { p50: percentile(values, 50), p95: percentile(values, 95), min: Math.min(...values), max: Math.max(...values) };
}

/** x-vercel-id looks like "bom1::iad1::abc-123"; returns edge, function region and id. */
export function parseVercelId(value) {
  if (!value) return null;
  const parts = value.split("::");
  if (parts.length >= 3) return { edge: parts[0], fn: parts[1], id: parts.slice(2).join("::") };
  if (parts.length === 2) return { edge: parts[0], fn: parts[0], id: parts[1] };
  return { edge: "?", fn: "?", id: value };
}

export function buildTargets(baseUrl, env) {
  const base = new URL(baseUrl);
  const cookie = env.BENCH_COOKIE;
  const token = env.BENCH_MCP_TOKEN;
  const targets = [];
  const skipped = [];
  if (cookie) {
    for (const path of ["/", "/?view=patterns", "/?view=cognition"]) {
      targets.push({ name: `page ${path}`, signedIn: true, url: new URL(path, base), init: { headers: { Cookie: cookie } } });
    }
  } else skipped.push("dashboard pages: BENCH_COOKIE not set");
  if (token) {
    targets.push({
      name: "mcp get_system_status", signedIn: false, mcp: true, url: new URL("/api/mcp", base),
      init: {
        method: "POST",
        headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_system_status", arguments: {} } }),
      },
    });
  } else skipped.push("MCP read: BENCH_MCP_TOKEN not set");
  if (!cookie && !token) targets.push({ name: "page /login", signedIn: false, url: new URL("/login", base), init: {} });
  return { targets, skipped };
}

/** One request: returns ttfb and total in ms, status, and the x-vercel-id header. Throws on timeout or bad response. */
export async function measureOnce(target, timeoutMs) {
  const start = performance.now();
  const res = await fetch(target.url, { ...target.init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  const ttfb = performance.now() - start;
  const body = await res.text();
  const total = performance.now() - start;
  const location = res.headers.get("location") ?? "";
  const vercelId = res.headers.get("x-vercel-id");
  if (target.signedIn && (res.status >= 300 && res.status < 400 && /\/login/.test(location))) {
    throw new Error(`${target.name}: redirected to /login (status ${res.status}); the session cookie is wrong or expired`);
  }
  if (res.status !== 200) throw new Error(`${target.name}: expected status 200, got ${res.status}`);
  if (target.mcp && /"isError"\s*:\s*true/.test(body)) throw new Error(`${target.name}: MCP tool returned an error`);
  return { ttfb, total, status: res.status, vercelId };
}

async function benchTarget(target, runs, timeoutMs) {
  await measureOnce(target, timeoutMs); // warm-up, discarded
  const samples = [];
  for (let i = 0; i < runs; i += 1) samples.push(await measureOnce(target, timeoutMs));
  return samples;
}

const statsOf = (samples) => ({ ttfb: summarize(samples.map((s) => s.ttfb)), total: summarize(samples.map((s) => s.total)) });
const round = (n) => Math.round(n * 10) / 10;
const fmt = (n) => (n == null || Number.isNaN(n) ? "-" : round(n).toFixed(1));

export function renderTable(run) {
  const lines = [`Label: ${run.label}  URL: ${run.url}  At: ${run.timestamp}`];
  const r = run.regions;
  lines.push(r ? `Served by: edge ${r.edge}, function ${r.function} (x-vercel-id ${r.edge}::${r.function}::${r.id})` : "Served by: no x-vercel-id header (not a Vercel deployment?)");
  for (const s of run.skipped) lines.push(`Skipped: ${s}`);
  const head = ["request", "metric", "n", "status", "p50", "p95", "min", "max"];
  const rows = [head];
  for (const res of run.results) {
    for (const m of ["ttfb", "total"]) rows.push([res.name, m, String(res.samples.length), String(res.status), ...["p50", "p95", "min", "max"].map((k) => fmt(res.stats[m][k]))]);
    if (res.cold) for (const m of ["ttfb", "total"]) rows.push([`${res.name} (cold)`, m, String(res.cold.samples.length), String(res.status), ...["p50", "p95", "min", "max"].map((k) => fmt(res.cold.stats[m][k]))]);
  }
  const widths = head.map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  lines.push("Times in ms; percentiles are nearest-rank.");
  for (const row of rows) lines.push(row.map((c, i) => (i < 2 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  "));
  return lines.join("\n");
}

const diff = (a, b) => ({ ms: b - a, pct: a ? ((b - a) / a) * 100 : NaN });
const signed = (d) => `${d.ms >= 0 ? "+" : ""}${fmt(d.ms)} ms (${Number.isNaN(d.pct) ? "-" : `${d.pct >= 0 ? "+" : ""}${d.pct.toFixed(1)}%`})`;

export function renderCompare(a, b) {
  const lines = [`A: ${a.label} (${a.url})  edge/function ${a.regions?.edge ?? "?"}/${a.regions?.function ?? "?"}`, `B: ${b.label} (${b.url})  edge/function ${b.regions?.edge ?? "?"}/${b.regions?.function ?? "?"}`, `Difference is B minus A; negative means B is faster. Times in ms.`];
  const rows = [["request", "metric", `${a.label} p50`, `${b.label} p50`, "p50 diff", `${a.label} p95`, `${b.label} p95`, "p95 diff"]];
  for (const ra of a.results) {
    const rb = b.results.find((r) => r.name === ra.name);
    if (!rb) { lines.push(`Only in A: ${ra.name}`); continue; }
    for (const m of ["ttfb", "total"]) {
      const x = ra.stats[m], y = rb.stats[m];
      rows.push([ra.name, m, fmt(x.p50), fmt(y.p50), signed(diff(x.p50, y.p50)), fmt(x.p95), fmt(y.p95), signed(diff(x.p95, y.p95))]);
    }
  }
  for (const rb of b.results) if (!a.results.some((r) => r.name === rb.name)) lines.push(`Only in B: ${rb.name}`);
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  for (const row of rows) lines.push(row.map((c, i) => (i < 2 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  "));
  return lines.join("\n");
}

function parseArgs(argv) {
  const opts = { runs: 20, cold: 0, idleMinutes: 15, timeout: 30 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`); return argv[++i]; };
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--url") opts.url = next();
    else if (arg === "--label") opts.label = next();
    else if (arg === "--runs") opts.runs = Number(next());
    else if (arg === "--cold") opts.cold = Number(next());
    else if (arg === "--idle-minutes") opts.idleMinutes = Number(next());
    else if (arg === "--timeout") opts.timeout = Number(next());
    else if (arg === "--json") opts.json = next();
    else if (arg === "--compare") { opts.compare = [next(), next()]; }
    else throw new Error(`Unknown option ${arg}`);
  }
  for (const key of ["runs", "cold", "idleMinutes", "timeout"]) if (!Number.isFinite(opts[key]) || opts[key] < 0) throw new Error(`--${key} must be a non-negative number`);
  if (opts.runs < 1) throw new Error("--runs must be at least 1");
  return opts;
}

export async function main(argv, env = process.env) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { console.error(`${error.message}\n\n${HELP}`); return 2; }
  if (opts.help) { console.log(HELP); return 0; }
  if (opts.compare) {
    try {
      const [a, b] = opts.compare.map((file) => JSON.parse(readFileSync(file, "utf8")));
      console.log(renderCompare(a, b));
      return 0;
    } catch (error) { console.error(`Could not compare: ${error.message}`); return 2; }
  }
  const url = opts.url ?? env.BENCH_URL;
  if (!url) { console.error(`Provide --url or BENCH_URL.\n\n${HELP}`); return 2; }
  let targets, skipped;
  try { ({ targets, skipped } = buildTargets(url, env)); } catch { console.error("Invalid URL."); return 2; }

  const timeoutMs = opts.timeout * 1000;
  const run = { label: opts.label ?? "unlabeled", url: new URL(url).origin, timestamp: new Date().toISOString(), regions: null, skipped, results: [] };
  const noteRegion = (id) => { const p = parseVercelId(id); if (p && !run.regions) run.regions = { edge: p.edge, function: p.fn, id: p.id }; };
  const entries = new Map();
  try {
    for (const target of targets) {
      const samples = await benchTarget(target, opts.runs, timeoutMs);
      samples.forEach((s) => noteRegion(s.vercelId));
      const entry = { name: target.name, path: target.url.pathname + target.url.search, status: samples[0].status, stats: statsOf(samples), samples: samples.map(({ ttfb, total, status }) => ({ ttfb: round(ttfb), total: round(total), status })) };
      entries.set(target.name, entry);
      run.results.push(entry);
    }
    for (let i = 0; i < opts.cold; i += 1) {
      console.error(`Cold sample ${i + 1}/${opts.cold}: idling ${opts.idleMinutes} minutes...`);
      await delay(opts.idleMinutes * 60_000);
      for (const target of targets) {
        const s = await measureOnce(target, timeoutMs);
        noteRegion(s.vercelId);
        const entry = entries.get(target.name);
        entry.cold ??= { idleMinutes: opts.idleMinutes, samples: [] };
        entry.cold.samples.push({ ttfb: round(s.ttfb), total: round(s.total), status: s.status });
        entry.cold.stats = statsOf(entry.cold.samples);
      }
    }
  } catch (error) {
    console.error(`FAILED: ${error.name === "TimeoutError" ? `request timed out after ${opts.timeout}s` : error.message}`);
    return 1;
  }
  console.log(renderTable(run));
  if (opts.json) writeFileSync(opts.json, `${JSON.stringify(run, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
