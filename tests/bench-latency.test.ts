import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseVercelId, percentile, renderCompare } from "../scripts/bench-latency.mjs";

const SECRET_COOKIE = "sb-secret-cookie-VALUE123";
const SECRET_TOKEN = "secret-token-VALUE456";

function run(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, ["scripts/bench-latency.mjs", ...args], { env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv }, (error, stdout, stderr) => {
      resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

async function withServer<T>(fn: (url: string) => Promise<T>) {
  const server = createServer((req, res) => {
    res.setHeader("x-vercel-id", "bom1::syd1::abc-123");
    const path = req.url ?? "";
    if (path === "/login") return void res.end("login");
    if (path.startsWith("/api/mcp")) {
      return void (req.headers.authorization === `Bearer ${SECRET_TOKEN}` ? res.end('{"result":{}}') : res.writeHead(401).end());
    }
    if (req.headers.cookie === SECRET_COOKIE) return void res.end("ok");
    res.writeHead(307, { location: "/login" }).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
}

test("percentile uses nearest rank", () => {
  const v = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(percentile(v, 50), 5);
  assert.equal(percentile(v, 95), 10);
  assert.equal(percentile(v, 0), 1);
  assert.equal(percentile([7], 95), 7);
  assert.ok(Number.isNaN(percentile([], 50)));
});

test("parses x-vercel-id", () => {
  assert.deepEqual(parseVercelId("bom1::syd1::abc-1"), { edge: "bom1", fn: "syd1", id: "abc-1" });
  assert.equal(parseVercelId(null), null);
});

test("measures, hides secrets and writes json", async () => {
  await withServer(async (url) => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    try {
      const file = join(dir, "out.json");
      const env = { BENCH_COOKIE: SECRET_COOKIE, BENCH_MCP_TOKEN: SECRET_TOKEN };
      const r = await run(["--url", url, "--label", "syd1", "--runs", "3", "--json", file], env);
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /edge bom1, function syd1/);
      assert.match(r.stdout, /mcp get_system_status/);
      const json = readFileSync(file, "utf8");
      for (const text of [r.stdout, r.stderr, json]) {
        assert.ok(!text.includes(SECRET_COOKIE) && !text.includes(SECRET_TOKEN));
      }
      const data = JSON.parse(json);
      assert.equal(data.label, "syd1");
      assert.equal(data.results.length, 4);
      assert.equal(data.results[0].samples.length, 3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

test("fails loudly when the cookie redirects to login", async () => {
  await withServer(async (url) => {
    const r = await run(["--url", url, "--runs", "2"], { BENCH_COOKIE: "wrong" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /redirected to \/login/);
  });
});

test("measures /login with no credentials and notes skips", async () => {
  await withServer(async (url) => {
    const r = await run(["--url", url, "--runs", "2"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /page \/login/);
    assert.match(r.stdout, /Skipped: dashboard pages/);
  });
});

test("compare prints differences", async () => {
  const stat = (p50: number, p95: number) => ({ p50, p95, min: 1, max: 9 });
  const mk = (label: string, p50: number) => ({ label, url: "x", results: [{ name: "page /", stats: { ttfb: stat(p50, p50 * 2), total: stat(p50, p50 * 2) } }] });
  const out = renderCompare(mk("iad1", 100), mk("syd1", 50));
  assert.match(out, /-50\.0 ms \(-50\.0%\)/);
  const dir = mkdtempSync(join(tmpdir(), "bench-"));
  try {
    writeFileSync(join(dir, "a.json"), JSON.stringify(mk("iad1", 100)));
    writeFileSync(join(dir, "b.json"), JSON.stringify(mk("syd1", 50)));
    const r = await run(["--compare", join(dir, "a.json"), join(dir, "b.json")]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /iad1 p50/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("usage errors exit 2", async () => {
  assert.equal((await run([])).code, 2);
  assert.equal((await run(["--help"])).code, 0);
});
