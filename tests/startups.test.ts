import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startupInput } from "../src/lib/story-schema";
import { createTestDatabase } from "./helpers/db";

const base = {
  idempotency_key: "startup-key-1",
  canonical_url: "https://example.org/launch/tiny",
  title: "Tiny launches",
  summary: "Tiny builds invoicing for plumbers.",
  domains: ["startups"],
  source_records: [{
    source_name: "Founder blog",
    source_url: "https://example.org/launch/tiny", source_title: "How we got our first customer",
  }],
};
const startup = (extra: object = {}, funding: object = { round: "bootstrapped" }) => ({
  company: "Tiny", sector: "Field services", idea: "Invoice on site", product: "Mobile invoicing",
  problem_solved: "Plumbers invoice days late", funding, ...extra,
});
const gtm = {
  first_customer: "A three-person plumbing firm in Leeds", replaced: "Paper invoice books",
  channel: "Founder cold-called trade forum members", open_questions: ["What did the first customer pay?"],
};

test("startupInput accepts and round-trips go_to_market", () => {
  const parsed = startupInput.parse({ ...base, startup: startup({ go_to_market: gtm }) });
  assert.deepEqual(parsed.startup.go_to_market, gtm);
});

test("startupInput rejects unknown go_to_market keys and accepts bootstrapped without amount", () => {
  assert.equal(startupInput.safeParse({ ...base, startup: startup({ go_to_market: { ...gtm, guess: "x" } }) }).success, false);
  const parsed = startupInput.parse({ ...base, startup: startup() });
  assert.equal(parsed.startup.funding.round, "bootstrapped");
  assert.equal(parsed.startup.funding.amount_usd, undefined);
});

let t: Awaited<ReturnType<typeof createTestDatabase>>;
before(async () => { t = await createTestDatabase(); });
after(async () => { await t.db.close(); });

test("bootstrapped startup with go_to_market saves; earliest-stage order is nulls first, then smallest raise", async () => {
  const entry = (name: string, funding: object, extra: object = {}) => ({
    canonical_url: `https://example.org/launch/${name}`, title: name, summary: `${name} summary.`, domains: ["startups"],
    source_records: [{ source_name: "P", source_origin: "https://example.org", source_url: `https://example.org/launch/${name}`, source_title: name }],
    ai_profile: { kind: "startup", startup: startup({ company: name, ...extra }, funding) },
  });
  await t.asService(async () => {
    for (const [i, e] of [
      entry("big", { round: "series_b", amount_usd: 90_000_000 }),
      entry("small", { round: "seed", amount_usd: 500_000 }),
      entry("boot", { round: "bootstrapped" }, { go_to_market: gtm }),
    ].entries()) {
      const { rows: [{ result }] } = await t.db.query<{ result: { operation: string } }>(
        "select public.upsert_ai_story($1, 'test:mcp', $2) as result", [JSON.stringify(e), `startup-save-${i}`]);
      assert.equal(result.operation, "inserted");
    }
    const { rows } = await t.db.query<{ title: string; gtm: unknown }>(
      `select title, ai_profile->'startup'->'go_to_market' as gtm from public.stories
       where intelligence_kind = 'startup' order by funding_usd asc nulls first, intelligence_date desc, id`);
    assert.deepEqual(rows.map((r) => r.title), ["boot", "small", "big"]);
    assert.deepEqual(rows[0].gtm, gtm);
  });
});
