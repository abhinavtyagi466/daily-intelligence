import "server-only";

import { z } from "zod";
import { storyInput } from "../story-schema";
import type { NoticeKind, RecordFacts } from "./classify";
import { plainText, summarize, type SourceAdapter } from "./crossref";
import { FeedError, fetchWithRetry } from "./fetch";

const eutils = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const pageSize = 50;
/** The most IDs one E-utilities search can list. */
const searchLimit = 9_999;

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
  esearchresult: z.object({ count: z.coerce.number().int().nonnegative(), idlist: z.array(z.string().regex(/^\d+$/)).max(searchLimit) }),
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
export type PubmedArticle = z.output<typeof article> & {
  publication_types: string[];
  corrections: { type: string; pmid?: string; doi?: string }[];
};

/** Enough of an article to screen it; the DOI may be missing (skipped, not invalid). */
const screened = article.pick({ pmid: true, title: true, abstract: true }).extend({
  doi: article.shape.doi.optional(),
  publication_types: z.array(z.string()).default([]),
  corrections: z.array(z.object({ type: z.string(), pmid: z.string().regex(/^\d+$/).optional(), doi: z.string().optional() })).default([]),
});
/** CommentsCorrections reference types: the notice this record is, or the notices published about it. */
const noticeFor: Record<string, NoticeKind> = { ErratumFor: "correction", ExpressionOfConcernFor: "correction", RetractionOf: "retraction" };
const noticeIn: Record<string, NoticeKind> = { ErratumIn: "correction", ExpressionOfConcernIn: "correction", RetractionIn: "retraction" };
const pubmedUrl = (pmid: string) => `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;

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
  // Corrections are read first; they and reference lists carry identifiers of other works.
  const corrections = [...raw.matchAll(/<CommentsCorrections\b[^>]*RefType="([A-Za-z]+)"[^>]*>([\s\S]*?)<\/CommentsCorrections>/g)]
    .filter(([, type]) => type in noticeFor || type in noticeIn)
    .map(([, type, body]) => {
      const doi = /doi:\s*(10\.\d{4,9}\/[^\s<]+?)\.?(?:\s|<|$)/i.exec(body)?.[1]?.toLowerCase();
      const pmid = first(body, /<PMID[^>]*>(\d+)<\/PMID>/);
      return { type, ...(pmid ? { pmid } : {}), ...(doi ? { doi } : {}) };
    });
  const xml = raw.replace(/<ReferenceList>[\s\S]*?<\/ReferenceList>/g, "")
    .replace(/<CommentsCorrectionsList>[\s\S]*?<\/CommentsCorrectionsList>/g, "");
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
    publication_types: types,
    corrections,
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

  query: () => process.env.PUBMED_QUERY?.trim() || defaultPubmedQuery,

  /**
   * Lists every matching ID in the window, then fetches the next page after the last ID read. Continuing
   * from an ID rather than a position means records added or removed meanwhile cannot shift the page.
   */
  async fetchUpdates({ startDate, endDate, cursor = "0", deadline }) {
    const search = apiUrl("esearch.fcgi");
    search.searchParams.set("term", pubmed.query());
    search.searchParams.set("retmode", "json");
    search.searchParams.set("retmax", String(searchLimit));
    search.searchParams.set("datetype", "edat");
    search.searchParams.set("mindate", pubmedDate(startDate));
    search.searchParams.set("maxdate", pubmedDate(endDate));
    const found = searchResult.safeParse(await (await fetchWithRetry(search, "PubMed", { deadline })).json().catch(() => null));
    if (!found.success) throw new FeedError("PubMed returned an unreadable search response");
    const { count, idlist } = found.data.esearchresult;
    if (count > idlist.length) throw new FeedError(`PubMed matched ${count} records but listed ${idlist.length}. Narrow the query`);
    const waiting = idlist.filter((id) => Number(id) > Number(cursor)).sort((a, b) => Number(a) - Number(b));
    const ids = waiting.slice(0, pageSize);
    if (!ids.length) return { items: [], total: count };

    const details = apiUrl("efetch.fcgi");
    details.searchParams.set("id", ids.join(","));
    details.searchParams.set("retmode", "xml");
    const xml = await (await fetchWithRetry(details, "PubMed", { accept: "application/xml", deadline })).text().catch(() => "");
    const items = [...xml.matchAll(/<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g)].map(([, entry]) => parsePubmedArticle(entry));
    // An empty answer for IDs PubMed just listed is an outage, not a page without articles.
    if (!items.length) throw new FeedError("PubMed returned no article details");
    const returned = new Set(items.map(({ pmid }) => pmid));
    return {
      items, missing: items.length < ids.length ? ids.filter((id) => !returned.has(id)) : [], total: count,
      cursor: waiting.length > ids.length ? ids.at(-1) : undefined,
    };
  },

  inspect(record) {
    const data = screened.parse(record);
    return {
      title: data.title,
      abstract: data.abstract,
      publicationTypes: data.publication_types,
      doi: data.doi?.toLowerCase(),
      url: pubmedUrl(data.pmid),
      updates: data.corrections.flatMap(({ type, pmid, doi }) => noticeFor[type] ? [{ kind: noticeFor[type], target: { pmid, doi } }] : []),
      noticesOnSelf: data.corrections.flatMap(({ type, pmid }) => noticeIn[type] && pmid ? [{ kind: noticeIn[type], url: pubmedUrl(pmid) }] : []),
    } satisfies RecordFacts;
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
          source_name: "PubMed", source_url: pubmedUrl(data.pmid),
          source_title: data.title, published_at: data.published_at,
        }],
      }),
      paper: { doi: data.doi, authors: data.authors, publication_type: data.publication_type },
    };
  },
};
