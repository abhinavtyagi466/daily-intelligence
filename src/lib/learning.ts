import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { storyView, type CognitionDomain, type EvidenceStrength, type Story } from "./story-schema";

/** Days until the next review at each stage; recalling the last step marks the insight learned. */
export const reviewIntervals = [1, 3, 7, 21] as const;
export const learnedStage = reviewIntervals.length;
export type LearningOutcome = "recalled" | "again";

/** Mirrors the schedule in rate_learning_attempt so the buttons can say what each choice does. */
export function nextReviewStep(stage: number | null, outcome: LearningOutcome) {
  const next = outcome === "again" || stage === null ? 0 : Math.min(stage + 1, learnedStage);
  return { stage: next, days: next === learnedStage ? null : reviewIntervals[next] };
}

/** Adds whole days to an ISO calendar date without touching time zones. */
export function addDays(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const reviewDayFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
/** Formats an Asia/Kolkata calendar date such as "12 Dec 2026". */
export const formatReviewDay = (day: string) => reviewDayFormat.format(new Date(`${day}T12:00:00+05:30`));

export const learningAttemptInput = z.strictObject({
  story_id: z.uuid(),
  token: z.uuid(),
  attempt: z.string().trim().min(1, "Write your answer first.").max(2000, "Keep your answer under 2,000 characters."),
});
export const learningRatingInput = z.strictObject({
  review_id: z.uuid(),
  outcome: z.enum(["recalled", "again"]),
});

const day = z.iso.date();
const attemptSaved = z.object({
  status: z.enum(["saved", "replayed", "open", "not_due"]),
  story_id: z.uuid(),
  review_id: z.uuid().optional(),
  due_on: day.nullable().optional(),
});
const attemptRated = z.object({
  status: z.enum(["rated", "already_rated", "not_due"]),
  story_id: z.uuid(),
  stage: z.number().int(),
  due_on: day.nullable(),
  learned: z.boolean(),
});
const learningCard = z.object({
  story_id: z.uuid(),
  stage: z.number().int().nullable(),
  due_on: day.nullable(),
  due: z.boolean(),
  open_review: z.object({ id: z.uuid(), attempt: z.string() }).nullable(),
});
export const learningOverview = z.object({
  today: day,
  due_count: z.number().int(),
  due: z.array(z.object({ story_id: z.uuid(), title: z.string(), stage: z.number().int(), due_on: day })),
  cards: z.number().int(),
  learned: z.number().int(),
  open_attempts: z.number().int(),
  rated_30d: z.number().int(),
  recalled_30d: z.number().int(),
});

export type LearningCard = z.output<typeof learningCard>;
export type LearningOverview = z.output<typeof learningOverview>;
export class LearningError extends Error {}

function fail(error: { code?: string; message?: string }, fallback: string): never {
  if (error.code === "42501") throw new LearningError("Sign in as a dashboard member to learn.");
  if (error.code === "22023" && error.message) throw new LearningError(`${error.message}.`);
  throw new Error(fallback);
}

export async function saveLearningAttempt(client: SupabaseClient, input: z.input<typeof learningAttemptInput>) {
  const { story_id, token, attempt } = learningAttemptInput.parse(input);
  const { data, error } = await client.rpc("save_learning_attempt", { p_story: story_id, p_token: token, p_attempt: attempt });
  if (error) fail(error, "Could not save your answer");
  return attemptSaved.parse(data);
}

export async function rateLearningAttempt(client: SupabaseClient, input: z.input<typeof learningRatingInput>) {
  const { review_id, outcome } = learningRatingInput.parse(input);
  const { data, error } = await client.rpc("rate_learning_attempt", { p_review: review_id, p_outcome: outcome });
  if (error) fail(error, "Could not save your rating");
  return attemptRated.parse(data);
}

/** The signed-in user's review state for these insights, keyed by story id. Unseen insights are absent. */
export async function getLearningCards(client: SupabaseClient, storyIds: string[]) {
  if (!storyIds.length) return {};
  const { data, error } = await client.rpc("get_learning_cards", { p_story_ids: storyIds });
  if (error) throw new Error("Could not load your review progress");
  return Object.fromEntries(z.array(learningCard).parse(data).map((card) => [card.story_id, card])) as Record<string, LearningCard>;
}

export async function getLearningOverview(client: SupabaseClient) {
  const { data, error } = await client.rpc("get_learning_overview");
  if (error) throw new Error("Could not load your reviews");
  return learningOverview.parse(data);
}

// Same columns as listStories in stories.ts, so the cards render identically.
const dueStoryFields = `
  id,canonical_url,title,summary,original_published_at,first_seen_at,last_updated_at,status,
  domain:domains!primary_domain_id(code,name),
  story_domains(is_primary,domain:domains(code,name)),
  story_sources(id,source_url,source_title,published_at,retrieved_at,source_role,verification_status,source:sources(name)),
  research_papers(doi,title,authors,publication_type,peer_review_status,paper_url),
  ai_profile
`;

/** The insights due for the signed-in user today, with the Human Cognition filters applied. */
export async function listDueStories(client: SupabaseClient, options: {
  dueIds: string[]; cognitionDomain?: CognitionDomain; strength?: EvidenceStrength; query?: string; sort?: "recent" | "oldest"; page: number; size: number;
}): Promise<{ stories: Story[]; count: number }> {
  if (!options.dueIds.length) return { stories: [], count: 0 };
  let request = client.from("stories").select(dueStoryFields, { count: "exact" })
    .in("id", options.dueIds).eq("intelligence_kind", "cognition");
  if (options.query) request = request.textSearch("intelligence_search", options.query, { config: "english", type: "websearch" });
  if (options.cognitionDomain) request = request.eq("ai_profile->cognition->>domain", options.cognitionDomain);
  if (options.strength) request = request.eq("ai_profile->cognition->study->>evidence_strength", options.strength);
  const first = (options.page - 1) * options.size;
  const { data, count, error } = await request.order("intelligence_date", { ascending: options.sort === "oldest" }).order("id")
    .range(first, first + options.size - 1);
  if (error?.code === "PGRST103") return { stories: [], count: count ?? 0 };
  if (error) throw new Error("Could not load insights due for review");
  return { stories: z.array(storyView).parse(data), count: count ?? 0 };
}
