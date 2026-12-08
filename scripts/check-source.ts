import assert from "node:assert/strict";
import type { SourceAdapter } from "../src/lib/ingestion/crossref";
import { crossref } from "../src/lib/ingestion/crossref";
import { pubmed } from "../src/lib/ingestion/pubmed";

/** Live check: each feed returns records that normalize into valid stories. */
async function checkSource(adapter: SourceAdapter, days: number) {
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const window = { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
  const { items } = await adapter.fetchUpdates(window);
  assert(items.length, `${adapter.name} returned no records in the last ${days} days.`);
  let skipped = 0;
  for (const item of items) {
    try {
      const { story, paper } = adapter.normalize(item);
      process.stdout.write(`${adapter.name.padEnd(8)} ${story.domains[0].padEnd(12)} ${paper.doi}  ${story.title.slice(0, 90)}\n`);
    } catch {
      skipped++;
    }
  }
  process.stdout.write(`${adapter.name}: ${items.length - skipped} usable, ${skipped} skipped (no DOI or invalid)\n\n`);
}

void (async () => {
  await checkSource(pubmed, 30);
  await checkSource(crossref, 60);
})();
