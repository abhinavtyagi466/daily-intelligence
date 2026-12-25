import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { listDueStories } from "../src/lib/learning";
import { listStories } from "../src/lib/stories";

function readClient() {
  const calls: Array<unknown[]> = [];
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    is: () => chain,
    order(field: string, options?: { ascending?: boolean }) {
      calls.push(["order", field, options?.ascending ?? true]);
      return chain;
    },
    range(start: number, end: number) {
      calls.push(["range", start, end]);
      return Promise.resolve({ data: [], count: 25, error: null });
    },
  };
  const client = { from: () => chain } as unknown as SupabaseClient;
  return { calls, client };
}

test("oldest feed ordering applies before the page range and retains deterministic ties", async () => {
  const { calls, client } = readClient();
  assert.equal((await listStories(client, { sort: "oldest", page: 2, size: 12 })).count, 25);
  assert.deepEqual(calls, [["order", "intelligence_date", true], ["order", "id", true], ["range", 12, 23]]);
});

test("funding sort still puts the largest raises first with newest first on ties", async () => {
  const { calls, client } = readClient();
  await listStories(client, { sort: "funding" });
  assert.deepEqual(calls.slice(0, 2), [["order", "funding_usd", false], ["order", "intelligence_date", false]]);
});

test("due cognition stories honor oldest-first pagination", async () => {
  const { calls, client } = readClient();
  await listDueStories(client, { dueIds: ["fictional-id"], sort: "oldest", page: 3, size: 12 });
  assert.deepEqual(calls, [["order", "intelligence_date", true], ["order", "id", true], ["range", 24, 35]]);
});
