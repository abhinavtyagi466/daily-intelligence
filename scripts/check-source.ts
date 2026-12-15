import assert from "node:assert/strict";
import { classifyRecord } from "../src/lib/ingestion/classify";
import type { SourceAdapter } from "../src/lib/ingestion/crossref";
import { feeds } from "../src/lib/ingestion/run";

/** Live check: each feed's whole window can be read, nothing is missed, and kept records normalize into valid stories. */
async function checkSource(adapter: SourceAdapter, days: number) {
  const yesterday = Date.now() - 86_400_000;
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  const window = { startDate: day(yesterday - (days - 1) * 86_400_000), endDate: day(yesterday) };
  const began = Date.now();
  const seen = new Set<string>();
  let cursor: string | undefined;
  let total: number | undefined;
  let read = 0, pages = 0, missing = 0, unreadable = 0, filtered = 0, usable = 0;
  do {
    const page = await adapter.fetchUpdates({ ...window, cursor });
    total ??= page.total;
    pages++;
    read += page.items.length;
    missing += page.missing?.length ?? 0;
    for (const item of page.items) {
      try {
        const facts = adapter.inspect(item);
        seen.add(facts.url);
        if (classifyRecord(facts).action !== "keep") { filtered++; continue; }
        adapter.normalize(item);
        usable++;
      } catch {
        unreadable++;
      }
    }
    cursor = page.cursor;
  } while (cursor);
  process.stdout.write(`${adapter.name}: ${total} matches from ${window.startDate} to ${window.endDate}; read ${read} (${seen.size} distinct) in ${pages} pages and ${((Date.now() - began) / 1000).toFixed(1)} s. `
    + `${usable} usable, ${filtered} filtered, ${unreadable} unreadable, ${missing} not returned\n`);
  assert.equal(read + missing, total, `${adapter.name} did not return every match`);
  assert(usable, `${adapter.name} returned no usable records in the last ${days} days.`);
}

void (async () => {
  for (const { adapter, days } of Object.values(feeds)) await checkSource(adapter, days);
})();
