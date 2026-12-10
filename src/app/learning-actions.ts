"use server";

import { revalidatePath } from "next/cache";
import { formatReviewDay as reviewDay, LearningError, rateLearningAttempt, saveLearningAttempt } from "@/lib/learning";
import { getDashboardAccess } from "@/lib/supabase/session";

export type LearningActionState = { message: string; ok?: boolean };

const memberOnly: LearningActionState = { message: "Sign in as a dashboard member to learn." };

function failure(error: unknown, fallback: string): LearningActionState {
  if (error instanceof LearningError) return { message: error.message };
  console.error(fallback, error instanceof Error ? error.message : error);
  return { message: fallback };
}

/** Saves the user's own answer; the page then re-renders with the takeaway beside it. */
export async function submitLearningAttempt(_state: LearningActionState, input: FormData): Promise<LearningActionState> {
  const access = await getDashboardAccess();
  if (!access?.role) return memberOnly;
  const attempt = input.get("attempt");
  if (typeof attempt !== "string" || !attempt.trim()) return { message: "Write your answer first." };
  if (attempt.trim().length > 2000) return { message: "Keep your answer under 2,000 characters." };
  try {
    const result = await saveLearningAttempt(access.client, {
      story_id: String(input.get("story_id")), token: String(input.get("token")), attempt,
    });
    revalidatePath("/");
    if (result.status === "not_due") {
      return { message: result.due_on ? `This insight is next due on ${reviewDay(result.due_on)}.` : "You have already learned this insight." };
    }
    return { ok: true, message: result.status === "open" ? "Your earlier answer is waiting for a rating." : "Answer saved." };
  } catch (error) {
    return failure(error, "Your answer could not be saved. Try again.");
  }
}

/** Records "Recalled it" or "Need to see it again" once per attempt and schedules the next review. */
export async function submitLearningRating(_state: LearningActionState, input: FormData): Promise<LearningActionState> {
  const access = await getDashboardAccess();
  if (!access?.role) return memberOnly;
  try {
    const result = await rateLearningAttempt(access.client, {
      review_id: String(input.get("review_id")), outcome: input.get("outcome") === "recalled" ? "recalled" : "again",
    });
    revalidatePath("/");
    if (result.status === "already_rated") return { ok: true, message: "Already rated." };
    if (result.learned) return { ok: true, message: "Learned. This insight will not come back." };
    return { ok: true, message: result.due_on ? `Next review on ${reviewDay(result.due_on)}.` : "Saved." };
  } catch (error) {
    return failure(error, "Your rating could not be saved. Try again.");
  }
}
