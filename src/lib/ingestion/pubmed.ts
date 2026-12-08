import "server-only";

import { z } from "zod";
import { storyInput } from "../story-schema";
import { fetchWithRetry, plainText, summarize, type SourceAdapter } from "./crossref";

const eutils = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const pageSize = 20;

/**
 * Recent human studies on how people perceive, feel, judge and read each other. Matches titles
 * (new articles are not MeSH-indexed for months) and leaves out clinical, animal and machine-learning
 * work so the feed stays about everyday social behaviour. Override with PUBMED_QUERY.
 */
const topics = [
  '"facial expression*"', '"emotional face*"', '"emotion recognition"', '"emotion perception"', "nonverbal",
  '"body language"', "gesture*", '"eye contact"', '"gaze perception"', '"gaze cue*"', '"vocal emotion*"', "prosody",
  '"social cognition"', '"theory of mind"', "mentaliz*", '"perspective taking"', "empathy", "empathic",
  "deception", '"lie detection"', '"interpersonal trust"', "trustworthiness", '"first impression*"',
  '"person perception"', '"impression formation"', '"social judgment*"', '"emotional intelligence"',
  '"emotion regulation"', "persuasion", '"social influence"', "rapport",
];
const excluded = [
  "EEG-based", '"deep learning"', '"neural network"', "robot*", "patient*", "disorder*", "schizophren*", "autis*",
  "depress*", "mice", "rats", "nurs*", "diagnos*", "transplant*", "endoscop*", "Correction", "Erratum",
];
export const defaultPubmedQuery = `(${topics.map((term) => `${term}[ti]`).join(" OR ")}) NOT (${
  excluded.map((term) => `${term}[ti]`).join(" OR ")}) AND hasabstract AND english[la]`;

const searchResult = z.object({
  esearchresult: z.object({ count: z.coerce.number().int().nonnegative(), idlist: z.array(z.string().regex(/^\d+$/)).max(pageSize) }),
});

const article = z.object({
  pmid: z.string().regex(/^\d+$/),
  doi: z.string().max(512).regex(/^10\.\d{4,9}\/[^\s\u0000-\u001f]+$/i),
  title: z.string().min(1).max(10_000),
  abstract: z.string().max(50_000),
  journal: z.string().max(500),
  published_at: z.string().optional(),
  authors: z.array(z.string()),
  publication_type: z.string(),
});
export type PubmedArticle = z.output<typeof article>;

const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function first(xml: string, pattern: RegExp) {
  return pattern.exec(xml)?.[1];
}

/** Strips markup, including inline tags PubMed sometimes ships entity-escaped (&lt;i&gt;). */
function xmlText(value: string | undefined) {
  return plainText(plainText(value ?? ""));
}

function date(xml: string | undefined) {
  if (!xml) return undefined;
  const year = Number(first(xml, /<Year>(\d{4})<\/Year>/));
  const monthText = first(xml, /<Month>([^<]+)<\/Month>/) ?? "";
  const month = Number(monthText) || months[monthText.slice(0, 3).toLowerCase()];
  const day = Number(first(xml, /<Day>(\d{1,2})<\/Day>/));
  if (!year || !month || !day) return undefined;
  const value = new Date(Date.UTC(year, month - 1, day));
  return value.getUTCMonth() === month - 1 ? value.toISOString() : undefined;
}

/** Extracts the fields used by the workspace from one PubmedArticle element of an efetch response. */
export function parsePubmedArticle(raw: string): Partial<PubmedArticle> {
  // Reference lists carry DOIs of cited works; only the article's own identifiers matter.
  const xml = raw.replace(/<ReferenceList>[\s\S]*?<\/ReferenceList>/g, "");
  const abstract = [...xml.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)].map(([, attributes, text]) => {
    const label = /Label="([^"]+)"/.exec(attributes)?.[1];
    const body = xmlText(text);
    return label && body ? `${label[0]}${label.slice(1).toLowerCase()}: ${body}` : body;
  }).filter(Boolean).join(" ");
  const authors = [...xml.matchAll(/<Author\b[^>]*>([\s\S]*?)<\/Author>/g)].map(([, author]) => {
    const collective = first(author, /<CollectiveName>([\s\S]*?)<\/CollectiveName>/);
    if (collective) return xmlText(collective);
    return xmlText([first(author, /<ForeName>([\s\S]*?)<\/ForeName>/), first(author, /<LastName>([\s\S]*?)<\/LastName>/)].filter(Boolean).join(" "));
  }).filter(Boolean).slice(0, 60);
  const types = [...xml.matchAll(/<PublicationType\b[^>]*>([^<]+)<\/PublicationType>/g)].map(([, type]) => type.trim().toLowerCase());
  const doi = first(xml, /<ELocationID EIdType="doi"[^>]*>([^<]+)<\/ELocationID>/)
    ?? first(xml, /<ArticleId IdType="doi">([^<]+)<\/ArticleId>/);
  return {
    pmid: first(xml, /<PMID[^>]*>(\d+)<\/PMID>/),
    doi: doi?.trim().toLowerCase(),
    title: xmlText(first(xml, /<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/)).replace(/\.$/, ""),
    abstract,
    journal: xmlText(first(xml, /<Journal>[\s\S]*?<Title>([\s\S]*?)<\/Title>/)),
    published_at: date(first(xml, /<ArticleDate[^>]*>([\s\S]*?)<\/ArticleDate>/)) ?? date(first(xml, /<PubDate>([\s\S]*?)<\/PubDate>/)),
    authors,
    publication_type: types.includes("meta-analysis") ? "meta-analysis"
      : types.includes("systematic review") ? "systematic-review"
      : types.includes("randomized controlled trial") ? "randomized-controlled-trial"
      : types.includes("review") ? "review" : "journal-article",
  };
}

function apiUrl(path: string) {
  const url = new URL(`${eutils}/${path}`);
  url.searchParams.set("db", "pubmed");
  url.searchParams.set("tool", "intelligence-os");
  const key = process.env.NCBI_API_KEY;
  if (key) url.searchParams.set("api_key", key);
  return url;
}

const pubmedDate = (value: string) => value.replaceAll("-", "/");

export const pubmed: SourceAdapter = {
  name: "PubMed",

  async fetchUpdates({ startDate, endDate, cursor = "0" }) {
    const start = Number(cursor) || 0;
    const search = apiUrl("esearch.fcgi");
    search.searchParams.set("term", process.env.PUBMED_QUERY?.trim() || defaultPubmedQuery);
    search.searchParams.set("retmode", "json");
    search.searchParams.set("retmax", String(pageSize));
    search.searchParams.set("retstart", String(start));
    search.searchParams.set("sort", "pub_date");
    search.searchParams.set("datetype", "edat");
    search.searchParams.set("mindate", pubmedDate(startDate));
    search.searchParams.set("maxdate", pubmedDate(endDate));
    const { esearchresult: { count, idlist } } = searchResult.parse(await (await fetchWithRetry(search, "PubMed")).json());
    if (!idlist.length) return { items: [] };

    const details = apiUrl("efetch.fcgi");
    details.searchParams.set("id", idlist.join(","));
    details.searchParams.set("retmode", "xml");
    const xml = await (await fetchWithRetry(details, "PubMed", "application/xml")).text();
    const items = [...xml.matchAll(/<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g)].map(([, entry]) => parsePubmedArticle(entry));
    const next = start + idlist.length;
    return { items, cursor: next < count ? String(next) : undefined };
  },

  normalize(record) {
    const data = article.parse(record);
    const doiPath = data.doi.split("/").map(encodeURIComponent).join("/");
    const neuro = /neuro|brain|cortex/i.test(data.journal);
    return {
      story: storyInput.parse({
        canonical_url: `https://doi.org/${doiPath}`,
        title: data.title,
        summary: summarize(data.abstract.length >= 40 ? data.abstract : `New ${data.publication_type.replaceAll("-", " ")} in ${data.journal}.`),
        published_at: data.published_at,
        domains: neuro ? ["neuroscience", "psychology"] : ["psychology"],
        source_records: [{
          source_name: "PubMed", source_url: `https://pubmed.ncbi.nlm.nih.gov/${data.pmid}/`,
          source_title: data.title, published_at: data.published_at,
        }],
      }),
      paper: { doi: data.doi, authors: data.authors, publication_type: data.publication_type },
    };
  },
};
