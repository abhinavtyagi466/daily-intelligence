import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { z } from "zod";
import { httpsUrl } from "./story-schema";

const storedDate = z.iso.datetime({ offset: true });
const line = (max: number) => z.string().trim().min(1).max(max);

export const focusStance = z.enum(["supports", "conflicts"]);
export type FocusStance = z.output<typeof focusStance>;

export const saveFocusInput = z.strictObject({
  new_question: z.boolean().default(false)
    .describe("true pins a new question and closes the current one. Only do this when the owner asks."),
  question: line(300).optional(),
  search_terms: line(200).optional()
    .describe("Keywords that find related saved stories. Words are combined with AND; use OR between alternatives and quotes for phrases."),
  current_answer: z.string().trim().max(2000).optional(),
  next_test: z.string().trim().max(500).optional(),
  reason: line(500).optional().describe("Required when current_answer changes: what in the evidence changed the answer."),
  story_id: z.uuid().optional().describe("The saved story that changed the answer, if one did."),
  question_id: z.uuid().optional()
    .describe("When editing, the id of the question you read with get_research_focus. The edit is refused if a different question is pinned by then."),
}).refine(({ new_question, question, search_terms }) => !new_question || Boolean(question && search_terms),
  "A new question needs the question and its search terms")
  .refine(({ story_id, reason }) => !story_id || Boolean(reason), "Give a reason with the story that changed the answer");
export type SaveFocusInput = z.output<typeof saveFocusInput>;

export const linkEvidenceInput = z.strictObject({
  story_id: z.uuid(),
  stance: focusStance,
  note: line(300).describe("One line on what this story shows about the question."),
});
export type LinkEvidenceInput = z.output<typeof linkEvidenceInput>;

export const focusEvidence = z.object({
  story_id: z.uuid(), title: z.string(), canonical_url: httpsUrl, date_ist: z.iso.date(),
  stance: focusStance, note: z.string(), added_at: storedDate,
});
export const focusRevision = z.object({
  id: z.uuid(), previous_answer: z.string(), new_answer: z.string(), reason: z.string(),
  story_id: z.uuid().nullable(), story_title: z.string().nullable(), changed_at: storedDate,
});
export const researchFocus = z.object({
  id: z.uuid(), question: z.string(), search_terms: z.string(), current_answer: z.string(), next_test: z.string(),
  created_at: storedDate, updated_at: storedDate,
  evidence: z.array(focusEvidence), revisions: z.array(focusRevision),
});
export type ResearchFocus = z.output<typeof researchFocus>;

/** The short form shown on the Command Center and in get_workspace_overview. */
export const focusSummary = z.object({
  question: z.string(), current_answer: z.string(), next_test: z.string(),
  supporting: z.number().int().nonnegative(), conflicting: z.number().int().nonnegative(),
});

export const focusSaved = z.object({
  question_id: z.uuid(), created: z.boolean(), changed: z.boolean(), answer_changed: z.boolean(),
  closed_question_id: z.uuid().nullable(),
});
export const evidenceLinked = z.object({
  question_id: z.uuid(), story_id: z.uuid(), stance: focusStance, changed: z.boolean(),
});

/** A refusal the caller can show as is, such as a missing reason. */
export class FocusError extends Error {}
export class FocusMigrationRequired extends Error {}

function check(error: { code?: string; message: string } | null, action: string) {
  if (!error) return;
  if (error.code === "PGRST202") throw new FocusMigrationRequired();
  if (error.code === "22023") throw new FocusError(error.message);
  if (error.code === "23505") throw new FocusError("Another question was pinned at the same time. Try again.");
  if (error.code === "23514") throw new FocusError("One of the fields is blank or too long.");
  throw new Error(`Could not ${action}`);
}

export function summarizeFocus(focus: ResearchFocus) {
  return {
    question: focus.question, current_answer: focus.current_answer, next_test: focus.next_test,
    supporting: focus.evidence.filter(({ stance }) => stance === "supports").length,
    conflicting: focus.evidence.filter(({ stance }) => stance === "conflicts").length,
  } satisfies z.output<typeof focusSummary>;
}

/** Cached per request so the Command Center panel and reading queue share one query. */
export const getResearchFocus = cache(async (client: SupabaseClient): Promise<ResearchFocus | null> => {
  const { data, error } = await client.rpc("get_research_focus");
  check(error, "load the research focus");
  return data ? researchFocus.parse(data) : null;
});

/** Like getResearchFocus, but treats a database without the migration as having no question. */
export async function getResearchFocusIfReady(client: SupabaseClient) {
  try {
    return await getResearchFocus(client);
  } catch (error) {
    if (error instanceof FocusMigrationRequired) return null;
    throw error;
  }
}

export async function saveResearchFocus(client: SupabaseClient, input: SaveFocusInput, actor: string) {
  const { data, error } = await client.rpc("save_research_focus", {
    p_new: input.new_question, p_question: input.question ?? null, p_search_terms: input.search_terms ?? null,
    p_answer: input.current_answer ?? null, p_next_test: input.next_test ?? null,
    p_reason: input.reason ?? null, p_story_id: input.story_id ?? null, p_actor: actor,
    p_question_id: input.new_question ? null : input.question_id ?? null,
  });
  check(error, "save the research focus");
  return focusSaved.parse(data);
}

export async function linkFocusEvidence(client: SupabaseClient, input: LinkEvidenceInput, actor: string) {
  const { data, error } = await client.rpc("link_focus_evidence", {
    p_story_id: input.story_id, p_stance: input.stance, p_note: input.note, p_actor: actor,
  });
  check(error, "link the evidence");
  return evidenceLinked.parse(data);
}

export async function removeFocusEvidence(client: SupabaseClient, questionId: string, storyId: string, actor: string) {
  const { data, error } = await client.rpc("remove_focus_evidence", {
    p_question_id: questionId, p_story_id: storyId, p_actor: actor,
  });
  check(error, "remove the evidence");
  return z.object({ removed: z.boolean() }).parse(data);
}

export async function closeResearchQuestion(client: SupabaseClient, questionId: string, actor: string) {
  const { data, error } = await client.rpc("close_research_question", { p_question_id: questionId, p_actor: actor });
  check(error, "close the question");
  return z.object({ closed: z.boolean() }).parse(data);
}
