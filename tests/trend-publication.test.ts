import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoryInput } from "../src/lib/story-schema";
import { trendCanonicalUrl, trendPublicationError } from "../src/lib/trend-publication";

const resource = "https://desk.example.test/api/mcp";
const canonical = "https://desk.example.test/?view=trends&trendKey=inference-cost";
const first = { source_name: "First project", source_url: "https://project-one.example/benchmarks", source_title: "Benchmarks" };
const second = { source_name: "Second lab", source_url: "https://project-two.example/report", source_title: "Report" };
const story: StoryInput = {
  canonical_url: canonical, title: "Inference cost observations", summary: "Two studies examine workload-specific costs.",
  domains: ["ai-ml"], source_records: [first, second],
  ai_profile: { kind: "trend", topics: ["Inference"], why_it_matters: "Compare like-for-like workloads.", watch_next: "Reproduction on a new workload." },
};

test("a sourced trend has its own stable dashboard link", () => {
  assert.equal(trendCanonicalUrl(resource, "inference-cost"), canonical);
  assert.equal(trendPublicationError(story, resource), undefined);
  assert.equal(trendCanonicalUrl("http://localhost:3000/api/mcp", "inference-cost"), canonical.replace("https://desk.example.test", "https://localhost:3000"));
});

test("a trend cannot reuse a source URL or use a forged dashboard origin", () => {
  assert.match(trendPublicationError({ ...story, canonical_url: first.source_url }, resource) ?? "", /never reuse/);
  assert.match(trendPublicationError({ ...story, canonical_url: canonical.replace("desk.example.test", "other.example") }, resource) ?? "", /Intelligence OS link/);
  assert.match(trendPublicationError({ ...story, canonical_url: canonical + "&trendKey=other" }, resource) ?? "", /Intelligence OS link/);
  assert.equal(trendCanonicalUrl(resource, "Unsafe/Slug"), undefined);
});

test("one publisher, its subdomain, and its mirrors do not count as two references", () => {
  const sameSite = { ...second, source_url: "https://docs.project-one.example/another" };
  const copied = { ...second, source_name: "FIRST PROJECT" };
  for (const sources of [[first], [first, sameSite], [first, copied]]) {
    assert.match(trendPublicationError({ ...story, source_records: sources }, resource) ?? "", /two agreeing primary/);
  }
});

test("the application itself is not counted as a primary reference", () => {
  const self = { ...second, source_url: canonical };
  assert.match(trendPublicationError({ ...story, source_records: [first, self] }, resource) ?? "", /two agreeing primary/);
});

test("a trend requires editorial details", () => {
  assert.match(trendPublicationError({ ...story, ai_profile: { kind: "trend", topics: ["Inference"] } }, resource) ?? "", /topics, why_it_matters and watch_next/);
});

test("ordinary records can use their source URLs but cannot overwrite reserved trend links", () => {
  const tech: StoryInput = { ...story, ai_profile: { kind: "technology" } };
  assert.match(trendPublicationError(tech, resource) ?? "", /reserved/);
  assert.match(trendPublicationError({ ...tech, ai_profile: undefined }, resource) ?? "", /reserved/);
  assert.equal(trendPublicationError({ ...tech, canonical_url: first.source_url }, resource), undefined);
});
