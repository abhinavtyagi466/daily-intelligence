"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/app/actions";
import {
  closeResearchQuestion, FocusError, FocusMigrationRequired, removeFocusEvidence, saveFocusInput, saveResearchFocus,
} from "@/lib/focus";
import { createServiceClient } from "@/lib/supabase/service";
import { getDashboardAccess } from "@/lib/supabase/session";

const fieldLabels: Record<string, string> = {
  question: "question", search_terms: "search terms", current_answer: "current answer",
  next_test: "next test", reason: "reason", story_id: "story",
};
const questionTarget = z.object({ question_id: z.uuid() });
const evidenceTarget = questionTarget.extend({ story_id: z.uuid() });

/** Members can read the focus; only operators change it, through the service client. */
async function operatorActor() {
  const access = await getDashboardAccess();
  return access?.role === "operator" ? `dashboard:${access.userId}` : null;
}

function failed(error: unknown, action: string): ActionState {
  if (error instanceof FocusError) return { message: error.message };
  if (error instanceof FocusMigrationRequired) return { message: "Apply the research focus migration first." };
  console.error(`Could not ${action}`, error instanceof Error ? error.name : "Error");
  return { message: `Could not ${action}. Try again.` };
}

export async function saveFocus(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await operatorActor();
  if (!actor) return { message: "Operator access is required." };
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const filled = (name: string) => text(name)?.trim() || undefined;
  const parsed = saveFocusInput.safeParse({
    new_question: form.get("new_question") === "1",
    question: filled("question"), search_terms: filled("search_terms"),
    // Blank clears these two, so keep empty strings.
    current_answer: text("current_answer"), next_test: text("next_test"),
    reason: filled("reason"), story_id: filled("story_id"), question_id: filled("question_id"),
  });
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const field = fieldLabels[String(issue?.path[0])];
    return { message: issue?.code === "custom" || !field ? issue?.message ?? "Check the form." : `Check the ${field}: it is blank or too long.` };
  }
  try {
    const saved = await saveResearchFocus(createServiceClient(), parsed.data, actor);
    revalidatePath("/");
    if (saved.created) return { ok: true, message: saved.closed_question_id ? "New question pinned. The previous one is closed." : "Question pinned." };
    if (!saved.changed) return { ok: true, message: "Nothing changed." };
    return { ok: true, message: saved.answer_changed ? "Saved. The answer change is in the history." : "Saved." };
  } catch (error) {
    return failed(error, "save the question");
  }
}

export async function closeFocus(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await operatorActor();
  if (!actor) return { message: "Operator access is required." };
  const parsed = questionTarget.safeParse({ question_id: form.get("question_id") });
  if (!parsed.success) return { message: "That question could not be found." };
  try {
    const { closed } = await closeResearchQuestion(createServiceClient(), parsed.data.question_id, actor);
    revalidatePath("/");
    return closed ? { ok: true, message: "Question closed." } : { message: "That question is already closed." };
  } catch (error) {
    return failed(error, "close the question");
  }
}

export async function removeEvidence(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await operatorActor();
  if (!actor) return { message: "Operator access is required." };
  const parsed = evidenceTarget.safeParse({ question_id: form.get("question_id"), story_id: form.get("story_id") });
  if (!parsed.success) return { message: "That evidence link could not be found." };
  try {
    const { removed } = await removeFocusEvidence(createServiceClient(), parsed.data.question_id, parsed.data.story_id, actor);
    revalidatePath("/");
    return removed ? { ok: true, message: "Removed." } : { message: "That link was already removed." };
  } catch (error) {
    return failed(error, "remove the evidence");
  }
}
