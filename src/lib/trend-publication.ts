import { canonicalUrl, type StoryInput } from "./story-schema";

const trendKeyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validKey = (key: string) => key.length <= 100 && trendKeyPattern.test(key);

export function trendCanonicalUrl(resourceUrl: string | undefined, key: string): string | undefined {
  if (!resourceUrl || !URL.canParse(resourceUrl) || !validKey(key)) return;
  const resource = new URL(resourceUrl);
  // Local MCP runs over HTTP; retain an HTTPS canonical identity in storage.
  if (resource.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(resource.hostname)) {
    resource.protocol = "https:";
  }
  if (resource.protocol !== "https:") return;
  const url = new URL("/", resource.origin);
  url.searchParams.set("view", "trends");
  url.searchParams.set("trendKey", key);
  return url.href;
}

export function trendPublicationError(story: StoryInput, resourceUrl: string | undefined): string | undefined {
  const canonical = new URL(canonicalUrl(story.canonical_url));
  const key = canonical.searchParams.get("trendKey");
  const configuredCanonical = key ? trendCanonicalUrl(resourceUrl, key) : undefined;
  const isReserved = canonical.pathname === "/" && canonical.searchParams.getAll("view").includes("trends")
    && canonical.searchParams.has("trendKey");
  if (story.ai_profile?.kind !== "trend") {
    return isReserved ? "Trend links are reserved for trend cards; use the original source URL for the underlying update." : undefined;
  }
  if (!configuredCanonical || configuredCanonical !== canonical.href) {
    return "Use the Intelligence OS link /?view=trends&trendKey=<stable-topic-slug> as the canonical URL. Put original sources in source_records; never reuse a release or paper's canonical URL.";
  }
  const { topics, why_it_matters, watch_next } = story.ai_profile;
  if (!topics?.length || !why_it_matters || !watch_next) {
    return "A trend requires topics, why_it_matters and watch_next.";
  }
  const citedOrigins = story.source_records.map(({ source_url, source_name }) => ({
    host: new URL(source_url).hostname.toLowerCase().replace(/^www\./, ""),
    name: source_name.toLowerCase().replace(/[^\p{Letter}\p{Number}]/gu, ""),
  })).filter(({ host, name }) => host !== canonical.hostname && name);
  const hasDistinctPair = citedOrigins.some((left, index) => citedOrigins.slice(index + 1).some((right) =>
    left.name !== right.name && left.host !== right.host
      && !left.host.endsWith("." + right.host) && !right.host.endsWith("." + left.host),
  ));
  if (!hasDistinctPair) {
    return "Cite at least two agreeing primary sources from distinct publishers. A mirror or another page from the same publisher does not count.";
  }
}
