"use client";

import { useActionState, useId } from "react";
import { LoaderCircle } from "lucide-react";
import type { ActionState } from "@/app/actions";
import { resolveReview } from "@/app/review-actions";
import { Button } from "./ui/button";

const blank: ActionState = { message: "" };

/** Operator form that records whether an independent review found a real error. */
export function ReviewResolveForm({ reviewId, resolution, note }: {
  reviewId: string; resolution: "material_error" | "no_error" | null; note: string | null;
}) {
  const [state, action, pending] = useActionState(resolveReview, blank);
  const id = useId();
  return (
    <form action={action} className="review-resolve">
      <input type="hidden" name="review_id" value={reviewId} />
      <fieldset disabled={pending}>
        <legend>{resolution ? "Change your decision" : "Your decision"}</legend>
        <label><input type="radio" name="resolution" value="material_error" required defaultChecked={resolution === "material_error"} /> Real error in the insight</label>
        <label><input type="radio" name="resolution" value="no_error" required defaultChecked={resolution === "no_error"} /> No error</label>
      </fieldset>
      <label htmlFor={`${id}-note`} className="muted">Note (optional)</label>
      <textarea id={`${id}-note`} name="note" rows={2} maxLength={1000} defaultValue={note ?? ""} disabled={pending} />
      <div className="review-resolve-actions">
        <Button type="submit" variant="outline" disabled={pending}>
          {pending && <LoaderCircle size={15} className="spin" />}
          {pending ? "Saving…" : "Save decision"}
        </Button>
        <span className={state.ok ? "run-message positive" : "run-message"} aria-live="polite">{state.message}</span>
      </div>
    </form>
  );
}
