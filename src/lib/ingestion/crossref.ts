import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { storyInput, type StoryInput } from "../story-schema";
import type { ResearchPaper } from "../stories";
import type { NoticeKind, RecordFacts } from "./classify";

export type DateWindow = { startDate: string; endDate: string; cursor?: string };
export type SourcePage = { items: unknown[]; cursor?: string };

export interface SourceAdapter {
  readonly name: string;
  fetchUpdates(input: DateWindow): Promise<SourcePage>;
  /** Reads what screening needs from a raw record. Throws when the record is unreadable (counted as invalid). */
  inspect(record: unknown): RecordFacts;
  normalize(record: unknown): { story: StoryInput; paper: ResearchPaper };
}

type Domain = StoryInput["domains"][number];

/** Journals followed by default. Override with CROSSREF_ISSNS (comma-separated ISSNs). */
export const crossrefJournals: { issn: string; name: string; domain: Domain }[] = [
  { issn: "2397-3374", name: "Nature Human Behaviour", domain: "psychology" },
  { issn: "0956-7976", name: "Psychological Science", domain: "psychology" },
  { issn: "0010-0277", name: "Cognition", domain: "psychology" },
  { issn: "1528-3542", name: "Emotion", domain: "psychology" },
  { issn: "0022-3514", name: "Journal of Personality and Social Psychology", domain: "psychology" },
  { issn: "1364-6613", name: "Trends in Cognitive Sciences", domain: "psychology" },
  { issn: "0028-3932", name: "Neuropsychologia", domain: "neuroscience" },
  { issn: "1749-5016", name: "Social Cognitive and Affective Neuroscience", domain: "neuroscience" },
  { issn: "2307-387X", name: "Transactions of the Association for Computational Linguistics", domain: "ai-ml" },
];

const worksEndpoint = "https://api.crossref.org/works";
const pageSize = 10;
const issnPattern = /^\d{4}-\d{3}[\dX]$/i;

function configuredIssns() {
  const custom = (process.env.CROSSREF_ISSNS ?? "").split(",").map((value) => value.trim().toUpperCase()).filter((value) => issnPattern.test(value));
  return custom.length ? custom : crossrefJournals.map(({ issn }) => issn);
}

const works = z.object({
  message: z.object({ items: z.array(z.unknown()).max(pageSize), "next-cursor": z.string().max(8192).optional() }),
});
const doiPattern = /^10\.\d{4,9}\/[^\s\u0000-\u001f]+$/i;
const work = z.object({
  DOI: z.string().max(512).regex(doiPattern),
  title: z.array(z.string().max(10_000)).min(1),
  abstract: z.string().max(50_000).optional(),
  published: z.object({ "date-parts": z.array(z.array(z.number().int()).min(1).max(3)).min(1) }).optional(),
  "container-title": z.array(z.string()).optional(),
  ISSN: z.array(z.string()).optional(),
  author: z.array(z.object({ given: z.string().optional(), family: z.string().optional(), name: z.string().optional() })).optional(),
  type: z.literal("journal-article"),
  "update-to": z.array(z.unknown()).max(50).optional(),
  relation: z.record(z.string(), z.unknown()).optional(),
});
const update =z.object({ DOI: z.string().max(512).regex(doiPattern), type: z.string().max(100) });
/** Crossref update types that make a record a notice about an earlier work. */
const updateKinds: Record<string, NoticeKind> = {
  correction: "correction", corrigendum: "correction", erratum: "correction", expression_of_concern: "correction",
  retraction: "retraction", partial_retraction: "retraction", withdrawal: "retraction", removal: "retraction",
};

export function plainText(text: string) {
  return text.replace(/<[^>]+>/g, " ")
    .replace(/&#(x[0-9a-f]{1,6}|\d{1,7});/gi, (match, code: string) => {
      const point = code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (match) => ({
      "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " ", "&#39;": "'",
    })[match] ?? match)
    .replace(/\s+/g, " ").trim();
}

/** Trims an abstract to the story summary limit at a sentence or word boundary. */
export function summarize(text: string, max = 4000) {
  const clean = text.replace(/^(abstract|summary)[:\s]+/i, "").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(" "));
  return `${cut.slice(0, end > max / 2 ? end + 1 : cut.length).trim()}…`;
}

function publicationDate(parts: number[] | undefined) {
  if (!parts || parts.length !== 3) return undefined;
  const [year, month, day] = parts;
  if (year < 1600 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 ? date.toISOString() : undefined;
}

export async function fetchWithRetry(url: URL, label: string, accept = "application/json") {
  const request = () => fetch(url, {
    cache: "no-store", redirect: "error", headers: { Accept: accept },
    signal: AbortSignal.timeout(8_000),
  });
  let response = await request().catch(() => null);
  if (!response || response.status === 429 || response.status >= 500) {
    const retryAfter = response?.headers.get("Retry-After");
    const seconds = retryAfter ? Number(retryAfter) : 1;
    if (!Number.isFinite(seconds) || seconds > 3) throw new Error(`${label} asked to retry later`);
    await response?.body?.cancel();
    await delay(Math.max(seconds, 1) * 1000);
    response = await request();
  }
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  return response;
}

export const crossref: SourceAdapter = {
  name: "Crossref",

  async fetchUpdates({ startDate, endDate, cursor = "*" }) {
    const url = new URL(worksEndpoint);
    const journals = configuredIssns().map((issn) => `issn:${issn}`).join(",");
    url.searchParams.set("filter", `${journals},type:journal-article,from-pub-date:${startDate},until-pub-date:${endDate}`);
    // Crossref rejects publication-date sorting with cursors; the date filter keeps results recent.
    url.searchParams.set("sort", "indexed");
    url.searchParams.set("order", "desc");
    url.searchParams.set("rows", String(pageSize));
    url.searchParams.set("cursor", cursor);
    // update-to names the work a correction or retraction is about; relation marks supplements.
    url.searchParams.set("select", "DOI,title,abstract,published,URL,container-title,ISSN,author,type,update-to,relation");
    const contact = process.env.CROSSREF_CONTACT_EMAIL;
    if (contact) url.searchParams.set("mailto", contact);

    const response = await fetchWithRetry(url, "Crossref");
    const { message } = works.parse(await response.json());
    const next = message["next-cursor"];
    return { items: message.items, cursor: message.items.length === pageSize ? next : undefined };
  },

  inspect(record) {
    const data = work.parse(record);
    const doi = data.DOI.toLowerCase();
    const updates = (data["update-to"] ?? []).flatMap((entry) => {
      const parsed = update.safeParse(entry);
      const kind = parsed.success ? updateKinds[parsed.data.type.toLowerCase().replaceAll("-", "_")] : undefined;
      return parsed.success && kind ? [{ kind, target: { doi: parsed.data.DOI.toLowerCase() } }] : [];
    });
    const supplementOf = data.relation?.["is-supplement-to"];
    return {
      title: plainText(data.title[0]),
      abstract: data.abstract ? plainText(data.abstract) : "",
      publicationTypes: [data.type],
      doi,
      url: `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`,
      supplementTo: Array.isArray(supplementOf) && supplementOf.length > 0,
      updates,
      noticesOnSelf: [],
    };
  },

  normalize(record) {
    const data = work.parse(record);
    const doi = data.DOI.toLowerCase();
    const doiPath = doi.split("/").map(encodeURIComponent).join("/");
    const title = plainText(data.title[0]);
    const issns = new Set((data.ISSN ?? []).map((value) => value.toUpperCase()));
    const journal = crossrefJournals.find(({ issn }) => issns.has(issn));
    const publication = plainText(data["container-title"]?.[0] ?? "") || journal?.name || "a followed journal";
    const publishedAt = publicationDate(data.published?.["date-parts"][0]);
    const authors = (data.author ?? []).map(({ given, family, name }) =>
      plainText(name ?? [given, family].filter(Boolean).join(" "))).filter(Boolean);
    const abstract = data.abstract ? plainText(data.abstract) : "";

    return {
      story: storyInput.parse({
        canonical_url: `https://doi.org/${doiPath}`,
        title,
        summary: abstract.length >= 40 ? summarize(abstract)
          : `New article in ${publication}. The publisher did not share an abstract with Crossref; open the DOI to read it.`,
        published_at: publishedAt,
        domains: [journal?.domain ?? "psychology"],
        source_records: [{
          source_name: "Crossref", source_url: `https://api.crossref.org/works/${doiPath}`,
          source_title: title, published_at: publishedAt,
        }],
      }),
      paper: { doi, authors, publication_type: data.type },
    };
  },
};
