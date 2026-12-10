"use server";

import { revalidatePath } from "next/cache";
import { InsightReviewsMigrationRequired, resolveInsightReview, resolveInsightReviewInput } from "@/lib/insight-reviews";
import { createServiceClient } from "@/lib/supabase/service";
import { getDashboardAccess } from "@/lib/supabase/session";
import type { ActionState } from "./actions";

/** An operator confirms whether an independent review found a real error in the saved insight. */
export async function resolveReview(_state: ActionState, input: FormData): Promise<ActionState> {
  const access = await getDashboardAccess();
  if (access?.role !== "operator") return { message: "Operator access is required." };
  const parsed = resolveInsightReviewInput.safeParse({
    review_id: input.get("review_id"),
    resolution: input.get("resolution"),
    note: input.get("note") || undefined,
  });
  if (!parsed.success) return { message: "Choose material error or no error. Notes can be up to 1,000 characters." };
  try {
    const resolved = await resolveInsightReview(createServiceClient(), parsed.data, `dashboard:${access.userId}`);
    if (resolved.status === "not_found") return { message: "This review no longer exists." };
    revalidatePath(`/stories/${resolved.story_id}`);
    revalidatePath("/");
    return { ok: true, message: resolved.changed ? "Saved." : "No change." };
  } catch (error) {
    if (error instanceof InsightReviewsMigrationRequired) return { message: "Apply the insight reviews migration first." };
    return { message: "The review could not be saved. Try again." };
  }
}
