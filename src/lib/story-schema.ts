import { z } from "zod";

export const domains = ["ai-ml", "startups", "psychology", "neuroscience", "cognition"] as const;
/** Domains whose stories belong to the Human Cognition side of the workspace. */
export const mindDomains = ["psychology", "neuroscience", "cognition"] as const satisfies readonly (typeof domains)[number][];
export const aiKinds = ["trend", "technology", "startup", "cognition", "paper"] as const;
export const aiKind = z.enum(aiKinds);
export const storyCategory = z.union([aiKind, z.literal("development")]);

export const httpsUrl = z.string().trim().max(2048).url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "Use an HTTPS URL without credentials");

const submittedDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
const storedDate = z.iso.datetime({ offset: true });
const label = z.string().trim().min(1).max(100);
const note = z.string().trim().min(1).max(800);
const keywords = z.array(label).max(12).refine((values) =>
  new Set(values.map((value) => value.toLowerCase())).size === values.length, "Use each keyword once");
const profileFields = {
  topics: keywords.optional(),
  why_it_matters: note.optional(),
  watch_next: note.optional(),
};
const technologyFields = { ...profileFields, docs_url: httpsUrl.optional() };

export const fundingRound = z.enum([
  "bootstrapped", "pre_seed", "seed", "series_a", "series_b", "series_c", "series_d", "series_e_plus", "growth", "debt", "grant", "other",
]);
export type FundingRound = z.output<typeof fundingRound>;
export const fundingRoundLabels: Record<FundingRound, string> = {
  bootstrapped: "Bootstrapped", pre_seed: "Pre-seed", seed: "Seed", series_a: "Series A", series_b: "Series B", series_c: "Series C",
  series_d: "Series D", series_e_plus: "Series E+", growth: "Growth", debt: "Debt", grant: "Grant", other: "Other",
};
const usd = z.number().positive().max(1e13);
export const startupProfile = z.strictObject({
  company: label,
  website: httpsUrl.optional(),
  sector: label,
  idea: note,
  product: note,
  problem_solved: note,
  funding: z.strictObject({
    round: fundingRound,
    amount_usd: usd.optional(),
    announced_on: z.iso.date().optional(),
    lead_investors: z.array(label).max(10).optional(),
    total_raised_usd: usd.optional(),
    valuation_usd: usd.optional(),
  }),
  /** How the first customer was won; fill only from a first-party source, else list the gap in open_questions. */
  go_to_market: z.strictObject({
    first_customer: note.optional(),
    replaced: note.optional(),
    channel: note.optional(),
    open_questions: z.array(label).max(5).optional(),
  }).optional(),
  founders: z.array(label).max(8).optional(),
  hq: label.optional(),
  founded: z.number().int().min(1900).max(2100).optional(),
});
export type StartupProfile = z.output<typeof startupProfile>;

export const cognitionDomain = z.enum([
  "emotion", "nonverbal", "social_cognition", "decision_making", "memory_attention",
  "personality", "deception_trust", "stress_wellbeing", "brain_mechanisms",
]);
export type CognitionDomain = z.output<typeof cognitionDomain>;
export const cognitionDomainLabels: Record<CognitionDomain, string> = {
  emotion: "Emotion & affect",
  nonverbal: "Nonverbal cues",
  social_cognition: "Social cognition & empathy",
  decision_making: "Decision-making & bias",
  memory_attention: "Memory & attention",
  personality: "Personality",
  deception_trust: "Deception & trust",
  stress_wellbeing: "Stress & wellbeing",
  brain_mechanisms: "Brain mechanisms",
};
export const evidenceStrength = z.enum(["weak", "moderate", "strong"]);
export type EvidenceStrength = z.output<typeof evidenceStrength>;
export const studyDesign = z.enum([
  "meta_analysis", "systematic_review", "rct", "experiment", "longitudinal", "cross_sectional",
  "neuroimaging", "case_study", "review", "other",
]);
export const studyDesignLabels: Record<z.output<typeof studyDesign>, string> = {
  meta_analysis: "Meta-analysis", systematic_review: "Systematic review", rct: "Randomised controlled trial",
  experiment: "Experiment", longitudinal: "Longitudinal study", cross_sectional: "Cross-sectional study",
  neuroimaging: "Neuroimaging study", case_study: "Case study", review: "Narrative review", other: "Other",
};
export const replicationStatus = z.enum(["replicated", "mixed", "not_yet_replicated", "failed_replication", "unknown"]);
export const replicationLabels: Record<z.output<typeof replicationStatus>, string> = {
  replicated: "Replicated", mixed: "Mixed replications", not_yet_replicated: "Not yet replicated",
  failed_replication: "Failed replication", unknown: "Replication unknown",
};
export const cognitionProfile = z.strictObject({
  finding: note,
  domain: cognitionDomain,
  practical_takeaway: note,
  observable_cues: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  caveats: note,
  study: z.strictObject({
    design: studyDesign,
    sample_size: z.number().int().positive().max(100_000_000).optional(),
    population: label.optional(),
    peer_reviewed: z.boolean(),
    journal: label.optional(),
    evidence_strength: evidenceStrength,
    replication: replicationStatus.default("unknown"),
  }),
});
export type CognitionProfile = z.output<typeof cognitionProfile>;
const submittedPaper = z.strictObject({
  doi: z.string().trim().max(512).regex(/^10\.\d{4,9}\/[^\s\u0000-\u001f]+$/i).optional(),
  authors: z.array(z.string().trim().min(1).max(150)).max(60).optional(),
  venue: z.string().trim().min(1).max(200).optional(),
  publication_type: label.optional(),
  peer_review_status: z.enum(["preprint", "peer_reviewed", "unknown"]).optional(),
});
export const aiProfile = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("trend"), ...profileFields }),
  z.strictObject({ kind: z.literal("technology"), ...technologyFields }),
  z.strictObject({ kind: z.literal("startup"), ...profileFields, startup: startupProfile }),
  z.strictObject({ kind: z.literal("cognition"), ...profileFields, cognition: cognitionProfile }),
  z.strictObject({
    kind: z.literal("paper"), ...profileFields,
    technology_method: z.boolean().optional(),
    code_url: httpsUrl.optional(),
    reading_focus: note.optional(),
    paper: submittedPaper.optional(),
  }),
]);

const sourceRecord = z.strictObject({
  source_name: z.string().trim().min(1).max(150),
  source_url: httpsUrl,
  source_title: z.string().trim().min(1).max(500),
  published_at: submittedDate.optional(),
});

export const storyInput = z.strictObject({
  canonical_url: httpsUrl,
  title: z.string().trim().min(1).max(500),
  summary: z.string().trim().min(1).max(4000),
  published_at: submittedDate.optional(),
  domains: z.array(z.enum(domains)).min(1).max(domains.length)
    .refine((values) => new Set(values).size === values.length, "Each domain may appear once"),
  source_records: z.array(sourceRecord).min(1).max(10),
  ai_profile: aiProfile.optional(),
});

export const storyUpsertInput = storyInput.extend({
  idempotency_key: z.string().trim().min(8).max(128).regex(/^[a-zA-Z0-9._:-]+$/),
});
export const categorizedStoryUpsertInput = storyUpsertInput.extend({ ai_profile: aiProfile });
const citesCanonical = ({ canonical_url, source_records }: { canonical_url: string; source_records: { source_url: string }[] }) =>
  source_records.some(({ source_url }) => canonicalUrl(source_url) === canonicalUrl(canonical_url));
export const startupInput = storyUpsertInput.omit({ ai_profile: true }).extend({
  ...profileFields,
  startup: startupProfile,
}).refine(citesCanonical, {
  path: ["source_records"], message: "Cite the canonical funding announcement among the source records.",
});
export const cognitionInput = storyUpsertInput.omit({ ai_profile: true }).extend({
  ...profileFields,
  cognition: cognitionProfile,
}).refine(citesCanonical, {
  path: ["source_records"], message: "Cite the canonical study or paper among the source records.",
});

export const storyReference = z.strictObject({ story_id: z.uuid() });
export const upsertResult = z.object({
  story_id: z.uuid(),
  operation: z.enum(["inserted", "updated", "existing"]),
  status: z.literal("stored"),
  replayed: z.boolean(),
});

const domainSummary = z.object({ code: z.enum(domains), name: z.string() });
/** Research audience set by feed screening: clinical and youth studies are kept but left out of the default learning queue. */
export const paperAudience = z.enum(["general", "clinical", "youth"]);
export type PaperAudience = z.output<typeof paperAudience>;
export const paperAudienceLabels: Record<PaperAudience, string> = { general: "General", clinical: "Clinical", youth: "Children and teens" };
const paperSummary = z.object({
  doi: z.string(), title: z.string(), authors: z.array(z.string()),
  publication_type: z.string(), peer_review_status: z.string(), paper_url: httpsUrl,
});

export const storyView = z.object({
  id: z.uuid(),
  canonical_url: httpsUrl,
  title: z.string(),
  summary: z.string(),
  original_published_at: storedDate.nullable(),
  first_seen_at: storedDate,
  last_updated_at: storedDate,
  status: z.literal("source_reported"),
  domain: domainSummary,
  story_domains: z.array(z.object({ is_primary: z.boolean(), domain: domainSummary })),
  story_sources: z.array(z.object({
    id: z.uuid(), source_url: httpsUrl, source_title: z.string(), published_at: storedDate.nullable(),
    retrieved_at: storedDate, source_role: z.enum(["citation_metadata", "submitted_reference"]),
    verification_status: z.literal("source_reported"),
    source: z.object({ name: z.string() }),
  })),
  research_papers: paperSummary.nullable(),
  ai_profile: aiProfile.nullable().optional(),
  /** Who a research paper is about; null when it was never screened. */
  audience: paperAudience.nullable().optional(),
  /** Set when screening hid the record from queues (for example a supplement); the record is kept. */
  excluded_reason: z.string().nullable().optional(),
  /** Corrections and retractions published about this story. */
  story_notices: z.array(z.object({
    kind: z.enum(["correction", "retraction"]), notice_url: httpsUrl, notice_title: z.string().nullable(), noted_at: storedDate,
  })).optional(),
});

export const runView = z.object({
  id: z.uuid(), started_at: storedDate, completed_at: storedDate.nullable(),
  execution_status: z.enum(["running", "completed", "partial", "failed"]),
  records_collected: z.number().int(), records_created: z.number().int(),
  /** Invalid plus save-failed records; the only failure count on runs recorded before screening. */
  records_rejected: z.number().int(), errors: z.array(z.string()),
  /** Records screened out as not research; never an error. */
  records_filtered: z.number().int().default(0),
  filter_reasons: z.record(z.string(), z.number().int()).default({}),
  /** Null on runs recorded before these counts existed. */
  records_invalid: z.number().int().nullable().default(null),
  records_save_failed: z.number().int().nullable().default(null),
  records_noticed: z.number().int().default(0),
  source: z.object({ name: z.string() }),
});

export const sourceView = z.object({
  id: z.uuid(), name: z.string(), base_url: httpsUrl, source_type: z.enum(["research_registry", "external"]),
  enabled: z.boolean(), last_successful_fetch: storedDate.nullable(),
});

export type StoryInput = z.output<typeof storyInput>;
export type Story = z.output<typeof storyView>;
export type AIKind = z.output<typeof aiKind>;
export type IngestionRun = z.output<typeof runView>;

export function storyKind(story: Story): AIKind | "development" {
  if (story.ai_profile) return story.ai_profile.kind;
  if (story.research_papers || /^https:\/\/([a-z0-9-]+\.)*arxiv\.org\/(abs|pdf|html)\//i.test(story.canonical_url)) return "paper";
  return "development";
}

export function canonicalUrl(value: string) {
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  }
  if (url.hostname === "doi.org" || url.hostname === "dx.doi.org") {
    try {
      const doi = decodeURIComponent(url.pathname.slice(1)).toLowerCase();
      if (/^10\.\d{4,9}\/\S+$/.test(doi)) {
        return "https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/");
      }
    } catch {
      // Preserve a malformed escape as part of the original URL.
    }
  }
  return url.href;
}
